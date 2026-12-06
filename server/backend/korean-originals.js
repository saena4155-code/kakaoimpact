"use strict";

const { createHash } = require("node:crypto");
const { isActiveExhibition } = require("./events");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { publicExhibitionUrl } = require("./exhibition-url");
const { config } = require("./config");
const network = require("./network");
const social = require("./facility-social");
const { createBlogDiscovery } = require("./official-blog");
const sources = require("../../admin/backend/naver-auto");
const naver = require("../../admin/backend/naver-search");
const { classifyPage } = require("../../admin/backend/browser-collection");
const { loads } = require("./core");
const hour = 3600000;
const attemptField = "korean_original_search";
// Public references located during the six-event recovery. Each page still has to match the current record.
const recoverySources = {
  "culture:409783":["https://www.uac.or.kr/mobile/performance_2_D.php?MAINCODE=202611260939599"],
  "culture:409438":["https://www.kf.or.kr/kf/sv/schdulView/schdulCalendarView.do?mi=1133&schdulId=1041",
    "https://www.kf.or.kr/archives/event/event_view.do?p_cidx=4401"],
  "culture:410181":["https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pSeq=79186"],
  "culture:410353":["https://www.mfac.or.kr/performance/whole_view.jsp?page=1&pk_seq=2740&sc_b_category=17&sc_b_code=BOARD_1207683401&sc_month=2026-12-11"],
  "culture:410424":["https://galleryjiha.com/exhibitions/"],
  "culture:410422":["https://www.galleryjone.com/213"],
};

function languageOf(body) {
  if (!body?.trim()) return "missing";
  const hangul = (body.match(/[가-힣]/gu) || []).length;
  const latin = (body.match(/[A-Za-z]/gu) || []).length;
  if (hangul >= 20 && latin <= hangul*2) return "ko";
  if (hangul && latin >= 20 && latin > hangul*2) return "mixed";
  if (!hangul && latin >= 20) return "en";
  return "unknown";
}

function channelOf(url, hint = "") {
  if (!url) return "other";
  const {hostname,pathname} = new URL(url);
  if (social.instagram(url)) return "sns";
  if (/(?:^|\.)(?:blog\.naver\.com|tistory\.com|blogspot\.com|blog\.daum\.net)$/iu.test(hostname)) return "blog";
  if (/(?:^|\.)(?:mcst\.go\.kr|news\.seoul\.go\.kr)$/iu.test(hostname) ||
      /보도\s*자료|홍보\s*자료|press|release/iu.test(hint + " " + pathname)) return "press";
  return "website";
}

function originalsFor(db,id) {
  return db.all(`SELECT o.source_url,o.body_hash,o.channel,o.language,o.body,o.status,o.evidence,o.checked_at,a.approved_at
    FROM gw_exhibition_originals o LEFT JOIN gw_exhibition_original_approvals a USING(event_id,source_url,body_hash,channel)
    WHERE o.event_id=? ORDER BY o.checked_at DESC,o.source_url`,[id]).map(row=>({...row,evidence:loads(row.evidence,{})}));
}

const sourcePriority={website:1,blog:2,press:3,sns:3,other:4};
const eligibleContent = "COALESCE(json_extract(o.evidence,'$.contentType'),'unreviewed') NOT IN ('artist_profile','artwork_description')";
function approvedKoreanOriginal(db,id,fields) {
  return db.get(`SELECT o.source_url,o.body AS original,o.channel,o.body_hash
    FROM gw_exhibition_originals o JOIN gw_exhibition_original_approvals a USING(event_id,source_url,body_hash,channel)
    WHERE o.event_id=? AND o.status='verified' AND o.language='ko' AND (o.channel IN ('website','blog','press','sns') OR (o.channel='other' AND json_extract(o.evidence,'$.kind')='official_image_ocr'))
      AND json_extract(o.evidence,'$.eventKey')=? AND ${eligibleContent}
    ORDER BY CASE o.channel WHEN 'website' THEN 1 WHEN 'blog' THEN 2 WHEN 'other' THEN 4 ELSE 3 END,a.approved_at DESC,a.rowid DESC LIMIT 1`,
  [id,naver.fingerprint(fields)]);
}

