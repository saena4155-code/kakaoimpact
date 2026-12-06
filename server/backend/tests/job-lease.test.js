"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createWorker } = require("../worker");
const { createJobLease } = require("../job-lease");
const { todayKST } = require("../http");
const { config } = require("../config");

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goruda-leases-"));
  const file = path.join(dir, "test.sqlite3");
  const connections = [];
  t.after(() => {
    for (const db of connections) db.close();
    fs.rmSync(dir, { recursive:true, force:true });
  });
  return { file, open() { const db = openDatabase(file); connections.push(db); return db; } };
}

test("정상 장시간 처리와 종료 대기 중에는 다른 워커가 실행 중인 작업을 회수하지 않는다", async t => {
  t.mock.timers.enable({ apis:["Date","setInterval"], now:Date.now() });
  const { open } = fixture(t);
  const db = open(), other = open();
  db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('last_seoul_schedule',?),('last_scheduled',?)",
    [todayKST(),String(Date.now()/1000)]);
  const core = createCore(db);
  core.enqueue("sync",{ realm:"D000",region:"서울" });
  let release;
  const worker = createWorker(core,{
    listing:() => new Promise(resolve => { release=resolve; }),
  },{});
  const competing = createWorker(createCore(other), { listing: async () => assert.fail("중복 호출") }, {});
  worker.start();
  const status = () => other.get("SELECT * FROM jobs WHERE kind='sync'");
  const initial = status();
  assert.ok(initial.run_token);
  const drained = worker.stop();
  for (let tick=0;tick<18;tick++) t.mock.timers.tick(10000);
  assert.ok(status().lease_until > initial.lease_until);
  assert.notEqual(status().heartbeat_at,initial.heartbeat_at);
  assert.equal(competing.recover(),0);
  assert.equal(await competing.processOne(),false);
  release({ items:[],total:0 });
  await drained;
  const done = status();
  assert.equal(done.completion_reason,"api_success");
  assert.equal(done.run_token,null);
  assert.ok([done.created_at,done.enqueued_at,done.started_at,done.finished_at].every(Boolean));
});

test("만료된 토큰의 늦은 결과는 다른 워커의 전시 데이터와 완료 기록을 덮지 못한다", async t => {
  const { open } = fixture(t);
  const db = open(), other = open();
  let clock = Date.now();
  t.mock.method(Date,"now",()=>clock);
  const core = createCore(db);
  core.enqueue("sync",{ realm:"D000",region:"서울" });
  let release;
  const old = createWorker(core,{ listing:() => new Promise(resolve => { release=resolve; }) },{});
  const newer = createWorker(createCore(other),{
    listing:async () => ({ items:[],total:0 }),
  },{});
  const late = old.processOne();
  const original = other.get("SELECT run_token,lease_until FROM jobs");
  assert.equal(await newer.processOne(),false);
  clock = original.lease_until+1;
  assert.equal(newer.recover(),1);
  assert.equal(await newer.processOne(),true);
  release({ items:[{ seq:"late",title:"늦은 결과",area:"서울",realmName:"전시" }],total:1 });
  await late;
  assert.equal(other.get("SELECT COUNT(*) n FROM events").n,0);
  assert.equal(other.get("SELECT status,attempts FROM jobs").status,"done");
  assert.equal(other.get("SELECT attempts FROM jobs").attempts,1);
  const attempts = other.all("SELECT run_token,outcome,finished_at,recovered_at FROM gw_job_attempts ORDER BY id");
  assert.deepEqual(attempts.map(row=>row.outcome),["interrupted","api_success"]);
  assert.equal(attempts[0].finished_at,null);
  assert.ok(attempts[0].recovered_at);
  assert.notEqual(attempts[0].run_token,attempts[1].run_token);
});

