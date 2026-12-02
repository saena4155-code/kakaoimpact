"use strict";
const cheerio = require("cheerio");
const network = require("./network");
const { exhibitionUrl } = require("./exhibition-url");
const { validDate } = require("./core");
const { todayKST } = require("./http");
const { regionKey, isSupportedExhibition } = require("./regions");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { extractExhibitionPhone } = require("./exhibition-phone");
const { linkCatalogVenue } = require("./venue-catalog");
const venueIdentity = require("./venue-identity");
const HOST = "culture.seoul.go.kr";
const BASE = `https://${HOST}/culture/culture/cultureEvent/`;
const category = /^(?:전시|전시\s*[/·]\s*미술)$/u;
const notAnExhibition = /대관\s*(?:공고|모집|신청)|(?:전시\s*해설|교육\s*프로그램|아티스트\s*토크|작가와의\s*대화|워크숍|공연)(?:\s|$)/u;
const clean = (s) => network.normalize(s);
const key = (s) => clean(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const titleKey = (s) => key(clean(s).replace(/^(?:\[[^\]]+\]\s*)+/u, ""));
const missing = (v) => !v || /^(?:정보 미확인|미확인|미정|없음|-|null)$/iu.test(clean(v));
const placeholderTitle = /^(?:상세\s*보기|상세\s*정보|전시|전시\s*안내)$/u;

function portalCards(html, cards = new Map()) {
  const $ = cheerio.load(html);
  const urls = [];
  for (const el of $("a[href*='cultcode=']").toArray()) {
    if (!category.test(clean($(el).find(".label,.cate").first().text()))) continue;
    const url = new URL($(el).attr("href"), BASE);
    if (url.hostname !== HOST || !url.pathname.endsWith("/cultureEvent/view.do")) continue;
    const id = url.searchParams.get("cultcode");
    if (id && /^\d+$/.test(id)) {
      const detail = new URL("view.do", BASE);
      detail.search = new URLSearchParams({cultcode:id,menuNo:url.searchParams.get("menuNo") || "200009"});
      urls.push([id, detail.href]);
      const src = $(el).find("img[src*='atchFileId'],img[src*='getImage']").first().attr("src");
      const title = clean($(el).find(".tit,.title").first().text());
      cards.set(id,{title,image:src && URL.canParse(src, BASE) ? exhibitionUrl(new URL(src, BASE).href) : ""});
    }
  }
  return new Map(urls);
}

function portalDetail(html, url, card = {}) {
  const $ = cheerio.load(html);
  const overview = new Map($(".type-th").toArray().map((node) =>
    [clean($(node).text()), clean($(node).next(".type-td").text())]));
  const kind = clean($("h2").first().text());
  const heading = clean($("h3").first().text());
  const title = heading && !placeholderTitle.test(heading) ? heading : card.title || "";
  if (!category.test(kind) || !title || placeholderTitle.test(title) || notAnExhibition.test(title)) return null;
  const dates = overview.get("기간")?.match(/\d{4}-\d{2}-\d{2}/g) || [];
  const [start, end = start] = dates;
  const place = overview.get("장소") || "";
  if (!place || !validDate(start) || !validDate(end) || start > end) return null;
  const location = place.match(/^(.+?)\s*\(((?:서울|경기)[^()]*)\)\s*$/u);
  const venue = location?.[1] || place;
  const address = location?.[2] || "";
  if (/^(?:경기도|경기\s)/u.test(address || place)) return null;
  const intro = $(".intro-section .culture-content").first().clone();
  intro.find("script,style,iframe,nav,footer").remove();
  const description = cleanExhibitionDescription(network.plain(intro.html(), { preserveLines: true }));
  const metadataImage = $("meta[property='og:image']").attr("content");
  const imagePath = metadataImage && !/culturePotalImg/i.test(metadataImage) ? metadataImage :
    $("img[src*='atchFileId'], img[src*='getImage']").first().attr("src");
  const image = imagePath ? exhibitionUrl(new URL(imagePath,url).href) : card.image || "";
  return {
    title, venue, address, start, end, region:"서울", genre:"전시", image,
    description: description.length >= 30 ? description : "",
    phone: extractExhibitionPhone(overview.get("문의")), price: overview.get("요금"), hours: overview.get("시간"),
  };
}

function sameExhibition(fields, values) {
  const f = JSON.parse(fields);
  if (regionKey(f.region?.value) !== regionKey(values.region) ||
      f.start?.value > values.end || f.end?.value < values.start) return false;
  const currentTitle = titleKey(f.title?.value), incomingTitle = titleKey(values.title);
  const sameDates = f.start?.value === values.start && f.end?.value === values.end;
  if (!currentTitle || (currentTitle !== incomingTitle && !(sameDates && Math.min(currentTitle.length,incomingTitle.length)>=8 &&
      (currentTitle.includes(incomingTitle) || incomingTitle.includes(currentTitle))))) return false;
  const a = key(f.venue?.value), b = key(values.venue);
  return a && b && (a === b || (Math.min(a.length,b.length)>=5 &&
    (a.startsWith(b)||b.startsWith(a)) && sameDates));
}

