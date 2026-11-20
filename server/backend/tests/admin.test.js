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
