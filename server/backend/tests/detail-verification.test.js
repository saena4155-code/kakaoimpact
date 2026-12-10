const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createEvents } = require("../events");
const { createWorker } = require("../worker");
const { todayKST } = require("../http");
const { createDetailVerification, inspectDetail, nextCheck } = require("../detail-verification");

const oldUrl = "https://museum.example/exhibit/1";
const newUrl = "https://museum.example/exhibit/2";
const checks = matched => ({
  state:matched ? "approval_candidate" : "insufficient_evidence",
  evidence:Object.fromEntries(["title","venue","period"].map(key=>[key,{match:matched ? "match" : "mismatch"}])),
});
const html = (url,text,extra="") => ({url,type:"text/html",raw:Buffer.from(`<html><head>${extra}</head><body>${text}</body></html>`)});

test("direct check distinguishes HTTP errors, connection errors and timeout", async () => {
  for (const [code,state] of [[404,"not_found"],[410,"not_found"],[403,"access_blocked"],[429,"access_blocked"],
    [500,"http_error"],[401,"authentication_required"]]) {
    const retryAt = Date.now()+900000;
    const result = await inspectDetail(oldUrl,()=>checks(true),null,async()=>{
      throw Object.assign(Error("HTTP_"+code),{responseUrl:newUrl,retryAt});
    });
    assert.deepEqual([result.state,result.code,result.http,result.final],[state,"HTTP_"+code,code,newUrl]);
    if (code === 429) assert.equal(nextCheck(result,1,retryAt-900000),retryAt);
  }
  for (const [error,state,code] of [
    [Error("NETWORK_TIMEOUT"),"timeout","TIMEOUT"],[Error("ECONNREFUSED"),"http_error","NETWORK_ERROR"],
    [Error("REDIRECT_LIMIT"),"redirect_mismatch","REDIRECT_REJECTED"],
  ]) {
    const result=await inspectDetail(oldUrl,()=>checks(true),null,async()=>{throw error;});
    assert.deepEqual([result.state,result.code,result.http],[state,code,null]);
  }
});

test("Naver blog posts are read from the mobile page but saved as the desktop address", async () => {
  for (const entered of ["https://blog.naver.com/gu5658/224507331632",
    "https://blog.naver.com/PostView.naver?blogId=gu5658&logNo=224507331632"]) {
    const fetched = [];
    const result = await inspectDetail(entered,()=>checks(true),null,async url => {
      fetched.push(url);
      return html(url,"Latent 와이아트갤러리");
    });
    assert.deepEqual(fetched,["https://m.blog.naver.com/gu5658/224507331632"]);
    assert.deepEqual([result.state,result.final],["verified","https://blog.naver.com/gu5658/224507331632"]);
  }
});

test("a hidden board password popup is not a login wall, and text outside an empty <main> is read", async () => {
  const board = `<main><article><div class="bbs-area"></div></article></main>
    <div id="exhibition_view"><p>조촐한 지문 | Modest Fingerprints</p><p>한수임 개인전 2026.12.9 — 2027.1.3</p></div>
    <div class="modal fade" id="delete_modal"><h4>비밀번호 입력</h4><input type="password" name="delete_wr_pw"></div>`;
  let seen;
  const result = await inspectDetail(oldUrl,page => { seen = page; return checks(true); },null,async () => html(oldUrl,board));
  assert.equal(result.state,"verified");
  assert.ok(seen.paragraphs.includes("조촐한 지문 | Modest Fingerprints"));
  for (const hidden of ['<div hidden><input type="password"></div>','<dialog><input type="password"></dialog>',
    '<div style="display:none"><input type="password"></div>'])
    assert.equal((await inspectDetail(oldUrl,()=>checks(true),null,async()=>html(oldUrl,"기억의 정원"+hidden))).state,"verified");
  // 화면에 보이는 비밀번호 칸은 여전히 로그인 요구로 본다.
  assert.equal((await inspectDetail(oldUrl,()=>checks(true),null,
    async()=>html(oldUrl,'기억의 정원<form><input type="password"></form>'))).state,"authentication_required");
});

