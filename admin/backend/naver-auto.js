"use strict";
// Incremental source discovery with year/edition validation and conservative fact extraction.
const naver = require("./naver-search");
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const culture = require("../../server/backend/culture-api");
const { validDate } = require("../../server/backend/core");
const { isSupportedExhibition } = require("../../server/backend/regions");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  const text = norm(d.value);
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
  const title = val(f, "title"),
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
function extractFacts(text, f) {
  const facts = {};
  const period = extractPeriod(text);
  if (period && (!known(f, "start") || val(f, "start") === period.start) &&
      (!known(f, "end") || val(f, "end") === period.end)) {
    if (!known(f, "start")) facts.start = period.start;
    if (!known(f, "end")) facts.end = period.end;
  }
  const description = text.match(/(?:전시\s*(?:소개|설명|내용)|기획\s*의도)(?:\s*[:：]\s*|\s+)(.{40,1500}?)(?=\s+(?:전시\s*기간|관람료|입장료|주소|문의|전시\s*장소)\s*[:：]|$)/u)?.[1];
  if (description && !known(f, "description")) facts.description = description;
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
async function enrich(db, id, f, candidates) {
  const title = val(f, "title"),
    venue = val(f, "venue");
  if (title.length < 4 || !venue) return "needs_review";
  const unique = new Set();
  const pages = await Promise.all(candidates.slice(0, naver.candidateLimit).map(async (c) => {
    try {
      const safe = network.urlcheck(c.url);
      if (unique.has(safe)) return null;
      unique.add(safe);
      const host = new URL(safe).hostname;
      const doc = await network.document(safe, [host, "www." + host]);
      const text = norm(doc.text);
      return text.length >= 180 && matching(f, text, c) ? { url: doc.url, text } : null;
    } catch {
      return null;
    }
  }));
  const matched = pages.filter(Boolean);
  if (!matched.length) return "needs_review";
  return db.tx(() => {
    const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!row) return "needs_review";
    const latest = JSON.parse(row.fields);
    if (naver.fingerprint(latest) !== naver.fingerprint(f)) return "needs_review";
    const offered = matched.map(({ text, url }) => ({ facts: extractFacts(text, latest), url }));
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
    const officialUrl = val(latest, "eventUrl") || val(latest, "url");
    const main = matched.find((page) => page.url === officialUrl);
    if (!existing && main) {
      const idx = main.text.indexOf(title);
      const excerpt = main.text.slice(Math.max(0, idx - 80), Math.min(main.text.length, idx + 7000));
      storeSource(db, id, { original: excerpt, url: main.url, verification: "auto_matched_official_url" });
    }
    saveFacts(db, id, latest, facts);
    db.run("UPDATE gw_naver_search SET fingerprint=? WHERE event_id=? AND fingerprint=?", [
      naver.fingerprint(latest), id, naver.fingerprint(f),
    ]);
    Object.assign(f, latest);
    return existing?.verification || (main ? "auto_matched_official_url" : "candidate_matched");
  });
}
function createRunner(db) {
  // 테이블은 server/backend/schema.sql(관리자 구역)에서 만든다.
  // 매칭 방식을 바꾼 뒤 예전 후보를 한 번 다시 검사한다.
  if (!db.get("SELECT name FROM gw_auto_migrations WHERE name=?", ["edition_fact_matching_v2"])) {
    db.run("UPDATE gw_naver_auto SET checked_at='1970-01-01T00:00:00.000Z' WHERE result='needs_review'");
    db.run("INSERT INTO gw_auto_migrations(name) VALUES(?)", ["edition_fact_matching_v2"]);
  }

  let running = false,
    stop = false;
  const state = { running: false, processed: 0, found: 0, review: 0, lastRun: null, lastError: null };
  async function run() {
    if (running || stop || ((!config.naverId || !config.naverSecret) && !config.apiKey)) return;
    running = true;
    state.running = true;
    state.processed = 0;
    state.found = 0;
    state.review = 0;
    state.lastRun = new Date().toISOString();
    try {
      const today = new Date().toISOString().slice(0, 10);
      const used = db.get("SELECT COUNT(*) n FROM gw_naver_usage WHERE substr(called_at,1,10)=?", [today]).n;
      let remaining = Math.max(0, Math.min(100, config.naverDailyLimit) - used);
      const rows = db.all("SELECT id,fields FROM events ORDER BY created DESC LIMIT 15000");
      const cultureClient = culture.createCultureAPI({ usage: () => {} });
      let detailRemaining = config.apiKey ? Math.min(80, remaining) : 0;
      for (const row of rows) {
        if (stop) break;
        const f = JSON.parse(row.fields || "{}");
        if (!isSupportedExhibition(f.region?.value, f.genre?.value)) continue;
        if (
          detailRemaining > 0 &&
          /^culture:\d+$/.test(row.id) &&
          (!known(f, "description") || !known(f, "address") || !known(f, "price"))
        ) {
          const priorDetail = db.get("SELECT checked_at FROM gw_culture_detail_attempts WHERE event_id=?", [row.id]);
          if (!priorDetail || Date.now() - Date.parse(priorDetail.checked_at) > 30 * 86400000) {
            detailRemaining--;
            await cultureDetail(db, row.id, f, cultureClient);
          }
        }
        const fp = naver.fingerprint(f);
        const prior = db.get("SELECT fingerprint,checked_at,result FROM gw_naver_auto WHERE event_id=?", [row.id]);
        if (prior?.fingerprint === fp) {
          const elapsed = Date.now() - Date.parse(prior.checked_at);
          if (elapsed < 7 * 86400000 || prior.result === "official_api" || prior.result === "auto_matched_official_url")
            continue;
        }
        const trusted = trustedCulture(f);
        if (trusted && !approved(db, row.id)) storeSource(db, row.id, trusted);
        if (approved(db, row.id) && ["price", "start", "end", "description"].every((key) => known(f, key))) continue;
        if (!config.naverId || !config.naverSecret) continue;
        const previousSearch = db.get("SELECT fingerprint,status,candidates FROM gw_naver_search WHERE event_id=?", [
          row.id,
        ]);
        let result = "needs_review",
          error = "";
        try {
          {
            let candidates = [];
            if (previousSearch?.fingerprint === fp && previousSearch.status === "ok")
              candidates = JSON.parse(previousSearch.candidates || "[]");
            else {
              if (remaining <= 0) continue;
              const title = val(f, "title");
              if (!title) continue;
              db.run("INSERT INTO gw_naver_usage(event_id,called_at) VALUES(?,?)", [row.id, new Date().toISOString()]);
              remaining--;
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
              await sleep(450);
            }
            result = error ? "search_error" : await enrich(db, row.id, f, candidates);
          }
        } catch (e) {
          result = "error";
          error = String(e.message || e).slice(0, 160);
        }
        db.run(
          "INSERT INTO gw_naver_auto(event_id,fingerprint,checked_at,result,error) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,checked_at=excluded.checked_at,result=excluded.result,error=excluded.error",
          [row.id, naver.fingerprint(f), new Date().toISOString(), result, error],
        );
        state.processed++;
        if (["official_api", "auto_matched_official_url"].includes(result)) state.found++;
        else state.review++;
        if (state.processed % 25 === 0)
          console.log("[NAVER_AUTO]", state.processed, "processed", state.found, "sources");
      }
    } catch (e) {
      state.lastError = String(e.message || e).slice(0, 180);
      console.error("[NAVER_AUTO]", state.lastError);
    } finally {
      running = false;
      state.running = false;
    }
  }
  const timer = setInterval(run, 24 * 60 * 60 * 1000);
  timer.unref();
  const initial = setTimeout(run, 15000);
  initial.unref();
  return {
    state,
    run,
    stop() {
      stop = true;
      clearTimeout(initial);
      clearInterval(timer);
    },
  };
}
module.exports = { createRunner, enrich };
