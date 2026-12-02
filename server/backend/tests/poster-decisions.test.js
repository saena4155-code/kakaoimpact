"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {openDatabase}=require("../database");
const {createCore}=require("../core");
const {createEvents}=require("../events");
const {createEasyDescription}=require("../easy-description");
const {createAccessibilityStore}=require("../accessibility-api");
const {decidePosterField}=require("../../../admin/backend/poster-decisions");

function setup(t) {
  const db=openDatabase(":memory:");t.after(()=>db.close());
  const core=createCore(db),event=core.merge("decision-test",{title:"기존 제목",start:"2026-12-01",end:"2026-12-10"},{});
  const evidence=Object.fromEntries(Object.entries({title:"포스터 제목",artist:"전만성",introduction:"작가의 그림을 보는 전시입니다.",period:"2026-12-03 ~ 2026-12-12"}).map(([key,text])=>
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
  assert.equal(decide("introduction","approve").generate,true);
  assert.equal(events.easySource(event).descriptionText,"작가의 그림을 보는 전시입니다.");
  assert.equal(events.easySource(event).fields.description.source.kind,"approved_poster_ocr");
  assert.equal(await easy.generateApprovedPoster(event),"preserved");
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation,"기존 쉬운 글이에요.");
});

test("approved introduction generates one guide-checked easy candidate only when no text exists",async t=>{
  const {db,core,event,decide}=setup(t);
  const {config}=require("../config"), prior=config.aiKey;
  config.aiKey="fixture";t.after(()=>{config.aiKey=prior;});
  let calls=0;
  const ai={easyDescription:async facts=>{calls++;assert.equal(facts.description,"작가의 그림을 보는 전시입니다.");return "그림을 볼 수 있어요."; }};
  const events=createEvents(db,createAccessibilityStore(db)),easy=createEasyDescription(core,events,undefined,ai);
  assert.equal(decide("artist","approve").generate,false);
  assert.equal(await easy.generateApprovedPoster(event),"preserved");
  assert.equal(calls,0);
  assert.equal(decide("introduction","approve").generate,true);
  assert.equal(await easy.generateApprovedPoster(event),"generated");
  assert.equal(easy.cachedText(event),"그림을 볼 수 있어요.");
  assert.equal(await easy.generateApprovedPoster(event),"preserved");
  assert.equal(calls,1);
});