test("프로세스를 강제 종료하면 새 워커가 만료 후 재개한다", async t => {
  const { file, open } = fixture(t);
  const db = open();
  createCore(db).enqueue("sync",{ realm:"D000",region:"서울" });
  const child = spawn(process.execPath,["-e",`
    const db = require('./backend/database').openDatabase(process.argv[1]);
    const core = require('./backend/core').createCore(db);
    require('./backend/worker').createWorker(core,{ listing:() => {
      process.send('claimed');
      return new Promise(() => {});
    } },{}).processOne();
    setInterval(() => {},1000);
  `,file],{ cwd:path.join(__dirname,"../.."), stdio:["ignore","ignore","ignore","ipc"] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const [message] = await Promise.race([
    once(child,"message"),
    once(child,"exit").then(() => { throw Error("worker exited before claiming"); }),
  ]);
  assert.equal(message,"claimed");
  const exited = once(child,"exit");
  child.kill("SIGKILL");
  await exited;
  const fresh = createWorker(createCore(open()),{ listing:async ()=>({items:[],total:0}) },{});
  assert.equal(fresh.recover(),0);
  const expiredAt = db.get("SELECT lease_until FROM jobs").lease_until+1;
  t.mock.method(Date,"now",()=>expiredAt);
  assert.equal(fresh.recover(),1);
  assert.equal(await fresh.processOne(),true);
  assert.equal(db.get("SELECT status FROM jobs").status,"done");
});

test("반복 중단은 일반 실패 예산을 소모하지 않고 세 번째에 관리자 확인으로 전환된다", t => {
  const { open } = fixture(t);
  const db = open();
  let clock=Date.now();
  t.mock.method(Date,"now",()=>clock);
  createCore(db).enqueue("obsolete_job",{});
  const lease = createJobLease(db);
  const job=()=>db.get("SELECT * FROM jobs");
  for (let i=0;i<3;i++) {
    assert.ok(lease.claim(job().id,clock/1000));
    clock+=60001;
    assert.equal(lease.recover(),1);
  }
  assert.deepEqual([job().status,job().attempts,job().recovery_count,job().last_error],
    ["admin_review",0,3,"WORKER_RECOVERY_LIMIT"]);
  assert.equal(lease.claim(job().id,clock/1000),null);
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_job_attempts WHERE outcome='interrupted'").n,3);
});

test("자동 쉬운 설명 동시 실행 한도는 같은 DB를 쓰는 워커에 적용된다", t => {
  const { open } = fixture(t);
  const db = open(), other = open();
  const old = config.backgroundEasyConcurrency;
  config.backgroundEasyConcurrency = 1;
  t.after(() => { config.backgroundEasyConcurrency=old; });
  const core = createCore(db);
  core.enqueue("easy_description",{ event:"a" });
  core.enqueue("easy_description",{ event:"b" });
  const [first,second] = db.all("SELECT id FROM jobs ORDER BY id");
  const a = createJobLease(db), b = createJobLease(other);
  const ready = Date.now()/1000;
  const running = a.claim(first.id,ready);
  assert.ok(running);
  assert.equal(b.claim(second.id,ready),null);
  assert.equal(a.finish(running,{status:"done",outcome:"api_success",attempts:1}),true);
  assert.ok(b.claim(second.id,ready));
});

test("이전 DB에 새 컬럼을 추가해도 확인할 수 없는 생성·종료 기록을 채우지 않는다", t => {
  const { file, open } = fixture(t);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE jobs(id INTEGER PRIMARY KEY,kind TEXT,payload TEXT,dedupe TEXT UNIQUE,status TEXT,
    attempts INTEGER,next_at REAL,last_error TEXT,updated TEXT);
    INSERT INTO jobs VALUES(1,'detail','{}','test','done',1,0,NULL,'2020-01-01');
    INSERT INTO jobs VALUES(2,'detail','{}','unknown','running',1,0,NULL,NULL)`);
  old.close();
  const db = open();
  const job = db.get("SELECT * FROM jobs WHERE id=1");
  assert.equal(job.status,"done");
  assert.ok([job.created_at,job.enqueued_at,job.started_at,job.finished_at,job.completion_reason].every(x=>x===null));
  assert.equal(createJobLease(db).recover(),1);
  assert.equal(db.get("SELECT last_error FROM jobs WHERE id=2").last_error,"LEGACY_LEASE_UNKNOWN");
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_job_attempts").n,0);
});
