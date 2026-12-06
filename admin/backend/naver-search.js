"use strict";
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const { apiError, trackedRequest, classify } = require("../../server/backend/api-policy");
const { todayKST } = require("../../server/backend/http");
const candidateLimit = 3;
const dailyLimit = 100;
const inflight = new WeakMap();
function nextReset(at = Date.now()) {
  const day = new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"}).format(at);
  return Date.parse(day+"T00:00:00+09:00")+86400000;
}
function usageToday(db, at = Date.now()) {
  const reset = nextReset(at);
  return db.get("SELECT count(*) AS n FROM gw_naver_usage WHERE called_at>=? AND called_at<?",
    [new Date(reset-86400000).toISOString(),new Date(reset).toISOString()]).n;
}
function reserve(db, id, at = Date.now()) {
  return db.tx(() => {
    if (usageToday(db,at) >= dailyLimit) return false;
    db.run("INSERT INTO gw_naver_usage(event_id,called_at) VALUES(?,?)", [id,new Date(at).toISOString()]);
    return true;
  });
}
function fingerprint(fields) {
  return JSON.stringify(["title", "venue", "start", "end"].map((k) => String(fields[k]?.value || "")));
}
function cacheIdentity(db,id,fields) {
  const official = db.get("SELECT source_url FROM gw_verified_sources WHERE event_id=?",[id]);
  const facts = db.all(`SELECT value,source_url FROM gw_source_facts WHERE event_id=? AND field IN
    ('official_detail','linked_exhibition_detail','browser_verified_detail','official_website','seoul_culture_portal','social_verified_detail','blog_verified_detail')`,[id]);
  const urls = [...new Set([fields.eventUrl?.value,fields.url?.value,official?.source_url,
    ...facts.flatMap(row=>[row.value,row.source_url])].filter(Boolean))].sort();
  return { key:JSON.stringify(["v2",fingerprint(fields),urls]), legacy:urls.length ? null : fingerprint(fields) };
}
function cacheState(db,id,fields,at = Date.now()) {
  const row = db.get("SELECT * FROM gw_naver_search WHERE event_id=?",[id]);
  const identity = cacheIdentity(db,id,fields);
  const matches = !!row && (row.fingerprint === identity.key || row.fingerprint === identity.legacy);
  const ttl = row?.status === "empty" ? config.naverEmptyCacheHours : config.naverResultCacheHours;
  const expiresAt = row && ["ok","empty"].includes(row.status) ? Date.parse(row.searched_at)+ttl*3600000 : null;
  return {row,identity,matches,expiresAt,valid:matches && Number.isFinite(expiresAt) && expiresAt>at};
}
function gate(db,provider,at = Date.now()) {
  const hold = db.get("SELECT reason,retry_at FROM gw_api_holds WHERE provider=?",[provider]);
  if (hold?.reason === "admin_review") throw apiError("API_AUTH_ERROR",provider);
  if (hold?.retry_at > at) throw apiError("API_RATE_LIMIT",provider,hold.retry_at);
}
function reserveAvailable(db,id,provider,client=module.exports) {
  return db.tx(() => {
    try { gate(db,provider); } catch { return false; }
    return client.reserve(db,id);
  });
}
async function searchEvent(db,id,fields,{ force=false,paced=false,client=module.exports }={}) {
  const cached = cacheState(db,id,fields);
  if (cached.valid && !force)
    return { cached:true,status:cached.row.status,candidates:JSON.parse(cached.row.candidates || "[]").slice(0,candidateLimit) };
  if (!inflight.has(db)) inflight.set(db,new Map());
  const pending = inflight.get(db);
  const key = JSON.stringify([id,cached.identity.key]);
  if (pending.has(key)) return pending.get(key);
  const task = (async () => {
    db.tx(() => {
      const at = Date.now();
      gate(db,"naver",at);
      if (!config.naverId || !config.naverSecret) throw apiError("NAVER_NOT_CONFIGURED","naver");
      if (usageToday(db,at)>=dailyLimit) throw apiError("NAVER_DAILY_LIMIT","naver",nextReset(at));
      if (paced) {
        const previous = Date.parse(db.get("SELECT MAX(called_at) AS at FROM gw_naver_usage")?.at);
        const next = previous + config.naverBackgroundSpacingSeconds*1000;
        if (next>at) throw apiError("NAVER_BACKGROUND_PACING","naver",next);
      }
      if (!client.reserve(db,id,at)) throw apiError("NAVER_DAILY_LIMIT","naver",nextReset(at));
    });
    let candidates,status,errorCode="";
    const trace=[];
    try {
      candidates = await client.lookup(fields.title?.value,fields.venue?.value,fields.start?.value?.slice(0,4),db,response => trace.push(response));
      status = candidates.length ? "ok" : "empty";
    } catch (error) {
      status = "error";
      errorCode = classify(error).code;
      save(status,[],errorCode);
      saveTrace(trace,errorCode);
      throw error;
    }
    saveTrace(trace);
    save(status,candidates,errorCode);
    return {cached:false,status,candidates};
  })().finally(() => pending.delete(key));
  pending.set(key,task);
  return task;

  function saveTrace(trace,error) {
    if (!trace.length) return;
    const last=trace.at(-1);
    const classification=error === "HTTP_401" ?
      (last.status !== 401 ? "unknown_401" : last.redirects.length ? "redirect_auth_error" : "naver_api_auth_error") : null;
    db.run(`INSERT INTO gw_source_facts VALUES(?,'naver_request_diagnostic',?,'',?)
      ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,checked_at=excluded.checked_at`,
    [id,JSON.stringify({stage:"naver_api",classification,trace}),new Date().toISOString()]);
  }

  function save(status,candidates,error) {
    db.run(`INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates,error) VALUES(?,?,?,?,?,?)
      ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,searched_at=excluded.searched_at,
      status=excluded.status,candidates=excluded.candidates,error=excluded.error`,
      [id,cached.identity.key,new Date().toISOString(),status,JSON.stringify(candidates),error]);
  }
}
function needsSearch(detail) {
  return !detail.officialEventUrl || !detail.verifiedSource?.original;
}
function dueSearches(db,events,at=Date.now(),today=todayKST()) {
  const { isActiveExhibition } = require("../../server/backend/events");
  return db.all("SELECT id,fields FROM events ORDER BY json_extract(fields,'$.start.value'),id").flatMap(row=>{
    const fields=JSON.parse(row.fields);
    if (!isActiveExhibition(fields,today)) return [];
    const detail=events.detail(row.id);
    if (!needsSearch(detail)) return [];
    const cache=cacheState(db,row.id,fields,at);
    return cache.valid ? [] : [{id:row.id,fields,cache}];
  });
}
function cacheOverview(db,events,at=Date.now()) {
  const entries=db.all(`SELECT s.event_id,e.fields FROM gw_naver_search s
    LEFT JOIN events e ON e.id=s.event_id`);
  const statusCounts={ok:0,empty:0,error:0};
  const errors={};
  let expired=0,invalidated=0,latest=null;
  for(const entry of entries) {
    const cache=cacheState(db,entry.event_id,JSON.parse(entry.fields||"{}"),at);
    statusCounts[cache.row.status]=(statusCounts[cache.row.status]||0)+1;
    if (["ok","empty"].includes(cache.row.status)) {
      if (!Number.isFinite(cache.expiresAt) || cache.expiresAt<=at) expired++;
      else if (!cache.matches) invalidated++;
    }
    if (!latest || cache.row.searched_at>latest) latest=cache.row.searched_at;
    if(cache.row.status==="error") {
      const code=classify(apiError(cache.row.error,"naver")).code;
      errors[code]=(errors[code] || 0)+1;
    }
  }
  const due=dueSearches(db,events,at);
  const pending = due.filter(({id})=>db.get(`SELECT 1 FROM jobs WHERE dedupe=? AND status IN
    ('queued','retry','running','config_wait','admin_review')`,["refresh-exhibition:"+id])).length;
  const hold=db.get("SELECT reason,retry_at FROM gw_api_holds WHERE provider='naver'");
  const accounted=usageToday(db,at);
  const lastCall = Date.parse(db.get("SELECT MAX(called_at) AS at FROM gw_naver_usage")?.at);
  const next = hold?.reason === "admin_review" || !config.naverId || !config.naverSecret ? null :
    Math.max(at,accounted>=dailyLimit?nextReset(at):0,hold?.retry_at||0,
      Number.isFinite(lastCall) ? lastCall+config.naverBackgroundSpacingSeconds*1000 : 0);
  return { success:statusCounts.ok,empty:statusCounts.empty,failed:statusCounts.error,expired,invalidated,
    due:due.length,pending,lastSearchAt:latest,nextSearchAt:next===null?null:new Date(next).toISOString(),failureReasons:errors,
    providerHold:hold?.reason || null };
}
async function lookup(title, venue, year, db, onResponse) {
  if (!config.naverId || !config.naverSecret) throw apiError("NAVER_NOT_CONFIGURED", "naver");
  const url = new URL("https://naverapihub.apigw.ntruss.com/search/v1/webkr");
  url.searchParams.set("query", [title, venue, year, "전시"].filter(Boolean).join(" "));
  url.searchParams.set("display", String(candidateLimit));
  url.searchParams.set("start", "1");
  const data = await trackedRequest(db, "naver", async () => JSON.parse((await network.request(url.href, {
    hosts: ["naverapihub.apigw.ntruss.com"],
    timeout: 12000,
    onResponse,
    limit: 300000,
    headers: { "X-NCP-APIGW-API-KEY-ID": config.naverId, "X-NCP-APIGW-API-KEY": config.naverSecret },
  })).raw.toString("utf8")));
  return (data.items || [])
    .slice(0, candidateLimit)
    .map((x) => ({
      title: String(x.title || "").replace(/<[^>]*>/g, ""),
      url: String(x.link || ""),
      snippet: String(x.description || "").replace(/<[^>]*>/g, ""),
    }))
    .filter((x) => {
      try {
        network.urlcheck(x.url);
        return true;
      } catch {
        return false;
      }
    });
}
async function lookupPlaces(query, db) {
  if (!config.naverId || !config.naverSecret) throw apiError("NAVER_NOT_CONFIGURED", "naver_local");
  const host = "naverapihub.apigw.ntruss.com";
  const url = new URL(`https://${host}/search/v1/local`);
  url.search = new URLSearchParams({query, display:"5"});
  return trackedRequest(db, "naver_local", async () => {
    const response = await network.request(url.href, {hosts:[host], timeout:7000, limit:100000,
      headers:{"X-NCP-APIGW-API-KEY-ID":config.naverId, "X-NCP-APIGW-API-KEY":config.naverSecret}});
    return JSON.parse(response.raw.toString("utf8")).items || [];
  });
}
module.exports = { candidateLimit,dailyLimit,usageToday,reserve,fingerprint,lookup,lookupPlaces,
  nextReset,reserveAvailable,cacheState,searchEvent,needsSearch,dueSearches,cacheOverview };
