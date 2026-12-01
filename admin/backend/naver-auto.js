"use strict";
// Incremental source discovery with year/edition validation and conservative fact extraction.
const naver = require("./naver-search");
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const culture = require("../../server/backend/culture-api");
const { createCore, validDate } = require("../../server/backend/core");
const { cleanExhibitionDescription, logisticsHeading, admissionLabels, contactLabels } = require("../../server/backend/exhibition-description");
const { normalizeExhibitionPhone, extractExhibitionPhone } = require("../../server/backend/exhibition-phone");
const { exhibitionUrl, publicExhibitionUrl, publicExhibitionDetailUrl } = require("../../server/backend/exhibition-url");
const { museumWebsites } = require("./museum-websites");
const { isSupportedExhibition } = require("../../server/backend/regions");
const norm = (s) =>
  String(s || "")
    .replace(/<\/?(?:b|strong|em|span|p|div|br)(?:\s[^>]*)?\s*\/?>/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
const compact = (s) =>
  norm(s)
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
const val = (f, k) => norm(f[k]?.value);
const day = (s) => String(s || "").match(/\b(?:19|20)\d\d[-./]\d\d?[-./]\d\d?\b/)?.[0] || "";
const year = (s) => Number(day(s).slice(0, 4)) || 0;
const years = (s) => [...String(s || "").matchAll(/(?:19|20)\d{2}/g)].map((m) => Number(m[0]));
const known = (f, k) => {
  const x = val(f, k);
  return x && !/^(정보 미확인|미확인|없음|미정|-|null)$/i.test(x);
};
function trustedCulture(f) {
  const d = f.description;
  if (!d || d.actor !== "api" || !String(d.source?.provider || "").includes("한국문화정보원")) return null;
  const text = cleanExhibitionDescription(d.value);
  if (text.length < 30 || !/[.!?。]/u.test(text) || !/\p{L}{2,}\s+\p{L}{2,}/u.test(text)) return null;
  return {
    original: text.slice(0, 10000),
    url: val(f, "eventUrl") || val(f, "url") || "https://www.culture.go.kr/",
    verification: "official_api",
  };
}
function approved(db, id) {
  return db.get("SELECT verification,source_url FROM gw_verified_sources WHERE event_id=?", [id]);
}
function manuallyEdited(db, id) {
  return !!db.get(
    `SELECT 1 WHERE EXISTS (SELECT 1 FROM changes WHERE event_id=? AND (actor='super-admin' OR source='super-admin'))
      OR EXISTS (SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified')
      OR EXISTS (SELECT 1 FROM accessibility_event_overrides WHERE event_id=?)`,
    [id, id, id],
  );
}
function storeSource(db, id, source) {
  if (approved(db, id)?.verification === "human_verified") return false;
  db.run(
    "INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,source_url=excluded.source_url,verification=excluded.verification,verified_at=excluded.verified_at",
    [id, source.original, source.url, source.verification, new Date().toISOString()],
  );
  return true;
}
function editionMatches(f, text, title) {
  const period = extractPeriod(text);
  const knownStart = val(f, "start"), knownEnd = val(f, "end");
  if (period && ((validDate(knownStart) && knownStart !== period.start) || (validDate(knownEnd) && knownEnd !== period.end)))
    return false;
  const start = year(knownStart) || year(knownEnd) || year(period?.start);
  const end = year(knownEnd) || year(period?.end) || start;
  if (!start || !end) return false;
  // Reject pages that explicitly identify a different edition near the title.
  const normalized = compact(text),
    pos = normalized.indexOf(title);
  if (pos < 0) return false;
  const near = normalized.slice(Math.max(0, pos - 140), pos + Math.max(260, title.length + 180));
  const nearYears = years(near);
  if (nearYears.length && !nearYears.some((y) => y >= start && y <= end)) return false;
  // A page listing only a past year's schedule is not evidence for this year's edition.
  const allYears = years(normalized.slice(0, 6000));
  if (allYears.length && !allYears.some((y) => y >= start && y <= end)) return false;
  return true;
}
function matching(f, text, candidate, names) {
  const venue = val(f, "venue");
  const content = compact(text);
  const title = names.find((name) => content.includes(name));
  if (!title || !venue || !content.includes(compact(venue)))
    return false;
  if (!editionMatches(f, text, title)) return false;
  // Candidate titles containing an explicit wrong year are excluded.
  const cy = years(candidate.title || "");
  const start = year(val(f, "start")) || year(val(f, "end")) || year(extractPeriod(text)?.start),
    end = year(val(f, "end")) || start;
  if (cy.length && !cy.some((y) => y >= start && y <= end)) return false;
  return true;
}
function extractPeriod(text) {
  const date = String.raw`((?:19|20)\d{2})\s*(?:[./-]|년)\s*(\d{1,2})\s*(?:[./-]|월)\s*(\d{1,2})\s*[.일]?(?:\s*\([월화수목금토일](?:요일)?\))?`;
  const pattern = new RegExp(String.raw`(?:전시\s*기간|관람\s*기간|행사\s*기간|기간|일정)\s*[:：]?\s*${date}\s*(?:[~～–—-]|부터)\s*${date}`, "g");
  const periods = new Map();
  for (const m of text.matchAll(pattern)) {
    const start = [m[1], m[2].padStart(2, "0"), m[3].padStart(2, "0")].join("-");
    const end = [m[4], m[5].padStart(2, "0"), m[6].padStart(2, "0")].join("-");
    if (validDate(start) && validDate(end) && start <= end) periods.set(start + end, { start, end });
  }
  return periods.size === 1 ? periods.values().next().value : null;
}
function extractIntroduction(text, title) {
  const name = title.replace(/^\[\s*전시\s*\]\s*/u, "").trim();
  const quotedName = name.match(/(?:《([^》]+)》|〈([^〉]+)〉|「([^」]+)」|『([^』]+)』|“([^”]+)”|‘([^’]+)’|"([^"]+)"|'([^']+)')$/u)
    ?.slice(1).find(Boolean);
  const names = [name, quotedName].filter(Boolean).map((value) =>
    value.split(/\s+/u).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"),
  );
  const generic = String.raw`(?:이번\s*전시|이\s+전시|본\s+전시)(?=는|에서는|를|에는|에서|의|가|로|와|도|[\s,.:：]|$)`;
  const named = names.length
    ? String.raw`|[《〈「『“‘"']?(?:${names.join("|")})[》〉」』”’"']?\s*(?:은|는)(?=\s|[,.:：]|$)`
    : "";
  const start = text.match(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${generic}${named})`, "u"));
  if (!start) return "";
  const intro = text.slice(start.index).split(
    /(?:\n\s*(?:관람\s*안내|전시\s*정보|전시\s*기간|관람료|입장료|문의|오시는\s*길|목록)(?=\s|[:：]|$)|\s+(?:전시\s*기간|관람료|입장료|문의|주소)\s*[:：])/u,
  )[0].trim();
  const cleaned = cleanExhibitionDescription(intro);
  return cleaned.length >= 30 ? cleaned.slice(0, 5000).trim() : "";
}

function labeledIntroduction(text) {
  const match = text.match(/(?:^|\n)[\t ]*(?:전시\s*(?:소개|설명|내용)|기획\s*의도)[\t ]*(?:[:：][\t ]*|\r?\n)|(?:전시\s*(?:소개|설명|내용)|기획\s*의도)\s*[:：]\s*/u);
  if (!match) return "";
  const body = text.slice(match.index + match[0].length).split(
    /\n\s*(?:관람\s*안내|전시\s*정보|전시\s*기간|관람료|입장료|문의|오시는\s*길|목록)(?=\s|[:：]|$)/u,
  )[0];
  return cleanExhibitionDescription(body).slice(0, 1500).trim();
}

function introductionAfterTitle(paragraphs, isHeading) {
  const lines = paragraphs.flatMap((paragraph) => paragraph.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean));
  for (const [index, line] of lines.entries()) {
    if (!isHeading(line)) continue;
    const prose = [];
    for (const next of lines.slice(index + 1)) {
      if (logisticsHeading.test(next) || isHeading(next) || !/[.!?。]$/u.test(next) || cleanExhibitionDescription(next) !== next) break;
      prose.push(next);
    }
    const original = prose.join("\n");
    if (original.length >= 30 && /전시|작품|작가|유물|관람/u.test(original)) return original.slice(0, 5000).trim();
  }
  return "";
}

function pageIntroduction(page, title, isHeading) {
  const paragraphs = page.paragraphs || [];
  const blocks = paragraphs.join("\n");
  return cleanExhibitionDescription(page.exhibitionBody) || introductionAfterTitle(paragraphs, isHeading) ||
    cleanExhibitionDescription(page.exhibitionSummary) || labeledIntroduction(blocks) || extractIntroduction(blocks, title);
}

function linkedPeriodMatches(page, fields) {
  const start = val(fields, "start"), end = val(fields, "end");
  const period = extractPeriod(page.text) || extractPeriod(page.socialCaption || "");
  if (period) return period.start === start && period.end === end;
  if (!validDate(start) || !validDate(end)) return false;
  const date = (value, short = false) => {
    const [year, month, day] = value.split("-");
    const prefix = short ? "" : year + String.raw`\s*[./-]\s*`;
    return prefix + Number(month).toString().padStart(2, "0").replace(/^0/, "0?") +
      String.raw`\s*[./-]\s*` + Number(day).toString().padStart(2, "0").replace(/^0/, "0?");
  };
  const endDate = start.slice(0, 4) === end.slice(0, 4) ? `(?:${date(end)}|${date(end, true)})` : date(end);
  return new RegExp(String.raw`${date(start)}\s*\.?(?:\s*\([월화수목금토일]\))?\s*[~～–—-]\s*${endDate}(?!\d)`, "u").test(page.text);
}

function linkedIntroduction(page, isHeading) {
  const lines = (page.paragraphs || []).map(norm);
  const heading = lines.findIndex(isHeading);
  if (heading < 0) return "";
  const prose = [];
  for (const line of lines.slice(heading + 1)) {
    if (/^(?:목록|이전으로|다음으로|첨부파일|COPYRIGHT)(?:\s|$)/iu.test(line) || logisticsHeading.test(line)) break;
    if (/[.!?。]$/u.test(line) && /[가-힣]/u.test(line)) prose.push(line);
  }
  return cleanExhibitionDescription(prose.join("\n"));
}

function extractFacts(text, f, page) {
  const facts = {};
  const period = extractPeriod(text);
  if (period && (!known(f, "start") || val(f, "start") === period.start) &&
      (!known(f, "end") || val(f, "end") === period.end)) {
    if (!known(f, "start")) facts.start = period.start;
    if (!known(f, "end")) facts.end = period.end;
  }
  // Only clearly labeled facts from the verified event page, never search snippets.
  const rules = {
    hours: /(?:관람\s*시간|운영\s*시간|개관\s*시간|공연\s*시간|시간)\s*[:：]\s*([^。\n]{5,90})/i,
    address:
      /(?:주소|소재지)\s*[:：]\s*((?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)[^。\n]{8,100})/i,
  };
  const blocks = (page.paragraphs || []).join("\n");
  const labeledValues = (labels) =>
    [...blocks.matchAll(new RegExp(String.raw`^[ \t]*(?:${labels})[ \t]*[:：]\s*(.+)$`, "gimu"))].map((match) => match[1]);
  const price = /^(?:무료(?=\s|$|[.,。]|관람|입장)|[\d,]+\s*원(?:\s*[~～–-]\s*[\d,]+\s*원)?)/u;
  const prices = [...new Set([page.exhibitionPrice, ...labeledValues(admissionLabels)]
    .filter(Boolean).map((value) => norm(value).match(price)?.[0]).filter(Boolean))];
  if (!known(f, "price") && prices.length === 1) facts.price = prices[0];
  const phones = labeledValues(contactLabels).map(extractExhibitionPhone);
  const contacts = [...new Set([page.exhibitionPhone && normalizeExhibitionPhone(page.exhibitionPhone), ...phones].filter(Boolean))];
  if (contacts.length === 1) facts.phone = contacts[0];
  for (const [key, re] of Object.entries(rules)) {
    if (known(f, key)) continue;
    const m = text.match(re);
    if (!m) continue;
    const v = norm(m[1])
      .split(/\s+(?:전화|문의|주최|주관|홈페이지|(?:전시\s*)?장소|(?:전시\s*)?기간|관람\s*시간|주소)\s*[:：]/)[0]
      .slice(0, 100);
    if (v.length < 2 || v.length > 95) continue;
    if (key === "price" && !/(무료|원|유료|₩)/.test(v)) continue;
    if (key === "hours" && !/(\d{1,2}\s*[:시]\s*\d{0,2}|휴관|매주)/.test(v)) continue;
    facts[key] = v;
  }
  return facts;
}
function saveFacts(db, id, f, facts) {
  let changed = false;
  for (const [k, { value: v, url }] of Object.entries(facts)) {
    if (!v) continue;
    if (known(f, k)) {
      const current = val(f, k);
      if (k !== "phone" || current === v || normalizeExhibitionPhone(current) !== v) continue;
      f[k] = { ...f[k], value: v };
      changed = true;
      continue;
    }
    f[k] = {
      value: v,
      actor: "naver-auto",
      source: { provider: "네이버 검색 후보 페이지", url },
      updated: new Date().toISOString(),
    };
    db.run(
      "INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,?,?,?,?) ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at",
      [id, k, v, url, new Date().toISOString()],
    );
    changed = true;
  }
  if (changed) db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(f), id]);
  return changed;
}
function venueSources(db, id, fields) {
  const row = db.get(`SELECT i.catalog_url,i.catalog_list_url,i.official_url
    FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=?`, [id]);
  return [...new Set([row?.catalog_list_url, row?.catalog_url, row?.official_url, ...museumWebsites(fields)].filter(Boolean))];
}

function collectionFingerprint(db, id, fields) {
  return JSON.stringify(["official-priority-v3", naver.fingerprint(fields), venueSources(db, id, fields),
    val(fields, "eventUrl") || val(fields, "url"),
    db.get("SELECT source_url FROM gw_source_facts WHERE event_id=? AND field='seoul_culture_portal'", [id])?.source_url || ""]);
}

async function enrich(db, id, f, candidates, {
  protectEdits = false, registeredOnly = false, admissionOnly = false, refresh = false, stage, seen = new Set(), documents = new Map(),
} = {}) {
  if (protectEdits && manuallyEdited(db, id)) return "manual_skip";
  const title = val(f, "title"),
    venue = val(f, "venue");
  if (title.length < 4 || !venue) return "needs_review";
  const unique = seen;
  const institution = db.get(
    "SELECT i.official_url FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=? AND i.status='approved'",
    [id],
  );
  const registry = new Set(venueSources(db, id, f));
  const source = approved(db, id);
  const approvedUrl = source?.verification !== "official_api" ? source?.source_url : "";
  const eventUrl = val(f, "eventUrl") || val(f, "url");
  const seoulDetail = db.get("SELECT source_url FROM gw_source_facts WHERE event_id=? AND field='seoul_culture_portal'", [id])?.source_url ||
    (eventUrl.startsWith("https://culture.seoul.go.kr/") ? eventUrl : "");
  const publicDetail = eventUrl === seoulDetail ? "" : publicExhibitionUrl(eventUrl) || eventUrl;
  const official = registeredOnly ? [...registry] : stage === "seoul_culture_portal" ? [seoulDetail].filter(Boolean) :
    stage === "public_api_detail" ? [publicDetail].filter(Boolean) :
    stage === "naver_search" ? [...registry, approvedUrl, publicDetail].filter(Boolean) : [
    approvedUrl, val(f, "eventUrl") || val(f, "url"), val(f, "placeUrl"), institution?.official_url,
  ].filter(Boolean);
  const approvedHosts = new Set(official.flatMap((url) => {
    try { return [new URL(network.urlcheck(url)).hostname.replace(/^www\./i, "")]; } catch { return []; }
  }));
  const name = title.replace(/^\[\s*전시\s*\]\s*/u, "").trim();
  const shortTitle = name.match(/(?:['‘“"]([^'’”"]+)['’”"]|[<〈《]([^>〉》]+)[>〉》]|\[([^\]]+)\])$/u)?.slice(1).find(Boolean);
  const names = [...new Set([title, name, shortTitle].map(compact).filter((value) => value.length >= 4))];
  const namesExhibition = (text) => names.some((candidate) => candidate && compact(text).includes(candidate));
  const isHeading = (text) => [text, ...String(text).split(/\s+[|｜–—-]\s+/u)].some((part) =>
    names.includes(compact(part.replace(/^(?:20\d{2}년?\s+)?(?:\[\s*)?(?:특별기획전|기획전시|특별전|전시)\s*(?:\]\s*)?/u, ""))) ||
    names.includes(compact(part)),
  );
  async function read(c) {
    try {
      const safe = network.urlcheck(exhibitionUrl(c.url));
      if (unique.has(safe)) return null;
      unique.add(safe);
      const host = new URL(safe).hostname;
      const bareHost = host.replace(/^www\./i, "");
      if (!documents.has(safe)) {
        if (documents.size >= 256) documents.delete(documents.keys().next().value);
        documents.set(safe, network.document(safe, [bareHost, "www." + bareHost], { includeDetails: true }));
      }
      const doc = await documents.get(safe);
      const government = /\.(?:go\.kr|or\.kr)$/iu.test(bareHost) && /(?:\.go\.kr$|^(?:museum|warmemo|sfac|dbfac|arko)\.or\.kr$)/iu.test(bareHost);
      return { ...doc, text: norm(doc.text), candidate: c, official: c.portalHomepage || approvedHosts.has(bareHost) || (stage === "naver_search" && government) };
    } catch {
      return null;
    }
  }
  const inputs = stage === "naver_search" ? candidates.slice(0, naver.candidateLimit) :
    [...official.map((url) => ({ url, registry: registeredOnly, listing: registeredOnly })), ...candidates.slice(0, naver.candidateLimit)];
  const pages = (await Promise.all(inputs.map(read))).filter(Boolean);
  const homepages = new Map();
  const linkedTitle = title.match(/[《〈]([^》〉]+)[》〉]/u)?.[1];
  if (stage === "seoul_culture_portal" || stage === "public_api_detail") {
    for (const page of pages) {
      if (stage === "public_api_detail") {
        if (!(page.headings || []).some(isHeading) || !linkedPeriodMatches(page, f)) continue;
        for (const url of page.relatedWebsiteLinks || [])
          if (publicExhibitionUrl(url) !== page.url) homepages.set(url, { url, portalHomepage: true });
        continue;
      }
      if (new URL(page.url).hostname !== "culture.seoul.go.kr" ||
          !(page.headings || []).some(isHeading)) continue;
      const period = extractPeriod(page.text);
      if (period?.start !== val(f, "start") || period?.end !== val(f, "end")) continue;
      for (const link of page.labeledLinks || []) {
        const label = norm(link.label).replace(/\s*\(?새\s*창\s*(?:열림|에서\s*열기)\)?$/u, "");
        if (/^(?:(?:공식\s*)?홈페이지\s*(?:바로\s*가기|이동)?\s*)+$/u.test(label) &&
            new URL(link.url).hostname !== "culture.seoul.go.kr") {
          homepages.set(link.url, { url: link.url, portalHomepage: true });
        }
      }
    }
    const external = await Promise.all([...homepages.values()].slice(0, 3).map(read));
    pages.unshift(...external.filter(Boolean));
    const publisherLinks = new Set();
    for (const page of external.filter(Boolean)) {
      const url = new URL(page.url);
      if (!/^(?:www\.)?sfac\.or\.kr$/u.test(url.hostname) || url.pathname !== "/participation/artsnet/qenre.do" ||
          url.searchParams.get("mode") !== "VIEW" || !(page.headings || []).some(isHeading) || !linkedPeriodMatches(page, f)) continue;
      for (const link of page.labeledLinks || [])
        if (/^홈페이지(?:\s*바로\s*가기)?$/u.test(norm(link.label)) && new URL(link.url).hostname !== url.hostname)
          publisherLinks.add(link.url);
    }
    const publisherPages = await Promise.all([...publisherLinks].slice(0, 3)
      .map(url => read({ url, portalHomepage:true, publisher:true })));
    pages.unshift(...publisherPages.filter(Boolean));
  }
  if (registeredOnly) {
    const listings = pages.flatMap((page) => (page.labeledLinks || []).filter((link) =>
      !unique.has(link.url) && new URL(link.url).hostname === new URL(page.url).hostname &&
      /^(?:(?:현재|예정|지난|과거|기획|특별)?\s*전시(?:\s*(?:안내|목록))?|전시\s*[·ㆍ/]?\s*프로그램|프로그램)$/u.test(link.label),
    ));
    const children = await Promise.all([...new Map(listings.map(({ url }) => [url, { url, registry: true, listing: true }])).values()].slice(0, 3).map(read));
    pages.push(...children.filter(Boolean));
  }
  const detailLinks = new Map();
  for (const page of pages) {
    const host = new URL(page.url).hostname.replace(/^www\./i, "");
    for (const link of page.labeledLinks || []) {
      const url = new URL(link.url);
      if (!namesExhibition(link.label) || unique.has(link.url) || url.hostname.replace(/^www\./i, "") !== host) continue;
      const museumId = host === "museum.go.kr" && url.searchParams.get("exhiSpThemId");
      const key = museumId ? `${host}/exhibition/${museumId}` : link.url;
      if (!detailLinks.has(key)) detailLinks.set(key, { url: link.url, title: link.label, registry: page.candidate.registry, portalHomepage: page.candidate.portalHomepage });
    }
  }
  const details = await Promise.all([...detailLinks.values()].slice(0, 3).map(read));
  const matched = [...pages, ...details.filter(Boolean)].filter((page) => {
    if (stage === "naver_search" && !page.official) return false;
    if (page.candidate.portalHomepage) {
      const exactTitle = [...(page.headings || []), ...(page.exhibitionNames || []), ...(page.paragraphs || [])]
        .some(text => isHeading(text) || (page.candidate.publisher && linkedTitle && compact(text) === compact(linkedTitle)));
      return (exactTitle || (page.socialCaption && namesExhibition(page.socialCaption))) && linkedPeriodMatches(page, f);
    }
    if (page.candidate.listing || ![...(page.headings || []), ...(page.exhibitionNames || [])].some(isHeading)) return false;
    if (stage) {
      const period = extractPeriod(page.text);
      return Boolean(period && period.start === val(f, "start") && period.end === val(f, "end") &&
        matching(f, page.text, page.candidate, names));
    }
    if (!page.candidate.registry) return matching(f, page.text, page.candidate, names);
    const period = extractPeriod(page.text);
    return period && period.start === val(f, "start") && period.end === val(f, "end");
  });
  const orderedPages = [...matched].sort((a, b) => Number(Boolean(b.candidate.portalHomepage)) - Number(Boolean(a.candidate.portalHomepage)) ||
    Number(b.official) - Number(a.official));
  let introduction = null;
  for (const page of orderedPages) {
    const original = pageIntroduction(page, title, isHeading) ||
      (page.candidate.portalHomepage ? linkedIntroduction(page, isHeading) : "");
    if (original.length >= 30) {
      introduction = { original, url: page.url, official: page.official };
      break;
    }
  }
  if (!matched.length && !introduction) return "needs_review";
  return db.tx(() => {
    if (protectEdits && manuallyEdited(db, id)) return "manual_skip";
    const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!row) return "needs_review";
    const latest = JSON.parse(row.fields);
    if (naver.fingerprint(latest) !== naver.fingerprint(f)) return "needs_review";
    if (homepages.size === 1) {
      const [homepage] = homepages.keys();
      db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'portal_homepage',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
      [id, homepage, stage === "public_api_detail" ? publicDetail : seoulDetail, new Date().toISOString()]);
    }
    const publisherMatches = matched.filter(page => page.candidate.publisher);
    const linkMatches = publisherMatches.length ? publisherMatches : matched.filter(page => page.candidate.portalHomepage);
    const linkedDetails = [...new Set(linkMatches
      .map(page => publicExhibitionDetailUrl(page.url)).filter(url => url && url !== publicDetail && url !== seoulDetail))];
    if (linkedDetails.length === 1) {
      const [url] = linkedDetails;
      db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'linked_exhibition_detail',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
      [id, url, url, new Date().toISOString()]);
    }
    const offered = matched.map((page) => ({
      facts: {
        ...extractFacts(page.text, latest, page),
        ...(registeredOnly && page.museumAddress ? { address: page.museumAddress } : {}),
      },
      url: page.url,
    }));
    const facts = {};
    for (const key of new Set(offered.flatMap((page) => Object.keys(page.facts)))) {
      const sources = offered.filter((page) => page.facts[key]);
      const value = sources[0].facts[key];
      if (sources.every((page) => compact(page.facts[key]) === compact(value)))
        facts[key] = { value, url: sources[0].url };
    }
    if (admissionOnly) {
      const missing = Object.fromEntries(["price", "phone"].filter((key) => facts[key] && !known(latest, key))
        .map((key) => [key, facts[key]]));
      saveFacts(db, id, latest, missing);
      Object.assign(f, latest);
      return Object.keys(missing).length ? "admission_contact_filled" : "needs_review";
    }
    if (!known(latest, "start") && !known(latest, "end") && (!facts.start || !facts.end)) {
      delete facts.start;
      delete facts.end;
    }
    const existing = approved(db, id);
    if (registeredOnly && existing?.verification !== "human_verified") {
      const uniqueDetails = [...new Set(matched.map((page) => page.url))];
      if (uniqueDetails.length !== 1) return "needs_review";
      db.run(
        "INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'official_detail',?,?,?) ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at",
        [id, uniqueDetails[0], uniqueDetails[0], new Date().toISOString()],
      );
    }
    const currentOriginal = stage && existing
      ? cleanExhibitionDescription(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?", [id])?.original)
      : "";
    const canStoreIntro = !existing || (existing.verification !== "human_verified" &&
      (stage ? !currentOriginal || refresh : protectEdits && existing.verification === "auto_matched_official_url"));
    if (canStoreIntro && introduction) {
      db.run(
        "INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'intro_draft',?,?,?) ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at",
        [id, introduction.original, introduction.url, new Date().toISOString()],
      );
      if (!introduction.fromImage) facts.description = { value: introduction.original, url: introduction.url };
    }
    const confirmedIntro = introduction && !introduction.fromImage && introduction.official;
    if (confirmedIntro && canStoreIntro) {
      storeSource(db, id, { original: introduction.original, url: introduction.url, verification: "auto_matched_official_url" });
    }
    saveFacts(db, id, latest, facts);
    db.run("UPDATE gw_naver_search SET fingerprint=? WHERE event_id=? AND fingerprint=?", [
      naver.fingerprint(latest), id, naver.fingerprint(f),
    ]);
    Object.assign(f, latest);
    if (stage) return confirmedIntro ? stage : "unavailable";
    return approved(db, id)?.verification || (registeredOnly ? "official_detail_matched" : "candidate_matched");
  });
}
async function collectDirect(db, id, fields, { seen = new Set(), documents = new Map(), protectEdits = false, refresh = false, admissionOnly = false } = {}) {
  const options = { protectEdits, refresh, seen, documents, admissionOnly };
  const filled = () => admissionOnly && known(fields, "price") && known(fields, "phone");
  const official = await enrich(db, id, fields, [], { ...options, registeredOnly: true, stage: "official_website" });
  if (official === "official_website" || official === "manual_skip" || filled()) return official;
  const detail = await enrich(db, id, fields, [], { ...options, stage: "public_api_detail" });
  if (detail === "public_api_detail" || detail === "manual_skip" || filled()) return detail;
  const trusted = trustedCulture(fields);
  const existing = db.get("SELECT original FROM gw_verified_sources WHERE event_id=?", [id]);
  if (!admissionOnly && trusted && !cleanExhibitionDescription(existing?.original) && storeSource(db, id, trusted)) return "public_api_detail";
  const portal = await enrich(db, id, fields, [], { ...options, stage: "seoul_culture_portal" });
  if (portal === "seoul_culture_portal" || filled()) return portal;
  if (!admissionOnly && fields.description?.actor === "seoul_culture_portal" &&
      cleanExhibitionDescription(fields.description.value)) return "seoul_culture_portal";
  return "unavailable";
}

function createRunner(db) {
  let running = false,
    stop = false;
  const state = { running: false, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  const recheck = { running: false, total: 0, skipped: 0, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  async function run(batch = false, { fillOnly = false } = {}) {
    if (running || stop) return;
    running = true;
    const progress = batch ? recheck : state;
    Object.assign(progress, { running: true, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: new Date().toISOString(), lastError: null });
    if (batch) Object.assign(progress, { total: 0, skipped: 0 });
    try {
      const rows = db.all("SELECT id,fields FROM events ORDER BY created DESC").filter(({ fields }) => {
        const f = JSON.parse(fields || "{}");
        return isSupportedExhibition(f.region?.value, f.genre?.value, f.title?.value);
      });
      if (batch) progress.total = rows.length;
      const documents = new Map();
      for (const row of rows) {
        if (stop) break;
        if (batch && !fillOnly && manuallyEdited(db, row.id)) {
          progress.skipped++;
          continue;
        }
        const f = JSON.parse(row.fields || "{}");
        const usableIntro = cleanExhibitionDescription(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?", [row.id])?.original) ||
          cleanExhibitionDescription(f.description?.value);
        if (fillOnly && usableIntro && known(f, "price") && known(f, "phone")) {
          progress.skipped++;
          continue;
        }
        const admissionOnly = fillOnly && Boolean(usableIntro);
        const fp = naver.fingerprint(f);
        const autoFingerprint = (fields) => collectionFingerprint(db, row.id, fields);
        const prior = db.get("SELECT fingerprint,checked_at,result FROM gw_naver_auto WHERE event_id=?", [row.id]);
        if (!batch && prior?.fingerprint === autoFingerprint(f)) {
          const failed = ["unavailable", "search_error", "error"].includes(prior.result);
          if (prior.result !== "deferred" && (!failed || Date.now() - Date.parse(prior.checked_at) < 7 * 86400000)) continue;
        }
        const refresh = !fillOnly && (batch || (prior?.fingerprint.startsWith('["official-priority-') && prior.fingerprint !== autoFingerprint(f)));
        if (!fillOnly && !refresh && cleanExhibitionDescription(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?", [row.id])?.original)) continue;
        const previousSearch = db.get("SELECT fingerprint,status,candidates FROM gw_naver_search WHERE event_id=?", [row.id]);
        let result = "needs_review",
          error = "";
        try {
          const seen = new Set();
          result = await collectDirect(db, row.id, f, { protectEdits: batch && !fillOnly, refresh, seen, documents, admissionOnly });
          if (result === "unavailable") {
            let candidates = [];
            if (previousSearch?.fingerprint === fp && ["ok", "empty"].includes(previousSearch.status)) {
              if (previousSearch.status === "ok") candidates = JSON.parse(previousSearch.candidates || "[]");
            } else if (config.naverId && config.naverSecret && naver.reserve(db, row.id)) {
              const title = val(f, "title");
              if (!title) {
                progress.review++;
                progress.processed++;
                continue;
              }
              progress.apiCalls++;
              try {
                candidates = await naver.lookup(title, val(f, "venue"), val(f, "start").slice(0, 4));
              } catch (e) {
                error = String(e.message || e).slice(0, 160);
              }
              db.run(
                "INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates,error) VALUES(?,?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,searched_at=excluded.searched_at,status=excluded.status,candidates=excluded.candidates,error=excluded.error",
                [
                  row.id,
                  fp,
                  new Date().toISOString(),
                  error ? "error" : candidates.length ? "ok" : "empty",
                  JSON.stringify(candidates),
                  error,
                ],
              );
            } else if (config.naverId && config.naverSecret) result = "deferred";
            if (candidates.length) result = await enrich(db, row.id, f, candidates, { protectEdits: batch && !fillOnly, refresh, stage: "naver_search", seen, documents, admissionOnly });
            if (!["naver_search", "manual_skip", "deferred", "admission_contact_filled"].includes(result)) result = error ? "search_error" : "unavailable";
          }
        } catch (e) {
          result = "error";
          error = String(e.message || e).slice(0, 160);
        }
        if (batch && !fillOnly && (result === "manual_skip" || manuallyEdited(db, row.id))) {
          progress.skipped++;
          continue;
        }
        db.run(
          "INSERT INTO gw_naver_auto(event_id,fingerprint,checked_at,result,error) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,checked_at=excluded.checked_at,result=excluded.result,error=excluded.error",
          [row.id, autoFingerprint(f), new Date().toISOString(), result, error],
        );
        progress.processed++;
        if (["official_website", "public_api_detail", "seoul_culture_portal", "naver_search", "admission_contact_filled"].includes(result)) progress.found++;
        else progress.review++;
      }
      if (progress.processed)
        console.log("[NAVER_AUTO]", progress.processed, "processed", progress.found, "sources", progress.apiCalls, "API calls");
    } catch (e) {
      progress.lastError = String(e.message || e).slice(0, 180);
      console.error("[NAVER_AUTO]", progress.lastError);
    } finally {
      running = false;
      progress.running = false;
    }
  }
  const timer = setInterval(run, 24 * 60 * 60 * 1000);
  timer.unref();
  const initial = setTimeout(run, 15000);
  initial.unref();
  return {
    state,
    run,
    recheck,
    startRecheck() {
      if (running || stop) return false;
      void run(true);
      return true;
    },
    stop() {
      stop = true;
      clearTimeout(initial);
      clearInterval(timer);
    },
  };
}
module.exports = { createRunner, enrich, collectDirect, collectionFingerprint, extractPeriod, pageIntroduction, extractFacts };
