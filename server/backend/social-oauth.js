"use strict";
// Google·카카오 소셜 로그인 (OAuth 2.0 Authorization Code 방식)
// 1) begin: 제공자 로그인 화면 주소를 만든다. state(요청 위조 방지)와 Google은 PKCE까지 붙인다.
// 2) complete: 콜백으로 받은 code를 서버에서 토큰으로 교환 → 사용자 정보 조회 → 회원 연결 또는 생성 → 세션 발급
// 이메일이 같아도 기존 이메일 계정과 자동으로 합치지 않는다(계정 탈취 방지).
const crypto = require("node:crypto");

const PROVIDERS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    scope: "openid email profile",
    pkce: true,
    idEnv: "GOOGLE_CLIENT_ID",
    secretEnv: "GOOGLE_CLIENT_SECRET",
    providerId: (p) => p.sub,
    nickname: (p) => p.name || p.given_name || "Google 사용자",
    email: (p) => (p.email_verified && p.email ? String(p.email).toLowerCase() : null),
  },
  kakao: {
    authorize: "https://kauth.kakao.com/oauth/authorize",
    token: "https://kauth.kakao.com/oauth/token",
    profile: "https://kapi.kakao.com/v2/user/me",
    scope: null, // 카카오는 콘솔의 동의항목(닉네임) 설정을 따른다
    pkce: false,
    idEnv: "KAKAO_REST_API_KEY",
    secretEnv: "KAKAO_CLIENT_SECRET",
    providerId: (p) => p.id,
    nickname: (p) => p.properties?.nickname || p.kakao_account?.profile?.nickname || "카카오 사용자",
    email: () => null,
  },
};
const STATE_TTL = 5 * 60 * 1000;
const TIMEOUT = 12000;
const b64 = (x) => Buffer.from(x).toString("base64url");
const sha256 = (x) => crypto.createHash("sha256").update(x).digest();

function createSocial(db, auth, mobile) {
  const pending = new Map();
  function settings(provider) {
    const p = PROVIDERS[provider];
    const clientId = p && process.env[p.idEnv];
    return clientId ? { ...p, clientId, clientSecret: process.env[p.secretEnv] || "" } : null;
  }

  function begin(provider, origin, mobileFlow = null) {
    const p = settings(provider);
    if (!p) return { error: "해당 소셜 로그인 앱 키가 설정되지 않았습니다." };
    const state = b64(crypto.randomBytes(24));
    const verifier = b64(crypto.randomBytes(32));
    const redirect = `${origin}/api/oauth/${provider}/callback`;
    const url = new URL(p.authorize);
    const query = { client_id: p.clientId, redirect_uri: redirect, response_type: "code", state };
    if (p.scope) query.scope = p.scope;
    if (p.pkce) Object.assign(query, { code_challenge: b64(sha256(verifier)), code_challenge_method: "S256" });
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);

    const t = Date.now();
    pending.set(state, { provider, verifier, redirect, mobileFlow, expires: t + STATE_TTL });
    if (pending.size > 1000) for (const [k, v] of pending) if (v.expires < t) pending.delete(k);
    return { url: url.href, state };
  }

  async function fetchJson(url, options, message) {
    const res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT) });
    if (!res.ok) throw Error(message);
    return res.json();
  }

  async function complete(provider, code, state) {
    const req = pending.get(state);
    pending.delete(state);
    if (!req || req.provider !== provider || req.expires < Date.now() || !code)
      throw Error("로그인 요청이 만료되었거나 올바르지 않습니다.");
    const p = settings(provider);
    if (!p) throw Error("소셜 로그인 설정이 없습니다.");

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: p.clientId,
      redirect_uri: req.redirect,
      code,
    });
    if (p.clientSecret) form.set("client_secret", p.clientSecret);
    if (p.pkce) form.set("code_verifier", req.verifier);
    const token = await fetchJson(
      p.token,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form,
      },
      "소셜 인증 토큰 교환에 실패했습니다.",
    );
    if (!token.access_token) throw Error("소셜 인증 토큰이 없습니다.");
    const profile = await fetchJson(
      p.profile,
      { headers: { Authorization: "Bearer " + token.access_token } },
      "소셜 사용자 정보 조회에 실패했습니다.",
    );

    const providerId = String(p.providerId(profile) ?? "");
    if (!providerId) throw Error("소셜 계정 식별자를 확인할 수 없습니다.");
    if (req.mobileFlow) {
      const mobileUser = mobile.socialUser(provider, providerId, p.nickname(profile), req.mobileFlow.role);
      return { mobileUser };
    }
    const linked = db.get("SELECT user_id FROM auth_social_accounts WHERE provider=? AND provider_id=?", [
      provider,
      providerId,
    ]);
    return auth.socialSession(linked?.user_id ?? createUser(provider, providerId, p, profile));
  }

  function createUser(provider, providerId, p, profile) {
    const userId = crypto.randomUUID();
    const nickname = String(p.nickname(profile)).slice(0, 24) || "고루다 사용자";
    // 실제로 쓰지 않는 고유 이메일(auth_users.email은 필수·중복 불가)
    const placeholder = `${provider}-${crypto.createHash("sha256").update(providerId).digest("hex")}@social.gwittum.invalid`;
    db.tx(() => {
      db.run("INSERT INTO auth_users(id,email,nickname,password_hash,created_at) VALUES(?,?,?,?,?)", [
        userId,
        placeholder,
        nickname,
        "oauth-only",
        new Date().toISOString(),
      ]);
      db.run("INSERT INTO auth_social_accounts(provider,provider_id,user_id,provider_email) VALUES(?,?,?,?)", [
        provider,
        providerId,
        userId,
        p.email(profile),
      ]);
    });
    return userId;
  }

  return { begin, complete, mobileFlow: (state) => pending.get(state)?.mobileFlow };
}
module.exports = { createSocial };
