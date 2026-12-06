"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createCore, ident } = require("../core");
const { createWorker } = require("../worker");
const { createEvents } = require("../events");
const { createAccessibilityStore } = require("../accessibility-api");
const { createExhibitionRefresh } = require("../exhibition-refresh");
const { createEasyDescription } = require("../easy-description");
const { handler } = require("../server");
const { todayKST } = require("../http");
const { config } = require("../config");
const sources = require("../../../admin/backend/naver-auto");

test("an already verified introduction does not skip OCR when an official poster can fill missing hours",async t=>{
  const db=openDatabase(":memory:");
  const oldKey=config.aiKey;
  config.aiKey="fixture";
  t.after(()=>{db.close();config.aiKey=oldKey;});
  const core=createCore(db), accessibility=createAccessibilityStore(db), today=todayKST();
  const url="https://museum.example/exhibitions/12";
  const original="기관이 제공한 전시 공식 소개 원문입니다.";
  const id=core.merge("poster-field-gap",{title:"기억의 정원",venue:"한빛미술관",region:"서울",genre:"전시",
    start:today,end:today,eventUrl:url,price:"무료"}, {provider:"fixture"});
  core.saveVerifiedOriginal(id,original,url,"human_verified");
  let read=0;
  const {createPosterReview}=require("../poster-ocr");
  const entry={text:"10:00~18:00",quote:"운영 시간 10:00~18:00",box:[20,10,200,60],confidence:"high"};
  const poster=Buffer.from("fixture poster");
  const refresh=createExhibitionRefresh(core,accessibility,{
    sources:{...sources,collectDirect:async()=>{},browserInput:()=>({roots:[],
      compare:()=>({state:"approval_candidate",evidence:{title:{match:"match"}}})})},
    posterDocument:async()=>({url,poster:"/poster.jpg"}),
    posterRequest:async()=>({url:"https://museum.example/poster.jpg",type:"image/jpeg",raw:poster}),
    reviewPoster:createPosterReview(core,{
      prepare:async()=>({width:600,height:900,variants:[poster.toString("base64")]}),
      read:async()=>{read++;return {hours:entry};},
    }),
  });
  for(let i=0;i<2;i++) await refresh.run(id,{allowSearch:false,generateEasy:false});
  assert.equal(read,1);
  const row=db.get("SELECT source_url,result,status FROM gw_poster_reviews WHERE event_id=?",[id]);
  assert.equal(row.source_url,url);
  assert.equal(row.status,"pending_review");
  assert.equal(JSON.parse(row.result).fields.hours.text,entry.text);
  assert.equal(db.get("SELECT original FROM gw_verified_sources WHERE event_id=?",[id]).original,original);
  assert.equal(createEvents(db,accessibility).detail(id).fields.hours,undefined);
});

