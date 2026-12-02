"use strict";
const social=require("../../server/backend/facility-social");
const {httpError}=require("../../server/backend/http");
const {cleanExhibitionDescription}=require("../../server/backend/exhibition-description");
const {browserInput}=require("./naver-auto");

function createSocialReview(db,{inspect=social.inspectPost,ocr}={}) {
  const context=event=>{
    const row=db.get(`SELECT e.fields,i.id AS facility_id,i.name AS facility,i.catalog_url,i.official_url
      FROM events e LEFT JOIN links l ON l.event_id=e.id LEFT JOIN institutions i ON i.id=l.institution_id WHERE e.id=?`,[event]);
    if(!row)return null;
    return {...row,...social.accountForFacility(db,row.facility_id)};
  };
  function list(event) {
    const info=context(event);
    if (!info) throw httpError(404,"전시를 찾지 못했습니다.");
    const {fields,...account}=info;
    const attempts=db.get("SELECT value,checked_at FROM gw_source_facts WHERE event_id=? AND field='social_collection'",[event]);
    const drafts=info.facility_id?db.all("SELECT * FROM facility_social_reviews WHERE event_id=? AND institution_id=? ORDER BY id DESC LIMIT 20",[event,info.facility_id]):[];
    const approved=info.facility_id?db.all(`SELECT p.*, json_extract(e.fields,'$.title.value') AS title, r.approved_at
      FROM facility_social_posts p JOIN events e ON e.id=p.event_id
      LEFT JOIN facility_social_reviews r ON r.event_id=p.event_id AND r.url=p.url
      WHERE p.institution_id=? AND p.approved=1 ORDER BY p.checked_at DESC LIMIT 30`,[info.facility_id]):[];
    const posters=db.all("SELECT id,source_url,status,result FROM gw_poster_reviews WHERE event_id=? ORDER BY id DESC LIMIT 10",[event])
      .map(item=>({...item,result:JSON.parse(item.result),decisions:db.all(`SELECT field,decision,approved_value,actor,decided_at
        FROM gw_poster_decisions WHERE review_id=? ORDER BY id`,[item.id])}));
    const currentFields=Object.fromEntries(Object.entries(JSON.parse(fields)).map(([key,item])=>[key,item.value]));
    currentFields.description=db.get("SELECT original FROM gw_verified_sources WHERE event_id=?",[event])?.original||currentFields.description;
    const sourcePost=social.instagram(db.get("SELECT source_url FROM gw_verified_sources WHERE event_id=?",[event])?.source_url);
    return {account,posters,currentFields,sourcePost:sourcePost?.kind==="post"?sourcePost.url:"",
      attempt:attempts?{...JSON.parse(attempts.value),checked_at:attempts.checked_at}:null,
      drafts:drafts.map(r=>({...r,inspection:JSON.parse(r.inspection)})),approved};
  }
  async function register(event,input) {
    const info=context(event);
    if (!info?.facility_id) throw httpError(409,"전시에 연결된 시설을 먼저 확인해 주세요.");
    const post=social.instagram(input.url);
    if (post?.kind!=="post") throw httpError(400,"인스타그램 개별 게시물 URL을 입력해 주세요.");
    const author=String(input.author||"").trim().replace(/^@/u,"").toLowerCase();
    if (author && !/^[a-z\d._]{1,30}$/u.test(author)) throw httpError(400,"인스타그램 계정명을 확인해 주세요.");
    db.run(`INSERT INTO facility_social_reviews(institution_id,event_id,url,manual_original,manual_author) VALUES(?,?,?,?,?)
      ON CONFLICT(event_id,url) DO UPDATE SET manual_original=excluded.manual_original,manual_author=excluded.manual_author
      WHERE approved_at='' AND institution_id=excluded.institution_id`,
      [info.facility_id,event,post.url,String(input.original||"").trim().slice(0,20000),author]);
    const draft=db.get("SELECT * FROM facility_social_reviews WHERE event_id=? AND url=?",[event,post.url]);
    if (draft.institution_id!==info.facility_id) throw httpError(409,"게시물의 시설 연결이 변경됐습니다.");
    const prior=JSON.parse(draft.inspection);
    const hours=["login_required","access_blocked","profile_not_found","post_deleted","private_account"].includes(prior.status)?168:24;
    if (!draft.approved_at && !(Date.now()-Date.parse(draft.checked_at)<hours*3600000)) {
      const started=new Date().toISOString();
      const claim=db.run("UPDATE facility_social_reviews SET checked_at=?,inspection=? WHERE id=? AND checked_at=? AND approved_at=''",
        [started,JSON.stringify({status:"inspection_pending"}),draft.id,draft.checked_at]);
      if (claim.changes) {
        let result;
        try {result=await inspect(post.url,info,browserInput(db,event,JSON.parse(info.fields)),{ocr});}
        catch {result={status:"inspection_failed"};}
        db.run("UPDATE facility_social_reviews SET inspection=? WHERE id=? AND checked_at=? AND approved_at=''",
          [JSON.stringify(result),draft.id,started]);
      }
    }
    const saved=db.get("SELECT approved_at,inspection,manual_original FROM facility_social_reviews WHERE id=?",[draft.id]);
    const check=JSON.parse(saved.inspection);
    const original=cleanExhibitionDescription(social.cleanInstagramIntroduction(saved.manual_original||check.original));
    if(!saved.approved_at && original &&
        !Object.values(check.match||{}).some(item=>item.match==="mismatch") &&
        (check.httpStatus===200 || ["collection_success","exhibition_mismatch"].includes(check.status)) &&
        !["post_deleted","post_not_found","private_account"].includes(check.status)){
      try {
        return {...approve(event,{id:draft.id,confirmed:true},original),published:true};
      } catch(error) {
        if(error.status!==409 && error.statusCode!==409)throw error;
        return {...list(event),publishError:error.message};
      }
    }
    return list(event);
  }
  function approve(event,input,directOriginal="") {
    if (input.confirmed!==true || !Number.isSafeInteger(input.id)) throw httpError(400,"전시와 작성 계정을 직접 확인해 주세요.");
    return db.tx(()=>{
      const info=context(event), draft=db.get("SELECT * FROM facility_social_reviews WHERE event_id=? AND id=?",[event,input.id]);
      if (!draft || draft.institution_id!==info?.facility_id || !directOriginal&&!info.sns_verified)
        throw httpError(409,"현재 시설의 공식 계정을 먼저 승인해 주세요.");
      if (draft.approved_at) return list(event);
      const check=JSON.parse(draft.inspection), author=check.author||draft.manual_author;
      if (!check.status||check.status==="inspection_pending")
        throw httpError(409,"공개 게시물 확인이 끝난 뒤 승인해 주세요.");
      if (!directOriginal&&(!author || author!==info.instagram_username ||
          draft.manual_author && draft.manual_author!==info.instagram_username ||
          Object.values(check.match||{}).some(item=>item.match==="mismatch") ||
          ["post_deleted","post_not_found","author_mismatch","private_account"].includes(check.status)))
        throw httpError(409,"작성 계정이나 전시 정보가 맞지 않거나, 공개 게시물 확인이 필요합니다.");
      if (db.get("SELECT 1 FROM facility_social_posts WHERE url=? AND event_id<>?",[draft.url,event]))
        throw httpError(409,"다른 전시에 이미 연결된 게시물입니다.");
      const previous=db.get("SELECT * FROM gw_verified_sources WHERE event_id=? AND verification='human_verified'",[event]);
      if (previous && social.instagram(previous.source_url)?.url!==draft.url)
        throw httpError(409,"이미 승인된 공식 출처가 있는 전시입니다.");
      const fields=JSON.parse(info.fields);
      const protectedDescription=db.get("SELECT 1 FROM changes WHERE event_id=? AND field='description' AND actor IN ('administrator','super-admin')",[event]);
      if(directOriginal&&(previous||protectedDescription||["administrator","super-admin"].includes(fields.description?.actor)))
        throw httpError(409,"기존 관리자 승인 출처 또는 직접 작성한 소개를 유지했어요.");
      const original=cleanExhibitionDescription(protectedDescription ? fields.description?.value :
        directOriginal || draft.manual_original || (check.status==="collection_success" ? check.original : ""));
      const now=new Date().toISOString();
      if (!previous) db.run(`INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at)
        VALUES(?,?,?,'human_verified',?) ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,
        source_url=excluded.source_url, verification=excluded.verification,verified_at=excluded.verified_at`,[event,original,draft.url,now]);
      social.recordPost(db,info.facility_id,event,{url:draft.url,username:author,publishedAt:check.publishedAt,
        method:directOriginal?"admin:direct_registration":check.status==="collection_success"?"admin:public_metadata":"admin:manual",
        status:check.status==="collection_success"?"collection_success":directOriginal?"published_from_admin_registration":"manual_confirmation"},true);
      db.run("UPDATE facility_social_reviews SET approved_at=? WHERE id=?",[now,draft.id]);
      return list(event);
    });
  }
  return {list,register,approve};
}

module.exports={createSocialReview};
