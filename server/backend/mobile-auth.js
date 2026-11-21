"use strict";
// 지원자(worker)·참여자(participant) 계정. 토큰은 Authorization: Bearer 로 주고받는다(/ut 화면, Expo 앱 공용).
const crypto = require("node:crypto");
const { passwordHash, verifyPassword } = require("./auth");
const { httpError, readJson, sha256, newToken, nowIso } = require("./http");

const SESSION_DAYS = 30;
const ROLES = ["worker", "participant"];

function createMobileAuth(db, { authLimit }) {
  const publicUser = (u) => ({ id: u.id, username: u.username, nickname: u.nickname, role: u.role });
  const token = (req) => (req.headers.authorization || "").match(/^Bearer ([A-Za-z0-9_-]{30,})$/)?.[1];

  function user(req) {
    const t = token(req);
    if (!t) return null;
    return db.get(
      "SELECT u.* FROM mobile_users u JOIN mobile_sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires_at>?",
      [sha256(t), nowIso()],
    );
  }

  // role을 주면 그 역할만 통과시킨다.
  function requireUser(req, role, message) {
    const u = user(req);
    if (!u) throw httpError(401, "로그인 후 이용해 주세요.");
    if (role && u.role !== role) throw httpError(403, message || "권한이 없어요.");
    return u;
  }

  function startSession(u) {
    const t = newToken();
    db.run("INSERT INTO mobile_sessions(token_hash,user_id,expires_at) VALUES(?,?,?)", [
      sha256(t),
      u.id,
      new Date(Date.now() + SESSION_DAYS * 86400000).toISOString(),
    ]);
    return { token: t, user: publicUser(u) };
  }

  function socialUser(provider, providerId, nickname, role) {
    return db.tx(() => {
      const linked = db.get(
        "SELECT u.* FROM mobile_users u JOIN mobile_social_accounts a ON a.user_id=u.id WHERE a.provider=? AND a.provider_id=?",
        [provider, providerId],
      );
      if (linked) return linked;
      if (!ROLES.includes(role)) return null;
      const id = crypto.randomUUID();
      // The hyphen keeps generated usernames outside the local signup namespace.
      const username = provider + "-" + id;
      const user = { id, username, nickname: String(nickname).trim().slice(0, 24) || "귀뜸 사용자", role };
      db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", [
        id, username, user.nickname, "oauth-only", role, nowIso(),
      ]);
      db.run("INSERT INTO mobile_social_accounts(provider,provider_id,user_id) VALUES(?,?,?)", [provider, providerId, id]);
      return user;
    });
  }

  async function register(input) {
    const username = String(input.username || "")
      .trim()
      .toLowerCase();
    const password = String(input.password || "");
    const nickname = String(input.nickname || "").trim();
    if (!/^[a-z0-9_]{3,30}$/.test(username))
      throw httpError(400, "아이디는 영문 소문자·숫자·밑줄 3~30자로 입력하세요.");
    if (password.length < 8 || password.length > 128) throw httpError(400, "비밀번호는 8~128자로 입력하세요.");
    if (nickname.length < 2 || nickname.length > 24) throw httpError(400, "이름 또는 별명은 2~24자로 입력하세요.");
    if (!ROLES.includes(input.role)) throw httpError(400, "이용 방법을 선택하세요.");
    const taken = () => db.get("SELECT id FROM mobile_users WHERE username=?", [username]);
    if (taken()) throw httpError(409, "이미 사용 중인 아이디입니다.");
    const id = crypto.randomUUID();
    const hash = await passwordHash(password);
    try {
      db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", [
        id,
        username,
        nickname,
        hash,
        input.role,
        nowIso(),
      ]);
    } catch (e) {
      if (taken()) throw httpError(409, "이미 사용 중인 아이디입니다.");
      throw e;
    }
    return startSession(db.get("SELECT * FROM mobile_users WHERE id=?", [id]));
  }

  async function login(input) {
    const username = String(input.username || "")
      .trim()
      .toLowerCase();
    const u = db.get("SELECT * FROM mobile_users WHERE username=?", [username]);
    if (!u || !(await verifyPassword(String(input.password || ""), u.password_hash)))
      throw httpError(401, "아이디 또는 비밀번호가 올바르지 않습니다.");
    return startSession(u);
  }

  // /api/mobile/* 라우트. 처리했으면 true.
  async function route({ req, u, send, ip }) {
    if (!u.pathname.startsWith("/api/mobile/")) return false;
    const action = u.pathname.slice("/api/mobile/".length);
    if (action === "me" && req.method === "GET") {
      const me = user(req);
      send(me ? { user: publicUser(me) } : { error: "로그인이 필요합니다." }, me ? 200 : 401);
      return true;
    }
    if (action === "logout" && req.method === "POST") {
      const t = token(req);
      if (t) db.run("DELETE FROM mobile_sessions WHERE token_hash=?", [sha256(t)]);
      send({ ok: true });
      return true;
    }
    if (req.method !== "POST" || !["register", "login"].includes(action)) throw httpError(404, "NOT_FOUND");
    const input = await readJson(req, 4096);
    if (!authLimit(`${ip}:${action}`)) throw httpError(429, "잠시 후 다시 시도하세요.");
    if (action === "register") send(await register(input), 201);
    else send(await login(input));
    return true;
  }

  return { user, requireUser, publicUser, route, socialUser, startSession };
}

module.exports = { createMobileAuth, ROLES };
