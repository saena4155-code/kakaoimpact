"use strict";
const cheerio = require("cheerio");
const network = require("./network");
const { exhibitionUrl } = require("./exhibition-url");
const { createCore, validDate } = require("./core");
const { todayKST } = require("./http");
const { regionKey, isSupportedExhibition } = require("./regions");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { extractExhibitionPhone } = require("./exhibition-phone");
const { linkCatalogVenue } = require("./venue-catalog");
const venueIdentity = require("./venue-identity");
const { classify } = require("./api-policy");
const HOST = "culture.seoul.go.kr";
const BASE = `https://${HOST}/culture/culture/cultureEvent/`;
const category = /^(?:전시|전시\s*[/·]\s*미술)$/u;
const notAnExhibition = /대관\s*(?:공고|모집|신청)|(?:전시\s*해설|교육\s*프로그램|아티스트\s*토크|작가와의\s*대화|워크숍|공연)(?:\s|$)/u;
const clean = (s) => network.normalize(s);
const key = (s) => clean(s).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const titleKey = (s) => key(clean(s).replace(/^(?:\[[^\]]+\]\s*)+/u, ""));
const missing = (v, field) => !v || /^(?:정보 미확인|미확인|미정|-|null)$/iu.test(clean(v)) ||
  (clean(v) === "없음" && field !== "closed");
const placeholderTitle = /^(?:상세\s*보기|상세\s*정보|전시|전시\s*안내)$/u;
const refreshedFields = new Set(["title","venue","start","end","hours","closed","price","exhibitionStatus","eventUrl","image","description","address"]);
const trust = { official_website:3, seoul_culture_portal:2, api:1 };
function explicitExhibitionStatus(label) {
  const value = clean(label);
  if (/^(?:(?:전시|행사)\s*)?취소(?:됨|되었습니다)?$|^cancell?ed$/iu.test(value)) return "cancelled";
  if (/^(?:정상|진행\s*중|진행\s*예정|예정|재개|active|scheduled|ongoing)$/iu.test(value)) return "active";
  return "";
}
function sourceAlias(url) {
  if (!url || !URL.canParse(url)) return "";
  const link = new URL(url);
  link.hash = "";
  for (const parameter of [...link.searchParams.keys()])
    if (/^utm_/iu.test(parameter) || parameter === "menuNo" && link.hostname === HOST) link.searchParams.delete(parameter);
  link.searchParams.sort();
  return link.href;
}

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
  const statusLabel = [...overview].find(([label])=>/^(?:전시\s*|진행\s*)?상태$/u.test(label))?.[1];
  const exhibitionStatus = explicitExhibitionStatus(statusLabel);
  const validPeriod = validDate(start) && validDate(end) && start <= end;
  if ((!place || !validPeriod) && exhibitionStatus !== "cancelled") return null;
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
    title, venue, address, ...(validPeriod ? {start,end} : {}), region:"서울", genre:"전시", image, exhibitionStatus,
    closed:overview.get("휴관일") || overview.get("휴관"),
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
  const saved = db.get("SELECT event_id FROM gw_external_event_links WHERE provider='culture_api' AND source_key=?",[String(seq)]);
  if (saved) return saved.event_id;
  const matches = db.all("SELECT id,fields FROM events WHERE id LIKE 'seoul:%' OR id LIKE 'official:%'")
    .filter((row) => sameExhibition(row.fields, fields));
  return matches.length === 1 ? matches[0].id : undefined;
}

