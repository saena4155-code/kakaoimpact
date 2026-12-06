"use strict";
const {createHash}=require("node:crypto");
const {publicExhibitionUrl}=require("../../server/backend/exhibition-url");
const {languageOf}=require("../../server/backend/korean-originals");
const {fingerprint}=require("./naver-search");
const {httpError}=require("../../server/backend/http");
const {validDate}=require("../../server/backend/core");
const {cleanExhibitionDescription}=require("../../server/backend/exhibition-description");
const {normalizeExhibitionPhone}=require("../../server/backend/exhibition-phone");

const KEYS={title:["title"],artist:["artist"],period:["start","end"],venue:["venue"],fee:["price"],hours:["hours"],
  phone:["phone"],introduction:["description"],artworkDescription:["artworkDescription"]};
const decode=value=>JSON.parse(value||"{}");
const same=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
const absent=value=>!String(value??"").trim()||/^(?:정보\s*미확인|미확인|미정|[-–—])$/u.test(String(value).trim());

function decidePosterField(db,id,input,actor) {
  const field=input.field;
  const paragraph=typeof field==="string" && /^paragraph:[1-9]\d{0,3}$/u.test(field);
  const keys=paragraph?[]:Object.hasOwn(KEYS,field)?KEYS[field]:null;
  if (!keys||!["approve","reject","cancel"].includes(input.decision)) throw httpError(400,"항목과 처리 방식을 확인해 주세요.");
  return db.tx(()=>{
    const row=db.get("SELECT p.*,e.fields FROM gw_poster_reviews p JOIN events e ON e.id=p.event_id WHERE p.id=?",[id]);
    if (!row) throw httpError(404,"포스터 검토 기록을 찾지 못했습니다.");
    const result=decode(row.result);
    const evidence=paragraph?result.paragraphs?.find(item=>item.id===field):result.fields?.[field];
    if (!evidence?.text) throw httpError(400,"추출 근거가 있는 항목만 처리할 수 있습니다.");
    const last=db.get("SELECT * FROM gw_poster_decisions WHERE review_id=? AND field=? ORDER BY id DESC LIMIT 1",[id,field]);
    const fields=decode(row.fields), previous={}, applied={};
    const date=new Date().toISOString();
    let approved=null;
    if (input.decision==="approve") {
      if (last?.decision==="approve") throw httpError(409,"이미 승인된 항목입니다.");
      approved=String(input.value??evidence.text).trim();
      const prose = paragraph || field==="introduction" || field==="artworkDescription";
      if (prose && !paragraph) approved=cleanExhibitionDescription(approved);
      if (field==="phone") approved=normalizeExhibitionPhone(approved);
      if (absent(approved)||approved.length>(prose?20000:300)) throw httpError(400,"승인할 내용을 확인해 주세요.");
      const values=field==="period"?approved.split(/\s*[~～]\s*/u):[approved];
      if (field==="period"&&(values.length!==2||!values.every(validDate)||values[0]>values[1]))
        throw httpError(400,"기간은 YYYY-MM-DD ~ YYYY-MM-DD 형식으로 입력해 주세요.");
      const official=db.get("SELECT original,verification FROM gw_verified_sources WHERE event_id=?",[row.event_id]);
      if (field==="introduction" && !absent(official?.original) && official.original!==approved)
        throw httpError(409,"기존 공식 원문이 있습니다. OCR 소개를 덮어쓸 수 없습니다.");
      for(const [index,key] of keys.entries()){
        const old=fields[key], value=values[index];
        if(old?.value===value || field==="introduction"&&official?.original===value)continue;
        if (["administrator","super-admin"].includes(old?.actor) || db.get(
          "SELECT 1 FROM changes WHERE event_id=? AND field=? AND actor IN ('administrator','super-admin') LIMIT 1",[row.event_id,key]))
          throw httpError(409,"관리자가 직접 입력한 값이 보호되어 있습니다.");
        if (!absent(old?.value) && (input.confirmConflict!==true || !same(input.expected?.[key],old.value)))
          throw httpError(409,"기존 값과 다릅니다. 두 값을 직접 비교한 뒤 변경을 확인해 주세요.","POSTER_CONFLICT");
        previous[key]=old??null;
        applied[key]={value,actor:"poster-ocr",source:{kind:"approved_poster_ocr",posterId:id,url:row.source_url},checkedAt:date};
        fields[key]=applied[key];
      }
    } else if (input.decision==="cancel") {
      if(last?.decision!=="approve")throw httpError(409,"취소할 승인이 없습니다.");
      for(const [key,value] of Object.entries(decode(last.applied_fields))){
        if(!same(fields[key],value))throw httpError(409,"승인 이후 값이 변경되어 자동으로 되돌릴 수 없습니다.");
        const old=decode(last.previous_fields)[key];
        previous[key]=fields[key];applied[key]=old??null;
        if(old)fields[key]=old;else delete fields[key];
      }
    } else if(last?.decision==="approve" || last?.decision==="reject") {
      throw httpError(409,"이미 처리된 항목입니다. 승인한 항목은 먼저 승인 취소해 주세요.");
    }
    let originalLinked=false;
    if (paragraph && (evidence.kind==="exhibition_intro" || /^전시 소개(?:\s*·|$)/u.test(evidence.label || ""))) {
      const page=publicExhibitionUrl(row.source_url), image=publicExhibitionUrl(result.imageUrl);
      if (input.decision==="approve") {
        if (!page || !image || new URL(page).origin!==new URL(image).origin ||
            !row.image?.length || languageOf(approved)!=="ko" || approved.includes("[판독 확인 필요]"))
          throw httpError(400,"공식 이미지와 한국어 문단을 대조하고 판독 표시를 정리해 주세요.");
        const hash=createHash("sha256").update(approved).digest("hex");
        const metadata={contentType:"exhibition_intro",kind:"official_image_ocr",eventKey:fingerprint(fields),
          reviewId:id,paragraph:field,pageUrl:page,imageHash:row.image_hash,box:evidence.box};
        const candidate=db.run(`INSERT INTO gw_exhibition_originals VALUES(?,?,?,'other','ko',?,'verified',?,?)
          ON CONFLICT(event_id,source_url,body_hash,channel) DO UPDATE SET
          status='verified',evidence=excluded.evidence,checked_at=excluded.checked_at
          WHERE json_extract(gw_exhibition_originals.evidence,'$.reviewId')=?
            AND json_extract(gw_exhibition_originals.evidence,'$.paragraph')=?`,
          [row.event_id,image,hash,approved,JSON.stringify(metadata),date,id,field]);
        originalLinked=!!candidate.changes;
      } else if (input.decision==="cancel") {
        db.run(`UPDATE gw_exhibition_originals SET status='manual_review'
          WHERE event_id=? AND channel='other' AND source_url=? AND body_hash=?
          AND json_extract(evidence,'$.reviewId')=? AND json_extract(evidence,'$.paragraph')=?`,
          [row.event_id,image,createHash("sha256").update(last.approved_value).digest("hex"),id,field]);
      }
    }
    if(Object.keys(applied).length) {
      db.run("UPDATE events SET fields=? WHERE id=?",[JSON.stringify(fields),row.event_id]);
      for(const key of Object.keys(applied))db.run(
        "INSERT INTO changes(event_id,field,old_value,new_value,source,actor,created) VALUES(?,?,?,?,?,?,?)",
        [row.event_id,key,JSON.stringify(previous[key]),JSON.stringify(applied[key]),JSON.stringify({posterId:id,decision:input.decision}),"poster-ocr",date]);
    }
    db.run(`INSERT INTO gw_poster_decisions(review_id,event_id,field,decision,extracted,approved_value,previous_fields,applied_fields,actor,decided_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`,[id,row.event_id,field,input.decision,JSON.stringify(evidence),approved,JSON.stringify(previous),JSON.stringify(applied),actor,date]);
    return {eventId:row.event_id,changed:Object.keys(applied),...(originalLinked?{originalLinked:true}:{})};
  });
}

module.exports={decidePosterField};
