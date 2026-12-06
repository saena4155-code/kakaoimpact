// 관리자 API: 잘못된 요청이 서버를 멈추지 않고 오류 응답으로 끝나는지 확인한다.
// (v1.3.1까지는 관리자 로그인 실패 한 번에 서버 프로세스가 종료됐다)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { handler } = require("../server");
const { config } = require("../config");
const { handleAdminRoute } = require("../../../admin/backend/routes");
const { todayKST } = require("../http");
const { saveSnapshot } = require("../culture-api");

function qualityFixture(db) {
  const core=createCore(db), today=todayKST();
  const base={venue:"한빛미술관",genre:"전시",start:today,end:today,eventUrl:"https://museum.example/exhibit/1"};
  const seed=(seq,fields)=>core.merge(seq,{...base,title:seq,region:"서울",...fields},{provider:"fixture"});
  const good=seed("정상 전시",{description:"전시 본문입니다.",image:"https://museum.example/poster.jpg"});
  const bad=seed("오류 전시",{});
  const unknown=seed("종료 전시",{start:"2000-01-01",end:"2000-01-02",region:"부산"});
  core.saveVerifiedOriginal(good,"검증된 공식 소개입니다.",base.eventUrl,"human_verified");
  saveSnapshot(db,good,"realm2","external-1",{title:"공공 API 수신 제목",contents1:"받은 원문"});
  for (const [id,state,code,http] of [[good,"verified",null,200],[bad,"not_found","HTTP_404",404]]) {
    db.run("INSERT INTO gw_detail_checks VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [id,base.eventUrl,base.eventUrl,http,state,code,"unknown","unknown","unknown","not_checked",today,0,1,0,null]);
  }
  core.enqueue("verify_detail",{event:bad},"verify-detail:"+bad);
  const entry={text:"무료",quote:"무료",box:[1,2,3,4],confidence:"high"};
  const result=JSON.stringify({fields:{fee:entry,hours:entry}});
  db.run("INSERT INTO gw_poster_reviews VALUES(1,?,?,'hash-1','image/png',?,?,'pending_review',?)",
    [good,base.eventUrl,Buffer.from("fixture"),result,today]);
  db.run("INSERT INTO gw_poster_reviews VALUES(2,?,?,'hash-2','image/png',?,'{}','ocr_failed',?)",
    [bad,base.eventUrl,Buffer.from("fixture"),today]);
  db.run(`INSERT INTO gw_poster_decisions(review_id,event_id,field,decision,extracted,approved_value,previous_fields,applied_fields,actor,decided_at)
    VALUES(1,?,'fee','approve','{}','무료','{}','{}','fixture',?)`,[good,today]);
  db.run("INSERT INTO gw_source_facts VALUES(?,'automatic_refresh',?,?,?)",
    [unknown,JSON.stringify({ocr:"image_fetch_failed"}),"",today]);
  const easy=require("../easy-description").createEasyDescription(core,require("../events").createEvents(db));
  easy.recordPermission(good,"kogl4","https://museum.example/terms");
  return {core,good,bad,unknown};
}

async function qualityServer(t) {
  const db=openDatabase(":memory:");
  const fixture=qualityFixture(db);
  const server=http.createServer(handler(fixture.core,{schedule(){}},{diagnostics:()=>({})},
    undefined,undefined,undefined,{valid:token=>token==="fixture-admin"}));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  const origins=config.origins;
  config.origins=[...origins,origin];
  t.after(async()=>{config.origins=origins;await new Promise(resolve=>server.close(resolve)); db.close();});
  return {...fixture,origin};
}

test("admin quality totals distinguish actual validation, extracted OCR, approval and usage rights",async t=>{
  const {origin,good,bad,unknown}=await qualityServer(t);
  const get=(path,authorized=true)=>fetch(origin+"/api/super-admin/"+path,
    {headers:authorized ? {Cookie:"gw_super_admin=fixture-admin"} : {}});
  for (const path of ["collection/status","event/"+good,"events?quality=error:HTTP_404"]) assert.equal((await get(path,false)).status,401);
  const data=await (await get("collection/status")).json();
  assert.deepEqual(data.quality.totals,{all:3,exposed:2,ongoing:2,upcoming:0,ended:1,official:1,intro:1,poster:2,image:1});
  assert.equal(data.quality.validation.verified,1);
  assert.equal(data.quality.validation.error,1);
  assert.equal(data.quality.validation.unverified,1);
  assert.equal(data.quality.validation.waiting,1);
  assert.deepEqual(data.quality.validation.errors,{HTTP_404:1});
  const o=data.quality.ocr;
  assert.deepEqual([o.complete,o.extracted,o.approved,o.pending,o.rejected,o.failed,o.downloadFailed,o.executionFailed],[1,1,1,1,0,2,1,1]);
  assert.equal(data.quality.permission.restricted,1);
  assert.equal(data.quality.permission.unconfirmed,2);
  const read=async path=>await (await get(path)).json();
  assert.deepEqual((await read("events?scope=all&quality=error:HTTP_404&q="+encodeURIComponent("한빛"))).items.map(row=>row.id),[bad]);
  assert.deepEqual((await read("events?scope=all&quality=unverified")).items.map(row=>row.id),[unknown]);
  assert.equal((await get("events?quality=invalid")).status,400);
  const detail=await read("event/"+encodeURIComponent(good));
  assert.equal(detail.quality.snapshots[0].fields.title,"공공 API 수신 제목");
  assert.equal(detail.fields.title.value,"정상 전시");
  assert.equal(detail.quality.original.original,"검증된 공식 소개입니다.");
  assert.equal(detail.quality.validation.http_status,200);
  assert.equal(detail.quality.permission.state,"restricted");
  assert.deepEqual((await read("event/"+encodeURIComponent(unknown))).quality.snapshots,[]);
});

test("Edge renders quality counts from the database and filters to the selected event",async t=>{
  if(!process.env.GORUDA_TEST_BROWSER) return t.skip("set GORUDA_TEST_BROWSER=1 to run Edge or Chromium");
  const {origin}=await qualityServer(t);
  const {chromium}=require("playwright-core");
  const browser=await chromium.launch({headless:true,
    ...(process.env.GORUDA_BROWSER_BINARY ? {executablePath:process.env.GORUDA_BROWSER_BINARY} :
      process.platform==="win32" ? {channel:"msedge"} : {})});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844}});
  await context.addCookies([{name:"gw_super_admin",value:"fixture-admin",url:origin}]);
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  assert.equal((await page.goto(origin+"/admin")).status(),200);
  const card=page.locator("#exhibitionQuality section").filter({hasText:"상세페이지 검증"});
  await card.getByText("HTTP 404 페이지 없음",{exact:true}).waitFor();
  assert.equal(await card.locator("div").filter({has:page.getByText("정상 확인",{exact:true})}).locator("dd").textContent(),"1건");
  await page.locator("#qualityFilter").selectOption("error:HTTP_404");
  await page.locator("#results button").filter({hasText:"오류 전시"}).click();
  await page.locator("#qualityDetail").getByText("공공 API 수신 원본 기록 없음").waitFor();
  assert.match(await page.locator("#qualityDetail").innerText(),/HTTP 404 페이지 없음/);
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }
});