test("sync queues enrichment, preserves approved values and exposes updates through the app API", async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const core = createCore(db);
  const accessibility = createAccessibilityStore(db);
  const events = createEvents(db,accessibility);
  const today = todayKST();
  const date = today.replaceAll("-","");
  const nextDay = new Date(Date.parse(today) + 86400000).toISOString().slice(0,10);
  const rows = [
    {seq:"auto1",title:"전시 자동 등록",area:"서울",realmName:"전시",startDate:date,endDate:date,place:"장소 1",placeAddr:"서울 종로구 예술로 1",price:"무료"},
    {seq:"auto2",title:"전시 상세 실패",area:"서울",realmName:"전시",startDate:date,endDate:date,place:"처음 등장한 공간",placeAddr:"서울 종로구 예술로 2"},
  ];
  db.run("INSERT INTO institutions(id,name,catalog_region,catalog_url,api_address) VALUES('csv:test','장소 1','서울','https://museum.example/','서울 종로구 예술로 1')");
  let restartCount = 0;
  const auto = createExhibitionRefresh(core,accessibility,{
    search:{...require("../../../admin/backend/naver-search"),reserve:()=>false},
    sources:{
      ...sources,
      collectDirect:async (db,id,f) => {
        if (id === "culture:auto1") sources.saveFacts(db,id,f,{
          price:{value:"5,000원",url:"https://museum.example/details/1"},
        },true,2);
      },
      browserInput:()=>({roots:["https://museum.example/"]}),
    },
    browserFactory:() => ({collect:async () => ({status:"not_found"}),close:async () => {}}),
  });
  t.after(() => auto.close());
  const api = {listing:async (_page,_q,region) => ({items:region === "서울" ? rows : [],total:region === "서울" ? rows.length : 0}),
    detail:async seq => rows.find(row => row.seq === seq)};
  const worker = () => createWorker(core,api,{},{
    refreshExhibition:async id => { restartCount++; await auto.run(id); },
  });
  let current = worker();
  current.schedule("","서울");
  assert.ok(await current.processOne());
  assert.equal(events.list(new URLSearchParams("status=active")).total,2);
  const id = "culture:auto1";
  assert.equal(db.get("SELECT institution_id FROM links WHERE event_id=?",[id]).institution_id,"csv:test");
  assert.match(db.get("SELECT institution_id FROM links WHERE event_id='culture:auto2'").institution_id,/^venue:/);
  current = worker();
  current.recover();
  while (await current.processOne()) {}
  assert.equal(restartCount,2);
  const captured = db.all("SELECT operation,external_id,fields FROM gw_public_api_snapshots WHERE event_id=? ORDER BY operation",[id]);
  assert.deepEqual(captured.map(row=>[row.operation,row.external_id,JSON.parse(row.fields).title]),
    [["detail2","auto1","전시 자동 등록"],["realm2","auto1","전시 자동 등록"]]);
  assert.equal(events.detail(id).fields.price.value,"5,000원");
  const missing = JSON.parse(db.get("SELECT value FROM gw_source_facts WHERE event_id='culture:auto2' AND field='automatic_refresh'").value);
  assert.equal(missing.browser,"not_found");
  assert.equal(missing.price,"unconfirmed");

  const edited = events.detail(id).fields;
  edited.price = {value:"7,000원",actor:"super-admin"};
  db.run("UPDATE events SET fields=? WHERE id=?",[JSON.stringify(edited),id]);
  rows[0].endDate = nextDay.replaceAll("-","");
  rows[0].price = "3,000원";
  current.schedule("","서울");
  while (await current.processOne()) {}
  assert.equal(db.get("SELECT count(*) AS n FROM events").n,2);
  assert.equal(events.detail(id).fields.end.value,nextDay);
  assert.equal(events.detail(id).fields.price.value,"7,000원");

  const server = http.createServer(handler(core,current,{}));
  await new Promise((resolve,reject) => {server.once("error",reject); server.listen(0,"127.0.0.1",resolve);});
  t.after(() => new Promise(resolve=>server.close(resolve)));
  const response = await new Promise((resolve,reject) => http.get({
    port:server.address().port, hostname:"127.0.0.1", path:"/api/events/" + encodeURIComponent(id),
    headers:{host:"localhost:" + config.port},
  },res=>{
    const chunks=[];
    res.on("data",chunk=>chunks.push(chunk));
    res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(Buffer.concat(chunks))}));
  }).on("error",reject));
  assert.equal(response.status,200);
  assert.match(response.headers["cache-control"],/no-store/);
  assert.equal(response.body.fields.price.value,"7,000원");
  rows[1].status = "취소";
  current.schedule("","서울");
  while (await current.processOne()) {}
  assert.equal(events.list(new URLSearchParams("status=active")).total,1);
  assert.ok(events.exists("culture:auto2"));
});

test("server worker startup schedules the public sync once across restarts", async t => {
  const db = openDatabase(":memory:");
  const previousKey = config.apiKey;
  config.apiKey = "test-public-data-key";
  t.after(() => { config.apiKey = previousKey; db.close(); });
  db.run("INSERT INTO meta VALUES('last_seoul_schedule',?)",[todayKST()]);
  const core = createCore(db);
  const regions = [];
  const api = {listing:async (_page,_q,region)=>{regions.push(region); return {items:[],total:0};}};
  for (let launch = 0; launch < 2; launch++) {
    const worker = createWorker(core,api,{});
    worker.start();
    worker.start();
    await new Promise(resolve=>setTimeout(resolve,50));
    await worker.stop();
  }
  assert.deepEqual(regions.sort(),["경기","서울"]);
  assert.equal(db.get("SELECT count(*) AS n FROM jobs WHERE kind='sync'").n,2);
});

