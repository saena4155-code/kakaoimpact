"use strict";
// Incremental source discovery with year/edition validation and conservative fact extraction.
const naver = require("./naver-search");
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const culture = require("../../server/backend/culture-api");
const { createCore, validDate } = require("../../server/backend/core");
const { createAI } = require("../../server/backend/ai");
const { cleanExhibitionDescription } = require("../../server/backend/exhibition-description");
const { exhibitionUrl } = require("../../server/backend/exhibition-url");
const { museumWebsites } = require("./museum-websites");
const { isSupportedExhibition } = require("../../server/backend/regions");
const norm = (s) =>
  String(s || "")
    .replace(/<[^>]*>/g, " ")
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
  if (text.length < 100) return null;
  return {
    original: text.slice(0, 10000),
    url: val(f, "eventUrl") || val(f, "url") || "https://www.culture.go.kr/",
    verification: "official_api",
  };
}
function putCultureFields(db, id, f, row) {
  const incoming = culture.fields(row),
    now = new Date().toISOString();
  let changed = false;
  for (const key of ["description", "address", "price", "phone", "eventUrl", "placeUrl"]) {
    const value = incoming[key];
    if (!value || String(value).length < 3 || known(f, key)) continue;
    f[key] = {
      value,
      actor: "api",
      source: { provider: culture.SOURCE.provider, url: culture.SOURCE.catalog },
      updated: now,
    };
    changed = true;
  }
  if (changed) db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(f), id]);
  return changed;
}
async function cultureDetail(db, id, f, client) {
  if (!config.apiKey || !/^culture:\d+$/.test(id)) return false;
  const prior = db.get("SELECT checked_at,status FROM gw_culture_detail_attempts WHERE event_id=?", [id]);
  if (prior && Date.now() - Date.parse(prior.checked_at) < 30 * 86400000) return false;
  let status = "empty",
    error = "";
  try {
    const row = await client.detail(id.split(":")[1]);
    const data = culture.fields(row);
    if (compact(data.title) !== compact(val(f, "title"))) throw Error("TITLE_MISMATCH");
    if (data.start && val(f, "start") && data.start !== val(f, "start")) throw Error("START_MISMATCH");
    if (data.end && val(f, "end") && data.end !== val(f, "end")) throw Error("END_MISMATCH");
    putCultureFields(db, id, f, row);
    const trusted = trustedCulture(f);
    if (trusted) {
      storeSource(db, id, trusted);
      status = "source";
    } else status = "details";
  } catch (e) {
    status = "error";
    error = String(e.message || e).slice(0, 160);
  }
  db.run(
    "INSERT INTO gw_culture_detail_attempts(event_id,checked_at,status,error) VALUES(?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET checked_at=excluded.checked_at,status=excluded.status,error=excluded.error",
    [id, new Date().toISOString(), status, error],
  );
  return status === "source";
}
function approved(db, id) {
  return db.get("SELECT verification FROM gw_verified_sources WHERE event_id=?", [id]);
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
  const normalized = norm(text),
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
function matching(f, text, candidate) {
  const title = val(f, "title").replace(/^\[\s*전시\s*\]\s*/u, ""),
    venue = val(f, "venue");
  if (title.length < 4 || !venue || !compact(text).includes(compact(title)) || !compact(text).includes(compact(venue)))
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
  const date = String.raw`((?:19|20)\d{2})\s*(?:[./-]|년)\s*(\d{1,2})\s*(?:[./-]|월)\s*(\d{1,2})\s*[.일]?`;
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

async function extractImageIntroduction(db, pages, title) {
  if (!config.aiKey) return null;
  const ai = createAI(createCore(db));
  const seen = new Set();
  for (const page of pages) {
    for (const url of page.images || []) {
      if (seen.has(url)) continue;
      if (seen.size >= 3) return null;
      seen.add(url);
      try {
        const image = await network.request(url, { hosts: [new URL(url).hostname], timeout: 12000, limit: 4000000 });
        const mimeType = image.type.split(";")[0].toLowerCase().trim();
        if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) continue;
        const original = extractIntroduction(await ai.transcribeExhibitionImage(image.raw, mimeType), title);
        if (original) return { original, url: page.url, fromImage: true };
      } catch {
        // Unreadable images are skipped so the next candidate can still be checked.
      }
    }
  }
  return null;
}
function extractFacts(text, f) {
  const facts = {};
  const period = extractPeriod(text);
  if (period && (!known(f, "start") || val(f, "start") === period.start) &&
      (!known(f, "end") || val(f, "end") === period.end)) {
    if (!known(f, "start")) facts.start = period.start;
    if (!known(f, "end")) facts.end = period.end;
  }
  // Only clearly labeled facts from the verified event page, never search snippets.
  const rules = {
    price: /(?:관람료|입장료|티켓\s*가격|이용\s*요금|요금|가격)\s*[:：]?\s*(무료(?=\s|$|[.,。]|관람|입장)|(?:[\d,]+\s*원)(?:\s*[~～–-]\s*[\d,]+\s*원)?)/i,
    hours: /(?:관람\s*시간|운영\s*시간|개관\s*시간|공연\s*시간|시간)\s*[:：]\s*([^。\n]{5,90})/i,
    address:
      /(?:주소|소재지)\s*[:：]\s*((?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)[^。\n]{8,100})/i,
  };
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
    if (known(f, k) || !v) continue;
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
async function enrich(db, id, f, candidates, { protectEdits = false, registeredOnly = false } = {}) {
  if (protectEdits && manuallyEdited(db, id)) return "manual_skip";
  const title = val(f, "title"),
    venue = val(f, "venue");
  if (title.length < 4 || !venue) return "needs_review";
  const unique = new Set();
  const institution = db.get(
    "SELECT i.official_url FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=? AND i.status='approved'",
    [id],
  );
  const registry = new Set(museumWebsites(f));
  const official = registeredOnly ? [...registry] : [val(f, "eventUrl") || val(f, "url"), val(f, "placeUrl"), institution?.official_url].filter(Boolean);
  const approvedHosts = new Set(official.flatMap((url) => {
    try { return [new URL(network.urlcheck(url)).hostname.replace(/^www\./i, "")]; } catch { return []; }
  }));
  const name = title.replace(/^\[\s*전시\s*\]\s*/u, "").trim();
  const names = [...new Set([compact(title), compact(name)])];
  const namesExhibition = (text) => names.some((candidate) => candidate && compact(text).includes(candidate));
  const isHeading = (text) => [text, ...String(text).split(/\s+[|｜–—-]\s+/u)].some((part) => names.includes(compact(part)));
  async function read(c) {
    try {
      const safe = network.urlcheck(exhibitionUrl(c.url));
      if (unique.has(safe)) return null;
      unique.add(safe);
      const host = new URL(safe).hostname;
      const bareHost = host.replace(/^www\./i, "");
      const doc = await network.document(safe, [bareHost, "www." + bareHost], { includeImages: true });
      return { ...doc, text: norm(doc.text), candidate: c, official: approvedHosts.has(bareHost) };
    } catch {
      return null;
    }
  }
  const pages = (await Promise.all([...official.map((url) => ({ url, registry: registeredOnly, listing: registeredOnly })), ...candidates.slice(0, naver.candidateLimit)].map(read))).filter(Boolean);
  if (registeredOnly) {
    const listings = pages.flatMap((page) => (page.labeledLinks || []).filter((link) =>
      !unique.has(link.url) && new URL(link.url).hostname === new URL(page.url).hostname &&
      /^(?:현재|예정|지난|과거|기획|특별)?\s*전시(?:\s*(?:안내|목록))?$/u.test(link.label),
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
      if (!detailLinks.has(key)) detailLinks.set(key, { url: link.url, title: link.label, registry: page.candidate.registry });
    }
  }
  const details = await Promise.all([...detailLinks.values()].slice(0, 3).map(read));
  const matched = [...pages, ...details.filter(Boolean)].filter((page) => {
    if (page.candidate.listing || ![...(page.headings || []), ...(page.exhibitionNames || [])].some(isHeading)) return false;
    if (!page.candidate.registry) return matching(f, page.text, page.candidate);
    const period = extractPeriod(page.text);
    return period && period.start === val(f, "start") && period.end === val(f, "end");
  });
  const orderedPages = [...matched].sort((a, b) => Number(b.official) - Number(a.official));
  let introduction = null;
  for (const page of orderedPages) {
    const blocks = (page.paragraphs || []).join("\n");
    const original = cleanExhibitionDescription(page.exhibitionBody) || cleanExhibitionDescription(page.exhibitionSummary) ||
      labeledIntroduction(blocks) || extractIntroduction(blocks, title);
    if (original.length >= 30) {
      introduction = { original, url: page.url, official: page.official };
      break;
    }
  }
  if (!registeredOnly && !introduction && !approved(db, id) && !known(f, "description") &&
      !db.get("SELECT 1 FROM gw_source_facts WHERE event_id=? AND field='intro_draft'", [id])) {
    const poster = val(f, "image") || val(f, "poster") || val(f, "thumbnail");
    const imagePages = poster ? [...orderedPages, { url: poster, images: [poster] }] : orderedPages;
    introduction = await extractImageIntroduction(db, imagePages, title);
  }
  if (!matched.length && !introduction) return "needs_review";
  return db.tx(() => {
    if (protectEdits && manuallyEdited(db, id)) return "manual_skip";
    const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!row) return "needs_review";
    const latest = JSON.parse(row.fields);
    if (naver.fingerprint(latest) !== naver.fingerprint(f)) return "needs_review";
    const offered = matched.map(({ text, url, exhibitionPhone, museumAddress }) => ({
      facts: {
        ...extractFacts(text, latest),
        ...(registeredOnly && exhibitionPhone ? { phone: exhibitionPhone } : {}),
        ...(registeredOnly && museumAddress ? { address: museumAddress } : {}),
      },
      url,
    }));
    const facts = {};
    for (const key of new Set(offered.flatMap((page) => Object.keys(page.facts)))) {
      const sources = offered.filter((page) => page.facts[key]);
      const value = sources[0].facts[key];
      if (sources.every((page) => compact(page.facts[key]) === compact(value)))
        facts[key] = { value, url: sources[0].url };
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
    if (!existing && introduction) {
      db.run(
        "INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'intro_draft',?,?,?) ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at",
        [id, introduction.original, introduction.url, new Date().toISOString()],
      );
      if (!introduction.fromImage) facts.description = { value: introduction.original, url: introduction.url };
    }
    const confirmedIntro = introduction && !introduction.fromImage && introduction.official;
    if (confirmedIntro && (!existing || (protectEdits && existing.verification === "auto_matched_official_url"))) {
      storeSource(db, id, { original: introduction.original, url: introduction.url, verification: "auto_matched_official_url" });
    }
    saveFacts(db, id, latest, facts);
    db.run("UPDATE gw_naver_search SET fingerprint=? WHERE event_id=? AND fingerprint=?", [
      naver.fingerprint(latest), id, naver.fingerprint(f),
    ]);
    Object.assign(f, latest);
    return approved(db, id)?.verification || (registeredOnly ? "official_detail_matched" : "candidate_matched");
  });
}
function createRunner(db) {
  let running = false,
    stop = false;
  const state = { running: false, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  const recheck = { running: false, total: 0, skipped: 0, processed: 0, found: 0, review: 0, apiCalls: 0, lastRun: null, lastError: null };
  async function run(batch = false) {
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
      const cultureClient = culture.createCultureAPI({ usage: () => {} });
      for (const row of rows) {
        if (stop) break;
        if (batch && manuallyEdited(db, row.id)) {
          progress.skipped++;
          continue;
        }
        const f = JSON.parse(row.fields || "{}");
        const registered = museumWebsites(f).length > 0;
        if (
          !batch && config.apiKey &&
          /^culture:\d+$/.test(row.id) &&
          (!known(f, "description") || !known(f, "address") || !known(f, "price"))
        ) {
          const priorDetail = db.get("SELECT checked_at FROM gw_culture_detail_attempts WHERE event_id=?", [row.id]);
          if (!priorDetail || Date.now() - Date.parse(priorDetail.checked_at) > 30 * 86400000) {
            await cultureDetail(db, row.id, f, cultureClient);
          }
        }
        const fp = naver.fingerprint(f);
        // Recheck older institution matches once when the official-list lookup is introduced.
        const autoFingerprint = (fields) => naver.fingerprint(fields) + (registered ? ":museum-detail-v1" : "");
        const prior = db.get("SELECT fingerprint,checked_at,result FROM gw_naver_auto WHERE event_id=?", [row.id]);
        if (!batch && prior?.fingerprint === autoFingerprint(f)) {
          const failed = prior.result === "search_error" || prior.result === "error";
          if (!failed || Date.now() - Date.parse(prior.checked_at) < 7 * 86400000) continue;
        }
        const trusted = trustedCulture(f);
        if (!batch && trusted && !approved(db, row.id)) storeSource(db, row.id, trusted);
        if (!batch && !registered && approved(db, row.id) && ["price", "start", "end", "description"].every((key) => known(f, key))) continue;
        if (!batch && !registered && (!config.naverId || !config.naverSecret)) continue;
        const previousSearch = db.get("SELECT fingerprint,status,candidates FROM gw_naver_search WHERE event_id=?", [
          row.id,
        ]);
        let result = "needs_review",
          error = "";
        try {
          if (registered) {
            const direct = await enrich(db, row.id, f, [], { protectEdits: true, registeredOnly: true });
            if (["official_api", "auto_matched_official_url", "official_detail_matched"].includes(direct)) {
              progress.processed++;
              progress.found++;
              db.run("INSERT OR REPLACE INTO gw_naver_auto(event_id,fingerprint,checked_at,result,error) VALUES(?,?,?,?,'')",
                [row.id, autoFingerprint(f), new Date().toISOString(), direct]);
              continue;
            }
            if (direct === "manual_skip" && batch) {
              progress.skipped++;
              continue;
            }
          }
          let candidates = [];
          if (previousSearch?.fingerprint === fp && ["ok", "empty"].includes(previousSearch.status)) {
            if (previousSearch.status === "ok") candidates = JSON.parse(previousSearch.candidates || "[]");
          } else if (config.naverId && config.naverSecret) {
            const title = val(f, "title");
            if (!title) {
              progress.review++;
              progress.processed++;
              continue;
            }
            db.run("INSERT INTO gw_naver_usage(event_id,called_at) VALUES(?,?)", [row.id, new Date().toISOString()]);
            progress.apiCalls++;
            try {
              candidates = await naver.lookup(title, val(f, "venue"));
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
          }
          if (!error || batch) result = await enrich(db, row.id, f, candidates, { protectEdits: batch });
          if (error && result === "needs_review") result = "search_error";
        } catch (e) {
          result = "error";
          error = String(e.message || e).slice(0, 160);
        }
        if (batch && (result === "manual_skip" || manuallyEdited(db, row.id))) {
          progress.skipped++;
          continue;
        }
        db.run(
          "INSERT INTO gw_naver_auto(event_id,fingerprint,checked_at,result,error) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,checked_at=excluded.checked_at,result=excluded.result,error=excluded.error",
          [row.id, autoFingerprint(f), new Date().toISOString(), result, error],
        );
        progress.processed++;
        if (["official_api", "auto_matched_official_url", "human_verified"].includes(result)) progress.found++;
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
module.exports = { createRunner, enrich };