function approveKoreanOriginal(db,id,fields,{sourceUrl,bodyHash,channel}) {
  if (!Object.hasOwn(sourcePriority,channel || "") || !/^[a-f0-9]{64}$/u.test(bodyHash || "") ||
      typeof sourceUrl!=="string") return false;
  return !!db.run(`INSERT INTO gw_exhibition_original_approvals
    SELECT event_id,source_url,body_hash,channel,? FROM gw_exhibition_originals o
    WHERE event_id=? AND source_url=? AND body_hash=? AND channel=? AND status='verified' AND language='ko'
      AND json_extract(evidence,'$.eventKey')=? AND ${eligibleContent}
      AND (o.channel<>'other' OR json_extract(o.evidence,'$.kind')='official_image_ocr')
    ON CONFLICT(event_id,source_url,body_hash,channel) DO NOTHING`,
  [new Date().toISOString(),id,sourceUrl,bodyHash,channel,naver.fingerprint(fields)]).changes;
}

function createKoreanOriginals(core, events, { read=network.document, discoverBlog=createBlogDiscovery(),
  discoverSocial=social.createDiscovery(), search=naver.searchEvent,
  browser, clock=Date.now } = {}) {
  const {db} = core;
  const sha = text => createHash("sha256").update(text).digest("hex");
  const signature = e => sha(JSON.stringify([naver.fingerprint(e.fields),e.verifiedSource?.source_url,e.descriptionText]));
  const getAttempt = id => loads(db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field=?",[id,attemptField])?.value,{});
  const available = (id,fields) => !!db.get(`SELECT 1 FROM gw_exhibition_originals
    WHERE event_id=? AND language='ko' AND status='verified' AND channel<>'translation'
      AND json_extract(evidence,'$.eventKey')=? LIMIT 1`,[id,naver.fingerprint(fields)]);
  function save(id,url,channel,body,status,evidence) {
    db.run(`INSERT INTO gw_exhibition_originals(event_id,source_url,body_hash,channel,language,body,status,evidence,checked_at)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(event_id,source_url,body_hash,channel) DO UPDATE SET
      status=excluded.status,evidence=json_patch(gw_exhibition_originals.evidence,excluded.evidence),checked_at=excluded.checked_at
      WHERE gw_exhibition_originals.status<>'verified' OR excluded.status='verified'`,
    [id,url,sha(body),channel,languageOf(body),body,status,JSON.stringify(evidence),new Date(clock()).toISOString()]);
  }

  function schedule() {
    return db.tx(() => {
      let queued=0;
      const rows=db.all(`SELECT e.id,e.fields FROM events e LEFT JOIN jobs j ON j.dedupe='korean-original:'||e.id
        WHERE j.id IS NULL OR j.status IN ('done','failed') ORDER BY e.id`);
      for(const row of rows) {
        if (!isActiveExhibition(loads(row.fields,{}))) continue;
        const e=events.easySource(row.id), attempt=getAttempt(row.id);
        if (languageOf(e.descriptionText)==="ko" || available(row.id,e.fields) ||
            (attempt.signature===signature(e) && attempt.nextAt>clock())) continue;
        core.enqueue("korean_original",{event:row.id},"korean-original:"+row.id,true,(clock()+queued*30000)/1000);
        if (++queued>=10) break;
      }
      return queued;
    });
  }

  async function run(id, { officialCandidates=[] } = {}) {
    if (!events.exists(id)) return "event_missing";
    const e=events.easySource(id);
    if (!isActiveExhibition(e.fields)) return "outside_catalog";
    const currentLanguage=languageOf(e.descriptionText), version=signature(e);
    const prior=getAttempt(id);
    if (currentLanguage==="ko" || available(id,e.fields)) return "already_available";
    if (!officialCandidates.length && prior.signature===version && prior.nextAt>clock()) return "not_due";
    const verified=e.verifiedSource;
    const previous=publicExhibitionUrl(verified?.source_url || e.fields.description?.source?.url);
    const website=sources.browserInput(db,id,e.fields);
    const channel=db.get("SELECT i.id,i.name FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=?",[id]);
    const account=channel && social.accountForFacility(db,channel.id);
    const press = url => /^(?:www\.)?(?:mcst\.go\.kr|news\.seoul\.go\.kr)$/iu.test(new URL(url).hostname);
    const officialHost=url=>new URL(url).hostname.replace(/^www\./iu,"");
    const recovery=recoverySources[id] || [];
    const hosts=new Set([...website.roots,...website.listUrls,...recovery].map(publicExhibitionUrl).filter(Boolean)
      .filter(url=>channelOf(url)!=="blog"&&channelOf(url)!=="sns").map(officialHost));
    if (previous && verified?.original && verified.verification==="human_verified" && channelOf(previous)==="website")
      hosts.add(officialHost(previous));
    const allowed=url=>url && (press(url) || hosts.has(officialHost(url)));
    const candidates=[];
    const seen=new Set();
    const found=[];
    const diagnostics=[];
    let retryAt=0, searchStatus="", unresolved=false;
    const legacy401=prior.legacyClassification==="unknown_401" ||
      (db.get("SELECT error FROM gw_naver_search WHERE event_id=?",[id])?.error==="HTTP_401" &&
      !db.get("SELECT 1 FROM gw_source_facts WHERE event_id=? AND field='naver_request_diagnostic'",[id]));
    const compare = (doc, url, kind, trusted, body=website.introduction(doc)) => {
      body=cleanExhibitionDescription(body).slice(0,20000);
      if (languageOf(body)!=="ko") return false;
      const match=website.compare(doc);
      const regionConflict=/서울/u.test(e.fields.region?.value || "") && /대구/u.test(doc.exhibitionVenue || "") ||
        /대구/u.test(e.fields.region?.value || "") && /서울/u.test(doc.exhibitionVenue || "");
      if (match.evidence?.title?.match!=="match") return false;
      const exact=!regionConflict && match.state==="approval_candidate" && ["title","venue","period"].every(key=>match.evidence?.[key]?.match==="match");
      const resolved=trusted && exact;
      found.push({url,kind,body,status:resolved?"verified":"manual_review",
        evidence:{trusted, eventKey:naver.fingerprint(e.fields), institution:channel?.name || e.fields.venue?.value || "", match:match.evidence,
          dates:{start:e.fields.start?.value,end:e.fields.end?.value}}});
      return resolved;
    };
    const enqueueCandidate = (value,label="") => {
      const url=publicExhibitionUrl(value);
      if (allowed(url) && !seen.has(url) && !candidates.some(item=>item.url===url)) candidates.push({url,label});
    };
    const checkSites = async (limit,pressAllowed) => {
      for (let i=0; i<limit && candidates.length; i++) {
        const index=candidates.findIndex(item=>pressAllowed || channelOf(item.url,item.label)!=="press");
        if (index<0) break;
        const [{url,label}]=candidates.splice(index,1);
        if (seen.has(url)) continue;
        seen.add(url);
        try {
          const host=officialHost(url);
          const trace=[];
          let doc, outcome;
          try {
            doc=await read(url,[host,"www."+host],{includeDetails:true,timeout:6000,onResponse:response=>trace.push(response)});
            outcome=classifyPage(doc.url,200,doc.title || "",doc.text || "",false);
          } catch (error) {
            const last=trace.at(-1);
            outcome=last?.status===401 ? (last.redirects.length ? "redirect_auth_error" :
              last.wwwAuthenticate ? "target_site_auth_required" : "unknown_401") :
              last?.status===403 ? "target_site_access_blocked" : "request_failed";
            throw error;
          } finally {
            if (trace.length) diagnostics.push({stage:"institution_page",outcome:outcome || null,trace});
          }
          if (outcome) continue;
          const final=publicExhibitionUrl(doc.url);
          if (!allowed(final)) continue;
          for (const alternate of doc.koreanAlternates || []) enqueueCandidate(alternate,"한국어");
          for (const link of doc.labeledLinks || []) {
            if (/^(?:한국어|Korean|국문|KR|보도\s*자료|Press(?:\s+Releases)?)$/iu.test(link.label.trim()) ||
                website.titleLabelMatches(link.label))
              enqueueCandidate(link.url,link.label);
          }
          if (compare(doc,final,channelOf(final,label),true)) return true;
        } catch (error) { retryAt=Math.max(retryAt,error.retryAt || 0); }
      }
      return false;
    };
    // A Korean language link on the same official site is still independently matched.
    if (previous && allowed(previous)) {
      const korean=new URL(previous);
      if (/^\/en(?:g)?\//iu.test(korean.pathname)) {
        korean.pathname=korean.pathname.replace(/^\/en(?:g)?\//iu,"/kr/");
        enqueueCandidate(korean.href,"한국어");
      }
      if (/^en(?:-|$)/iu.test(korean.searchParams.get("lang") || "")) {
        korean.searchParams.set("lang","ko");
        enqueueCandidate(korean.href,"한국어");
      }
    }
    for(const url of [previous,e.fields.eventUrl?.value,e.fields.url?.value,...recovery,...officialCandidates,
      ...website.candidateUrls,...website.listUrls,...website.roots])
      enqueueCandidate(url);
    let success=await checkSites(5,false);
    if (!success && account?.blog_url && account.blog_verification_source) {
      const result=await discoverBlog(account.blog_url,website);
      if (result.review) unresolved=true;
      if (result.status==="matched" && result.doc) {
        const url=publicExhibitionUrl(result.url);
        if (url) success=compare(result.doc,url,"blog",true,result.description);
      }
    }
    if (!success) success=await checkSites(3,true);
    if (!success && account?.sns_verified && account.instagram_url) {
      const result=await discoverSocial(account,website);
      if (result.status==="exhibition_mismatch") unresolved=true;
      if (result.status==="collection_success" && result.doc) {
        const url=publicExhibitionUrl(result.url);
        if (url) success=compare(result.doc,url,"sns",true,result.original || result.caption);
      }
    }
    if (!success && (naver.cacheState(db,id,e.fields).valid || config.naverId && config.naverSecret)) {
      try {
        const result=await search(db,id,e.fields,{paced:true});
        searchStatus=result.cached ? "cached" : result.status;
        for(const item of result.candidates || []) enqueueCandidate(item.url);
        success=await checkSites(3,true);
      } catch(error) {
        if (error.message==="JOB_LEASE_LOST") throw error;
        retryAt=Math.max(retryAt,error.retryAt || 0);
        searchStatus="deferred";
      }
    }
    if (!success && browser && hosts.size) {
      const result=await browser({...website,listUrls:[...website.listUrls,...recovery]});
      const url=publicExhibitionUrl(result.detailUrl || result.sourceUrl);
      if (allowed(url) && result.document && result.description)
        success=compare(result.document,url,channelOf(url),result.direct==="verified",result.description);
    }
    return db.tx(() => {
      if (!events.exists(id) || signature(events.easySource(id))!==version) return "source_changed";
      if (e.descriptionText) save(id,previous || "",channelOf(previous),e.descriptionText,"existing",
        {verification:verified?.verification || null});
      for (const item of found) save(id,item.url,item.kind,item.body,item.status,item.evidence);
      const status=success?"verified":found.length||unresolved?"manual_review":"not_found";
      db.run(`INSERT INTO gw_source_facts VALUES(?,?,?,?,?) ON CONFLICT(event_id,field)
        DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
      [id,attemptField,JSON.stringify({signature:version,status,search:searchStatus,diagnostics,legacyClassification:legacy401?"unknown_401":null,
        nextAt:Math.max(retryAt,clock()+(searchStatus==="deferred"?hour:24*hour))}),
        found.find(item=>item.status==="verified")?.url || "",new Date(clock()).toISOString()]);
      return status;
    });
  }
  return {run,schedule};
}

module.exports = {languageOf,channelOf,originalsFor,createKoreanOriginals,attemptField,
  approvedKoreanOriginal,approveKoreanOriginal,sourcePriority};