function recordExternal(db, externalId, url, values, provider, requestedUrl = url) {
  const source = { provider, url, officialListing:true, priority:trust[provider] };
  const core = createCore(db);
  const urls = [...new Set([url,requestedUrl].filter(Boolean))];
  const aliases = [...new Set(urls.map(sourceAlias).filter(Boolean))];
  const sourceKeys = [...aliases,"id:"+externalId];
  return db.tx(() => {
    const linkedIds = new Set();
    for (const key of sourceKeys) {
      const found = db.get("SELECT event_id FROM gw_external_event_links WHERE provider=? AND source_key=?",[provider,key]);
      if (found) linkedIds.add(found.event_id);
    }
    for (const candidate of urls)
      for (const link of db.all("SELECT event_id FROM gw_source_facts WHERE field=? AND value=?", [provider,candidate]))
        if (db.get("SELECT 1 FROM events WHERE id=?",[link.event_id])) linkedIds.add(link.event_id);
    if (db.get("SELECT 1 FROM events WHERE id=?",[externalId])) linkedIds.add(externalId);
    if (linkedIds.size > 1) return { status:"ambiguous",changed:[] };
    const matched = linkedIds.size || !values.start || !values.end ? [] :
      db.all(`SELECT id, fields FROM events WHERE json_valid(fields)
        AND json_extract(fields,'$.end.value')>=? AND json_extract(fields,'$.start.value')<=?`, [values.start,values.end])
        .filter(({fields})=>sameExhibition(fields,values));
    if (matched.length > 1) return { status:"ambiguous",changed:[] };
    const row = linkedIds.size ? db.get("SELECT id,fields FROM events WHERE id=?",[[...linkedIds][0]]) : matched[0];
    if (!row && (!values.start || !values.end || !values.venue)) return { status:"skipped",changed:[] };
    const id = row?.id || externalId;
    const f = JSON.parse(row?.fields || "{}");
    const changed = [];
    const now = new Date().toISOString();
    const verified = db.get("SELECT original,source_url,verification FROM gw_verified_sources WHERE event_id=?",[id]);
    const sameOriginSource = (oldUrl) => aliases.includes(sourceAlias(oldUrl));
    const valuesToWrite = { ...values,eventUrl:url };
    const decision = new Map();
    for (const [field,value] of Object.entries(valuesToWrite)) {
      if (missing(value,field) || (f[field]?.value === value &&
          !(field === "description" && verified?.original && verified.original !== value))) continue;
      const old = f[field];
      const sameSource = (old?.source?.provider === provider || old?.actor === provider) && sameOriginSource(old?.source?.url);
      const sourceRank = trust[old?.source?.provider] || trust[old?.actor] || 0;
      const protectsOriginal = field === "description" && verified?.original && verified.original !== value &&
        (verified.verification === "human_verified" || !sameOriginSource(verified.source_url));
      const protectedField = core.approvedField(id,field,old) || protectsOriginal;
      const fillsBlank = missing(old?.value,field) || field === "title" && placeholderTitle.test(old?.value);
      const definitiveCancellation = field === "exhibitionStatus" && value === "cancelled" &&
        !!row && (trust[provider] || 0) > sourceRank;
      if (protectedField || (!fillsBlank && refreshedFields.has(field) && !sameSource && !definitiveCancellation)) {
        if (refreshedFields.has(field)) decision.set(field,"review");
      } else if (fillsBlank || refreshedFields.has(field) && (sameSource || definitiveCancellation)) {
        decision.set(field,"apply");
      }
    }
    // Treat the period as a pair so a protected or conflicting date cannot leave a partial update.
    const lockedPeriod = ["start","end"].some(field => decision.get(field) === "review");
    const start = decision.get("start") === "apply" ? values.start : f.start?.value;
    const end = decision.get("end") === "apply" ? values.end : f.end?.value;
    if (lockedPeriod || start && end && (!validDate(start) || !validDate(end) || start > end))
      for (const field of ["start","end"]) if (decision.has(field)) decision.set(field,"review");
    for (const [field,action] of decision) {
      const value = valuesToWrite[field];
      const next = {value,source,checkedAt:now,actor:provider};
      if (action === "review") {
        core.review("field",id,field,f[field] || null,next,source);
        continue;
      }
      core.change(id,field,f[field],next,source,provider);
      f[field] = next;
      changed.push(field);
    }
    if (changed.includes("description") && (!verified || verified.verification !== "human_verified"))
      core.saveVerifiedOriginal(id,f.description.value,url,"auto_matched_official_url");
    if (!row) db.run("INSERT INTO events(id,seq,fields,created,last_seen) VALUES(?,?,?,?,?)", [id, id, JSON.stringify(f), now, now]);
    else if (changed.length) db.run("UPDATE events SET fields=?,last_seen=? WHERE id=?", [JSON.stringify(f),now,id]);
    for (const key of sourceKeys) db.run("INSERT OR IGNORE INTO gw_external_event_links VALUES(?,?,?)",[provider,key,id]);
    db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,?,?,?,?)
      ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
    [id, provider, url, url, now]);
    const savedIdentity = db.get("SELECT 1 FROM gw_source_facts WHERE event_id=? AND field='venue_identity'",[id]);
    if (!row || changed.includes("venue") || changed.includes("address")) {
      const match = venueIdentity.resolveVenue(f,venueIdentity.candidates(db));
      if (match.facility) db.run("INSERT INTO links(event_id,institution_id) VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET institution_id=excluded.institution_id",[id,match.facility.id]);
      else if (row) db.run("DELETE FROM links WHERE event_id=?",[id]);
      db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'venue_identity',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
        [id,JSON.stringify({kind:match.kind,rawVenue:f.venue?.value || "",facilityName:match.facilityName || "",
          operatorName:f.venueOperatorName?.value || "",subVenue:match.room || "",reason:match.reason || ""}),url,now]);
    } else if (!savedIdentity) linkCatalogVenue(db, id, f);
    return { id,status:row ? "matched" : "added",changed };
  });
}

async function syncSeoulPortal(db, { transport = network.request, maxPages = 25, onOriginalChanged } = {}) {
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
  let successfulDetails = 0;
  let retryError;
  await Promise.all(Array.from({length:3},async()=>{
    while (queue.length) {
      const [id,url] = queue.shift();
      try {
        const html = await load(url);
        successfulDetails++;
        const values = portalDetail(html,url,cardDetails.get(id));
        const existing = db.get("SELECT 1 FROM gw_external_event_links WHERE provider='seoul_culture_portal' AND source_key=?",["id:seoul:"+id]) ||
          db.get("SELECT 1 FROM events WHERE id=?",["seoul:"+id]) ||
          db.get("SELECT 1 FROM gw_source_facts WHERE field='seoul_culture_portal' AND value=?",[url]);
        if (!values || (!existing && values.exhibitionStatus !== "cancelled" && (values.end < from || values.start > until)) ||
            !isSupportedExhibition(values.region,values.genre,values.title)) {
          report.skipped++; continue;
        }
        const result = recordExternal(db,"seoul:"+id,url,values,"seoul_culture_portal");
        report[result.status]++;
        for (const field of result.changed) report.filled[field] = (report.filled[field]||0)+1;
        if (result.changed.includes("description")) onOriginalChanged?.(result.id);
      } catch (error) {
        report.failed++;
        if (["transient","rate_limit"].includes(classify(error).type)) retryError ||= error;
      }
    }
  }));
  if (!successfulDetails && retryError) throw retryError;
  return report;
}

module.exports = { syncSeoulPortal, portalCards, portalDetail, recordExternal, existingExternalId, explicitExhibitionStatus, sourceAlias };
