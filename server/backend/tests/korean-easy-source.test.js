"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {openDatabase}=require("../database");
const {createCore}=require("../core");
const {createEvents}=require("../events");
const {createEasyDescription}=require("../easy-description");
const {approveKoreanOriginal}=require("../korean-originals");
const {fingerprint}=require("../../../admin/backend/naver-search");
const {config}=require("../config");
const {todayKST}=require("../http");
const english="An exhibition about paintings collected in several European galleries.";
const blog="이번 전시는 바다 그림을 모았습니다. 여러 화가가 그린 풍경을 볼 수 있습니다.";
const website="이번 전시는 숲 그림을 모았습니다. 숲을 그린 여러 화가의 그림을 소개합니다.";
const permission="https://museum.example/terms";

function fixture(t,body=english) {
  const db=openDatabase(":memory:"), prior={aiKey:config.aiKey,model:config.model,backgroundAiDaily:config.backgroundAiDaily,backgroundEasyConcurrency:config.backgroundEasyConcurrency};
  Object.assign(config,{aiKey:"fixture",model:"fixture",backgroundAiDaily:10,backgroundEasyConcurrency:1});
  t.after(()=>{Object.assign(config,prior);db.close();});
  const core=createCore(db),events=createEvents(db),today=todayKST();
  const id=core.merge("korean-easy",{title:"작품 전시",genre:"전시",region:"서울",venue:"미술관",start:today,end:today},{provider:"fixture"});
  core.saveVerifiedOriginal(id,body,"https://museum.example/legacy","human_verified");
  const calls=[];
  const easy=createEasyDescription(core,events,undefined,{easyDescription:async facts=>{
    calls.push(facts.description);return "그림을 볼 수 있어요.";
  }});
  function add(channel,original,url,approved=false,status="verified") {
    const fields=events.easySource(id).fields,bodyHash=createHash("sha256").update(original).digest("hex");
    db.run("INSERT INTO gw_exhibition_originals VALUES(?,?,?,?,?,?,?,?,?)",
      [id,url,bodyHash,channel,"ko",original,status,JSON.stringify({eventKey:fingerprint(fields)}),today]);
    const input={channel,sourceUrl:url,bodyHash};
    if (approved) assert.equal(approveKoreanOriginal(db,id,fields,input),true);
    return input;
  }
  return {db,easy,id,calls,events,add,today};
}

test("verified Korean text needs admin approval and independent usage permission before generation",async t=>{
  const {db,easy,id,calls,events,add}=fixture(t);
  easy.allowSource(id,permission);
  const item=add("blog",blog,"https://blog.naver.com/official/1");
  assert.equal(easy.participantExplanation(id).status,"source_missing");
  assert.equal((await easy.generate(id))[0],422);
  assert.equal(approveKoreanOriginal(db,id,events.easySource(id).fields,item),true);
  assert.equal(easy.participantExplanation(id).status,"permission_review");
  assert.equal((await easy.generate(id))[1].code,"SOURCE_PERMISSION_REQUIRED");
  assert.equal(calls.length,0);
  easy.allowSource(id,permission);
  assert.equal(easy.queueAutomatic(id),true);
  assert.equal(easy.participantExplanation(id).status,"generation_pending");
  assert.equal(await easy.generateAutomatic(id),"api_success");
  assert.equal(easy.participantExplanation(id).text,"그림을 볼 수 있어요.");
  assert.deepEqual(calls,[blog]);
  assert.equal(events.easySource(id).descriptionText,english);
});

test("website wins over blog and changing the selected URL or body does not reuse the former version",async t=>{
  const {db,easy,id,calls,add}=fixture(t);
  add("blog",blog,"https://blog.naver.com/official/1",true);
  easy.allowSource(id,permission);
  assert.equal((await easy.generate(id))[0],200);
  add("website",website,"https://museum.example/new",true);
  assert.equal(easy.participantExplanation(id).text,"");
  assert.equal((await easy.generate(id))[1].code,"SOURCE_PERMISSION_REQUIRED");
  easy.allowSource(id,permission);
  assert.equal((await easy.generate(id))[0],200);
  add("website",website,"https://museum.example/replacement",true);
  assert.equal(easy.participantExplanation(id).text,"");
  assert.equal((await easy.generate(id))[1].code,"SOURCE_PERMISSION_REQUIRED");
  easy.allowSource(id,permission);
  assert.equal((await easy.generate(id))[1].cached,false);
  assert.deepEqual(calls,[blog,website,website]);
  assert.equal(db.get("SELECT count(*) n FROM gw_easy_ai_cache").n,3);
});

test("an unrelated or outdated Korean candidate cannot displace a valid legacy cache",async t=>{
  const {db,easy,id,add,events}=fixture(t,blog);
  easy.allowSource(id,permission);
  assert.equal((await easy.generate(id))[0],200);
  easy.recordPermission(id,"unconfirmed",permission);
  const item=add("website",website,"https://museum.example/mismatch",false,"manual_review");
  assert.equal(approveKoreanOriginal(db,id,events.easySource(id).fields,item),false);
  assert.equal(easy.participantExplanation(id).text,"그림을 볼 수 있어요.");
});