function existingExternalId(db, seq, fields) {
  if (db.get("SELECT id FROM events WHERE seq=?", [String(seq)])) return undefined;
  const matches = db.all("SELECT id,fields FROM events WHERE id LIKE 'seoul:%' OR id LIKE 'official:%'")
    .filter((row) => sameExhibition(row.fields, fields));
  return matches.length === 1 ? matches[0].id : undefined;
}

function recordExternal(db, externalId, url, values, provider) {
  const source = { provider, url };
  return db.tx(() => {
    const candidates = db.all(`SELECT id, fields FROM events WHERE json_valid(fields)
      AND json_extract(fields,'$.end.value')>=? AND json_extract(fields,'$.start.value')<=?`, [values.start, values.end]);
    const savedLink = db.get("SELECT event_id FROM gw_source_facts WHERE field=? AND value=?", [provider, url]);
    const matched = candidates.filter(({ fields }) => sameExhibition(fields, values));
    if (!savedLink && matched.length > 1) return { status:"ambiguous", changed:[] };
    const row = savedLink ? db.get("SELECT id, fields FROM events WHERE id=?", [savedLink.event_id]) :
      db.get("SELECT id, fields FROM events WHERE id=?", [externalId]) || matched[0];
    const id = row?.id || externalId;
    const f = JSON.parse(row?.fields || "{}");
    const changed = [];
    const now = new Date().toISOString();
    for (const [field, value] of Object.entries({ ...values, eventUrl:url })) {
      const repairTitle = field === "title" && f.title?.actor === provider && placeholderTitle.test(f.title.value);
      if (missing(value) || (!repairTitle && !missing(f[field]?.value))) continue;
      f[field] = { value, source, checkedAt: now, actor: provider };
      changed.push(field);
    }
    if (!row) db.run("INSERT INTO events(id,seq,fields,created,last_seen) VALUES(?,?,?,?,?)", [id, id, JSON.stringify(f), now, now]);
    else if (changed.length) db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(f), id]);
    db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,?,?,?,?)
      ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
    [id, provider, url, url, now]);
    const savedIdentity = db.get("SELECT 1 FROM gw_source_facts WHERE event_id=? AND field='venue_identity'",[id]);
    if (!row) {
      const match = venueIdentity.resolveVenue(f,venueIdentity.candidates(db));
      if (match.facility) db.run("INSERT INTO links(event_id,institution_id) VALUES(?,?)",[id,match.facility.id]);
      db.run("INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'venue_identity',?,?,?)",
        [id,JSON.stringify({kind:match.kind,rawVenue:f.venue?.value || "",facilityName:match.facilityName || "",
          operatorName:f.venueOperatorName?.value || "",subVenue:match.room || "",reason:match.reason || ""}),url,now]);
    } else if (!savedIdentity) linkCatalogVenue(db, id, f);
    return { status:row ? "matched" : "added", changed };
  });
}

async function syncSeoulPortal(db, { transport = network.request, maxPages = 25 } = {}) {
  const report = { pages:0, candidates:0, added:0, matched:0, ambiguous:0, skipped:0, failed:0, filled:{} };
  const today = todayKST();
  const until = new Date(Date.parse(today) + 365 * 86400000).toISOString().slice(0,10);
  const from = new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0,10);
  const urls = new Map();
  const cardDetails = new Map();
  const load = async (url) => (await transport(url,{hosts:[HOST],limit:4000000,timeout:15000})).raw.toString("utf8");
  for (let page=1; page<=maxPages; page++) {
    const url = new URL("eventList.do?viewType=CONTBODY",BASE);
    const body = new URLSearchParams({menuNo:"200009",flag:"Y",searchCate:"EXHIBITION",sdate:from,edate:until,pageIndex:String(page)});
    const response = await transport(url.href,{
      hosts:[HOST],limit:4000000,timeout:15000,method:"POST",body:body.toString(),
      headers:{"Content-Type":"application/x-www-form-urlencoded; charset=UTF-8","X-Requested-With":"XMLHttpRequest",Referer:new URL("list.do?menuNo=200009",BASE).href},
    });
    const cards = portalCards(response.raw.toString("utf8"), cardDetails);
    report.pages++;
    const size = urls.size;
    for (const [id, detail] of cards) urls.set(id,detail);
    if (urls.size === size) break;
    if (page === maxPages) report.pageLimit = true;
  }
  report.candidates = urls.size;
  const queue = [...urls];
  await Promise.all(Array.from({length:3},async()=>{
    while (queue.length) {
      const [id,url] = queue.shift();
      try {
        const values = portalDetail(await load(url),url,cardDetails.get(id));
        if (!values || values.end < from || values.start > until || !isSupportedExhibition(values.region,values.genre,values.title)) {
          report.skipped++; continue;
        }
        const result = recordExternal(db,"seoul:"+id,url,values,"seoul_culture_portal");
        report[result.status]++;
        for (const field of result.changed) report.filled[field] = (report.filled[field]||0)+1;
      } catch { report.failed++; }
    }
  }));
  return report;
}

module.exports = { syncSeoulPortal, portalCards, portalDetail, recordExternal, existingExternalId };
