"use strict";

const cheerio = require("cheerio");
const network = require("./network");
const { publicExhibitionDetailUrl, publicExhibitionUrl } = require("./exhibition-url");
const { isActiveExhibition } = require("./events");
const { classifyPage, reportUrl } = require("../../admin/backend/browser-collection");
const sources = require("../../admin/backend/naver-auto");
const search = require("../../admin/backend/naver-search");
const { config } = require("./config");
const hour = 3600000;
const day = 24 * hour;
const recoverableLink = new Set(["not_found","redirect_mismatch","content_mismatch","empty_page","manual_review"]);
const finalUrl = value => {
  const url = publicExhibitionUrl(value);
  if (!url) return reportUrl(value);
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href;
};

function transportFailure(error, initial) {
  const code = String(error.message || "");
  const http = Number(/^HTTP_(\d{3})$/.exec(code)?.[1]) || null;
  const redirected = ["HOST_NOT_APPROVED","REDIRECT_LIMIT","NO_REDIRECT_LOCATION","BAD_REDIRECT"].includes(code) ||
    error.code === "ERR_INVALID_URL";
  const timeout = error.name === "TimeoutError" || [code,error.code].some(value => /^(?:NETWORK_TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT)$/u.test(value));
  const state = [404,410].includes(http) ? "not_found" : [403,429].includes(http) ? "access_blocked" :
    http === 401 ? "authentication_required" : http ? "http_error" : timeout ? "timeout" :
    redirected ? "redirect_mismatch" : "http_error";
  return { state, http, final:finalUrl(error.responseUrl || initial), retryAt:error.retryAt,
    code:http ? code : timeout ? "TIMEOUT" : redirected ? "REDIRECT_REJECTED" : "NETWORK_ERROR" };
}

// The desktop Naver blog address is only a frameset: the post body loads in a
// browser iframe, so the server sees no title, venue or dates. The mobile page
// carries the same post as plain HTML.
function naverBlogMobile(value) {
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (!/^(?:www\.|m\.)?blog\.naver\.com$/iu.test(url.hostname)) return "";
  const parts = url.pathname.split("/").filter(Boolean);
  let blog = "", post = "";
  if (parts.length === 2 && /^\d+$/u.test(parts[1])) [blog, post] = parts;
  else if (/^\/PostView\.(?:naver|nhn)$/iu.test(url.pathname)) {
    blog = url.searchParams.get("blogId") || "";
    post = url.searchParams.get("logNo") || "";
  }
  if (!/^[\w-]+$/u.test(blog) || !/^\d+$/u.test(post)) return "";
  return "https://m.blog.naver.com/" + blog + "/" + post;
}

function hostsFor(url) {
  const host = new URL(url).hostname.replace(/^www\./iu,"");
  return [host,"www."+host];
}

