"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const { openDatabase }=require("../database");
const { config }=require("../config");
const { createCore }=require("../core");
const { createWorker }=require("../worker");
const { createEvents }=require("../events");
const { createAccessibilityStore }=require("../accessibility-api");
const { todayKST }=require("../http");
const naver=require("../../../admin/backend/naver-search");

function setup(t) {
  const db=openDatabase(":memory:"),
    saved={naverId:config.naverId,naverSecret:config.naverSecret,naverEmptyCacheHours:config.naverEmptyCacheHours,
      naverResultCacheHours:config.naverResultCacheHours,naverBackgroundSpacingSeconds:config.naverBackgroundSpacingSeconds};
  Object.assign(config,{naverId:"fixture",naverSecret:"fixture",naverEmptyCacheHours:24,
    naverResultCacheHours:168,naverBackgroundSpacingSeconds:30});
  t.after(()=>{Object.assign(config,saved);db.close();});
  const core=createCore(db),events=createEvents(db,createAccessibilityStore(db));
  const seed=(seq,patch={})=>core.merge(seq,{ title:"기억을 담은 전시 "+seq,venue:"한빛미술관",region:"서울",
    genre:"전시",start:todayKST(),end:"2099-12-31",...patch },{});
  const fields=id=>JSON.parse(db.get("SELECT fields FROM events WHERE id=?",[id]).fields);
  return {db,core,events,seed,fields};
}

test("레거시 empty는 24시간 재사용하고 만료·전시 정보·공식 URL 변경 시 재검색한다",async t=>{
  const {db,seed,fields}=setup(t);
  const id=seed("cache"), f=fields(id);
  const at=Date.now();
  db.run("INSERT INTO gw_naver_search VALUES(?,?,?,?,?,?)",
    [id,naver.fingerprint(f),new Date(at-23*3600000).toISOString(),"empty","[]",""]);
  let calls=0;
  const client={reserve:naver.reserve,lookup:async()=>{calls++;return [{url:"https://museum.example/exhibitions/1"}];}};
  assert.equal((await naver.searchEvent(db,id,f,{client})).cached,true);
  assert.equal(calls,0);
  db.run("UPDATE gw_naver_search SET searched_at=?",[new Date(at-25*3600000).toISOString()]);
  const [first,second]=await Promise.all([naver.searchEvent(db,id,f,{client}),naver.searchEvent(db,id,f,{client})]);
  assert.equal(first.status,"ok");
  assert.equal(second.status,"ok");
  assert.equal(calls,1);
  assert.equal(naver.cacheState(db,id,f,at+6*86400000).valid,true);
  assert.equal(naver.cacheState(db,id,f,at+8*86400000).valid,false);
  assert.equal(naver.cacheState(db,id,{...f,title:{value:"바뀐 제목"}}).valid,false);
  assert.equal(naver.cacheState(db,id,{...f,venue:{value:"바뀐 장소"},end:{value:"2098-12-31"}}).valid,false);
  db.run("INSERT INTO gw_source_facts VALUES(?,?,?,?,?)",
    [id,"official_detail","https://museum.example/exhibitions/2","https://museum.example/exhibitions/2",new Date().toISOString()]);
  assert.equal(naver.cacheState(db,id,f).valid,false);
});

test("실패 후 재시도로 성공하고, 자동·수동 검색은 함께 KST 100회 한도를 사용한다",async t=>{
  const {db,core,seed,fields}=setup(t);
  const id=seed("retry"), second=seed("manual");
  let at=Date.parse("2026-12-06T14:59:45Z");
  t.mock.method(Date,"now",()=>at);
  let calls=0;
  const client={reserve:naver.reserve,lookup:async()=>{
    if(++calls===1) throw Object.assign(Error("fixture"),{code:"ECONNRESET",provider:"naver"});
    return [{url:"https://museum.example/exhibitions/2",snippet:"공식 본문으로 저장하면 안 되는 검색 요약"}];
  }};
  const worker=createWorker(core,{}, {},{ refreshExhibition:async event=>{
    await naver.searchEvent(db,event,fields(event),{client});
  }});
  core.enqueue("refresh_exhibition",{event:id});
  await worker.processOne();
  const job=()=>db.get("SELECT status,next_at FROM jobs");
  assert.equal(job().status,"retry");
  assert.equal(naver.cacheState(db,id,fields(id)).row.error,"NETWORK_ERROR");
  assert.equal(await worker.processOne(),false);
  for(let i=0;i<99;i++) assert.equal(naver.reserve(db,id,at),true);
  await assert.rejects(naver.searchEvent(db,second,fields(second),{client}),err=>
    err.message==="NAVER_DAILY_LIMIT" && err.retryAt===Date.parse("2026-12-06T15:00:00Z"));
  assert.equal(calls,1);
  at=job().next_at*1000+1;
  assert.equal(naver.usageToday(db),0);
  assert.ok(await worker.processOne());
  assert.equal(job().status,"done");
  assert.equal(naver.cacheState(db,id,fields(id)).row.status,"ok");
  assert.equal(naver.usageToday(db),1);
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_verified_sources").n,0);
});

test("재검색은 유효한 캐시·종료·취소·공식 정보가 충분한 전시를 제외하고 기존 큐에 분산 등록한다",t=>{
  const {db,core,events,seed,fields}=setup(t);
  const a=seed("a"), b=seed("b"), kept=seed("cache");
  seed("ended",{start:"2000-01-01",end:"2000-01-02"});
  seed("cancelled",{exhibitionStatus:"cancelled"});
  const covered=seed("verified",{eventUrl:"https://museum.example/exhibitions/3"});
  db.run("INSERT INTO gw_verified_sources VALUES(?,?,?,?,?)",
    [covered,"관리자가 검증한 공식 원문으로 전시 내용을 직접 설명합니다.","https://museum.example/exhibitions/3","human_verified",todayKST()]);
  db.run("INSERT INTO gw_naver_search VALUES(?,?,?,?,?,?)",
    [kept,naver.fingerprint(fields(kept)),new Date().toISOString(),"empty","[]",""]);
  assert.deepEqual(naver.dueSearches(db,events).map(row=>row.id),[a,b]);
  const worker=createWorker(core,{}, {},{ naverCandidates:()=>naver.dueSearches(db,events) });
  assert.deepEqual(worker.scheduleNaver(),[a,b]);
  assert.deepEqual(worker.scheduleNaver(),[]);
  const jobs=db.all("SELECT next_at FROM jobs ORDER BY id");
  assert.equal(jobs[1].next_at-jobs[0].next_at,30);
  assert.equal(naver.cacheOverview(db,events).pending,2);
  assert.equal(events.easySource(covered).verifiedSource.verification,"human_verified");
});
