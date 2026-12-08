"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {openDatabase}=require("../database");
const {createCore}=require("../core");
const {createEvents}=require("../events");
const {createEasyDescription}=require("../easy-description");
const {createAccessibilityStore}=require("../accessibility-api");
const {todayKST}=require("../http");
const {decidePosterField}=require("../../../admin/backend/poster-decisions");

function setup(t) {
  const db=openDatabase(":memory:");t.after(()=>db.close());
  const core=createCore(db),event=core.merge("decision-test",{
    title:"기존 제목",region:"서울",genre:"전시",start:todayKST(),end:todayKST()
  },{});
  const evidence=Object.fromEntries(Object.entries({title:"포스터 제목",artist:"전만성",venue:"한빛미술관",artworkDescription:"종이 위에 숲을 그린 작품입니다.",introduction:"작가의 그림을 보는 전시입니다.",period:"2026-12-03 ~ 2026-12-12"}).map(([key,text])=>
    [key,{text,quote:text,box:[10,20,300,600],confidence:"high"}]));
  db.run("INSERT INTO gw_poster_reviews VALUES(?,?,?,?,?,?,?,?,?)",
    [1,event,"https://example.org/poster","test","image/jpeg",Buffer.from("image"),JSON.stringify({fields:evidence}),"pending_review","2026-12-02"]);
  const eventData=()=>JSON.parse(db.get("SELECT fields FROM events WHERE id=?",[event]).fields);
  return {db,core,event,eventData,decide:(field,decision,input={})=>decidePosterField(db,1,{field,decision,...input},"test-admin")};
}
test("approval applies only the selected field, preserves evidence and supports rollback without duplicates",t=>{
  const {db,eventData,decide}=setup(t);
  assert.throws(()=>decide("fee","approve"),/추출 근거/);
  assert.throws(()=>decide("title","approve"),/기존 값/);
  decide("title","reject");
  decide("artist","approve");
  assert.equal(eventData().artist.value,"전만성");
  assert.equal(eventData().title.value,"기존 제목");
  assert.throws(()=>decide("artist","approve"),/이미 승인/);
  decide("artist","cancel");
  assert.equal(eventData().artist,undefined);
  assert.deepEqual(db.all("SELECT decision FROM gw_poster_decisions ORDER BY id").map(r=>r.decision),["reject","approve","cancel"]);
  assert.equal(db.get("SELECT status FROM gw_poster_reviews").status,"pending_review");
});
test("poster venue and artwork description can be approved independently of the official original",t=>{
  const {db,core,event,eventData,decide}=setup(t);
  core.saveVerifiedOriginal(event,"공식 홈페이지에 있는 전시 소개입니다.","https://example.org/detail","human_verified");
  const official=db.get("SELECT * FROM gw_verified_sources WHERE event_id=?",[event]);
  assert.deepEqual(decide("venue","approve").changed,["venue"]);
  assert.deepEqual(decide("artworkDescription","approve").changed,["artworkDescription"]);
  assert.equal(eventData().venue.value,"한빛미술관");
  assert.equal(eventData().artworkDescription.source.kind,"approved_poster_ocr");
  assert.equal(eventData().description,undefined);
  assert.deepEqual(db.get("SELECT * FROM gw_verified_sources WHERE event_id=?",[event]),official);
  decide("artworkDescription","cancel");
  assert.equal(eventData().artworkDescription,undefined);
});
test("a protected date rolls back the entire period and protects the approved original",t=>{
  const {db,event,eventData,decide}=setup(t);
  const fields=eventData();fields.end.actor="super-admin";
  db.run("UPDATE events SET fields=? WHERE id=?",[JSON.stringify(fields),event]);
  db.run("INSERT INTO gw_verified_sources VALUES(?,?,?,?,?)",[event,"기존 승인 원문은 유지합니다.","https://example.org","human_verified","2026-12-01"]);
  assert.throws(()=>decide("period","approve",{confirmConflict:true,expected:{start:fields.start.value,end:fields.end.value}}),/보호/);
  assert.throws(()=>decide("introduction","approve"),/기존 공식 원문/);
  assert.deepEqual(eventData(),fields);
  assert.equal(db.get("SELECT count(*) n FROM gw_poster_decisions").n,0);
});
test("approved poster introduction is a separate source and preserves hand-written easy text",async t=>{
  const {db,core,event,decide}=setup(t);
  db.run("INSERT INTO gw_worker_explanations VALUES(?,?,?,?)",[event,"worker","기존 쉬운 글이에요.","2026-12-01"]);
  const events=createEvents(db,createAccessibilityStore(db)),easy=createEasyDescription(core,events);
  assert.deepEqual(decide("introduction","approve").changed,["description"]);
  assert.equal(events.easySource(event).descriptionText,"작가의 그림을 보는 전시입니다.");
  assert.equal(events.easySource(event).fields.description.source.kind,"approved_poster_ocr");
  assert.equal(await easy.generateAutomatic(event),"worker_explanation");
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation,"기존 쉬운 글이에요.");
});

