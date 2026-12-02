"use strict";
const cheerio = require("cheerio");
const network = require("./network");

function instagram(value) {
  try {
    const u = new URL(value);
    if (!["http:","https:"].includes(u.protocol) || u.username || u.password ||
        !/^(?:www\.)?instagram\.com$/iu.test(u.hostname)) return null;
    const post = u.pathname.match(/^\/(p|reel|tv)\/([\w-]+)\/?$/u);
    if (post) return {kind:"post",url:`https://www.instagram.com/${post[1]}/${post[2]}/`};
    const profile = u.pathname.match(/^\/([a-z\d._]{1,30})\/?$/iu);
    if (!profile || /^(?:p|reel|reels|tv|accounts|explore|stories|direct|about|challenge)$/iu.test(profile[1])) return null;
    const username = profile[1].toLowerCase();
    return {kind:"profile",username,url:`https://www.instagram.com/${username}/`};
  } catch { return null; }
}

function splitChannels(value) {
  const result = {};
  const links = String(value || "").match(/https?:\/\/[^\s,;|]+/giu) || [];
  for (const link of links.flatMap(link => link.split(/(?<=\/)\s*(?=https?:\/\/)/iu))) {
    try {
      const u = new URL(network.urlcheck(link));
      const host = u.hostname.replace(/^www\./u,"");
      if (host === "instagram.com") {
        const account = instagram(u.href);
        if (account?.kind === "profile") result.instagram = account;
      } else if (/^(?:m\.)?blog\.naver\.com$|^blog\.daum\.net$|(?:^|\.)(?:tistory|blogspot)\.com$/u.test(host)) result.blog ||= u.href;
      else if (host === "facebook.com" || host === "m.facebook.com") result.facebook ||= u.href;
      else result.website ||= u.href;
    } catch {}
  }
  return result;
}

function register(db,id,channels,evidence="",blogEvidence=evidence) {
  const ig=channels.instagram;
  if (!ig && !channels.blog && !channels.facebook) return;
  if (ig && db.get("SELECT 1 FROM facility_social_channels WHERE instagram_username=? AND institution_id<>?",[ig.username,id])) return false;
  db.run(`INSERT INTO facility_social_channels
    (institution_id,instagram_url,instagram_username,blog_url,blog_verification_source,facebook_url,sns_verified,sns_verification_source)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(institution_id) DO UPDATE SET
    instagram_url=CASE WHEN sns_verified=1 THEN instagram_url ELSE coalesce(nullif(excluded.instagram_url,''),instagram_url) END,
    instagram_username=CASE WHEN sns_verified=1 THEN instagram_username ELSE coalesce(nullif(excluded.instagram_username,''),instagram_username) END,
    blog_url=CASE WHEN blog_verification_source<>'' THEN blog_url ELSE coalesce(nullif(excluded.blog_url,''),blog_url) END,
    blog_verification_source=coalesce(nullif(blog_verification_source,''),excluded.blog_verification_source),
    facebook_url=coalesce(nullif(excluded.facebook_url,''),facebook_url),
    sns_verified=max(sns_verified,excluded.sns_verified),
    sns_verification_source=CASE WHEN sns_verified=1 THEN sns_verification_source ELSE coalesce(nullif(excluded.sns_verification_source,''),sns_verification_source) END`,
    [id,ig?.url||"",ig?.username||"",channels.blog||"",channels.blog&&blogEvidence||"",channels.facebook||"",Number(Boolean(ig&&evidence)),ig&&evidence||""]);
  return true;
}

function accountForFacility(db,id) {
  if (!id) return null;
  const saved=db.get("SELECT * FROM facility_social_channels WHERE institution_id=?",[id]);
  if (saved?.sns_verified) return saved;
  const facility=db.get("SELECT official_url,catalog_url,status FROM institutions WHERE id=?",[id]);
  const approved=facility?.status==="approved" && splitChannels(facility.official_url).instagram;
  const account=approved || (!saved?.instagram_url && splitChannels(facility?.catalog_url).instagram);
  if (!account || db.get("SELECT 1 FROM facility_social_channels WHERE instagram_username=? AND institution_id<>?",[account.username,id]))
    return saved || null;
  return {...saved,institution_id:id,instagram_url:account.url,instagram_username:account.username,
    sns_verified:approved?1:0,sns_verification_source:approved?"admin:institution":saved?.sns_verification_source||""};
}

function recordPost(db,facility,event,data,approved=false) {
  db.run(`INSERT INTO facility_social_posts(institution_id,event_id,url,username,published_at,method,status,checked_at,approved)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(institution_id,event_id,url) DO UPDATE SET
    approved=max(approved,excluded.approved),checked_at=excluded.checked_at`,
    [facility,event,data.url,data.username||"",data.publishedAt||"",data.method,data.status||"collection_success",new Date().toISOString(),Number(approved)]);
}

