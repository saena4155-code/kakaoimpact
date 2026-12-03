const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createAuth } = require("../auth");
const { createSocial } = require("../social-oauth");
const { createCore } = require("../core");
const { config } = require("../config");
const { handler } = require("../server");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-social-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  return {
    db,
    social: createSocial(db, createAuth(db)),
    done() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
// 제공자 서버 흉내: 토큰 교환 → 사용자 정보
function fakeProvider(profile, seen = []) {
  return async (url, options = {}) => {
    seen.push({ url: String(url), body: options.body ? String(options.body) : "" });
    const json = String(url).includes("token") ? { access_token: "at" } : profile;
    return { ok: true, json: async () => json };
  };
}
const ENV = { KAKAO_REST_API_KEY: "kid" };

test("소셜 로그인: 키가 없으면 시작하지 않음", () => {
  const t = setup();
  delete process.env.KAKAO_REST_API_KEY;
  assert.ok(t.social.begin("kakao", "http://localhost:3001").error);
  t.done();
});

test("카카오: PKCE 없이 시작, 숫자 id·닉네임으로 회원 생성", async () => {
  const t = setup();
  Object.assign(process.env, ENV);
  const original = global.fetch;
  global.fetch = fakeProvider({ id: 12345, properties: { nickname: "카카오친구" } });
  try {
    const start = t.social.begin("kakao", "http://localhost:3001");
    assert.equal(new URL(start.url).searchParams.has("code_challenge"), false);
    const r = await t.social.complete("kakao", "code", start.state);
    assert.equal(r.user.nickname, "카카오친구");
    assert.equal(t.db.get("SELECT provider_id FROM auth_social_accounts").provider_id, "12345");
  } finally {
    global.fetch = original;
    t.done();
  }
});

test('제공자가 계정 식별자를 주지 않으면 거부("undefined" 문자열로 가입되지 않음)', async () => {
  const t = setup();
  Object.assign(process.env, ENV);
  const original = global.fetch;
  global.fetch = fakeProvider({ name: "식별자없음" });
  try {
    const start = t.social.begin("kakao", "http://localhost:3001");
    await assert.rejects(t.social.complete("kakao", "code", start.state), /식별자/);
    assert.equal(t.db.get("SELECT count(*) AS n FROM auth_users").n, 0);
  } finally {
    global.fetch = original;
    t.done();
  }
});

test("지원자·참여자 소셜 가입, 역할 유지 및 일회용 세션 교환", async () => {
  const t = setup();
  const originalFetch = global.fetch;
  const origin = "http://localhost:" + config.port;
  Object.assign(process.env, ENV);
  const server = http.createServer(handler(createCore(t.db), {}, {}));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const request = (url, headers = {}, method = "GET", body) =>
    new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : "";
      const req = http.request({
        hostname: "127.0.0.1", port: server.address().port, path: url, method,
        headers: { Host: new URL(origin).host, Origin: origin, ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}), ...headers },
      }, (res) => {
        const responseHeaders = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2)
          responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        let responseBody = "";
        res.setEncoding("utf8");
        res.on("data", (part) => { responseBody += part; });
        res.on("end", () => resolve({
          status: res.statusCode, headers: responseHeaders, json: () => JSON.parse(responseBody),
        }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(payload);
    });
  const qr = "Q".repeat(43);
  async function authorize(provider, role = "") {
    const start = await request(`/api/oauth/${provider}?app=ut${role ? "&role=" + role : ""}&join=ABC123&qr=${qr}`);
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get("location")).searchParams.get("state");
    const stateCookie = start.headers.getSetCookie()[0].split(";")[0];
    const path = `/api/oauth/${provider}/callback?code=mock&state=${state}`;
    const callback = await request(path, { Cookie: stateCookie });
    assert.equal(callback.status, 302);
    return callback;
  }
  async function exchange(callback) {
    assert.match(callback.headers.get("location"), /^\/main\?oauth=complete/);
    assert.match(callback.headers.get("location"), /join=ABC123/);
    assert.equal(new URL(callback.headers.get("location"), origin).searchParams.get("qr"), qr);
    const grant = callback.headers.getSetCookie().find((entry) => entry.startsWith("gw_mobile_oauth="));
    assert.match(grant, /HttpOnly/);
    const headers = { Cookie: grant.split(";")[0] };
    const result = await request("/api/oauth/mobile-session", headers, "POST");
    assert.equal(result.status, 200);
    assert.equal((await request("/api/oauth/mobile-session", headers, "POST")).status, 401);
    return result.json();
  }
  try {
    assert.equal((await request("/api/oauth/google")).status, 404);
    assert.equal((await request("/api/oauth/google/callback")).status, 404);
    global.fetch = fakeProvider({ id: 12346, properties: { nickname: "지원자" } });
    const noAccount = await authorize("kakao");
    assert.match(noAccount.headers.get("location"), /oauth_error=signup_required/);
    const worker = await exchange(await authorize("kakao", "worker"));
    const existing = await exchange(await authorize("kakao", "participant"));
    assert.equal(existing.user.id, worker.user.id);
    assert.equal(existing.user.role, "worker");
    const me = await request("/api/mobile/me", { Authorization: "Bearer " + worker.token });
    assert.equal((await me.json()).user.role, "worker");
    global.fetch = fakeProvider({ id: 12345, properties: { nickname: "참여자" } });
    const participant = await exchange(await authorize("kakao", "participant"));
    assert.equal(participant.user.role, "participant");
    assert.equal(participant.user.needsNickname, true);
    const headers = { Authorization: "Bearer " + participant.token };
    const blocked = await request("/api/play/me", headers);
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, "NICKNAME_REQUIRED");
    t.db.run("INSERT INTO clients(id,worker_id,alias,user_id,created_at) VALUES(?,?,?,?,?)", ["client",worker.user.id,"카카오 사용자",participant.user.id,new Date().toISOString()]);
    assert.equal((await request("/api/mobile/profile", { ...headers, Origin: "https://other.example" }, "PUT", { nickname: "새 이름" })).status, 403);
    const profile = await request("/api/mobile/profile", headers, "PUT", { nickname: "새 이름" });
    assert.equal(profile.status, 200);
    const updated = (await profile.json()).user;
    assert.equal(updated.id, participant.user.id);
    assert.equal(updated.needsNickname, false);
    assert.equal((await request("/api/play/me", headers)).status, 200);
    assert.equal((await request("/api/mobile/profile", headers, "PUT", { nickname: "다른 이름" })).status, 409);
    assert.equal(t.db.get("SELECT alias FROM clients WHERE id=?", ["client"]).alias, "새 이름");
    assert.equal(t.db.get("SELECT count(*) AS n FROM mobile_users").n, 2);
    assert.equal(t.db.get("SELECT count(*) AS n FROM auth_users").n, 0);
  } finally {
    global.fetch = originalFetch;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    t.done();
  }
});
