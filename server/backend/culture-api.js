const { XMLParser, XMLValidator } = require("fast-xml-parser");
const network = require("./network");
const { config } = require("./config");
const { validDate } = require("./core");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { normalizeExhibitionPhone } = require("./exhibition-phone");
const SOURCE = {
  provider: "한국문화정보원_한눈에보는문화정보조회서비스",
  catalog: "https://www.data.go.kr/data/15138937/openapi.do",
};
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
  const code = find(root, "resultCode"),
    msg = find(root, "resultMsg");
  if (code !== undefined && !["00", "000", "0000", "0", "200", "INFO-000"].includes(String(code)))
    throw Error("API_RESULT_" + code + ": " + String(msg || "").slice(0, 100));
  const gateway = find(root, "returnAuthMsg") || find(root, "errMsg");
  if (gateway) throw Error("API_AUTH_OR_GATEWAY_ERROR: " + String(gateway).slice(0, 100));
  const data = find(root, "items");
  let items = data?.item || [];
  if (!Array.isArray(items)) items = [items];
  const total = find(root, "totalCount");
  if (total === undefined && !items.length && code === undefined) throw Error("UNRECOGNIZED_API_XML");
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
    if (!config.apiKey) throw Error("DATA_SERVICE_KEY_MISSING");
    core.usage("api");
    const u = new URL("https://apis.data.go.kr/B553457/cultureinfo/" + operation);
    let key = config.apiKey;
    try {
      key = decodeURIComponent(key);
    } catch {}
    u.searchParams.set("serviceKey", key);
    for (const [k, v] of Object.entries(params))
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    const r = await transport(u.href, {
      hosts: ["apis.data.go.kr"],
      limit: 8000000,
    });
    return parseXml(r.raw);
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
module.exports = { SOURCE, fields, date, createCultureAPI };