function recordApproval(db,event,url) {
  const post=instagram(url), linked=db.get("SELECT institution_id FROM links WHERE event_id=?",[event]);
  if (post?.kind!=="post" || !linked) return;
  const channel=accountForFacility(db,linked.institution_id);
  const authorship=db.get("SELECT username FROM facility_social_posts WHERE institution_id=? AND event_id=? AND url=?",[linked.institution_id,event,post.url]);
  const username=channel?.sns_verified && channel.instagram_username===authorship?.username ? authorship.username : "";
  recordPost(db,linked.institution_id,event,{url:post.url,username,method:"administrator"},true);
}

function unavailable(status,url,html,kind) {
  if (status===429) return "rate_limited";
  if (status===401 || /\/accounts\/login(?:[/?]|$)/u.test(url) ||
      /<title[^>]*>\s*(?:Login|Log in|로그인)/iu.test(html)) return "login_required";
  if (status===410 && kind==="post") return "post_deleted";
  if (status===404 || status===410) return kind+"_not_found";
  if (status===403) return "access_blocked";
  if (/This account is private|비공개 계정/iu.test(html.slice(0,15000))) return "private_account";
  return "";
}

function profilePosts(html) {
  const $=cheerio.load(html);
  return [...new Set($("a[href]").toArray().flatMap(node=>{
    try {
      const post=instagram(new URL($(node).attr("href"),"https://www.instagram.com").href);
      return post?.kind==="post"?[post.url]:[];
    } catch { return []; }
  }))].slice(0,8);
}

