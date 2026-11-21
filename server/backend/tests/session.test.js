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
  const { token } = await auth.register({ email: "s@e.com", password: "a-long-password", nickname: "세션" });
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
      { port, method, path: p, headers: { Host: "localhost:" + config.port, ...headers } },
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
      body: JSON.stringify({ email: "c@e.com", password: "a-long-password", nickname: "쿠키" }),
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

    // 그 밖의 경로: 허용되지 않은 Host, 다른 출처의 수집 요청, 키 없는 수집·소셜 로그인, 없는 경로
    assert.equal((await call(port, "GET", "/api/status", { headers: { Host: "evil.example" } })).status, 403);
    assert.equal(
      (
        await call(port, "POST", "/api/search", {
          headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call(port, "POST", "/api/search", {
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
      config.apiKey ? 202 : 503,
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
    assert.deepEqual(Object.keys(st.accessibility.places), ["matched", "not_listed"]);
    // 전시 상세: 작업 이력은 해당 전시 것만
    const id = core.merge("900", { title: "테스트 전시", venue: "어딘가" }, { provider: "test" });
    core.enqueue("detail", { event: id });
    core.enqueue("detail", { event: "culture:other" });
    const detail = JSON.parse((await call(port, "GET", "/api/events/" + encodeURIComponent(id))).body);
    assert.equal(detail.jobs.length, 1);
    assert.equal(detail.accessibility.state, "pending");
  } finally {
    await new Promise((r) => server.close(r));
    t.done();
  }
});