async function inspectDetail(url, compare, image, request = network.request) {
  let response;
  const diagnostics=[];
  const capture=stage=>response=>diagnostics.push({stage,...response});
  const mobile = naverBlogMobile(url);
  const fetchUrl = mobile || url;
  try {
    response = await request(fetchUrl,{hosts:hostsFor(fetchUrl),timeout:7500,limit:3000000,onResponse:capture("institution_detail")});
  } catch (error) {
    const last=diagnostics.at(-1);
    const classification=last?.status===401 ? (last.redirects.length ? "redirect_auth_error" :
      last.wwwAuthenticate ? "target_site_auth_required" : "unknown_401") : null;
    return {...transportFailure(error,url),diagnostics,classification};
  }
  // Keep the desktop post address the admin entered as the saved source.
  const final = mobile && naverBlogMobile(response.url) === mobile ?
    mobile.replace("//m.blog.","//blog.") : finalUrl(response.url);
  const outcome = {final,http:200,diagnostics};
  if (!/text\/html|application\/xhtml/iu.test(response.type))
    return {...outcome,state:"empty_page",code:"NOT_HTML"};
  const charset = response.type.match(/charset=["']?([^;\s"']+)/iu)?.[1] || "utf-8";
  let html;
  try { html = new TextDecoder(charset).decode(response.raw); }
  catch { return {...outcome,state:"empty_page",code:"UNSUPPORTED_CHARSET"}; }
  const $ = cheerio.load(html);
  $("script,style,template").remove();
  const text = $("body").text().trim();
  // 게시판 글의 '삭제·댓글 비밀번호' 팝업처럼 처음엔 숨겨진 창 안의 비밀번호 칸은 로그인 요구로 보지 않는다.
  const password = $("input[type=password]").filter((_,el) => !$(el).closest(
    '.modal,[hidden],[aria-hidden="true"],dialog:not([open]),[style*="display:none"],[style*="display: none"]').length).length > 0;
  const reason = classifyPage(response.url,200,$("title").text(),text,password);
  if (reason) return {...outcome,state:reason,code:reason.toUpperCase()};
  if (!text || /^(?:(?:서비스|시스템)\s*오류|잘못된\s*요청|오류가 발생했습니다|Service unavailable|Internal server error)[.!\s]*$/iu.test(text))
    return {...outcome,state:"empty_page",code:"EMPTY_OR_ERROR_PAGE"};
  if (!publicExhibitionDetailUrl(final))
    return {...outcome,state:"redirect_mismatch",code:"NOT_A_DETAIL_URL"};
  let doc;
  try { doc = network.parseDocument(html,response.url,{includeDetails:true}); }
  catch { return {...outcome,state:"access_blocked",code:"BLOCKED_CONTENT"}; }
  const match = compare(doc);
  const evidence = match.evidence;
  if (match.state !== "approval_candidate" ||
      !["title","venue","period"].every(key => evidence?.[key]?.match === "match")) {
    const conflict = ["title","venue","period"].some(key=>evidence?.[key]?.match === "mismatch");
    return {...outcome,state:conflict ? "content_mismatch" : "manual_review",
      code:conflict ? "EXHIBITION_NOT_CONFIRMED" : "EXHIBITION_EVIDENCE_INSUFFICIENT",evidence};
  }
  let imageState = "not_present";
  const images = [...new Set([doc.poster,image].filter(Boolean).flatMap(value => {
    try { return [network.urlcheck(new URL(value,response.url).href)]; } catch { return []; }
  }))];
  for (const target of images) {
    try {
      const result = await request(target,{hosts:hostsFor(target),timeout:5000,limit:5000000,onResponse:capture("poster_image")});
      const ok = /^image\/(?:png|jpeg|webp|gif|avif)(?:;|$)/iu.test(result.type) && result.raw.length > 0;
      if (!ok) imageState = "failed";
      else if (imageState !== "failed") imageState = "available";
    } catch {
      const last=diagnostics.at(-1);
      if (last?.stage==="poster_image" && last.status===401) last.classification="image_auth_error";
      imageState = "failed";
    }
  }
  return {...outcome,state:"verified",code:imageState === "failed" ? "IMAGE_LOAD_FAILED" : null,evidence,imageState};
}

function nextCheck(result, failures, at) {
  if (result.state === "verified") return at + (result.imageState === "failed" ? day : 7*day);
  if (result.http === 429) return Math.max(at + 60000,result.retryAt || at + hour);
  if (result.state === "timeout" || result.code === "NETWORK_ERROR" || result.http >= 500)
    return Math.max(at + Math.min(3600,30*2**Math.min(failures,7))*1000,result.retryAt || 0,
      failures >= config.attempts ? day + at : 0);
  return at + (failures >= config.attempts ? 7*day : day);
}

function createDetailVerification(core, events, {
  inspect = inspectDetail, collect, searchEvent = search.searchEvent, clock = Date.now,
} = {}) {
  const {db} = core;
  const check = id => db.get("SELECT * FROM gw_detail_checks WHERE event_id=?",[id]);
  const dedupe = id => "verify-detail:" + id;
  const detail = id => events.detail(id);
  function schedule() {
    return db.tx(() => {
      let queued = 0;
      const candidates = db.all(`SELECT e.id,e.fields,c.next_at FROM events e
        LEFT JOIN gw_detail_checks c ON c.event_id=e.id
        LEFT JOIN jobs j ON j.dedupe='verify-detail:'||e.id
        WHERE (c.next_at IS NULL OR c.next_at<=?) AND (j.id IS NULL OR j.status IN ('done','failed'))
        ORDER BY c.next_at,e.id`,[clock()]);
      for (const row of candidates) {
        if (!isActiveExhibition(JSON.parse(row.fields)) || !detail(row.id).officialEventUrl) continue;
        core.enqueue("verify_detail",{event:row.id},dedupe(row.id),true,(clock()+queued*30000)/1000);
        if (++queued >= 20) break;
      }
      return queued;
    });
  }

  async function findReplacement(id, fields, url, input) {
    if (!collect) return "";
    const discover = async candidates => {
      const discovery = candidates.length ? sources.browserInput(db,id,fields,candidates) : input;
      const found = await collect({...discovery,rejectedUrls:[url]});
      const target = publicExhibitionDetailUrl(found.detailUrl);
      return found.direct === "verified" && target !== url ? target : "";
    };
    const fromOfficial = await discover([]);
    if (fromOfficial) return fromOfficial;
    try {
      const found = await searchEvent(db,id,fields,{paced:true});
      return found.candidates?.length ? await discover(found.candidates.map(row=>row.url)) : "";
    } catch (error) {
      if (error.code === "JOB_LEASE_LOST" || error.message === "JOB_LEASE_LOST") throw error;
      return "";
    }
  }

  async function run(id) {
    if (!events.exists(id)) return "event_missing";
    const event = detail(id), fields = event.fields;
    const url = event.officialEventUrl;
    if (!url || !isActiveExhibition(fields)) return "outside_catalog";
    const previous = check(id);
    const sameUrl = previous && [previous.source_url,previous.verified_replacement].includes(url);
    if (sameUrl && previous.next_at > clock()) return "check_not_due";
    const input = sources.browserInput(db,id,fields);
    const image = fields.poster?.value || fields.image?.value || fields.thumbnail?.value;
    const result = await inspect(url,input.compare,image);
    let replacement = "";
    if (result.state === "verified" && result.final && result.final !== url) replacement = result.final;
    if (recoverableLink.has(result.state)) replacement = await findReplacement(id,fields,url,input);
    if (replacement) {
      // Check the candidate from its own public URL without relying on the old redirect or browser session.
      const verified = await inspect(replacement,input.compare,image);
      replacement = verified.state === "verified" && verified.final === replacement ? replacement : "";
    }
    const at = clock();
    const failures = result.state === "verified" || replacement ? 0 : (sameUrl ? previous.failures : 0) + 1;
    const state = failures >= config.attempts && result.http !== 429 ? "manual_review" : result.state;
    return db.tx(() => {
      if (!events.exists(id)) return "event_missing";
      const current = detail(id);
      if (current.officialEventUrl !== url || search.fingerprint(current.fields) !== search.fingerprint(fields))
        return "source_changed";
      db.run(`INSERT INTO gw_detail_checks(event_id,source_url,final_url,http_status,state,error_code,title_match,venue_match,
        period_match,image_state,checked_at,next_at,checks,failures,verified_replacement) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(event_id) DO UPDATE SET source_url=excluded.source_url,final_url=excluded.final_url,
        http_status=excluded.http_status,state=excluded.state,error_code=excluded.error_code,title_match=excluded.title_match,
        venue_match=excluded.venue_match,period_match=excluded.period_match,image_state=excluded.image_state,
        checked_at=excluded.checked_at,next_at=excluded.next_at,checks=excluded.checks,failures=excluded.failures,
        verified_replacement=excluded.verified_replacement`,
      [id,url,result.final || null,result.http || null,state,result.code || null,
        ...["title","venue","period"].map(key=>result.evidence?.[key]?.match || "unknown"),
        result.imageState || "not_checked",new Date(at).toISOString(),
        replacement ? at + 7*day : nextCheck(result,failures,at),(previous?.checks || 0)+1,failures,replacement || null]);
      if (result.diagnostics?.length) db.run(`INSERT INTO gw_source_facts VALUES(?,'detail_request_diagnostic',?,'',?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,checked_at=excluded.checked_at`,
      [id,JSON.stringify({classification:result.classification || null,trace:result.diagnostics}),new Date(at).toISOString()]);
      if (replacement) {
        const link = db.get("SELECT value,source_url FROM gw_source_facts WHERE event_id=? AND field='revalidated_detail'",[id]);
        db.run(`INSERT INTO gw_source_facts VALUES(?,'revalidated_detail',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
        [id,replacement,link?.value === url ? link.source_url : url,new Date(at).toISOString()]);
      }
      return replacement ? "detail_replaced" : state;
    });
  }
  return { schedule, run };
}

module.exports = { createDetailVerification, inspectDetail, nextCheck };