function metadata(html,url) {
  const $=cheerio.load(html);
  const property=name=>$("meta[property='"+name+"']").attr("content")||"";
  const display=property("og:title").match(/^(.{1,100}) on Instagram:\s*["“]([\s\S]*)["”]$/iu);
  const description=property("og:description");
  const summary=description.match(/^(?:[\d,.]+ likes?, [\d,.]+ comments? - )?([a-z\d._]{1,30}) on ([A-Z][a-z]+ \d{1,2}, \d{4}):\s*"/iu);
  const caption=display?.[2]||(summary?description.slice(summary[0].length).replace(/"$/u,""):description);
  const authorUrl=instagram(property("article:author"));
  let canonicalAccount="";
  try {
    const canonical=new URL(property("og:url"));
    const post=canonical.pathname.match(/^\/([a-z\d._]{1,30})(\/(?:p|reel|tv)\/[\w-]+\/?$)/iu);
    if (post && instagram(canonical.origin+post[2])?.url===instagram(url)?.url) canonicalAccount=post[1];
  } catch {}
  const explicit=[canonicalAccount,authorUrl?.username,summary?.[1]].filter(Boolean).map(value=>value.toLowerCase());
  const authorConflict=new Set(explicit).size>1;
  const username=authorConflict?"":explicit[0]||"";
  const date=property("article:published_time")||$("time[datetime]").first().attr("datetime")||(summary?.[2] ? summary[2]+" UTC" : "");
  return {url,username,authorConflict,caption,poster:property("og:image"),publishedAt:Number.isFinite(Date.parse(date))?new Date(date).toISOString():""};
}

function publicLoader(request=network.request) {
  return async (url,kind) => {
    try {
      const response=await request(url,{hosts:["instagram.com","www.instagram.com"],limit:1500000,timeout:7000});
      const html=response.raw.toString("utf8");
      const finalUrl=response.url||url;
      const status=unavailable(200,finalUrl,html,kind);
      if (status) return {status};
      if (instagram(finalUrl)?.url!==instagram(url)?.url) return {status:"unexpected_redirect",httpStatus:200};
      return {html,status:"",httpStatus:200};
    } catch(error) {
      const httpStatus=Number(error.message.match(/^HTTP_(\d+)$/u)?.[1])||0;
      return {status:unavailable(httpStatus,url,"",kind)|| (httpStatus>=500?"upstream_error":"transport_failed"),
        httpStatus,errorCode:/^[A-Z_\d]+$/u.test(error.code||error.message)?error.code||error.message:"NETWORK_ERROR"};
    }
  };
}

function postDocument(html,info,titleMatches) {
  const doc=network.parseDocument(html,info.url,{includeDetails:true});
  doc.socialCaption=info.caption;
  doc.exhibitionBody = cleanInstagramIntroduction(info.caption,titleMatches);
  const captionTitle=info.caption.split(/\r?\n/u).find(titleMatches);
  if (captionTitle) doc.headings=[captionTitle,...doc.headings];
  return {doc,captionTitle};
}

function cleanInstagramIntroduction(text,titleMatches=()=>false) {
  const noise=/^(?:[\s▪▫●○◆◇▶※📍📅🗓️⏰☎️🔗]+)?(?:전시\s*(?:명|기간|장소|시간)|관람\s*(?:기간|시간|요금)|참여\s*작가|문의(?:처)?|장소|기간|운영\s*시간|입장료|예약|관람\s*안내|이미지\s*제공|사진\s*제공|[Pp]hoto|[Cc]redit)\s*[:：|]/u;
  return String(text||"").split(/\r?\n/u).map(line=>line
    .replace(/(?:^|\s)[#＃][\p{L}\p{N}_-]+/gu," ")
    .replace(/(?:^|\s)@[a-z\d._]+/giu," ")
    .replace(/https?:\/\/\S+/giu,"").trim())
    .filter(line=>line&&!noise.test(line)&&!titleMatches(line)&&
      !/^[《〈「].+[》〉」]\s*(?:(?:프로젝트|기획|개인|단체)\s*)?전시\s*$/u.test(line)&&
      !/^(?:📍|📅|🗓️|⏰)|^\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2}[.\s~～–—\-\d/]*$/u.test(line)&&/[\p{L}\p{N}]/u.test(line)&&
      !/^(?:[\W_]+)?(?:프로필\s*링크|팔로우|좋아요|공유해|저장해|태그해|댓글로|많은 관심|자세한 내용은|링크는|인스타그램에서)/u.test(line))
    .join("\n").trim();
}

async function inspectPost(url,account,matcher,{load=publicLoader(),ocr}={}) {
  const fetched=await load(url,"post");
  if (fetched.status) return fetched;
  const info=metadata(fetched.html,url);
  const result={httpStatus:fetched.httpStatus,author:info.username,publishedAt:info.publishedAt,
    caption:info.caption.slice(0,20000),hasPoster:Boolean(info.poster),status:"metadata_unavailable"};
  const authorMismatch=info.authorConflict || info.username && account?.instagram_username && info.username!==account.instagram_username;
  if (info.caption) {
    try {
      const {doc}=postDocument(fetched.html,info,matcher.titleMatches);
      const match=matcher.compare(doc);
      result.match=match.evidence;
      result.original=cleanInstagramIntroduction(matcher.introduction(doc),matcher.titleMatches).slice(0,20000);
      result.status=match.state==="approval_candidate"&&info.username?"collection_success":"exhibition_mismatch";
    } catch {}
  }
  if(authorMismatch)result.status="author_mismatch";
  if (!authorMismatch && info.poster && ocr && account?.sns_verified && info.username===account.instagram_username &&
      !Object.values(result.match||{}).some(value=>value.match==="mismatch")) {
    try {
      const host=new URL(info.poster).hostname;
      if (!/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/iu.test(host)) throw Error("IMAGE_HOST");
      const image=await network.request(info.poster,{hosts:[host],limit:2500000,timeout:10000});
      const format=image.type.split(";")[0];
      if (!/^image\/(?:png|jpeg|webp)$/iu.test(format)) throw Error("IMAGE_TYPE");
      result.ocrStatus="ocr_failed";
      result.ocrReview=await ocr(image.raw,format,url);
      result.ocrStatus=result.ocrReview.status;
    } catch {result.ocrStatus ||= "image_unavailable";}
  }
  return result;
}

function createDiscovery({request=network.request}={}) {
  const profiles=new Map(),load=publicLoader(request);
  return async (account,{compare, titleMatches, introduction})=>{
    const profile=instagram(account.instagram_url);
    if (!account.sns_verified || profile?.kind!=="profile" || profile.username!==account.instagram_username)
      return {status:"account_unverified",discovered:0};
    const key=profile.username;
    if (!profiles.has(key)||Date.now()-profiles.get(key).at>3600000) {
      if (profiles.size>=100) profiles.delete(profiles.keys().next().value);
      profiles.set(key,{at:Date.now(),response:load(profile.url,"profile"),posts:new Map()});
    }
    const entry=profiles.get(key), response=await entry.response;
    if (response.status) return {...response,discovered:0};
    const posts=profilePosts(response.html);
    if (!posts.length) return {status:"profile_no_post_links",httpStatus:response.httpStatus,discovered:0,
      profileMetadata:/<meta[^>]+og:(?:title|description)/iu.test(response.html)};
    let status="metadata_unavailable";
    let imageReview;
    for (const url of posts) {
      if (!entry.posts.has(url)) entry.posts.set(url,load(url,"post"));
      const fetched=await entry.posts.get(url);
      if (fetched.status) {status=fetched.status;if (["rate_limited","login_required","access_blocked"].includes(status)) break;continue;}
      const info=metadata(fetched.html,url);
      if (!info.caption||!info.username) {status="metadata_unavailable";continue;}
      const {doc,captionTitle}=postDocument(fetched.html,info,titleMatches);
      if (info.username!==key) {status="exhibition_mismatch";continue;}
      const match=compare(doc);
      if (match.state!=="approval_candidate") {
        status="exhibition_mismatch";
        if (captionTitle && info.poster && !["title","venue","period"].some(k=>match.evidence?.[k]?.match==="mismatch"))
          imageReview ||= {...info,status:"image_review",discovered:posts.length};
        continue;
      }
      return {...info,status:"collection_success",discovered:posts.length,doc,original:cleanInstagramIntroduction(introduction(doc),titleMatches),method:"public_profile_links+public_post_metadata"};
    }
    return ["login_required","rate_limited","access_blocked"].includes(status) ?
      {status,discovered:posts.length} : imageReview || {status,discovered:posts.length};
  };
}

module.exports={instagram,splitChannels,register,accountForFacility,recordPost,recordApproval,profilePosts,metadata,unavailable,publicLoader,inspectPost,createDiscovery,cleanInstagramIntroduction};