test("추천 분류는 현재·예정 전시의 새 입력만 등록하고 실행 직전 다시 검사한다", async t => {
  const db = openDatabase(":memory:");
  const original = { apiKey: config.apiKey, aiKey: config.aiKey, model: config.model };
  Object.assign(config, { apiKey: "", aiKey: "fixture-key", model: "fixture-model" });
  t.after(() => { Object.assign(config, original); db.close(); });
  const today = todayKST();
  const day = (offset) => new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
  db.run("INSERT INTO meta VALUES('last_seoul_schedule',?)", [today]);
  const core = createCore(db);
  const seed = (seq, patch = {}) => {
    const values = { title: seq, description: "그림을 전시합니다.", region: "서울", genre: "전시", start: day(-1), end: day(1), ...patch };
    const fields = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value }]));
    const id = "culture:" + seq;
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [id, seq, JSON.stringify(fields), today]);
    return id;
  };
  const current = seed("진행");
  const upcoming = seed("예정", { region: "경기", start: day(1), end: day(2) });
  const ended = seed("종료", { end: day(-1) });
  const otherRegion = seed("다른 지역", { region: "부산" });
  const otherGenre = seed("다른 장르", { genre: "공연" });
  seed("잘못된 일정", { start: "2026-02-30" });
  seed("일정 없음", { start: "" });
  seed("취소", { exhibitionStatus: "cancelled" });
  const cached = seed("캐시");
  const stale = seed("오래된 결과");
  const toHash = (title) => ident(JSON.stringify({ title, description: "그림을 전시합니다.", genre: "전시" }));
  for (const [id, hash] of [[cached, toHash("캐시")], [stale, "old-hash"]])
    db.run("INSERT INTO features VALUES(?,?,?,?)", [id, hash, "[]", today]);
  for (const id of [ended, otherRegion, otherGenre, cached]) core.enqueue("features", { event: id });
  const calls = [];
  const refreshed = [];
  const makeWorker = () => createWorker(core, {
    detail: async () => ({}),
  }, { features: async ({ title }) => { calls.push(title); return []; } }, {
    refreshExhibition: async (id,options) => { if(!options?.basicsOnly) refreshed.push(id); },
  });
  const jobs = () => db.all("SELECT id,status,payload,completion_reason FROM jobs WHERE kind='features' ORDER BY id");
  const originalJobs = jobs().map(({ id }) => id);
  for (let run = 0; run < 2; run++) {
    const worker = makeWorker();
    worker.start();
    worker.start();
    await worker.stop();
    while (await worker.processOne()) {}
  }
  assert.deepEqual(calls, ["진행", "예정", "오래된 결과"]);
  assert.equal(jobs().length, 7);
  assert.deepEqual(jobs().slice(0, 4).map(({ id }) => id), originalJobs);
  assert.deepEqual(jobs().map(({ completion_reason }) => completion_reason),
    ["outside_catalog","outside_catalog","outside_catalog","cached_result","api_success","api_success","api_success"]);
  assert.ok(jobs().every(({ status }) => status === "done"));
  assert.equal(db.get("SELECT input_hash FROM features WHERE event_id=?", [stale]).input_hash, toHash("오래된 결과"));
  assert.deepEqual(refreshed, []);

  // 상세 경로에서도 기존 결과는 다시 등록하지 않고 종료 전시 보완은 새로 붙이지 않는다.
  for (const id of [current, upcoming, ended]) core.enqueue("detail", { event: id });
  const worker = makeWorker();
  while (await worker.processOne()) {}
  assert.equal(jobs().length, 7);
  assert.ok(jobs().every(({ status }) => status === "done"));
  assert.deepEqual(refreshed, [current, upcoming]);

  const detailOnly = seed("상세로 신규 등록");
  const dateUnknown = seed("일정 미확인 보완", { end: "" });
  for (const id of [detailOnly, dateUnknown]) core.enqueue("detail", { event: id });
  while (await worker.processOne()) {}
  assert.equal(jobs().length, 8);
  assert.equal(calls.at(-1), "상세로 신규 등록");
  assert.deepEqual(refreshed.slice(-2), [detailOnly, dateUnknown]);

  const withoutKey = seed("키 없음");
  config.aiKey = "";
  core.enqueue("detail", { event: withoutKey });
  while (await worker.processOne()) {}
  assert.equal(jobs().length, 8);
  core.enqueue("features", { event: withoutKey });
  assert.equal(await worker.processOne(), true);
  assert.equal(jobs().at(-1).status, "config_wait");
  assert.equal(calls.length, 4);
});