test("checks content, final redirect URL, image failure and block pages independently", async () => {
  const read = async url => url.endsWith(".jpg") ? {type:"text/html",raw:Buffer.from("bad")} :
    html(newUrl,"기억의 정원",'<meta property="og:image" content="/poster.jpg">');
  const valid = await inspectDetail(oldUrl,()=>checks(true),null,read);
  assert.deepEqual([valid.state,valid.final,valid.imageState,valid.code],["verified",newUrl,"failed","IMAGE_LOAD_FAILED"]);
  assert.equal((await inspectDetail(oldUrl,()=>checks(false),null,read)).state,"content_mismatch");
  const incomplete = () => ({state:"review_candidate",evidence:{title:{match:"match"},venue:{match:"unknown"},period:{match:"match"}}});
  const review = await inspectDetail(oldUrl,incomplete,null,read);
  assert.deepEqual([review.state,review.code],["manual_review","EXHIBITION_EVIDENCE_INSUFFICIENT"]);
  for (const [url,body,state] of [
    [oldUrl,"","empty_page"],[oldUrl,"captcha","captcha"],
    [oldUrl,'<input type="password">',"authentication_required"],
    ["https://museum.example/list","다른 곳으로 이동","redirect_mismatch"],
  ]) assert.equal((await inspectDetail(oldUrl,()=>checks(true),null,async()=>html(url,body))).state,state);
});

function fixture(t) {
  const db = openDatabase(":memory:");
  t.after(()=>db.close());
  const core = createCore(db), events = createEvents(db,{forFields:()=>({})});
  const today = todayKST();
  const id = core.merge("detail-check",{
    title:"기억의 정원",venue:"한빛미술관",region:"서울",genre:"전시",start:today,end:today,
    eventUrl:oldUrl,description:"공공 API에서 수집한 기존 원문입니다.",
  },{provider:"fixture"});
  return {db,core,events,id};
}

test("queue deduplication, official/search fallback, replacement verification and preservation", async t => {
  const {db,core,events,id}=fixture(t);
  core.saveVerifiedOriginal(id,"검증된 기존 공식 전시 소개입니다.",oldUrl,"human_verified");
  db.run("INSERT INTO ut_sessions(id,code,worker_id,event_ids,created_at) VALUES('session','123456','supporter',?,?)",
    [JSON.stringify([id]),todayKST()]);
  db.run("INSERT INTO ut_votes VALUES('session','participant',?,'like',?)",[id,todayKST()]);
  db.run(`INSERT INTO play_decisions(session_id,decision,event_id,reason,created_by,created_at)
    VALUES('session','visit',?,'','supporter',?)`,[id,todayKST()]);
  const original = db.get("SELECT * FROM gw_verified_sources WHERE event_id=?",[id]);
  const event = db.get("SELECT * FROM events WHERE id=?",[id]);
  const votes = db.all("SELECT * FROM ut_votes"), decisions = db.all("SELECT * FROM play_decisions");
  let searches=0, discoveries=0, validReplacement=false;
  const detailVerification = createDetailVerification(core,events,{
    inspect:async url=>url===oldUrl ? {state:"not_found",code:"HTTP_410",http:410,final:oldUrl} :
      {state:validReplacement?"verified":"content_mismatch",final:newUrl,http:200,evidence:checks(validReplacement).evidence},
    collect:async input => {
      assert.deepEqual(input.rejectedUrls,[oldUrl]);
      discoveries++;
      return discoveries%2 ? {} : {direct:"verified",detailUrl:newUrl};
    },
    searchEvent:async()=>{searches++;return {candidates:[{url:newUrl}]};},
  });
  assert.equal(detailVerification.schedule(),1);
  assert.equal(detailVerification.schedule(),0);
  const worker = createWorker(core,{}, {},{detailVerification});
  await worker.processOne();
  assert.equal(events.detail(id).officialEventUrl,oldUrl);
  assert.equal(db.get("SELECT http_status FROM gw_detail_checks").http_status,410);
  validReplacement=true;
  db.run("UPDATE gw_detail_checks SET next_at=0");
  detailVerification.schedule();
  await worker.processOne();
  assert.equal(searches,2);
  assert.equal(events.detail(id).officialEventUrl,newUrl);
  assert.equal(db.get("SELECT checks FROM gw_detail_checks").checks,2);
  assert.deepEqual(db.get("SELECT * FROM events WHERE id=?",[id]),event);
  assert.deepEqual(db.get("SELECT * FROM gw_verified_sources WHERE event_id=?",[id]),original);
  assert.deepEqual(db.all("SELECT * FROM ut_votes"),votes);
  assert.deepEqual(db.all("SELECT * FROM play_decisions"),decisions);
});

