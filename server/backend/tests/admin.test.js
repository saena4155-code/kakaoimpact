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
