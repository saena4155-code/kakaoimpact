"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {evidence,createPosterReview,collectPosterEvidence}=require("../poster-ocr");
const {openDatabase}=require("../database");
const {createCore}=require("../core");

test("poster evidence rejects invented values, absent quotes and out-of-image coordinates",()=>{
 const result=evidence({
  title:{text:"예술 Art",quote:"예술\nArt",box:[1,2,500,600],confidence:"high"},
  period:{text:"12월 2일",quote:"12월 20일",box:[1,2,500,600],confidence:"high"},
  fee:{text:"무료",quote:"무료",box:[1,2,2000,600],confidence:"high"},
  hours:{text:"미기재",quote:"미기재",box:[1,2,500,600],confidence:"high"},
 });
 assert.equal(result.title.text,"예술 Art");
 for(const key of ["period","fee","hours","phone"])assert.equal(result[key],null);
});

test("poster originals and pending evidence stay separate from approved exhibition content",async t=>{
 const db=openDatabase(":memory:");t.after(()=>db.close());
 const core=createCore(db),id=core.merge("poster",{title:"포스터 전시",description:"기존 전시 원문입니다."},{});
 const event=db.get("SELECT fields FROM events WHERE id=?",[id]).fields;
 const raw=Buffer.from("fixture bytes"), source="https://official.example/poster";
 let calls=0;
 const review=createPosterReview(core,{prepare:async()=>({width:600,height:900,variants:[raw.toString("base64")]}),
 read:async ()=>{calls++;return {artist:{text:"김작가",quote:"작가 김작가",box:[20,10,200,60],confidence:"medium"}};}});
 const outcome=await review(id,source,raw,"image/jpeg","https://official.example/image.jpg");
 assert.equal(outcome.status,"pending_review");
 assert.equal(outcome.fields.artist.text,"김작가");
 assert.equal(outcome.imageUrl,"https://official.example/image.jpg");
 assert.deepEqual(Buffer.from(db.get("SELECT image FROM gw_poster_reviews WHERE id=?",[outcome.id]).image),raw);
 assert.equal(db.get("SELECT fields FROM events WHERE id=?",[id]).fields,event);
 await review(id,source,raw,"image/jpeg");
 assert.equal(calls,1);
});

test("official poster acquisition distinguishes missing, inaccessible and invalid images",async()=>{
 const source="https://official.example/detail";
 const review=()=>({status:"ocr_failed"});
 assert.equal(await collectPosterEvidence("ev",source,["https://other.example/image.jpg"],review),"source_unconfirmed");
 assert.equal(await collectPosterEvidence("ev",source,["/poster.jpg"],review,async()=>{throw Error("HTTP_404");}),"image_fetch_failed");
 assert.equal(await collectPosterEvidence("ev",source,["/poster.jpg"],review,async()=>({type:"text/html"})),"image_invalid");
 assert.equal(await collectPosterEvidence("ev",source,["/poster.jpg"],review,
  async()=>({type:"image/jpeg",raw:Buffer.from("fixture"),url:"https://official.example/poster.jpg"})),"ocr_failed");
});
