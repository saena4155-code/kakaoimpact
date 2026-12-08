"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createEvents } = require("../events");
const { createEasyDescription } = require("../easy-description");
const { config } = require("../config");

const oldUrl = "https://museum.example/old";
const newUrl = "https://museum.example/new";
const thirdUrl = "https://museum.example/third";
const agreement = "https://museum.example/terms";
const original = "그림으로 숲과 강을 소개하는 전시입니다.";
const easyText = "숲을 그린 그림을 볼 수 있어요.";
function services(db, ai) {
  const core = createCore(db);
  const events = createEvents(db);
  const easy = createEasyDescription(core,events,{requireUser:()=>({id:"supporter"})},ai);
  const setSource = (id,url) => core.saveVerifiedOriginal(id,original,url,"human_verified");
  const seed = seq => {
    const id = core.merge(seq,{title:"기억의 정원",genre:"전시"},{provider:"fixture"});
    setSource(id,oldUrl);
    return id;
  };
  const post = async id => {
    let result;
    await easy.route({req:{method:"POST"},u:{pathname:"/api/easy-description/"+id},
      send:(body,status)=>{result={status,body};}});
    return result;
  };
  return {easy,seed,setSource,post};
}

function fixtureKey(t) {
  const previous = config.aiKey;
  config.aiKey = "fixture";
  t.after(()=>{config.aiKey=previous;});
}

test("previously restricted cache stays hidden on both paths until current source permission is confirmed", async t => {
  const db = openDatabase(":memory:");
  t.after(()=>db.close());
  fixtureKey(t);
  let calls=0;
  const {easy,seed,setSource,post}=services(db,{easyDescription:async()=>{calls++;return easyText;}});
  const id=seed("one"), other=seed("two");
  for (const event of [id,other]) {
    easy.allowSource(event,agreement);
    assert.equal((await post(event)).status,200);
  }
  const originalHash=db.get(`SELECT s.source_hash FROM gw_easy_cache_sources s JOIN gw_easy_ai_cache c USING(cache_key)
    WHERE c.event_id=? AND s.relation='generated'`,[id]).source_hash;
  easy.recordPermission(other,"unconfirmed",agreement);
  db.run("INSERT INTO gw_worker_explanations VALUES(?,?,?,?)",[id,"supporter","지원자 설명","t"]);
  db.run("INSERT INTO gw_session_explanations VALUES(?,?,?)",["vote",id,"투표 설명"]);

  const assertHeld = async () => {
    assert.equal(easy.cachedText(id),"");
    assert.equal((await post(id)).body.code,"SOURCE_PERMISSION_REQUIRED");
    assert.equal(easy.cachedText(other),easyText);
  };
  easy.recordPermission(id,"kogl4",agreement);
  await assertHeld();
  setSource(id,newUrl);
  await assertHeld();
  easy.recordPermission(id,"review_required",agreement);
  await assertHeld();
  easy.allowSource(id,agreement);
  assert.equal(easy.cachedText(id),easyText);
  assert.equal((await post(id)).body.cached,true);
  setSource(id,thirdUrl);
  await assertHeld();
  assert.equal(calls,2);
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_ai_cache").n,2);
  assert.deepEqual(db.all(`SELECT relation,source_hash FROM gw_easy_cache_sources s JOIN gw_easy_ai_cache c USING(cache_key)
    WHERE c.event_id=? ORDER BY relation`,[id]).map(r=>[r.relation,r.source_hash]),
  [["generated",originalHash],["restricted",originalHash]]);
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation,"지원자 설명");
  assert.equal(db.get("SELECT explanation FROM gw_session_explanations").explanation,"투표 설명");
});

test("existing identifiable restrictions are linked on migration without removing cache rows", async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"goruda-cache-rights-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fixtureKey(t);
  const file=path.join(dir,"copy.sqlite3");
  let db=openDatabase(file);
  let service=services(db,{easyDescription:async()=>easyText});
  const id=service.seed("legacy");
  const unmatched=service.seed("legacy-changed-before-migration");
  service.easy.allowSource(id,agreement);
  await service.easy.generate(id);
  service.easy.recordPermission(id,"kogl4",agreement);
  service.easy.allowSource(unmatched,agreement);
  await service.easy.generate(unmatched);
  service.easy.recordPermission(unmatched,"kogl4",agreement);
  service.setSource(unmatched,newUrl);
  const previousDecisions=db.all("SELECT * FROM gw_easy_source_decisions ORDER BY event_id,source_hash");
  db.run("DELETE FROM gw_auto_migrations WHERE name='link-existing-easy-cache-restrictions-v1'");
  db.run("DROP TABLE gw_easy_cache_sources");
  db.close();
  for (let pass=0;pass<2;pass++) {
    db=openDatabase(file);
    try {
      service=services(db,{});
      assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_ai_cache").n,2);
      assert.deepEqual(db.all("SELECT * FROM gw_easy_source_decisions ORDER BY event_id,source_hash"),previousDecisions);
      assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_cache_sources WHERE relation='restricted'").n,1);
      service.setSource(id,newUrl);
      assert.equal(service.easy.cachedText(id),"");
    } finally {db.close();}
  }
});

test("in-flight result cannot be saved for a different source URL even after that source is approved", async t => {
  const db=openDatabase(":memory:");
  t.after(()=>db.close());
  fixtureKey(t);
  let finish;
  const {easy,seed,setSource}=services(db,{easyDescription:()=>new Promise(resolve=>{finish=resolve;})});
  const id=seed("race");
  easy.allowSource(id,agreement);
  const pending=easy.generate(id);
  // 이용 조건 판단(비동기)이 끝나고 쉬운 설명 생성이 시작될 때까지 기다린다.
  while (!finish) await new Promise(resolve=>setImmediate(resolve));
  setSource(id,newUrl);
  easy.allowSource(id,agreement);
  finish(easyText);
  assert.equal((await pending)[1].code,"EASY_SOURCE_CHANGED");
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_ai_cache").n,0);
});
