"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createWorker } = require("../worker");
const { createEvents } = require("../events");
const { createAccessibilityStore } = require("../accessibility-api");
const { createExhibitionRefresh } = require("../exhibition-refresh");
const { handler } = require("../server");
const { todayKST } = require("../http");
const { config } = require("../config");
const sources = require("../../../admin/backend/naver-auto");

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
