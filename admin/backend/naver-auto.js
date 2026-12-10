"use strict";
// Incremental source discovery with year/edition validation and conservative fact extraction.
const naver = require("./naver-search");
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const { classify } = require("../../server/backend/api-policy");
const culture = require("../../server/backend/culture-api");
const { createCore, validDate } = require("../../server/backend/core");
const { cleanExhibitionDescription, logisticsHeading, admissionLabels, contactLabels } = require("../../server/backend/exhibition-description");
const { normalizeExhibitionPhone, extractExhibitionPhone } = require("../../server/backend/exhibition-phone");
const { exhibitionUrl, publicExhibitionUrl, publicExhibitionDetailUrl, isPublicExhibitionPortal } = require("../../server/backend/exhibition-url");
const { museumWebsites } = require("./museum-websites");
const { isSupportedExhibition } = require("../../server/backend/regions");
const { isActiveExhibition } = require("../../server/backend/events");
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
  return x && !/^(?:정보\s*미확인|미확인|없음|미정|[-–—]|null)$/iu.test(x);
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
  const verified = approved(db,id);
  if (verified?.verification === "human_verified") return false;
  if (verified && db.get(`SELECT 1 FROM events WHERE id=? AND json_extract(fields,'$.description.source.officialListing')=1`,[id]))
    return false;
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
  const name = title.normalize("NFKC").replace(/^\[\s*전시\s*\]\s*/u, "").trim();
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
  const period = extractPeriod("전시기간 " + (page.exhibitionPeriod || "")) ||
    extractPeriod(page.text) || extractPeriod(page.socialCaption || "");
  if (period) return period.start === start && period.end === end;
  if (!validDate(start) || !validDate(end)) return false;
  const date = (value, short = false) => {
    const [year, month, day] = value.split("-");
    const prefix = short ? "" : year + String.raw`\s*[./년-]\s*`;
    return prefix + Number(month).toString().padStart(2, "0").replace(/^0/, "0?") +
      String.raw`\s*[./월-]\s*` + Number(day).toString().padStart(2, "0").replace(/^0/, "0?");
  };
  const endDate = start.slice(0, 4) === end.slice(0, 4) ? `(?:${date(end)}|${date(end, true)})` : date(end);
  return new RegExp(String.raw`${date(start)}\s*[.일]?(?:\s*\([월화수목금토일](?:요일)?\))?\s*[~～–—-]\s*${endDate}(?!\d)`, "u")
    .test(page.exhibitionPeriod || page.text);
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
  const labeledHours = norm(page.exhibitionHours);
  if (!known(f,"hours") && labeledHours.length <= 95 && /\d{1,2}\s*[:시]/u.test(labeledHours)) facts.hours = labeledHours;
  const labeledAddress = norm(page.exhibitionAddress);
  if (!known(f,"address") && /^(?:서울|경기).+(?:대로|로|길)\s*\d/u.test(labeledAddress)) facts.address = labeledAddress;
  for (const [key, re] of Object.entries(rules)) {
    if (known(f, key) || facts[key]) continue;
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
function saveFacts(db, id, f, facts, refresh = false, fallbackPriority = 0) {
  let changed = false;
  for (const [k, { value: v, url, priority = fallbackPriority }] of Object.entries(facts)) {
    if (!v) continue;
    if (["administrator","super-admin","poster-ocr"].includes(f[k]?.actor) || db.get(
      "SELECT 1 FROM changes WHERE event_id=? AND field=? AND actor IN ('administrator','super-admin') LIMIT 1", [id,k])) continue;
    if (known(f, k)) {
      const current = val(f, k);
      if (current === v && (!refresh || (f[k]?.source?.priority || 0) >= priority)) continue;
      if (refresh && (f[k]?.source?.priority || 0) > priority) continue;
      if (!refresh || !["price","phone","hours","description"].includes(k)) {
        if (k !== "phone" || normalizeExhibitionPhone(current) !== v) continue;
        f[k] = { ...f[k], value: v };
        changed = true;
        continue;
      }
    }
    f[k] = {
      value: v,
      actor: "naver-auto",
      source: { provider: "전시 상세 페이지", url, priority },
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
  const row = db.get(`SELECT i.id,i.catalog_url,i.catalog_list_url,i.official_url
    FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=?`, [id]);
  const pages = require("../../server/backend/facility-pages");
  const saved = row ? pages.read(db,row.id) : {};
  const urls = [...pages.listUrls(saved),row?.catalog_list_url, row?.catalog_url, row?.official_url, saved.social?.url, ...museumWebsites(fields)].filter(Boolean);
  const year = val(fields,"start").slice(0,4);
  if (urls.some(value => /^https?:\/\/sema\.seoul\.go\.kr\//iu.test(value)))
    urls.push("https://sema.seoul.go.kr/kr/whatson/landing?whatsonMenuDivList=EX");
  if (/^\d{4}$/u.test(year) && urls.some(value => /^(?:https?:\/\/)(?:www\.)?(?:ucf-uac|uac)\.or\.kr(?:\/|$)/iu.test(value)))
    urls.push("https://uac.or.kr/newuac/performance/performance_06.php?toYear=" + year);
  return [...new Set(urls)];
}

function collectionFingerprint(db, id, fields) {
  return JSON.stringify(["official-priority-v4", naver.fingerprint(fields), venueSources(db, id, fields),
    val(fields, "eventUrl") || val(fields, "url"),
    db.get("SELECT source_url FROM gw_source_facts WHERE event_id=? AND field='seoul_culture_portal'", [id])?.source_url || ""]);
}
function titleMatchers(title) {
  const name = title.replace(/^\[\s*전시\s*\]\s*/u, "").trim();
  // 따옴표·괄호 안 이름은 제목 끝에 있거나, 뒤에 '그룹전'처럼 전시 종류만 붙어 있을 때 따로 비교한다.
  // 예: "와이아트갤러리 기획전 <Latent> 그룹전" → "Latent"
  const shortTitle = name.match(/(?:['‘“"]([^'’”"]+)['’”"]|[<〈《]([^>〉》]+)[>〉》]|\[([^\]]+)\])(?:\s*(?:그룹전|단체전|개인전|기획전|초대전|특별전|사진전|전시회?|展))?$/u)?.slice(1).find(Boolean);
  const names = [...new Set([title, name, shortTitle].map(compact).filter((value) => value.length >= 4))];
  if (compact(name).length === 3) names.push(compact(name));
  const namesExhibition = (text) => names.some((candidate) => compact(text).includes(candidate));
  const isHeading = text => [text, ...String(text).split(/\s+[|｜–—-]\s+/u)].some(part => {
    const heading = part.normalize("NFKC").trim().replace(/^[“"‘']\s*|\s*[”"’']$/gu,"");
    const cleaned = heading.replace(/^(?:20\d{2}년?\s+)?(?:\[\s*)?(?:특별기획전|기획전시|특별전|전시)\s*(?:\]\s*)?/u, "");
    const quoted = heading.match(/[《〈「<«]([^》〉」>»]+)[》〉」>»]\s*(?:개막\s*안내|전시\s*안내|전시|\d{8}\s*-\s*\d{8})?\s*$/u)?.[1];
    const simple = heading.replace(/^(?:예정|현재|지난)\s*전시\s*/u,"").split(/\s*[:：]\s*/u)[0];
    return names.includes(compact(part)) || names.includes(compact(cleaned)) || Boolean(quoted && names.includes(compact(quoted))) ||
      Boolean(shortTitle && compact(shortTitle).length >= 2 && compact(simple) === compact(shortTitle));
  });
  return { names, namesExhibition, isHeading };
}
function browserInput(db, id, fields, searchUrls = [], externalPortalHome = "") {
  const title = val(fields, "title"), venue = val(fields, "venue");
  const namesWithoutPark = venue.replace(/^\S+공원\s+(?=.{4,}(?:박물관|미술관|갤러리|창작공간))/u,"");
  const venueNames = [...new Set([venue,namesWithoutPark])].flatMap(name=>name.replace(/\([^()]*\)/gu, "").split(/,\s*/u)).map(part => part
    .split(/\s+(?=\d+층(?:\s|$))/u).map(compact).filter(Boolean)).filter(parts => parts.length);
  const catalog = db.get(`SELECT i.id,i.catalog_url,i.catalog_list_url FROM institutions i JOIN links l ON l.institution_id=i.id
    WHERE l.event_id=?`, [id]);
  const registered = venueSources(db, id, fields);
  const pages = require("../../server/backend/facility-pages");
  const savedLists = pages.listUrls(catalog ? pages.read(db,catalog.id) : {});
  const portal = externalPortalHome || db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='portal_homepage'", [id])?.value;
  const roots = [...new Set([catalog?.catalog_url, ...registered, portal].filter(url => {
    try { return url !== catalog?.catalog_list_url && !require("../../server/backend/facility-social").instagram(url) && Boolean(network.urlcheck(url)); } catch { return false; }
  }))];
  const hostOf = (url) => { try { return new URL(network.urlcheck(url)).hostname.replace(/^www\./i, ""); } catch { return ""; } };
  const trusted = new Set([...roots, catalog?.catalog_list_url].map(hostOf).filter(Boolean));
  const { names, isHeading, namesExhibition } = titleMatchers(title);
  const compare = (page) => {
    const headings = [...(page.exhibitionNames || []), ...(page.headings || []), ...(page.paragraphs || []).slice(0, 25)];
    const personal = title.match(/^(.{2,30}?)\s+개인전\s*[《〈<]([^》〉>]+)[》〉>]/u);
    const leadingTitle = compact(personal?.[2].replace(/\s+[A-Za-z][A-Za-z\s]+$/u,""));
    const artistCorroborates = personal && page.text.includes(personal[1] + " 개인전");
    const equivalent = heading => leadingTitle.length >= 2 && artistCorroborates &&
      [...heading.matchAll(/[《〈<]([^》〉>]+)[》〉>]/gu)].some(match=>compact(match[1])===leadingTitle);
    // 한글 제목 뒤에 영어 부제가 붙은 전시("사실의 말투 According to")는 페이지에서 두 줄로 나뉘어 있기도 하다.
    // 한글 부분과 똑같은 제목줄이 있고, 영어 부제도 페이지 글에 있을 때만 같은 제목으로 본다.
    // 제목 앞에 작가 이름이 붙은 "김주원, 심다은, 이연미 <사실의 말투 According to>"는 괄호 안 이름으로 비교한다.
    const plainTitle = title.replace(/^\[\s*전시\s*\]\s*/u,"").trim();
    // "조촐한 지문 - 남겨둠과 비워둠 사이"처럼 한글 부제가 '-'·':' 뒤에 붙은 제목도 같은 방식으로 본다.
    // 페이지 제목줄은 "조촐한 지문 | Modest Fingerprints"처럼 영어 이름이 '|' 뒤에 붙어 있어도 된다.
    const sameLine = (heading, main) => [heading, ...String(heading).split(/\s+[|｜–—-]\s+/u)].some(part => compact(part) === compact(main));
    const splitTitle = [plainTitle.replace(/^[《〈<「]\s*|\s*[》〉>」]$/gu,""), plainTitle.match(/[《〈<「]([^》〉>」]+)[》〉>」]\s*$/u)?.[1]]
      .flatMap(name => {
        const value = String(name || "").trim();
        return [value.match(/^(.*[가-힣].*?)\s*[:：–—-]?\s+([A-Za-z][A-Za-z0-9'’&,.:\s-]*[A-Za-z0-9])$/u),
          value.match(/^(.*?[가-힣].*?)(?:\s+[-–—:：]\s+|\s*[:：]\s*)(.*[가-힣A-Za-z].*)$/u)];
      })
      .filter(parts => parts && compact(parts[1]).length >= 3 && compact(parts[2]).length >= 4 && compact(page.text).includes(compact(parts[2])))
      .map(parts => headings.find(heading => sameLine(heading, parts[1]))).find(Boolean);
    const foundTitle = headings.find(isHeading) || headings.find(equivalent) || splitTitle ||
      (namesExhibition(page.socialCaption || "") ? title : "");
    const matchesVenue = value => venueNames.some(parts => parts.every(part => part.length >= 2 && compact(value).includes(part)));
    const pageText = page.text + " " + (page.socialCaption || "");
    // 시설 이름 없이 도로명 주소만 적은 안내 페이지도 있다(예: KF 전시 안내 "장소 서울 중구 을지로5길 26").
    // 이름이 안 보일 때만, '장소'·'전시장'·'위치' 글자 바로 뒤(20자 안)에 적힌 주소로 장소를 확인한다.
    // 페이지 맨 아래 기관 주소처럼 '장소' 글자와 떨어진 주소는 인정하지 않는다.
    const road = val(fields,"address").match(/([가-힣A-Za-z0-9]+(?:로|길))\s*(\d+(?:-\d+)?)(?![\d-])/u);
    const addressMatches = !!road && !page.exhibitionVenue && !matchesVenue(pageText) &&
      new RegExp("(?:장\\s*소|전시장|위\\s*치)[^가-힣A-Za-z0-9]{0,3}[^\\n]{0,20}?" + road[1] + "\\s*" + road[2] + "(?![\\d-])","u").test(pageText);
    const foundVenue = page.exhibitionVenue || (matchesVenue(pageText) || addressMatches ? venue : "");
    const roomMatches = page.exhibitionVenue && venueNames.some(([facility, room]) =>
      room && compact(page.exhibitionVenue) === room && compact(pageText).includes(facility));
    const labeledPeriod = page.exhibitionPeriod ? extractPeriod("전시기간 " + page.exhibitionPeriod) : null;
    const foundPeriod = labeledPeriod || extractPeriod(page.text) || extractPeriod(page.socialCaption || "");
    const shortPeriod = String(page.text).match(/(?<!\d)(\d{2})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*[-–~～]\s*(\d{2})\.\s*(\d{1,2})\.\s*(\d{1,2})(?!\d)/u);
    const asDate = (year,month,day) => "20" + year + "-" + month.padStart(2,"0") + "-" + day.padStart(2,"0");
    const shortMatch = shortPeriod && asDate(...shortPeriod.slice(1,4))===val(fields,"start") &&
      asDate(...shortPeriod.slice(4,7))===val(fields,"end");
    const samePeriod = labeledPeriod ? labeledPeriod.start === val(fields,"start") && labeledPeriod.end === val(fields,"end") :
      linkedPeriodMatches(page, fields) || shortMatch;
    const artist = val(fields,"artist"), foundArtist = page.exhibitionArtist || "";
    const evidence = {
      title: { value:foundTitle || headings[0] || "", match:foundTitle ? "match" : page.exhibitionNames?.length ? "mismatch" : "unknown" },
      venue: { value:foundVenue, match:matchesVenue(foundVenue) || roomMatches || addressMatches ? "match" :
        /(?:박물관|미술관|갤러리|도서관|문화회관)/u.test(page.exhibitionVenue || "") ? "mismatch" : "unknown" },
      period: { value:samePeriod ? { start:val(fields,"start"), end:val(fields,"end") } : foundPeriod,
        match:samePeriod ? "match" : labeledPeriod ? "mismatch" : "unknown" },
      artist: { value:foundArtist, match:artist && foundArtist && compact(foundArtist).includes(compact(artist)) ? "match" : "unknown" },
    };
    const score = Object.entries({title:40,venue:25,period:25,artist:10})
      .reduce((sum,[key,weight]) => sum + (evidence[key].match === "match" ? weight : 0), 0);
    const exact = ["title","venue","period"].every(key => evidence[key].match === "match");
    return { score, state:exact && score >= 85 ? "approval_candidate" : score >= 65 ? "review_candidate" : "insufficient_evidence", evidence };
  };
  return {
    roots,
    listUrls: [...new Set([...savedLists,catalog?.catalog_list_url, ...require("./exhibition-site-profiles").siteLists(roots),
      ...searchUrls.filter((url) => trusted.has(hostOf(url)) && /(?:boardList|\/list\.do)/i.test(url))].filter(Boolean))],
    candidateUrls: [portal, ...searchUrls.filter((url) => trusted.has(hostOf(url)))].filter(Boolean),
    titleMatches: isHeading,
    titleLabelMatches: (label) => label.length <= 170 && (isHeading(label) ||
      (namesExhibition(label) && /기간|장소|상세|첨부파일/u.test(label))),
    compare,
    searchTerm: title.match(/[《〈\[]([^》〉\]]+)[》〉\]]\s*$/u)?.[1] || title,
    year: val(fields,"start").slice(0,4),
    matches: page => compare(page).state === "approval_candidate",
    introduction: (page) => pageIntroduction(page, title, isHeading) || linkedIntroduction(page, isHeading),
  };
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
  const cultureId = /^culture:(\d+)$/u.exec(id)?.[1];
  const cultureDetail = cultureId ? "https://culture.go.kr/portal/cltInfo/oneCltInfo/oneCltInfoView.do?menuNo=200010&pblprfrSn=" + cultureId : "";
  const portalHomepage = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='portal_homepage'", [id])?.value;
  const official = registeredOnly ? [...registry] : stage === "seoul_culture_portal" ? [seoulDetail].filter(Boolean) :
    stage === "public_api_detail" ? [publicDetail, cultureDetail].filter(Boolean) :
    stage === "naver_search" ? [...registry, approvedUrl, publicDetail, portalHomepage].filter(Boolean) : [
    approvedUrl, val(f, "eventUrl") || val(f, "url"), val(f, "placeUrl"), institution?.official_url,
  ].filter(Boolean);
  const approvedHosts = new Set(official.flatMap((url) => {
    try { return [new URL(network.urlcheck(url)).hostname.replace(/^www\./i, "")]; } catch { return []; }
  }));
  const { names, namesExhibition, isHeading } = titleMatchers(title);
  async function read(c) {
    try {
      const source = exhibitionUrl(c.url);
      if (require("../../server/backend/facility-social").instagram(source)) return null;
      const safe = network.urlcheck(/^(?:www\.)?uac\.or\.kr$/iu.test(new URL(source).hostname)
        ? publicExhibitionDetailUrl(source) || source : source);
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
      return { ...doc, text: norm(doc.text), candidate: c, official: c.portalHomepage || c.confirmedDetail || approvedHosts.has(bareHost) || (stage === "naver_search" && government) };
    } catch {
      return null;
    }
  }
  const inputs = stage === "naver_search" ? candidates.slice(0, naver.candidateLimit) :
    [...official.map((url) => ({ url, registry: registeredOnly, listing: registeredOnly })), ...candidates.slice(0, naver.candidateLimit)];
  const pages = (await Promise.all(inputs.map(read))).filter(Boolean);
  const homepages = new Map();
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
      const exactTitle = [...(page.headings || []), ...(page.exhibitionNames || []), ...(page.paragraphs || [])].some(isHeading);
      return (exactTitle || (page.socialCaption && namesExhibition(page.socialCaption))) && linkedPeriodMatches(page, f);
    }
    const titles = [...(page.headings || []), ...(page.exhibitionNames || [])];
    if (page.official) titles.push(...(page.paragraphs || []).slice(0,25));
    if (page.candidate.listing || !titles.some(isHeading)) return false;
    if (stage) {
      const period = extractPeriod(page.text);
      return Boolean((period ? period.start === val(f, "start") && period.end === val(f, "end") :
        page.official && linkedPeriodMatches(page, f)) && matching(f, page.text, page.candidate, names));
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
    const directLinks = matched.filter(page => homepages.has(page.candidate.url));
    const linkMatches = directLinks.length ? directLinks : matched.filter(page => page.candidate.portalHomepage);
    const linkedDetails = [...new Set(linkMatches
      .map(page => publicExhibitionDetailUrl(page.url) &&
        publicExhibitionDetailUrl(homepages.has(page.candidate.url) ? page.candidate.url : page.url))
      .filter(url => url && url !== publicDetail && url !== seoulDetail))];
    if (linkedDetails.length === 1) {
      const [url] = linkedDetails;
      db.run(`INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'linked_exhibition_detail',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
      [id, url, url, new Date().toISOString()]);
    }
    const offered = matched.map((page) => ({
      facts: {
        ...extractFacts(page.text, refresh ? { ...latest, hours:undefined, phone:undefined, price:undefined } : latest, page),
        ...(registeredOnly && page.museumAddress ? { address: page.museumAddress } : {}),
      },
      url: page.url,
      priority: page.official && !isPublicExhibitionPortal(page.url) ? 2 : 1,
    }));
    const facts = {};
    for (const key of new Set(offered.flatMap((page) => Object.keys(page.facts)))) {
      const candidates = offered.filter((page) => page.facts[key]);
      const priority = Math.max(...candidates.map(page=>page.priority));
      const sources = candidates.filter(page=>page.priority === priority);
      const value = sources[0].facts[key];
      if (sources.every((page) => compact(page.facts[key]) === compact(value)))
        facts[key] = { value, url: sources[0].url, priority };
    }
    if (registeredOnly && matched.length) {
      const matchedOrigins=new Set(matched.map(page=>new URL(page.url).origin));
      for (const page of pages) {
        if (!page.candidate.registry || !page.venueGuide || !matchedOrigins.has(new URL(page.url).origin)) continue;
        for (const key of ["hours","phone"]) if (!facts[key] && !known(latest,key) && page.venueGuide[key])
          facts[key]={value:page.venueGuide[key],url:page.url,priority:0};
      }
    }
    if (admissionOnly) {
      const missing = Object.fromEntries(["price", "phone", "hours", "address", "start", "end"].filter((key) => facts[key] && !known(latest, key))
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
    const replacesPortalIntro = stage === "seoul_culture_portal" && existing?.source_url === seoulDetail &&
      introduction?.official && introduction.url !== seoulDetail;
    const canStoreIntro = !existing || (existing.verification !== "human_verified" &&
      (stage ? !currentOriginal || refresh || replacesPortalIntro : protectEdits && existing.verification === "auto_matched_official_url"));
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
    saveFacts(db, id, latest, facts, refresh);
    Object.assign(f, latest);
    if (stage) return confirmedIntro ? stage : "unavailable";
    return approved(db, id)?.verification || (registeredOnly ? "official_detail_matched" : "candidate_matched");
  });
}
async function collectDirect(db, id, fields, { seen = new Set(), documents = new Map(), protectEdits = false, refresh = false, admissionOnly = false } = {}) {
  const options = { protectEdits, refresh, seen, documents, admissionOnly };
  const filled = () => admissionOnly && ["price","phone","hours","address"].every(key=>known(fields,key));
  const confirmed = db.get(`SELECT source_url FROM gw_source_facts WHERE event_id=?
    AND field IN ('administrator_detail','official_detail','linked_exhibition_detail')
    ORDER BY field='administrator_detail' DESC,checked_at DESC LIMIT 1`, [id])?.source_url;
  const official = await enrich(db, id, fields, confirmed ? [{ url:confirmed, confirmedDetail:true }] : [],
    { ...options, registeredOnly: true, stage: "official_website" });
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

function createRunner(db, { queue } = {}) {
  let running = false,
    stop = false;
  const state = { running: false, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  const recheck = { running: false, total: 0, skipped: 0, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  let requested = [];
  async function run(batch = false, { fillOnly = false } = {}) {
    if (running || stop) return;
    running = true;
    const progress = batch ? recheck : state;
    Object.assign(progress, { running: true, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: new Date().toISOString(), lastError: null });
    if (batch) Object.assign(progress, { total: 0, skipped: 0 });
    try {
      const rows = db.all("SELECT id,fields FROM events ORDER BY created DESC").filter(({ fields }) => {
        const f = JSON.parse(fields || "{}");
        return batch ? f.exhibitionStatus?.value !== "cancelled" &&
          isSupportedExhibition(f.region?.value,f.genre?.value,f.title?.value) : isActiveExhibition(f);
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
        if (fillOnly && usableIntro && ["price","phone","hours","address"].every(key=>known(f,key))) {
          progress.skipped++;
          continue;
        }
        const admissionOnly = fillOnly && Boolean(usableIntro);
        const autoFingerprint = (fields) => collectionFingerprint(db, row.id, fields);
        const prior = db.get("SELECT fingerprint,checked_at,result FROM gw_naver_auto WHERE event_id=?", [row.id]);
        if (!batch && prior?.fingerprint === autoFingerprint(f)) {
          const failed = ["unavailable", "search_error", "error"].includes(prior.result);
          if (prior.result !== "deferred" && (!failed || Date.now() - Date.parse(prior.checked_at) < 7 * 86400000)) continue;
        }
        const refresh = !fillOnly && (batch || (prior?.fingerprint.startsWith('["official-priority-') && prior.fingerprint !== autoFingerprint(f)));
        const needsPortalPublisher = () => db.get(`
          SELECT 1 FROM gw_source_facts p LEFT JOIN gw_verified_sources s ON s.event_id=p.event_id
          WHERE p.event_id=? AND p.field='portal_homepage' AND (s.source_url IS NULL OR s.source_url=p.source_url)
        `, [row.id]);
        if (!fillOnly && !refresh && !needsPortalPublisher() &&
            cleanExhibitionDescription(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?", [row.id])?.original)) continue;
        let result = "needs_review",
          error = "";
        try {
          const seen = new Set();
          result = await collectDirect(db, row.id, f, { protectEdits: batch && !fillOnly, refresh, seen, documents, admissionOnly });
          const portalFallback = !admissionOnly && result === "seoul_culture_portal" && needsPortalPublisher();
          if (result === "unavailable" || portalFallback) {
            let candidates = [];
            try {
              const search = await naver.searchEvent(db,row.id,f,{ paced:true });
              candidates = search.candidates;
              if (!search.cached) progress.apiCalls++;
            } catch (e) {
              const failed = classify(e);
              if (failed.type !== "config_wait") error = failed.code;
              if (failed.type === "rate_limit") result = "deferred";
            }
            if (candidates.length) result = await enrich(db, row.id, f, candidates, {
              protectEdits: batch && !fillOnly, refresh: refresh || Boolean(portalFallback), stage: "naver_search", seen, documents, admissionOnly,
            });
            if (!["naver_search", "manual_skip", "deferred", "admission_contact_filled"].includes(result))
              result = portalFallback ? "seoul_culture_portal" : error ? "search_error" : "unavailable";
          }
        } catch (e) {
          result = "error";
          error = classify(e).code;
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
      progress.lastError = classify(e).code;
      console.error("[NAVER_AUTO]", progress.lastError);
    } finally {
      running = false;
      progress.running = false;
    }
  }
  return {
    state,
    run,
    get recheck() {
      if (!queue || !requested.length) return recheck;
      let processed=0,found=0,review=0,apiCalls=0;
      for (const id of requested) {
        const job=db.get("SELECT status FROM jobs WHERE dedupe=?",["refresh-exhibition:"+id]);
        if (job && ["done","failed","config_wait","admin_review"].includes(job.status)) {
          processed++;
          if (job.status!=="done") review++;
          else if (cleanExhibitionDescription(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?",[id])?.original)) found++;
          else review++;
        }
        if (db.get("SELECT 1 FROM gw_naver_search WHERE event_id=? AND searched_at>=?",[id,recheck.lastRun])) apiCalls++;
      }
      return { ...recheck,running:processed<requested.length,processed,found,review,apiCalls };
    },
    startRecheck() {
      if (running || stop) return false;
      if (queue) {
        if (this.recheck.running) return false;
        requested = queue();
        Object.assign(recheck,{ lastRun:new Date().toISOString(),total:requested.length,processed:0 });
        return true;
      }
      void run(true);
      return true;
    },
    stop() {
      stop = true;
    },
  };
}
module.exports = { createRunner, enrich, collectDirect, collectionFingerprint, extractPeriod, pageIntroduction, extractFacts, browserInput, saveFacts, storeSource };
