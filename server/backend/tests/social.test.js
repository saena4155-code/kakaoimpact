const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");
const { createAuth } = require("../auth");
const { createSocial } = require("../social-oauth");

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