test("approved introduction is judged by AI with the MCP policy before automated easy generation",async t=>{
  const {db,core,event,decide}=setup(t);
  const {config}=require("../config"), prior=config.aiKey;
  config.aiKey="fixture";t.after(()=>{config.aiKey=prior;});
  let calls=0;
  const seen=[];
  const ai={easyDescription:async facts=>{calls++;assert.equal(facts.description,"작가의 그림을 보는 전시입니다.");return "그림을 볼 수 있어요."; },
    judgeSourceUsage:require("./source-judge-fixture").fakeJudge(()=>"needs_review",seen)};
  const events=createEvents(db,createAccessibilityStore(db)),easy=createEasyDescription(core,events,undefined,ai);
  assert.deepEqual(decide("artist","approve").changed,["artist"]);
  assert.equal(await easy.generateAutomatic(event),"source_missing");
  assert.equal(calls,0);
  assert.deepEqual(decide("introduction","approve").changed,["description"]);
  // 공공누리 유형이 없다고 바로 보류하지 않고 AI가 판단한다. 포스터 OCR 글이라는 출처 정보가 AI에 전달된다.
  assert.equal(await easy.generateAutomatic(event),"ai_review");
  assert.equal(seen[0].source.channel,"poster_ocr");
  assert.equal(calls,0);
  easy.allowSource(event,"https://example.org/terms");
  assert.equal(await easy.generateAutomatic(event),"api_success");
  assert.equal(easy.cachedText(event),"그림을 볼 수 있어요.");
  assert.equal(await easy.generateAutomatic(event),"cached_result");
  assert.equal(calls,1);
});

test("OCR paragraphs can be approved, cancelled and rejected without changing exhibition data",t=>{
  const {db,eventData,decide}=setup(t);
  const before=eventData();
  const paragraph={id:"paragraph:1",text:"이미지에서 확인한 전시 소개",quote:"이미지에서 확인한 전시 소개",
    confidence:"medium",box:[0,10,900,100]};
  db.run("UPDATE gw_poster_reviews SET result=json_set(result,'$.paragraphs',json(?)) WHERE id=1",
    [JSON.stringify([paragraph])]);
  assert.throws(()=>decide("paragraph:2","approve"),/추출 근거/);
  assert.deepEqual(decide("paragraph:1","approve").changed,[]);
  assert.deepEqual(eventData(),before);
  decide("paragraph:1","cancel");
  decide("paragraph:1","reject");
  assert.deepEqual(db.all("SELECT decision FROM gw_poster_decisions ORDER BY id").map(r=>r.decision),
    ["approve","cancel","reject"]);
  assert.deepEqual(eventData(),before);
});

test("approved official image intro becomes a separate candidate and cancellation withdraws it",t=>{
  const {db,core,event,eventData,decide}=setup(t);
  const original="기존 공식 홈페이지의 전시 소개 문구는 그대로 보존합니다.";
  core.saveVerifiedOriginal(event,original,"https://example.org/detail","human_verified");
  const before=eventData();
  const text="이번 전시는 도시의 기억을 살펴봅니다. 지도와 그림을 통해 시간의 흐름을 표현합니다.";
  const paragraph={id:"paragraph:1",label:"전시 소개 · 돈의문",text,quote:text,box:[0,10,900,100]};
  db.run("UPDATE gw_poster_reviews SET result=json_set(result,'$.paragraphs',json(?),'$.imageUrl',?) WHERE id=1",
    [JSON.stringify([paragraph]),"https://example.org/image.jpg"]);
  assert.equal(decide("paragraph:1","approve").originalLinked,true);
  const originals=require("../korean-originals");
  const candidate=originals.originalsFor(db,event)[0];
  assert.equal(candidate.evidence.kind,"official_image_ocr");
  assert.equal(candidate.approved_at,null);
  assert.deepEqual(eventData(),before);
  assert.equal(originals.approveKoreanOriginal(db,event,before,{sourceUrl:candidate.source_url,
    bodyHash:candidate.body_hash,channel:candidate.channel}),true);
  decide("paragraph:1","cancel");
  assert.equal(originals.approvedKoreanOriginal(db,event,before),undefined);
  assert.equal(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?",[event]).original,original);
});
