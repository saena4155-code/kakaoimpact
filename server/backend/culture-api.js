const { XMLParser, XMLValidator } = require("fast-xml-parser");
const network = require("./network");
const { config } = require("./config");
const { apiError, trackedRequest } = require("./api-policy");
const { validDate } = require("./core");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { normalizeExhibitionPhone } = require("./exhibition-phone");
const SOURCE = {
  provider: "한국문화정보원_한눈에보는문화정보조회서비스",
  catalog: "https://www.data.go.kr/data/15138937/openapi.do",
};
function saveSnapshot(db, eventId, operation, seq, row) {
  const keys = ["title","place","area","realmName","startDate","endDate","contents1","imgUrl","thumbnail","url","price","time","useTime","viewTime"];
  const data = Object.fromEntries(keys.filter(key=>typeof row[key] === "string").map(key=>[key,
    ["imgUrl","thumbnail","url"].includes(key) ? require("./exhibition-url").publicExhibitionUrl(row[key]) :
      row[key].slice(0,key === "contents1" ? 20000 : 1000)]));
  db.run(`INSERT INTO gw_public_api_snapshots(event_id,operation,external_id,fields,received_at) VALUES(?,?,?,?,?)
    ON CONFLICT(event_id,operation) DO UPDATE SET external_id=excluded.external_id,fields=excluded.fields,received_at=excluded.received_at`,
  [eventId,operation,String(seq),JSON.stringify(data),new Date().toISOString()]);
}
function find(o, k) {
  if (!o || typeof o !== "object") return undefined;
  if (Object.hasOwn(o, k)) return o[k];
  for (const v of Object.values(o)) {
    const f = find(v, k);
    if (f !== undefined) return f;
  }
}
function parseXml(raw) {
  const text = String(raw);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error("XML_ENTITY_BLOCKED");
  if (XMLValidator.validate(text) !== true) throw Error("INVALID_XML");
  const root = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: true,
    parseTagValue: false,
    trimValues: true,
  }).parse(text);
  const gateway = Boolean(find(root, "returnAuthMsg") || find(root, "errMsg"));
  const code = String(find(root, "returnReasonCode") ?? find(root, "resultCode") ?? "");
  if (code === "22") throw Error("API_RATE_LIMIT");
  if (["20","21","30","31","32"].includes(code)) throw Error("API_AUTH_ERROR");
  if (["01","02","04","05"].includes(code)) throw Error("API_UPSTREAM_ERROR");
  if (gateway) throw Error("API_AUTH_OR_GATEWAY_ERROR");
  if (code && !["00", "000", "0000", "0", "200", "INFO-000"].includes(code)) throw Error("API_RESULT_ERROR");
  const data = find(root, "items");
  let items = data?.item || [];
  if (!Array.isArray(items)) items = [items];
  const total = find(root, "totalCount");
  if (total === undefined && !items.length && !code) throw Error("UNRECOGNIZED_API_XML");
  if (total !== undefined && !/^\d+$/.test(String(total))) throw Error("INVALID_TOTAL_COUNT");
  return { items, total: total === undefined ? null : Number(total) };
}
function date(v) {
  v = String(v || "").trim();
  if (/^\d{8}$/.test(v)) v = `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`;
  return validDate(v) ? v : null;
}
function link(v) {
  try {
    return v ? network.urlcheck(v) : null;
  } catch {
    return null;
  }
}
function fields(row) {
  const eventStatus = network.plain(row.status || row.eventStatus || "");
  return {
    title: network.plain(row.title),
    genre: network.plain(row.realmName),
    start: date(row.startDate),
    end: date(row.endDate),
    venue: network.plain(row.place),
    venueOfficialName: network.plain(row.placeName),
    venueOperatorName: network.plain(row.operatorName),
    region: network.plain(row.area),
    price: network.plain(row.price),
    hours: network.plain(row.time || row.useTime || row.viewTime || ""),
    exhibitionStatus: /^(?:취소|전시 취소|cancelled|canceled)$/iu.test(eventStatus) ? "cancelled" :
      /^(?:정상|예정|진행 중|active|scheduled|ongoing)$/iu.test(eventStatus) ? "active" : "",
    description: cleanExhibitionDescription(network.plain(row.contents1, { preserveLines: true })).slice(0, 20000),
    phone: normalizeExhibitionPhone(network.plain(row.phone)),
    address: network.plain(row.placeAddr),
    image: link(row.imgUrl || row.thumbnail),
    eventUrl: link(row.url),
    placeUrl: link(row.placeUrl),
    placeSeq: row.placeSeq,
    longitude: row.gpsX,
    latitude: row.gpsY,
  };
}
function createCultureAPI(core, transport = network.request) {
  async function call(operation, params) {
    if (!config.apiKey) throw apiError("DATA_SERVICE_KEY_MISSING", "culture");
    const u = new URL("https://apis.data.go.kr/B553457/cultureinfo/" + operation);
    let key = config.apiKey;
    try {
      key = decodeURIComponent(key);
    } catch {}
    u.searchParams.set("serviceKey", key);
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    return trackedRequest(core.db, "culture", async () => {
      core.usage("api");
      const r = await transport(u.href, { hosts: ["apis.data.go.kr"], limit: 8000000 });
      return parseXml(r.raw);
    });
  }
  return {
    listing(page = 1, q = "", region = "", from = "", to = "", realmCode = "D000") {
      return call("realm2", {
        PageNo: page,
        numOfrows: config.pageSize,
        realmCode,
        serviceTp: "A",
        sortStdr: "1",
        keyword: q,
        sido: region,
        from,
        to,
      });
    },
    async detail(seq) {
      const { items } = await call("detail2", { seq });
      if (!items.length) throw Error("API_DETAIL_EMPTY");
      if (String(items[0].seq) !== String(seq)) throw Error("API_SEQ_MISMATCH");
      return items[0];
    },
  };
}
module.exports = { SOURCE, fields, date, createCultureAPI, saveSnapshot };