test("관리자 전시 목록은 페이지를 나누기 전에 소개가 비어 있는 전시부터 정렬한다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const intro = "이 전시는 다양한 그림을 소개합니다.";
  const notice = "※ 해당 행사 상세 정보는 상단의 '홈페이지 바로가기' 에서 참고 부탁드립니다.";
  const insert = (id, created, description) => {
    const fields = Object.fromEntries(Object.entries({
      title: "정렬검사 " + id, region: "서울", genre: "전시", start: "2000-01-01", end: "2099-01-01", description,
    }).map(([key, value]) => [key, { value }]));
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [id,id,JSON.stringify(fields),created]);
  };
  for (let i = 0; i < 30; i++) insert("complete-" + i, "2026-11-29", intro);
  insert("approved", "2026-11-28", "");
  db.run("INSERT INTO gw_verified_sources VALUES('approved',?,'https://museum.example','human_verified','2026-11-29')", [intro]);
  insert("notice", "2026-11-27", notice);
  insert("empty", "2026-11-26", "");
  const page = (n) => handleAdminRoute({
    req: { method: "GET", headers: {} },
    u: new URL("http://localhost/api/super-admin/events?q=정렬검사&status=ongoing&page=" + n),
    send: (body) => body,
  }, { valid: () => true }, db, { forFields: () => ({ state: "matched" }) });
  const first = await page(1);
  assert.equal(first.total, 33);
  assert.equal(first.missingDescriptionFirst, true);
  assert.deepEqual(first.items.slice(0, 2).map(({ id }) => id), ["notice", "empty"]);
  assert.ok(first.items.slice(0, 2).every(({ hasDescription }) => !hasDescription));
  const approved = (await page(2)).items.at(-1);
  assert.equal(approved.id, "approved");
  assert.equal(approved.hasDescription, true);
  const detail = await handleAdminRoute({
    req: { method: "GET", headers: {} },
    u: new URL("http://localhost/api/super-admin/event/approved"),
    send: (body) => body,
    events: require("../events").createEvents(db,{forFields:()=>({state:"matched"})}),
    easy: {inspectAutomatic:()=>({})},
  }, { valid: () => true }, db, { forFields: () => ({ state: "matched" }) });
  assert.equal(detail.descriptionText, intro);
});

