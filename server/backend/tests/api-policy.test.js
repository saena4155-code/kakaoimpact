"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { config } = require("../config");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createWorker } = require("../worker");
const { createCultureAPI } = require("../culture-api");
const { apiError, background, classify, resumeProvider, trackedRequest } = require("../api-policy");

test("설정 대기, 권한 검토, 공급자 한도 시각, 백오프와 완료 후 시도 기록", async t => {
  const db = openDatabase(":memory:");
  const previous = config.apiKey;
  config.apiKey = "";
  t.after(() => { config.apiKey = previous; db.close(); });
  const core = createCore(db);
  const responses = [
    Error("HTTP_403"),
    apiError("HTTP_429", "culture", Date.now()+180000),
    Object.assign(Error("sensitive fixture"), { code:"ECONNRESET" }),
    { raw:"<response><resultCode>00</resultCode><totalCount>0</totalCount></response>" },
  ];
  let calls = 0;
  const api = createCultureAPI(core, async () => {
    calls++;
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  });
  const worker = createWorker(core,api,{});
  assert.equal(worker.schedule("", "서울").queued.length,1);
  const job = () => db.get("SELECT * FROM jobs WHERE kind='sync'");
  await worker.processOne();
  assert.deepEqual([job().status,job().attempts,calls],["config_wait",0,0]);
  assert.equal(worker.schedule("", "서울").duplicates.length,1);
  assert.equal(await worker.processOne(),false);
  config.apiKey = "fixture";
  await worker.processOne();
  assert.deepEqual([job().status,job().attempts,calls],["admin_review",0,1]);
  assert.equal(await worker.processOne(),false);
  assert.equal(resumeProvider(db,"culture"),1);
  await worker.processOne();
  assert.deepEqual([job().status,job().attempts,calls],["retry",0,2]);
  assert.ok(job().next_at >= Date.now()/1000 + 170);
  assert.equal(await worker.processOne(),false);
  let clock = job().next_at*1000+1;
  t.mock.method(Date,"now",() => clock);
  await worker.processOne();
  assert.deepEqual([job().status,job().attempts,job().last_error],["retry",1,"NETWORK_ERROR"]);
  assert.ok(job().next_at >= clock/1000+60);
  clock = job().next_at*1000+1;
  await worker.processOne();
  assert.equal(job().status,"done");
  assert.equal(job().last_error,null);
  const outcomes = db.all("SELECT outcome,error_code FROM gw_job_attempts ORDER BY id");
  assert.deepEqual(outcomes.map(row=>row.error_code),
    ["DATA_SERVICE_KEY_MISSING","HTTP_403","HTTP_429","NETWORK_ERROR",null]);
  assert.equal(outcomes.at(-1).outcome,"api_success");
  const totals = db.get("SELECT SUM(requests) requests,SUM(successes) successes,SUM(failures) failures,SUM(rate_limited) rate_limited FROM gw_api_metrics");
  assert.deepEqual({ ...totals },{ requests:4,successes:1,failures:3,rate_limited:1 });
  assert.equal(classify(Error("HTTP_503")).type,"transient");
  assert.equal(classify(Error("HTTP_400")).type,"permanent");
});

test("백그라운드 AI 예산은 직접 요청에서 사용하지 않고 실제 호출만 집계한다", async t => {
  const db = openDatabase(":memory:");
  const previous = config.backgroundAiDaily;
  t.after(() => { config.backgroundAiDaily=previous; db.close(); });
  let calls=0;
  const send=async () => ++calls;
  config.backgroundAiDaily=0;
  await assert.rejects(background.run(true,()=>trackedRequest(db,"openai",send)),/AI_BACKGROUND_BUDGET_NOT_CONFIGURED/);
  config.backgroundAiDaily=1;
  await background.run(true,()=>trackedRequest(db,"openai",send));
  await assert.rejects(background.run(true,()=>trackedRequest(db,"openai",send)),/AI_BACKGROUND_DAILY_LIMIT/);
  await trackedRequest(db,"openai",send);
  assert.equal(calls,2);
  assert.deepEqual(db.all("SELECT traffic,requests FROM gw_api_metrics ORDER BY traffic").map(row=>[row.traffic,row.requests]),
    [["background",1],["interactive",1]]);
});

test("네이버 웹·지역 검색의 인증 보류는 분리하며 기존 일일 100회 제한을 공유한다", async t => {
  const db = openDatabase(":memory:");
  const naver = require("../../../admin/backend/naver-search");
  const saved = { naverId:config.naverId, naverSecret:config.naverSecret };
  Object.assign(config,{ naverId:"fixture",naverSecret:"fixture" });
  t.after(() => { Object.assign(config,saved); db.close(); });
  let calls=0;
  t.mock.method(require("../network"),"request",async url => {
    calls++;
    if (new URL(url).pathname.endsWith("/local")) throw Error("HTTP_401");
    return { raw:Buffer.from('{"items":[]}') };
  });
  await assert.rejects(naver.lookupPlaces("fixture",db),/HTTP_401/);
  await assert.rejects(naver.lookupPlaces("fixture",db),/API_AUTH_ERROR/);
  assert.deepEqual(await naver.lookup("fixture","","",db),[]);
  assert.equal(calls,2);
  db.run("INSERT INTO events(id,seq,fields,created) VALUES('naver-test','fixture','{}','fixture')");
  for (let i=0;i<100;i++) assert.equal(naver.reserve(db,"naver-test"),true);
  assert.equal(naver.reserve(db,"naver-test"),false);
  assert.equal(naver.usageToday(db),100);
});

test("네이버 웹 검색 401은 대상 사이트 오류와 별도로 기록한다",async t=>{
  const db=openDatabase(":memory:");
  const naver=require("../../../admin/backend/naver-search");
  const saved={naverId:config.naverId,naverSecret:config.naverSecret};
  Object.assign(config,{naverId:"test-id",naverSecret:"test-secret"});
  t.after(()=>{Object.assign(config,saved);db.close();});
  db.run("INSERT INTO events(id,seq,fields,created) VALUES('event401','fixture','{}','fixture')");
  t.mock.method(require("../network"),"request",async(value,{onResponse})=>{
    const url=new URL(value);
    onResponse({initialUrl:url.origin+url.pathname,finalUrl:url.origin+url.pathname,redirects:[],
      status:401,contentType:"application/json",wwwAuthenticate:true,method:"GET"});
    throw Error("HTTP_401");
  });
  await assert.rejects(naver.searchEvent(db,"event401",{title:{value:"fixture"}}),/HTTP_401/);
  const stored=db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='naver_request_diagnostic'",["event401"]).value;
  const diagnostic=JSON.parse(stored);
  assert.equal(diagnostic.classification,"naver_api_auth_error");
  assert.equal(diagnostic.trace[0].status,401);
  assert.doesNotMatch(stored,/test-id|test-secret|query=/u);
});