test("new facilities try Naver local then web search and reuse a confirmed address match", async t => {
  const db = openDatabase(":memory:");
  const oldId = config.naverId, oldSecret = config.naverSecret;
  config.naverId = "fixture"; config.naverSecret = "fixture";
  t.after(() => { config.naverId = oldId; config.naverSecret = oldSecret; db.close(); });
  const core = createCore(db);
  const accessibility = createAccessibilityStore(db);
  const start = todayKST(), end = start;
  const row = {title:"A new exhibition",venue:"새 전시장",address:"서울 종로구 전시로 22",region:"서울",genre:"전시",start,end};
  for (const id of ["first","second"]) core.merge(id,row,{},"api");
  const worker = createWorker(core, {}, {});
  for (const id of ["first","second"]) worker.institute("culture:"+id);
  const order = [];
  const url = "https://museum.example/";
  t.mock.method(require("../network"),"document",async url=>({url,headings:[row.venue],text:row.address}));
  const refresh = createExhibitionRefresh(core,accessibility,{
    search:{
      reserve:()=>true,
      lookupPlaces:async ()=>{order.push("local");throw Error("HTTP_401");},
      lookup:async (_name,type)=>{
        if(type==="공식 홈페이지"){order.push("web");return [{url}];}
        return [];
      },
    },
    sources:{collectDirect:async()=>{},enrich:async()=>{},browserInput:()=>({roots:[]})},
  });
  await refresh.run("culture:first");
  await refresh.run("culture:second");
  assert.deepEqual(order,["local","web"]);
  assert.equal(db.get("SELECT catalog_url FROM institutions").catalog_url,url);
  assert.ok(Number(db.get("SELECT value FROM meta WHERE key='naver_local_blocked_until'").value) > Date.now());
});

test("계속 들어오는 sync 사이에서 두 목록과 AI 작업에 차례를 주고 예약 시각을 지킨다", async t => {
  const db = openDatabase(":memory:");
  const old = { aiKey: config.aiKey, model: config.model };
  Object.assign(config, { aiKey: "fixture", model: "fixture" });
  t.after(() => { Object.assign(config, old); db.close(); });
  const core = createCore(db);
  const order = [];
  t.mock.method(require("../seoul-portal"), "syncSeoulPortal", async () => { order.push("portal"); });
  t.mock.method(require("../../../admin/backend/official-registration"), "syncOfficialListings", async () => { order.push("official"); });
  let page = 0;
  const enqueueSync = () => core.enqueue("sync", { realm:"D000", region:"서울", page:++page });
  const today = todayKST();
  const id = core.merge("eligible", { title:"전시", region:"서울", genre:"전시", start:today, end:today }, {});
  const ended = core.merge("ended", { title:"종료 전시", region:"서울", genre:"전시", start:"2000-01-01", end:"2000-01-02" }, {});
  const worker = createWorker(core, {
    listing: async () => { order.push("sync"); enqueueSync(); return { items:[], total:0 }; },
    detail: async (seq) => { order.push("detail:" + seq); return {}; },
  }, { features:async () => { order.push("features"); return []; } }, {
    refreshExhibition:async eventId => { order.push("refresh:" + eventId); },
    generateEasy:async eventId => { order.push("easy:" + eventId); },
  });
  enqueueSync();
  for (const event of [ended, id]) {
    core.enqueue("detail", { event });
    core.enqueue("refresh_exhibition", { event }, "refresh-exhibition:" + event);
  }
  for (const kind of ["sync_seoul_portal", "sync_official_venues", "features", "easy_description"])
    core.enqueue(kind, { event:id });
  core.enqueue("easy_description", { event:ended });
  db.run("UPDATE jobs SET next_at=? WHERE kind='easy_description' AND json_extract(payload,'$.event')=?", [Date.now()/1000+3600, ended]);
  for (let i=0; i<11; i++) assert.equal(await worker.processOne(), true);
  assert.deepEqual(order.slice(0,10), [
    "sync", "detail:eligible", "refresh:" + id, "sync", "portal", "official",
    "detail:ended", "refresh:" + ended, "features", "easy:" + id,
  ]);
  assert.equal(db.get("SELECT COUNT(*) n FROM jobs WHERE kind='sync' AND status='queued'").n, 1);
  assert.equal(db.get("SELECT COUNT(*) n FROM jobs WHERE kind='easy_description' AND status='queued'").n, 1);
});

