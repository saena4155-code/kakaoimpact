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
const {fakeJudge}=require("./source-judge-fixture");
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
  const calls=[],judged=[];
  // 블로그 원문은 운영 계정 확인 근거가 없어 AI가 "추가 확인 필요"로 판단하는 경우를 흉내 낸다.
  const easy=createEasyDescription(core,events,undefined,{easyDescription:async facts=>{
    calls.push(facts.description);return "그림을 볼 수 있어요.";
  },judgeSourceUsage:fakeJudge(()=>"needs_review",judged),translateOriginal:async text=>"번역: "+text.slice(0,10)});
  function add(channel,original,url,approved=false,status="verified") {
    const fields=events.easySource(id).fields,bodyHash=createHash("sha256").update(original).digest("hex");
    db.run("INSERT INTO gw_exhibition_originals VALUES(?,?,?,?,?,?,?,?,?)",
      [id,url,bodyHash,channel,"ko",original,status,JSON.stringify({eventKey:fingerprint(fields)}),today]);
    const input={channel,sourceUrl:url,bodyHash};
    if (approved) assert.equal(approveKoreanOriginal(db,id,fields,input),true);
    return input;
  }
  return {db,easy,id,calls,events,add,today,judged};
}

test("verified Korean text needs admin approval and an AI usage judgment or admin permission before generation",async t=>{
  const {db,easy,id,calls,events,add,judged}=fixture(t);
  // 승인 전 블로그 글은 쓰지 않는다. 영어 원문은 출처가 확인돼 있으므로 생성 대상이다(아래 영어 원문 테스트).
  const item=add("blog",blog,"https://blog.naver.com/official/1");
  easy.allowSource(id,permission);
  assert.equal(easy.participantExplanation(id).status,"not_generated");
  assert.equal(approveKoreanOriginal(db,id,events.easySource(id).fields,item),true);
  // 한국어 원문이 승인되면 그 원문으로 바뀐다. 공공누리 유형이 없다고 보류하지 않고 AI가 먼저 판단한다.
  assert.equal(easy.participantExplanation(id).status,"not_generated");
  const held=(await easy.generate(id))[1];
  assert.equal(held.code,"SOURCE_USAGE_REVIEW");
  assert.equal(judged.at(-1).source.channel,"blog");
  assert.equal(judged.at(-1).source.official_account_verified,false);
  assert.equal(easy.participantExplanation(id).status,"permission_review");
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
  assert.equal((await easy.generate(id))[1].code,"SOURCE_USAGE_REVIEW");
  easy.allowSource(id,permission);
  assert.equal((await easy.generate(id))[0],200);
  add("website",website,"https://museum.example/replacement",true);
  assert.equal(easy.participantExplanation(id).text,"");
  assert.equal((await easy.generate(id))[1].code,"SOURCE_USAGE_REVIEW");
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

test("English original goes through the same MCP judgment, then translation, then easy Korean",async t=>{
  const {easy,id,calls,judged,db}=fixture(t);
  const held=(await easy.generate(id))[1];
  assert.equal(held.code,"SOURCE_USAGE_REVIEW");
  assert.equal(judged.at(-1).source.language,"en");
  assert.equal(judged.at(-1).original_text,english);
  assert.equal(calls.length,0);
  easy.allowSource(id,permission);
  const made=await easy.generate(id);
  assert.equal(made[0],200);
  assert.equal(made[1].usageJudgment.sourceLanguage,"en");
  assert.deepEqual(calls,["번역: "+english.slice(0,10)]);
  const rows=db.all("SELECT admin_terms,decision,translation,cache_key FROM gw_easy_source_judgments ORDER BY admin_terms");
  assert.deepEqual(rows.map(row=>[row.admin_terms,row.decision]),[["","needs_review"],["explicit","needs_review"]]);
  assert.equal(rows[1].translation,"번역: "+english.slice(0,10));
  assert.ok(rows[1].cache_key);
});