test("a same-exhibition redirect is replaced only after a direct independent check", async t => {
  const {core,events,id}=fixture(t);
  const requested=[];
  const verifier=createDetailVerification(core,events,{inspect:async url=>{
    requested.push(url);
    return {state:"verified",final:newUrl,http:200,evidence:checks(true).evidence};
  }});
  assert.equal(await verifier.run(id),"detail_replaced");
  assert.deepEqual(requested,[oldUrl,newUrl]);
  assert.equal(events.detail(id).officialEventUrl,newUrl);
});

test("paused worker cannot persist a stale detail check and recovered job can rerun", async t => {
  const {db,core,events,id}=fixture(t);
  let release, notify;
  const entered = new Promise(resolve=>{notify=resolve;});
  const pending = new Promise(resolve=>{release=resolve;});
  const result={state:"verified",final:oldUrl,http:200,evidence:checks(true).evidence};
  const stale=createDetailVerification(core,events,{inspect:async()=>{notify();return pending;}});
  const fresh=createDetailVerification(core,events,{inspect:async()=>result});
  stale.schedule();
  const first=createWorker(core,{}, {},{detailVerification:stale},{heartbeatMs:60000});
  const second=createWorker(core,{}, {},{detailVerification:fresh});
  const active=first.processOne();
  await entered;
  db.run("UPDATE jobs SET lease_until=0 WHERE kind='verify_detail'");
  assert.equal(second.recover(),1);
  release({...result,state:"not_found",http:404});
  await active;
  assert.equal(db.get("SELECT 1 FROM gw_detail_checks"),undefined);
  assert.equal(await second.processOne(),true);
  assert.equal(db.get("SELECT state FROM gw_detail_checks").state,"verified");
});

test("rejects a 307 followed by a 200 error shell before comparing exhibition content",async()=>{
  const errorUrl="https://museum.example/error.do";
  const result=await inspectDetail(oldUrl,()=>assert.fail("error shell must not reach comparison"),null,async(url,options)=>{
    options.onResponse({status:307,initialUrl:url,finalUrl:url,redirects:[]});
    options.onResponse({status:200,initialUrl:url,finalUrl:errorUrl,redirects:[url]});
    return html(errorUrl,"홈으로 돌아가기 · 요청 처리 중 문제가 발생했습니다");
  });
  assert.equal(result.state,"empty_page");
  assert.deepEqual(result.diagnostics.map(item=>item.status),[307,200]);
});

test("decodes EUC-KR before comparing Korean exhibition evidence",async()=>{
  const result=await inspectDetail(oldUrl,doc=>{
    assert.ok(doc.text.includes("전시"));
    return checks(true);
  },null,async()=>({url:oldUrl,type:"text/html; charset=euc-kr",raw:Buffer.concat([
    Buffer.from("<body><h1>"),Buffer.from([0xc0,0xfc,0xbd,0xc3]),Buffer.from("</h1></body>"),
  ])}));
  assert.equal(result.state,"verified");
});