test("쉬운 설명 429 재시도는 원문 보완을 다시 실행하지 않는다", async t => {
  const db = openDatabase(":memory:");
  const old = { aiKey: config.aiKey, model: config.model, backgroundAiDaily:config.backgroundAiDaily };
  Object.assign(config, { aiKey:"fixture", model:"fixture", backgroundAiDaily:10 });
  t.after(() => { Object.assign(config, old); db.close(); });
  const core = createCore(db);
  const today = todayKST();
  const id = core.merge("easy-retry", { title:"그림 전시", region:"서울", genre:"전시", start:today, end:today }, {});
  db.run("INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?)",
    [id, "그림을 전시합니다.", "https://museum.example/exhibitions/1", "human_verified", today]);
  let collections = 0, generations = 0;
  const retryAt = Date.now() + 180000;
  const accessibility = createAccessibilityStore(db);
  const easy = createEasyDescription(core,createEvents(db,accessibility),undefined,{
    easyDescription:async () => {
      if (++generations === 1) throw Object.assign(Error("HTTP_429"),{ retryAt,provider:"openai" });
      return "그림을 볼 수 있어요.";
    },
  });
  easy.allowSource(id,"https://museum.example/terms");
  const refresh = createExhibitionRefresh(core, accessibility, {
    sources:{ collectDirect:async () => { collections++; } },
    easy,
  });
  t.after(() => refresh.close());
  const makeWorker = () => createWorker(core, {}, {}, {
    refreshExhibition:eventId => refresh.run(eventId, { allowSearch:false }),
    generateEasy:refresh.generateEasy,
  });
  core.enqueue("refresh_exhibition", { event:id });
  const worker = makeWorker();
  assert.equal(await worker.processOne(), true);
  assert.equal(db.get("SELECT status FROM jobs WHERE kind='refresh_exhibition'").status, "done");
  assert.equal(generations, 0);
  assert.equal(await worker.processOne(), true);
  const retry = db.get("SELECT status,next_at FROM jobs WHERE kind='easy_description'");
  assert.equal(retry.status, "retry");
  assert.ok(retry.next_at >= retryAt / 1000);
  assert.equal(await worker.processOne(), false);
  t.mock.method(Date, "now", () => retryAt + 1);
  assert.equal(await worker.processOne(), true);
  assert.equal(db.get("SELECT status FROM jobs WHERE kind='easy_description'").status, "done");
  assert.equal(JSON.parse(db.get("SELECT value FROM gw_source_facts WHERE field='automatic_refresh'").value).easy, "api_success");
  assert.equal(collections, 1);
  assert.equal(generations, 2);
});

test("basic info refresh queues incomplete active exhibitions without a search key and respects the retry window",t=>{
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const core=createCore(db),today=todayKST();
  const vals={title:"기본 정보 전시",venue:"한빛미술관",region:"서울",genre:"전시",start:today,end:today,address:"서울시 한빛로 10"};
  const missing=core.merge("basic-missing",vals,{provider:"fixture"});
  core.merge("basic-complete",{...vals,title:"완료 전시",price:"무료",hours:"10:00~18:00",phone:"02-555-1234"},{provider:"fixture"});
  const delayed=core.merge("basic-delayed",{...vals,title:"다음 주 재확인 전시"},{provider:"fixture"});
  db.run("INSERT INTO gw_source_facts VALUES(?,'basic_info_refresh',?,'',?)",[delayed,JSON.stringify({version:2}),new Date().toISOString()]);
  const {createWorker}=require("../worker");
  const worker=createWorker(core,{},{},{refreshExhibition:async()=>{}});
  assert.deepEqual(worker.scheduleMissingBasics(today),[missing]);
  assert.deepEqual(worker.scheduleMissingBasics(today),[]);
  assert.deepEqual(JSON.parse(db.get("SELECT payload FROM jobs WHERE dedupe=?",["refresh-basic-info:"+missing]).payload),
    {event:missing,basicsOnly:true});
});

test("opening an incomplete detail promotes its existing job without duplicating it",async t=>{
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  const core=createCore(db),today=todayKST();
  const seed=title=>core.merge(title,{title,venue:"전곡선사박물관",region:"경기",genre:"전시",start:today,end:today},{provider:"fixture"});
  const first=seed("앞 대기 전시"),opened=seed("열어 본 전시");
  const calls=[];
  const {createWorker}=require("../worker");
  const worker=createWorker(core,{},{},{refreshExhibition:async (id,options)=>{calls.push([id,options]);return "no_source";}});
  assert.equal(worker.scheduleMissingBasics(today).length,2);
  assert.equal(worker.requestBasicRefresh(opened,today),true);
  assert.equal(worker.requestBasicRefresh(opened,today),true);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM jobs WHERE dedupe=?",["refresh-basic-info:"+opened]).n,1);
  assert.equal(await worker.processOne(),true);
  assert.deepEqual(calls,[[opened,{basicsOnly:true}]]);
  assert.equal(db.get("SELECT status FROM jobs WHERE dedupe=?",["refresh-basic-info:"+first]).status,"queued");
});
