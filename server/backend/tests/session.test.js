const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createAuth, SESSION_MS } = require("../auth");
const { createCore } = require("../core");
const { handler, afterLogin } = require("../server");
const { config } = require("../config");
const { createWorker } = require("../worker");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  return {
    db,
    dir,
    done() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("세션 연장(슬라이딩 만료)과 만료 세션 정리", async () => {
  const t = setup();
  const auth = createAuth(t.db);
  const { token } = await auth.register({ email: "s@e.com", password: "River123!Stone", nickname: "세션" });
  assert.equal(auth.touch(token).renewedUntil, null); // 새 세션은 연장 불필요
  // 남은 기간이 절반 아래 → 연장
  t.db.run("UPDATE auth_sessions SET expires_at=?", [new Date(Date.now() + SESSION_MS / 4).toISOString()]);
  const renewed = auth.touch(token);
  assert.ok(Date.parse(renewed.renewedUntil) > Date.now() + SESSION_MS * 0.9);
  // 만료 → 로그인 안 됨, 정리 시 삭제
  t.db.run("UPDATE auth_sessions SET expires_at=?", [new Date(Date.now() - 1000).toISOString()]);
  assert.equal(auth.touch(token), null);
  assert.equal(auth.cleanup(), 1);
  assert.equal(t.db.get("SELECT count(*) AS n FROM auth_sessions").n, 0);
  t.done();
});

function call(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: "127.0.0.1", port, method, path: p, headers: { Host: "localhost:" + config.port, ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

test("쿠키 로그인 흐름: 가입 → 쿠키 → me → / 자동 이동 → 로그아웃, 캐시 헤더", async () => {
  const t = setup();
  const core = createCore(t.db);
  const accessibility = { diagnostics: () => ({}) };
  const server = http.createServer(handler(core, { schedule() {} }, accessibility));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const origin = "http://localhost:" + config.port;
  try {
    const reg = await call(port, "POST", "/api/auth/register", {
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "c@e.com", password: "River123!Stone", nickname: "쿠키" }),
    });
    assert.equal(reg.status, 201);
    const body = JSON.parse(reg.body);
    assert.equal(body.token, undefined); // 토큰은 본문에 없음
    assert.equal(body.next, afterLogin());
    const setCookie = reg.headers["set-cookie"][0];
    assert.match(setCookie, /^gw_session=[A-Za-z0-9_-]+; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+/);
    const cookie = setCookie.split(";")[0];

    const me = await call(port, "GET", "/api/auth/me", { headers: { Cookie: cookie } });
    assert.equal(me.status, 200);
    assert.equal(JSON.parse(me.body).user.nickname, "쿠키");

    const home = await call(port, "GET", "/", { headers: { Cookie: cookie } });
    assert.equal(home.status, 302);
    assert.equal(home.headers.location, afterLogin());
    // 이메일 로그인이 없으면 지원자·참여자 앱으로 보낸다
    const guest = await call(port, "GET", "/");
    assert.equal(guest.status, 302);
    assert.equal(guest.headers.location, "/main");
    // 예전 앱 주소와 이미 보낸 초대 링크는 /main으로 넘어간다
    assert.equal((await call(port, "GET", "/ut")).headers.location, "/main");
    assert.equal((await call(port, "GET", "/ut.html?join=A1B2C3")).headers.location, "/main?join=A1B2C3");
    assert.equal((await call(port, "GET", "/main")).status, 200);

    // 다른 출처에서 로그아웃 요청 → 거부
    assert.equal(
      (await call(port, "POST", "/api/auth/logout", { headers: { Cookie: cookie, Origin: "https://evil.example" } }))
        .status,
      403,
    );
    const out = await call(port, "POST", "/api/auth/logout", { headers: { Cookie: cookie, Origin: origin } });
    assert.equal(out.status, 200);
    assert.match(out.headers["set-cookie"][0], /Max-Age=0/);
    assert.equal((await call(port, "GET", "/api/auth/me", { headers: { Cookie: cookie } })).status, 401);

    // 캐시 정책: 화면 파일은 no-cache + ETag(304), 아이콘은 7일, API는 no-store
    const js = await call(port, "GET", "/app.js");
    assert.equal(js.headers["cache-control"], "no-cache");
    assert.equal((await call(port, "GET", "/app.js", { headers: { "If-None-Match": js.headers.etag } })).status, 304);
    assert.equal((await call(port, "GET", "/icons/icon-192.png")).headers["cache-control"], "public, max-age=604800");
    assert.match((await call(port, "GET", "/manifest.webmanifest")).headers["content-type"], /manifest\+json/);
    assert.equal((await call(port, "GET", "/sw.js")).status, 200);
    assert.equal((await call(port, "GET", "/api/events")).headers["cache-control"], "no-store");

    // 허용되지 않은 Host와 폐기된 공개 수집 경로
    assert.equal((await call(port, "GET", "/api/status", { headers: { Host: "evil.example" } })).status, 403);
    assert.equal(
      (
        await call(port, "POST", "/api/search", {
          headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await call(port, "POST", "/api/search", {
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      404,
    );
    assert.equal((await call(port, "GET", "/api/oauth/naver")).status, 404);
    assert.equal(
      (
        await call(port, "POST", "/api/auth/login", {
          headers: { Origin: origin, "Content-Type": "text/plain" },
          body: "x",
        })
      ).status,
      415,
    );
    assert.equal(
      (
        await call(port, "POST", "/api/auth/login", {
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "[1]",
        })
      ).status,
      400,
    );
    const st = JSON.parse((await call(port, "GET", "/api/status")).body);
    assert.deepEqual(st, { ok: true });
    const id = core.merge("900", { title: "테스트 전시", venue: "어딘가" }, { provider: "test" });
    core.enqueue("detail", { event: id });
    core.enqueue("detail", { event: "culture:other" });
    const detail = JSON.parse((await call(port, "GET", "/api/events/" + encodeURIComponent(id))).body);
    assert.equal(detail.fields.title.value, "테스트 전시");
    for (const field of ["jobs", "history", "pendingChanges", "firstSeen", "lastSeen", "apiCheckedAt", "officialCheckedAt"])
      assert.equal(Object.hasOwn(detail, field), false);
    assert.equal(detail.accessibility.state, "pending");
  } finally {
    await new Promise((r) => server.close(r));
    t.done();
  }
});

test("관리자 수집은 권한·출처·중복·호출 한도를 확인하고 공개 조회와 분리된다", async t => {
  const fixture = setup();
  const core = createCore(fixture.db);
  const worker = createWorker(core, {}, {});
  const admin = { valid: (token) => token === "fixture-admin-session" };
  let rechecks=0;
  const naverAuto={ startRecheck:()=>{ rechecks++; return true; }, recheck:{running:false} };
  const server = http.createServer(handler(core, worker, { diagnostics: () => ({}) }, undefined, undefined, naverAuto, admin));
  const originalKey = config.apiKey;
  config.apiKey = "fixture-only";
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const origin = "http://localhost:" + config.port;
    const adminCookie = "gw_super_admin=fixture-admin-session";
    const endpoint = "/api/super-admin/collection/sync";
    const post = (p, body, cookie, requestOrigin = origin) => call(port, "POST", p, {
      headers: { Origin: requestOrigin, "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
      body: JSON.stringify(body),
    });
    const conditions = { q: "Gallery", region: "서울" };
    assert.equal((await post(endpoint, conditions)).status, 401);
    const user = await post("/api/auth/register", {
      email: "collection@example.com", password: "River123!Stone", nickname: "일반 사용자",
    });
    assert.equal(user.status, 201);
    const userCookie=user.headers["set-cookie"][0].split(";")[0];
    assert.equal((await post(endpoint, conditions, userCookie)).status, 401);
    assert.equal((await post("/api/search", conditions, adminCookie)).status, 404);
    assert.equal((await post(endpoint, conditions, adminCookie, "https://other.example")).status, 403);
    assert.equal((await post(endpoint, conditions, adminCookie)).status, 202);
    assert.equal((await post(endpoint, { ...conditions, q: " gallery " }, adminCookie)).status, 409);
    fixture.db.run("UPDATE jobs SET status='running' WHERE kind='sync'");
    assert.equal((await post(endpoint, conditions, adminCookie)).status, 409);
    assert.equal(fixture.db.get("SELECT COUNT(*) AS n FROM jobs WHERE kind='sync'").n, 1);
    assert.equal((await post(endpoint, { q: "Next", region: "경기" }, adminCookie)).status, 202);
    assert.equal((await post(endpoint, { q: "Another", region: "서울" }, adminCookie)).status, 202);
    assert.equal((await post(endpoint, { q: "Limited", region: "서울" }, adminCookie)).status, 429);
    const status = "/api/super-admin/collection/status";
    assert.equal((await call(port, "GET", status)).status, 401);
    assert.equal((await call(port, "GET", status, { headers: { Cookie: adminCookie } })).status, 200);
    for(const route of ["collection/easy-descriptions","naver/status","naver/recheck"]) {
      const path="/api/super-admin/"+route;
      assert.equal((await call(port,"GET",path)).status,401);
      assert.equal((await call(port,"GET",path,{headers:{Cookie:userCookie}})).status,401);
      const authorized=await call(port,"GET",path,{headers:{Cookie:adminCookie}});
      assert.equal(authorized.status,200);
      assert.equal(authorized.headers["cache-control"],"no-store");
    }
    const recheck="/api/super-admin/naver/recheck";
    assert.equal((await post(recheck,{},userCookie)).status,401);
    assert.equal((await post(recheck,{},adminCookie,"https://other.example")).status,403);
    assert.equal((await post(recheck,{},adminCookie,"")).status,403);
    assert.equal(rechecks,0);
    assert.equal((await post(recheck,{},adminCookie)).status,202);
    assert.equal(rechecks,1);
    const previousRecheck=naverAuto.startRecheck;
    naverAuto.startRecheck=()=>{ throw Object.assign(Error("private-upstream-fixture"),{status:502}); };
    const failure=await post(recheck,{},adminCookie);
    assert.equal(failure.status,500);
    assert.doesNotMatch(failure.body,/private-upstream-fixture|logs|jobs/i);
    naverAuto.startRecheck=previousRecheck;
    for(const path of ["/server/.env","/admin/backend/admin-credentials.json","/server/data/museum.sqlite3"])
      assert.equal((await call(port,"GET",path)).status,404);
    const id = core.merge("901", {
      title: "Gallery exhibition", venue: "Test venue", region: "서울", genre: "전시",
      start: "2020-01-01", end: "2099-12-31",
    }, { provider:"test",token:"private-source-fixture" });
    const url="https://venue.example/exhibitions/1?exNo=7&serviceKey=private-key-fixture";
    const fields=JSON.parse(fixture.db.get("SELECT fields FROM events WHERE id=?",[id]).fields);
    fields.eventUrl={value:url,source:{url,posterId:42},actor:"fixture-user"};
    fixture.db.run("UPDATE events SET fields=? WHERE id=?",[JSON.stringify(fields),id]);
    fixture.db.run("INSERT INTO gw_verified_sources VALUES(?,?,?,?,?)",[id,"공식 전시 소개입니다.",url,"human_verified","fixture"]);
    fixture.db.run("INSERT INTO gw_source_facts VALUES(?,?,?,?,?)",[id,"venue_identity",
      JSON.stringify({kind:"offline",facilityName:"Test venue",reason:"private-match-fixture"}),url,"fixture"]);
    const list = await call(port, "GET", "/api/events?q=Gallery&region=" + encodeURIComponent("서울"));
    assert.equal(list.status, 200);
    assert.match(list.body, /Gallery exhibition/);
    const publicDetail=await call(port,"GET","/api/events/"+encodeURIComponent(id));
    assert.equal(publicDetail.status,200);
    for(const response of [list,publicDetail])
      assert.doesNotMatch(response.body,/private-key-fixture|private-source-fixture|private-match-fixture|fixture-user|posterId|human_verified/);
    const publicData=JSON.parse(publicDetail.body);
    assert.equal(publicData.fields.eventUrl.value,"https://venue.example/exhibitions/1?exNo=7");
    assert.equal(publicData.descriptionText,"공식 전시 소개입니다.");
    const adminDetail = await call(port, "GET", "/api/super-admin/event/" + encodeURIComponent(id), {
      headers: { Cookie: adminCookie },
    });
    assert.equal(adminDetail.status, 200);
    const diagnostics = JSON.parse(adminDetail.body);
    assert.ok(Array.isArray(diagnostics.jobs));
    assert.ok(Array.isArray(diagnostics.history));
    assert.equal(diagnostics.pendingChanges, 0);
    assert.equal(diagnostics.fields.eventUrl.source.posterId,42);

    const testId=core.merge("902",{title:"수동 검색 검증",venue:"Test venue",region:"서울",genre:"전시"},{});
    const naver=require("../../../admin/backend/naver-search");
    let entered,release;
    const started=new Promise(resolve=>{entered=resolve;});
    const blocked=new Promise(resolve=>{release=resolve;});
    const mocked=t.mock.method(naver,"searchEvent",async()=>{
      entered();
      await blocked;
      return { cached:true,candidates:[],status:"empty" };
    });
    const manual="/api/super-admin/naver/search/"+encodeURIComponent(testId);
    const first=post(manual,{},adminCookie);
    try {
      await Promise.race([started,first.then(result=>assert.fail("관리자 검색이 시작되기 전에 종료됨: "+result.status))]);
      assert.equal((await post(manual,{},adminCookie)).status,409);
      assert.equal(mocked.mock.callCount(),1);
    } finally {
      release();
      await first;
    }
    for(let i=0;i<9;i++) assert.equal((await post(manual,{},adminCookie)).status,200);
    assert.equal((await post(manual,{},adminCookie)).status,429);
  } finally {
    config.apiKey = originalKey;
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    fixture.done();
  }
});
