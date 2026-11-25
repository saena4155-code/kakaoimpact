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
const ENV = { GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsecret", KAKAO_REST_API_KEY: "kid" };

test("소셜 로그인: 키가 없으면 시작하지 않음", () => {
  const t = setup();
  delete process.env.GOOGLE_CLIENT_ID;
  assert.ok(t.social.begin("google", "http://localhost:3001").error);
  t.done();
});

test("Google: PKCE·state 포함 시작 → 콜백에서 회원 생성, 다시 로그인하면 같은 회원", async () => {
  const t = setup();
  Object.assign(process.env, ENV);
  const original = global.fetch;
  const seen = [];
  global.fetch = fakeProvider({ sub: "g-1", name: "구글사용자", email: "A@B.com", email_verified: true }, seen);
  try {
    const start = t.social.begin("google", "http://localhost:3001");
    const url = new URL(start.url);
    assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:3001/api/oauth/google/callback");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("state"), start.state);
    const first = await t.social.complete("google", "code", start.state);
    assert.equal(first.user.nickname, "구글사용자");
    assert.match(seen[0].body, /code_verifier=/);
    assert.match(seen[0].body, /client_secret=gsecret/);
    // 같은 state는 한 번만 쓸 수 있음
    await assert.rejects(t.social.complete("google", "code", start.state));
    const again = await t.social.complete("google", "code", t.social.begin("google", "http://localhost:3001").state);
    assert.equal(again.user.id, first.user.id);
    assert.equal(t.db.get("SELECT provider_email FROM auth_social_accounts").provider_email, "a@b.com");
  } finally {
    global.fetch = original;
    t.done();
  }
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
    const start = t.social.begin("google", "http://localhost:3001");
    await assert.rejects(t.social.complete("google", "code", start.state), /식별자/);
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
  const request = (url, headers = {}, method = "GET") =>
    new Promise((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1", port: server.address().port, path: url, method,
        headers: { Host: new URL(origin).host, Origin: origin, ...headers },
      }, (res) => {
        const responseHeaders = new Headers();
        for (let i = 0; i < res.rawHeaders.length; i += 2)
          responseHeaders.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (part) => { body += part; });
        res.on("end", () => resolve({
          status: res.statusCode, headers: responseHeaders, json: () => JSON.parse(body),
        }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end();
    });
  async function authorize(provider, role = "") {
    const start = await request(`/api/oauth/${provider}?app=ut${role ? "&role=" + role : ""}&join=ABC123`);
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
    const grant = callback.headers.getSetCookie().find((entry) => entry.startsWith("gw_mobile_oauth="));
    assert.match(grant, /HttpOnly/);
    const headers = { Cookie: grant.split(";")[0] };
    const result = await request("/api/oauth/mobile-session", headers, "POST");
    assert.equal(result.status, 200);
    assert.equal((await request("/api/oauth/mobile-session", headers, "POST")).status, 401);
    return result.json();
  }
  try {
    global.fetch = fakeProvider({ sub: "worker-google", name: "지원자" });
    const noAccount = await authorize("google");
    assert.match(noAccount.headers.get("location"), /oauth_error=signup_required/);
    const worker = await exchange(await authorize("google", "worker"));
    const existing = await exchange(await authorize("google", "participant"));
    assert.equal(existing.user.id, worker.user.id);
    assert.equal(existing.user.role, "worker");
    const me = await request("/api/mobile/me", { Authorization: "Bearer " + worker.token });
    assert.equal((await me.json()).user.role, "worker");
    global.fetch = fakeProvider({ id: 12345, properties: { nickname: "참여자" } });
    const blocked = await authorize("kakao", "participant");
    assert.match(blocked.headers.get("location"), /oauth_error=signup_required/);
    const kakaoWorker = await exchange(await authorize("kakao", "worker"));
    assert.equal(kakaoWorker.user.role, "worker");
    assert.equal(t.db.get("SELECT count(*) AS n FROM mobile_users").n, 2);
    assert.equal(t.db.get("SELECT count(*) AS n FROM auth_users").n, 0);
  } finally {
    global.fetch = originalFetch;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    t.done();
  }
});