test("관리자 로그인 실패·미로그인 요청은 오류 응답만 주고 서버는 계속 동작한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-admin-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  const server = http.createServer(handler(createCore(db), { schedule() {} }, { diagnostics: () => ({}) }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = "http://localhost:" + config.port;
  const call = (method, p, body) =>
    new Promise((resolve, reject) => {
      const headers = { Host: "localhost:" + config.port, Origin: origin };
      if (body) headers["Content-Type"] = "application/json";
      const r = http.request({ port: server.address().port, method, path: p, headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      r.on("error", reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  try {
    assert.equal(await call("POST", "/api/super-admin/login", { username: "nobody", password: "wrong-password" }), 401);
    assert.equal(await call("GET", "/api/super-admin/events"), 401);
    assert.equal(await call("GET", "/api/status"), 200); // 서버가 살아 있다
  } finally {
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("admin basic info saves blank fields and only publishes a verified replacement link",async t=>{
  const {origin,good}=await qualityServer(t);
  const verifier=require("../detail-verification");
  const next="https://museum.example/exhibition/replacement";
  t.mock.method(verifier,"inspectDetail",async url=>url===next ?
    {state:"verified",final:url} : {state:"content_mismatch"});
  const base=origin+"/api/super-admin/event/"+encodeURIComponent(good);
  const headers={Cookie:"gw_super_admin=fixture-admin",Origin:origin,"Content-Type":"application/json"};
  const put=values=>fetch(base,{method:"PUT",headers,body:JSON.stringify({values})});
  const read=async()=>await (await fetch(base,{headers})).json();
  const values={artist:"장인선",hours:"10:00~18:00",price:"무료",phone:"02-3274-8610",
    description:"도시의 기억을 살펴보는 전시입니다.",url:next};
  assert.equal((await put(values)).status,200);
  const result=await read();
  for(const [key,value] of Object.entries(values)) assert.equal(result.fields[key].value,value);
  assert.equal(result.descriptionText,values.description);
  assert.equal(result.quality.detailUrl,next);
  assert.equal((await put({url:"https://museum.example/exhibition/unrelated"})).status,422);
  assert.equal((await read()).quality.detailUrl,next);
});
