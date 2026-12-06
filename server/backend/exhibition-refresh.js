"use strict";
const { config } = require("./config");
const network = require("./network");
const { ident, loads, now } = require("./core");
const { todayKST } = require("./http");
const { regionKey } = require("./regions");
const { normalize,addressAgrees } = require("./accessibility-api");
const { createEvents, isActiveExhibition } = require("./events");
const { classify } = require("./api-policy");
const { createEasyDescription } = require("./easy-description");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { publicExhibitionUrl } = require("./exhibition-url");
const naver = require("../../admin/backend/naver-search");
const { fillFacilityAddress } = require("./venue-catalog");
const collector = require("../../admin/backend/naver-auto");
const facilityRegistry = require("./facility-pages");
const social = require("./facility-social");
const blogSupport = require("./official-blog");
const { createPosterReview, collectPosterEvidence } = require("./poster-ocr");

const ignoredHost = /(^|\.)(?:naver\.com|instagram\.com|facebook\.com|youtube\.com|google\.com)$/iu;
const actionable = value => Boolean(value && !/^(?:정보\s*미확인|미확인|미정|[-–—])$/u.test(String(value).trim()));

function createExhibitionRefresh(core, accessibility, {
  sources = collector, search = naver, browserFactory, easy, documents = new Map(),
  discoverSocial = social.createDiscovery(), discoverBlog = blogSupport.createBlogDiscovery(),
  reviewPoster = createPosterReview(core), posterDocument = network.document, posterRequest = network.request,
} = {}) {
  const { db } = core;
  const events = createEvents(db, accessibility);
  const descriptions = easy || createEasyDescription(core, events);
  const venueChecks = new Map();
  let browser;
  const collect = input => {
    browser ||= (browserFactory || (() => require("../../admin/backend/browser-collection").createBrowserCollector()))();
    return browser.collect(input);
  };
  let documentEpoch;
  const localBackoffKey = "naver_local_blocked_until";
  let localDeniedUntil = Number(db.get("SELECT value FROM meta WHERE key=?", [localBackoffKey])?.value) || 0;
  const fact = (id, field, value, url = "") => db.run(
    `INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,?,?,?,?)
     ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
    [id,field,value,url,now()]);
  const institution = id => db.get("SELECT i.* FROM institutions i JOIN links l ON i.id=l.institution_id WHERE l.event_id=?", [id]);
  const facilityPages = new Map();
  const discovery = new Map();
  async function collectBlog(id,inst,fields){
    if(!inst || db.get("SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id]))return null;
    const channel=social.accountForFacility(db,inst.id);
    const url=channel?.blog_verification_source ? channel.blog_url : inst.status==="approved" ? social.splitChannels(inst.official_url).blog : "";
    if(!url)return null;
    const previous=db.get("SELECT value,checked_at,source_url FROM gw_source_facts WHERE event_id=? AND field='blog_collection'",[id]);
    if(previous?.source_url===url && Date.now()-Date.parse(previous.checked_at)<23*3600000)return loads(previous.value,{});
    const matcher=sources.browserInput(db,id,fields);
    let result;
    try {result=await discoverBlog(url,matcher);}
    catch {result={status:"body_unavailable"};}
    if(["post_list_unavailable","iframe_or_body_unavailable","body_unavailable","pagination_failed","post_not_found"].includes(result.status)){
      const blog=blogSupport.setup(url);
      browser ||= (browserFactory || (()=>require("../../admin/backend/browser-collection").createBrowserCollector()))();
      const compare=doc=>blog.address(doc.url)?.post?matcher.compare(doc):{state:"insufficient_evidence",score:0};
      const found=await browser.collect({...matcher,roots:[url],listUrls:[],candidateUrls:[],compare,matches:doc=>compare(doc).state==="approval_candidate"});
      if(found.detailUrl&&blog.address(found.detailUrl)?.post)
        result={...result,status:"matched",url:found.detailUrl,description:found.description,doc:found.document,images:found.imageCandidates};
      else result.browser=found.status;
    }
    const info={status:result.status,pages:result.pages,posts:result.posts,review:result.review,browser:result.browser};
    if(result.status==="matched"){
      const value=cleanExhibitionDescription(result.description);
      db.tx(()=>{
        const latest=loads(db.get("SELECT fields FROM events WHERE id=?",[id])?.fields,{});
        if(naver.fingerprint(latest)!==naver.fingerprint(fields)||
          db.get("SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id]))return;
        if(db.get("SELECT 1 FROM gw_source_facts WHERE field='blog_verified_detail' AND value=? AND event_id<>?",[result.url,id])){
          info.status="duplicate_post";return;
        }
        fact(id,"blog_verified_detail",result.url,result.url);
        const extracted=sources.extractFacts(result.doc?.text||"",latest,result.doc);
        const protectedOriginal=db.get("SELECT 1 FROM changes WHERE event_id=? AND field='description' AND actor IN ('administrator','super-admin','poster-ocr')",[id]);
        if(value.length>=30&&!protectedOriginal&&!events.detail(id).descriptionText){
          sources.storeSource(db,id,{url:result.url,original:value,verification:"auto_matched_official_url"});
          extracted.description=value;
          info.original=true;
        }
        sources.saveFacts(db,id,latest,Object.fromEntries(Object.entries(extracted).map(([k,value])=>[k,{value,url:result.url}])),false,2);
      });
      if(!value&&result.images?.length&&config.aiKey&&info.status==="matched"){
        info.ocr="image_unavailable";
        try {
          const image=network.urlcheck(result.images[0]),host=new URL(image).hostname;
          if(host!==new URL(url).hostname&&!/(?:^|\.)(?:pstatic\.net|kakaocdn\.net|blogger\.googleusercontent\.com)$/iu.test(host))throw Error("BLOG_IMAGE_HOST");
          const data=await network.request(image,{hosts:[host],limit:2500000,timeout:8000});
          const mime=data.type.split(";")[0];
          if(!/^image\/(?:png|jpeg|webp)$/iu.test(mime))throw Error("IMAGE_FORMAT");
          info.ocr=(await reviewPoster(id,result.url,data.raw,mime)).status;
        }catch{}
      }
    }
    fact(id,"blog_collection",JSON.stringify(info),url);
    return info;
  }
  async function collectSocial(id,inst,fields){
    if (!inst) return null;
    const account=social.accountForFacility(db,inst.id);
    if (!account?.instagram_url) return null;
    const previous=db.get("SELECT value,checked_at FROM gw_source_facts WHERE event_id=? AND field='social_collection'",[id]);
    const prior=loads(previous?.value,{});
    const delay=["private_account","profile_not_found","post_deleted","login_required","access_blocked"].includes(prior.status)?7:
      ["profile_no_post_links","metadata_unavailable","unexpected_redirect"].includes(prior.status)?3:1;
    if (prior.account===account.instagram_username && Date.now()-Date.parse(previous?.checked_at)<delay*86400000) return prior;
    let result;
    try { result=await discoverSocial(account,sources.browserInput(db,id,fields)); }
    catch {result={status:"metadata_unavailable",discovered:0};}
    const outcome={status:result.status,discovered:result.discovered,account:account.instagram_username,
      httpStatus:result.httpStatus,errorCode:result.errorCode,profileMetadata:result.profileMetadata};
    if (result.status!=="account_unverified")
      db.run("UPDATE facility_social_channels SET sns_last_checked_at=? WHERE institution_id=?",[now(),inst.id]);
    if (result.status==="collection_success") {
      db.tx(()=>{
        if (db.get("SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id])) {
          outcome.status="administrator_protected";return;
        }
        const latest=loads(db.get("SELECT fields FROM events WHERE id=?",[id])?.fields,{});
        if (naver.fingerprint(latest)!==naver.fingerprint(fields)) {
          outcome.status="exhibition_changed";return;
        }
        if (db.get("SELECT 1 FROM facility_social_posts WHERE institution_id=? AND url=? AND event_id<>?",[inst.id,result.url,id])) {
          outcome.status="exhibition_mismatch";return;
        }
        social.recordPost(db,inst.id,id,result);
        fact(id,"social_verified_detail",result.url,result.url);
        fact(id,"social_post_metadata",JSON.stringify({username:result.username,publishedAt:result.publishedAt||"",
          caption:result.caption.slice(0,20000),hasPoster:Boolean(result.poster)}),result.url);
        const values=sources.extractFacts(result.caption,latest,result.doc);
        if (result.original?.trim().length>=30 && !db.get("SELECT 1 FROM changes WHERE event_id=? AND field='description' AND actor IN ('administrator','super-admin')",[id])) {
          sources.storeSource(db,id,{url:result.url,original:result.original,verification:"auto_matched_official_url"});
          values.description=result.original;
        }
        sources.saveFacts(db,id,latest,Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value,url:result.url}])),true,2);
        outcome.original=Boolean(values.description);
      });
    }
    if ((outcome.status==="image_review" || outcome.status==="collection_success" && !outcome.original) &&
        config.aiKey && !db.get("SELECT 1 FROM gw_source_facts WHERE event_id=? AND field='browser_image_intro_review' AND source_url=?",[id,result.url])) {
        let image,host;
        try {
          image=network.urlcheck(result.poster);
          host=new URL(image).hostname;
          if (!/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/iu.test(host)) throw Error("UNAPPROVED_IMAGE_HOST");
          const data=await network.request(image,{hosts:[host],limit:2500000,timeout:10000});
          if (!/^image\/(?:png|jpeg|webp)$/iu.test(data.type.split(";")[0])) throw Error("INVALID_IMAGE");
          outcome.ocr="ocr_failed";
          const review=await reviewPoster(id,result.url,data.raw,data.type.split(";")[0]);
          outcome.ocr=review.status;
        } catch {outcome.ocr ||= "image_unavailable";}
    }
    fact(id,"social_collection",JSON.stringify(outcome),result.url||account.instagram_url);
    return outcome;
  }

  async function discoverFacility(inst) {
    if (!inst || !(inst.catalog_url || inst.official_url)) return {};
    const previous = facilityRegistry.read(db,inst.id);
    const configuredUrl = publicExhibitionUrl(inst.catalog_url || inst.official_url);
    if (previous.homepage?.configuredUrl === configuredUrl &&
        Date.now() - Date.parse(previous.homepage.verifiedAt) < 7 * 86400000) return previous;
    if (!discovery.has(inst.id)) {
      if (discovery.size >= 250) discovery.delete(discovery.keys().next().value);
      discovery.set(inst.id,facilityRegistry.discover(db,inst,(url,hosts) =>
        network.document(url,hosts,{includeDetails:true})).catch(() => previous));
    }
    return discovery.get(inst.id);
  }

  async function verifyFacilityAddress(inst, region) {
    if(!inst)return "";
    const fromPublic=inst.api_address || fillFacilityAddress(db,inst.id,region);
    const currentAccess=loads(inst.catalog_access,{});
    const checkAccess=inst.catalog_region && Object.keys(currentAccess.items||{}).length<4;
    if((fromPublic && !checkAccess)||!(inst.catalog_url || inst.official_url))return fromPublic;
    if(facilityPages.has(inst.id))return facilityPages.get(inst.id);
    const job=(async()=>{
      try {
        const url=new URL(network.urlcheck(inst.catalog_url||inst.official_url));
        if(ignoredHost.test(url.hostname))return "";
        const home=await network.document(url.href,[url.hostname],{includeDetails:true});
        const registered=facilityRegistry.read(db,inst.id);
        const addressPages=registered.directions?.url ? [registered.directions.url] : [...new Set((home.labeledLinks||[]).filter(link=>
          /^(?:오시는\s*길|찾아오시는\s*길|위치\s*안내)$/u.test(network.normalize(link.label)) &&
          new URL(link.url).hostname===url.hostname).map(link=>link.url))];
        if(addressPages.length>1)return fromPublic;
        const detail=addressPages.length===1 ? await network.document(addressPages[0],[url.hostname],{includeDetails:true}) : home;
        const identity=[...home.headings,...detail.headings,...detail.paragraphs.slice(0,20)]
          .some(title=>normalize(title)===normalize(inst.name));
        const address=String(detail.exhibitionAddress||"").trim();
        if(!identity||!/^(?:서울|경기).+(?:대로|로|길)\s*\d/u.test(address)||address.length>120||
            !address.startsWith(inst.catalog_region||regionKey(region)||"서울") ||
            (fromPublic && !addressAgrees(fromPublic,address)))return fromPublic;
        db.run("UPDATE institutions SET api_address=? WHERE id=? AND (api_address IS NULL OR trim(api_address)='')",[address,inst.id]);
        if(checkAccess){
          const accessPages=registered.accessibility?.url ? [registered.accessibility.url] : [...new Set((home.labeledLinks||[]).filter(link=>
            /^(?:배리어\s*프리|장애인\s*편의시설|편의시설\s*안내|접근성\s*안내)$/u.test(network.normalize(link.label)) &&
            new URL(link.url).hostname===url.hostname).map(link=>link.url))];
          const accessibility=accessPages.length===1 ? await network.document(accessPages[0],[url.hostname],{includeDetails:true}) : detail;
          const sameFacility=accessibility===detail ||
            (addressAgrees(address,accessibility.exhibitionAddress)&&
              accessibility.headings.some(title=>normalize(title)===normalize(inst.name)));
          if(sameFacility&&Object.keys(accessibility.facilityAccess||{}).length){
            const latest=loads(db.get("SELECT catalog_access FROM institutions WHERE id=?",[inst.id]).catalog_access,{});
            db.run("UPDATE institutions SET catalog_access=? WHERE id=?",[JSON.stringify({...latest,
              items:{...accessibility.facilityAccess,...latest.items},
              sourceUrls:[...new Set([...(latest.sourceUrls||[]),accessibility.url])],checkedAt:now()}),inst.id]);
          }
        }
        return address;
      } catch {return "";}
    })();
    if(facilityPages.size>=250)facilityPages.delete(facilityPages.keys().next().value);
    facilityPages.set(inst.id,job);
    return job;
  }

  async function findVenue(id, inst) {
    if (!inst || inst.catalog_url || inst.official_url || !inst.api_address || venueChecks.has(inst.id)) return;
    const previous = loads(inst.evidence, {});
    if (previous?.autoSearchAt && Date.now() - Date.parse(previous.autoSearchAt) < 7 * 86400000) return;
    venueChecks.set(inst.id, true);
    if (venueChecks.size > 250) venueChecks.delete(venueChecks.keys().next().value);
    const place = normalize(inst.name);
    const address = normalize(inst.api_address);
    const query = [inst.name, inst.api_address.split(/\s+/u).slice(0,2).join(" ")].join(" ");
    const candidates = [];
    if (inst.api_place_url) candidates.push(inst.api_place_url);
    if (config.naverId && config.naverSecret && Date.now() >= localDeniedUntil && naver.reserveAvailable(db,id,"naver_local",search)) {
      try {
        const hits = await search.lookupPlaces(query, db);
        candidates.push(...hits.filter(r => normalize(network.plain(r.title)) === place &&
          [r.roadAddress,r.address].some(a => normalize(a) === address)).map(r => r.link));
      } catch (error) {
        if (/^HTTP_(?:401|403|429)$/u.test(error.message)) {
          localDeniedUntil = Date.now() + (error.message === "HTTP_401" ? 24 : 1) * 3600000;
          db.run("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            [localBackoffKey, String(localDeniedUntil)]);
        }
      }
    }
    const verify = async urls => {
      for (const url of [...new Set(urls.filter(Boolean))].slice(0,3)) {
        try {
          const parsed = new URL(network.urlcheck(url));
          if (ignoredHost.test(parsed.hostname)) continue;
          const doc = await network.document(parsed.href, [parsed.hostname], {includeDetails:true});
          const finalHost = new URL(doc.url).hostname;
          if (ignoredHost.test(finalHost)) continue;
          if (normalize(doc.text).includes(address) &&
              (doc.headings || []).some(title => normalize(title) === place)) return publicExhibitionUrl(doc.url);
        } catch {}
      }
      return "";
    };
    let homepage = await verify(candidates);
    if (!homepage && config.naverId && config.naverSecret && naver.reserveAvailable(db,id,"naver",search)) {
      try { homepage = await verify((await search.lookup(inst.name, "공식 홈페이지", "", db)).map(r => r.url)); } catch {}
    }
    db.run(`UPDATE institutions SET catalog_url=coalesce(nullif(catalog_url,''),nullif(?,'')),
      evidence=?,updated=? WHERE id=? AND status<>'approved'`,
    [homepage,JSON.stringify({...previous,autoSearchAt:now(), ...(homepage ? { autoWebsite:homepage,address:inst.api_address } : {})}),now(),inst.id]);
  }

  const missingPosterFields = detail => !detail.descriptionText ||
    ["venue","start","end","price","hours"].some(key=>!actionable(detail.fields[key]?.value));

  async function checkExistingPoster(id, detail) {
    const pageUrl = detail.publisherEventUrl;
    if (!pageUrl || ignoredHost.test(new URL(pageUrl).hostname) ||
        new URL(pageUrl).hostname === "blog.daum.net") return "source_unconfirmed";
    const host = new URL(pageUrl).hostname;
    let page;
    try {
      page = await posterDocument(pageUrl,[host],{includeDetails:true});
    } catch { return "page_fetch_failed"; }
    if (page.url !== pageUrl) return "source_unconfirmed";
    const compare = sources.browserInput(db,id,detail.fields).compare?.(page);
    const knownSource = detail.verifiedSource?.source_url === pageUrl &&
      ["human_verified","auto_matched_official_url"].includes(detail.verifiedSource?.verification);
    const consistent = compare?.evidence?.title?.match === "match" &&
      !["venue","period"].some(key=>compare.evidence[key]?.match === "mismatch");
    if (compare?.state !== "approval_candidate" && !(knownSource && consistent)) return "source_unconfirmed";
    return collectPosterEvidence(id,pageUrl,[page.poster],reviewPoster,posterRequest);
  }

  async function run(id, {generateEasy = true, allowSearch = true, basicsOnly = false} = {}) {
    const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!row) return "event_missing";
    const f = loads(row.fields, {});
    if (f.exhibitionStatus?.value === "cancelled" || (f.end?.value && f.end.value < todayKST())) {
      db.run("DELETE FROM gw_source_facts WHERE event_id=? AND field='deferred_naver_search'",[id]);
      return "outside_catalog";
    }
    if (basicsOnly) {
      if (!isActiveExhibition(f)) return "outside_catalog";
      const result=await sources.collectDirect(db,id,f,{admissionOnly:true});
      fact(id,"basic_info_refresh",JSON.stringify({version:2,result}));
      return result;
    }
    allowSearch = allowSearch && isActiveExhibition(f);
    const epoch = Math.floor(Date.now() / (config.interval * 3600000));
    if (epoch !== documentEpoch) { documents.clear(); documentEpoch = epoch; }
    let detail = events.detail(id);
    const attempt = { homepage:"unknown", browser:"not_needed", easy:"not_needed" };
    const facility = institution(id);
    await verifyFacilityAddress(facility,f.region?.value);
    let inst = institution(id);
    if(!detail.publisherEventUrl||!detail.descriptionText) {
      attempt.blog=await collectBlog(id,inst,f);
      detail=events.detail(id);
    }
    if (!detail.publisherEventUrl || !detail.descriptionText) {
      if (!db.get("SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id]))
        attempt.social=await collectSocial(id,inst,f);
      detail=events.detail(id);
    }
    if (allowSearch && (!detail.publisherEventUrl || !detail.descriptionText)) await findVenue(id,inst);
    inst=institution(id);
    if (!detail.publisherEventUrl || !detail.descriptionText) await discoverFacility(inst);
    attempt.homepage = inst?.catalog_url || inst?.official_url ? "known" : "unconfirmed";
    const options = { refresh:true, seen:new Set(), documents };
    if ((!attempt.social?.original && !attempt.blog?.original) || !detail.publisherEventUrl) await sources.collectDirect(db,id,f,options);
    detail = events.detail(id);
    const stillMissing = () => !detail.publisherEventUrl || !detail.descriptionText;
    let browsed = false;
    const browse = async candidates => {
      if ((!detail.publisherEventUrl || !detail.verifiedSource?.original) && !db.get(
        "SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id])) {
        const input = sources.browserInput(db,id,f,candidates.map(r => r.url));
        if (input.roots.length) {
          browsed = true;
          const found = await collect(input);
          attempt.browser = found.status;
          const trace = found.trace;
          const compared = [...(trace?.comparisons || [])].sort((a,b) => b.score-a.score)[0];
          if (compared) attempt.matchEvidence = {stage:compared.stage,url:compared.url,score:compared.score,evidence:compared.evidence};
          attempt.navigation = {listing:found.listing || "",source:found.sourceUrl || "",
            visits:(trace?.visits || []).slice(0,12),clicks:(trace?.clicks || []).slice(0,8)};
          const code = found.status;
          const channel = found.channel;
          if (["authentication_required","access_blocked","captcha","browser_error","server_error","not_found","browser_unavailable"].some(s=>s===code||s===found.direct))
            attempt.detailReason = "외부 서버 오류 및 접근 제한";
          else if (channel && channel !== "website") attempt.detailReason = "공식 SNS 제공";
          else if (compared && compared.score >= 40 && ["title","venue","period"].some(field => compared.evidence?.[field]?.match === "mismatch"))
            attempt.detailReason = "전시 일치 검증 실패";
          else if (found.direct === "session_only" || trace?.failures?.some(r=>r.type==="document") || found.clickedTitle)
            attempt.detailReason = "상세 이동 실패";
          else if (trace?.comparisons?.some(x=>x.score>=40)) attempt.detailReason = "전시 일치 검증 실패";
          else if (found.listing || input.listUrls?.length) attempt.detailReason = "목록에서 전시 미발견";
          else attempt.detailReason = "공식 목록 미발견";
          const sourceUrl = found.detailUrl || found.sourceUrl;
          if (config.aiKey && found.channel === "website" && sourceUrl && missingPosterFields(detail) &&
              (found.direct === "verified" || found.status === "image_review")) {
            attempt.ocr = await collectPosterEvidence(id,sourceUrl,
              [found.document?.poster,...(found.imageCandidates || [])],reviewPoster,posterRequest);
          }
          db.tx(() => {
            const current = loads(db.get("SELECT fields FROM events WHERE id=?",[id])?.fields,{});
            if (naver.fingerprint(current) !== naver.fingerprint(f) || db.get(
              "SELECT 1 FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[id])) return;
            if (found.detailUrl) fact(id,"browser_verified_detail",found.detailUrl,found.detailUrl);
            const page = found.document;
            const fields = page ? sources.extractFacts(page.text,{},page) : {};
            if (found.description && sourceUrl && !db.get(
              "SELECT 1 FROM changes WHERE event_id=? AND field='description' AND actor IN ('administrator','super-admin')",[id])) {
              sources.storeSource(db,id,{original:found.description,url:sourceUrl,verification:"auto_matched_official_url"});
              fields.description = found.description;
            }
            sources.saveFacts(db,id,current,Object.fromEntries(Object.entries(fields).map(([k,value])=>[k,{value,url:sourceUrl}])),true,2);
          });
        }
      }
      detail = events.detail(id);
    };
    if (stillMissing()) await browse([]);
    let searchError;
    if (naver.needsSearch(detail) && allowSearch && config.naverId && config.naverSecret) {
      try {
        const snapshot = loads(db.get("SELECT fields FROM events WHERE id=?",[id])?.fields,{});
        const { candidates,cached } = await naver.searchEvent(db,id,snapshot,{paced:true,client:search});
        attempt.search=cached ? "cached" : "completed";
        if(candidates.length) {
          await sources.enrich(db,id,snapshot,candidates,{...options,stage:"naver_search"});
          detail=events.detail(id);
          if(!browsed && stillMissing())await browse(candidates);
        }
      } catch (error) {
        const failure = classify(error);
        attempt.search = failure.code === "NAVER_DAILY_LIMIT" ? "daily_limit" : failure.code;
        if (["transient","rate_limit","admin_review","config_wait"].includes(failure.type)) searchError=error;
      }
    }
    detail = events.detail(id);
    if (config.aiKey && isActiveExhibition(detail.fields) && missingPosterFields(detail) &&
        (!attempt.ocr || attempt.ocr === "source_unconfirmed"))
      attempt.ocr = await checkExistingPoster(id,detail);
    if(!detail.publisherEventUrl && !attempt.detailReason)
      attempt.detailReason = attempt.homepage==="known" ? "공식 목록 미발견" : "공식 홈페이지 미확보";
    if(attempt.search==="daily_limit" && !detail.publisherEventUrl && !browsed)
      attempt.detailReason = "네이버 요청 상한으로 연기";
    if(attempt.search==="daily_limit" && stillMissing())
      fact(id,"deferred_naver_search",todayKST());
    else if(!stillMissing()||["cached","completed"].includes(attempt.search))
      db.run("DELETE FROM gw_source_facts WHERE event_id=? AND field='deferred_naver_search'",[id]);
    for (const key of ["price","phone","hours"]) attempt[key] = actionable(detail.fields[key]?.value) ? "known" : "unconfirmed";
    attempt.detail = detail.publisherEventUrl ? "known" : "unconfirmed";
    attempt.description = detail.descriptionText ? "known" : "unconfirmed";
    attempt.accessibility = detail.accessibility?.state || "unconfirmed";
    if (searchError || attempt.browser === "server_error" || attempt.browser === "browser_error" ||
        /^HTTP_5\d\d$/u.test(attempt.search || "")) {
      fact(id,"automatic_refresh",JSON.stringify(attempt));
      throw searchError || Error("EXHIBITION_REFRESH_TEMPORARY");
    }
    db.tx(() => {
      if (generateEasy && descriptions.queueAutomatic(id)) attempt.easy = "pending";
      fact(id,"automatic_refresh",JSON.stringify(attempt));
    });
    return "source_checked";
  }

  async function generateEasy(id) {
    if (!events.exists(id)) return "event_missing";
    const record = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'", [id]);
    const attempt = loads(record?.value, {});
    try {
      const outcome = await descriptions.generateAutomatic(id);
      fact(id,"automatic_refresh",JSON.stringify({ ...attempt, easy:outcome }));
      return outcome;
    } catch (error) {
      fact(id,"automatic_refresh",JSON.stringify({ ...attempt, easy:"failed" }));
      throw error;
    }
  }

  const detailVerification = require("./detail-verification").createDetailVerification(core,events,{
    collect,searchEvent:search.searchEvent,
  });
  return { run, generateEasy, detailVerification, scanAutomatic:descriptions.scanAutomatic, queueAutomatic:descriptions.queueAutomatic,
    naverCandidates:()=>naver.dueSearches(db,events),
    verifyFacilityAddress, discoverFacility, close:async () => browser?.close() };
}
module.exports = { createExhibitionRefresh };
