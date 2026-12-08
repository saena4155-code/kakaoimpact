"use strict";
// 지원자(worker)·참여자(participant) 계정. 토큰은 Authorization: Bearer 로 주고받는다(/ut 화면, Expo 앱 공용).
const crypto = require("node:crypto");
const { passwordHash, verifyPassword, validateSignupPassword } = require("./auth");
const { httpError, readJson, sha256, newToken, nowIso } = require("./http");

const { withdraw } = require("./account-withdrawal");

const SESSION_DAYS = 30;
const ROLES = ["worker", "participant"];

function createMobileAuth(db, { authLimit }) {
  const publicUser = (u) => ({ id: u.id, username: u.username, nickname: u.nickname, role: u.role, socialLogin: u.password_hash === "oauth-only", needsNickname: u.username.startsWith("kakao-") && !u.nickname_set_at });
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

  function socialUser(provider, providerId, nickname, role, nicknameChosen = false) {
    return db.tx(() => {
      const linked = db.get(
        "SELECT u.* FROM mobile_users u JOIN mobile_social_accounts a ON a.user_id=u.id WHERE a.provider=? AND a.provider_id=?",
        [provider, providerId],
      );
      if (provider === "kakao" && db.get("SELECT 1 FROM kakao_unlink_jobs WHERE provider_id=?", [providerId]))
        throw httpError(409, "카카오 연결을 끊는 중이에요. 잠시 후 다시 이용해 주세요.");
      if (linked) return linked;
      if (!ROLES.includes(role)) return null;
      const id = crypto.randomUUID();
      // The hyphen keeps generated usernames outside the local signup namespace.
      const username = provider + "-" + id;
      const createdAt = nowIso();
      const user = { id, username, nickname: String(nickname).trim().slice(0, 24) || "고루다 사용자", role,
        password_hash: "oauth-only", nickname_set_at: nicknameChosen ? createdAt : null };
      db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at,nickname_set_at) VALUES(?,?,?,?,?,?,?)", [
        id, username, user.nickname, user.password_hash, role, createdAt, user.nickname_set_at,
      ]);
      db.run("INSERT INTO mobile_social_accounts(provider,provider_id,user_id) VALUES(?,?,?)", [provider, providerId, id]);
      return user;
    });
  }

  async function register(input) {
    const username = String(input.username || "")
      .trim()
      .toLowerCase();
    const password = input.password;
    const nickname = String(input.nickname || "").trim();
    if (!/^[a-z0-9_]{3,30}$/.test(username))
      throw httpError(400, "아이디는 영문 소문자·숫자·밑줄 3~30자로 입력하세요.");
    validateSignupPassword(password, username);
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
  async function route({ req, u, send, ip, sameOrigin }) {
    if (!u.pathname.startsWith("/api/mobile/")) return false;
    const action = u.pathname.slice("/api/mobile/".length);
    if (action === "me" && req.method === "GET") {
      const me = user(req);
      send(me ? { user: publicUser(me) } : { error: "로그인이 필요합니다." }, me ? 200 : 401);
      return true;
    }
    if (action === "preferences" && req.method === "PUT") {
      const me = requireUser(req, "participant");
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const input = await readJson(req, 1024);
      if (typeof input.readAloud !== "boolean" || typeof input.alerts !== "boolean") throw httpError(400, "설정을 확인해 주세요.");
      db.run("INSERT INTO mobile_preferences(user_id,read_aloud,alerts) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET read_aloud=excluded.read_aloud,alerts=excluded.alerts", [me.id,Number(input.readAloud),Number(input.alerts)]);
      send({ preferences: input });
      return true;
    }
    if (action === "profile" && req.method === "PUT") {
      const me = requireUser(req);
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const input = await readJson(req, 1024);
      const nickname = typeof input.nickname === "string" ? input.nickname.trim() : "";
      if (nickname.length < 2 || nickname.length > 24) throw httpError(400, "이름은 2~24자로 적어 주세요.");
      db.tx(() => {
        if (!publicUser(me).needsNickname || !db.run("UPDATE mobile_users SET nickname=?,nickname_set_at=? WHERE id=? AND nickname_set_at IS NULL", [nickname, nowIso(), me.id]).changes)
          throw httpError(409, "이미 이름을 정했어요.");
        db.run("UPDATE clients SET alias=? WHERE user_id=?", [nickname, me.id]);
      });
      send({ user: publicUser(db.get("SELECT * FROM mobile_users WHERE id=?", [me.id])) });
      return true;
    }
    // 기존 비밀번호 확인 요청과 지원자 계정 정보 저장을 처리한다.
    if (action === "password-check" && req.method === "POST") {
      const me = requireUser(req, "worker");
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      if (me.password_hash === "oauth-only") throw httpError(400, "카카오 계정은 비밀번호 확인 없이 고칠 수 있어요.");
      if (!authLimit(me.id + ":password")) throw httpError(429, "15분 뒤 다시 시도해 주세요.");
      const input = await readJson(req, 4096);
      if (typeof input.password !== "string" || !(await verifyPassword(input.password, me.password_hash)))
        throw httpError(403, "비밀번호가 올바르지 않아요.");
      send({ ok: true });
      return true;
    }
    if (action === "account" && req.method === "PUT") {
      const me = requireUser(req, "worker");
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const input = await readJson(req, 4096);
      const social = me.password_hash === "oauth-only";
      const nickname = typeof input.nickname === "string" ? input.nickname.trim() : "";
      if (nickname.length < 2 || nickname.length > 24) throw httpError(400, "이름 또는 별명은 2~24자로 적어 주세요.");
      const newPassword = typeof input.newPassword === "string" ? input.newPassword : "";
      if (social && newPassword) throw httpError(400, "카카오 계정의 비밀번호는 카카오에서 바꿔 주세요.");
      if (!social) {
        if (!authLimit(me.id + ":password")) throw httpError(429, "15분 뒤 다시 시도해 주세요.");
        if (typeof input.currentPassword !== "string" || !(await verifyPassword(input.currentPassword, me.password_hash)))
          throw httpError(403, "현재 비밀번호가 일치하지 않습니다.");
        if (Object.hasOwn(input, "newPasswordAgain") && newPassword !== input.newPasswordAgain)
          throw httpError(400, "새 비밀번호가 일치하지 않습니다.");
        if (newPassword) validateSignupPassword(newPassword, me.username);
      }
      const hash = newPassword ? await passwordHash(newPassword) : null;
      db.tx(() => {
        requireUser(req, "worker");
        if (!db.run("UPDATE mobile_users SET nickname=? WHERE id=? AND password_hash=?", [nickname, me.id, me.password_hash]).changes)
          throw httpError(409, "비밀번호가 이미 바뀌었어요. 다시 로그인해 주세요.");
        if (hash) {
          db.run("UPDATE mobile_users SET password_hash=? WHERE id=?", [hash, me.id]);
          db.run("DELETE FROM mobile_sessions WHERE user_id=? AND token_hash<>?", [me.id, sha256(token(req))]);
        }
      });
      send({ user: publicUser(db.get("SELECT * FROM mobile_users WHERE id=?", [me.id])), passwordChanged: Boolean(hash) });
      return true;
    }
    if (action === "password" && req.method === "PUT") {
      const me = requireUser(req, "worker");
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      if (me.password_hash === "oauth-only") throw httpError(400, "카카오 계정의 비밀번호는 카카오에서 바꿔 주세요.");
      if (!authLimit(me.id + ":password")) throw httpError(429, "15분 뒤 다시 시도해 주세요.");
      const input = await readJson(req, 4096);
      validateSignupPassword(input.newPassword, me.username);
      if (typeof input.currentPassword !== "string" || !(await verifyPassword(input.currentPassword, me.password_hash)))
        throw httpError(403, "현재 비밀번호가 올바르지 않아요.");
      const hash = await passwordHash(input.newPassword);
      db.tx(() => {
        requireUser(req, "worker");
        if (!db.run("UPDATE mobile_users SET password_hash=? WHERE id=? AND password_hash=?", [hash, me.id, me.password_hash]).changes)
          throw httpError(409, "비밀번호가 이미 바뀌었어요. 다시 로그인해 주세요.");
        db.run("DELETE FROM mobile_sessions WHERE user_id=? AND token_hash<>?", [me.id, sha256(token(req))]);
      });
      send({ ok: true });
      return true;
    }
    if (action === "withdraw" && req.method === "POST") {
      const me = requireUser(req);
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const input = await readJson(req, 4096);
      if (input.confirm !== true) throw httpError(400, "회원탈퇴를 확인해 주세요.");
      if (me.password_hash === "oauth-only") {
        const session = db.get("SELECT expires_at FROM mobile_sessions WHERE token_hash=?", [sha256(token(req))]);
        if (!session || Date.now() - (Date.parse(session.expires_at) - SESSION_DAYS * 86400000) > 10 * 60000)
          throw httpError(403, "카카오로 다시 로그인한 뒤 10분 안에 탈퇴해 주세요.");
      } else {
        if (!authLimit(me.id + ":withdraw")) throw httpError(429, "비밀번호 확인을 여러 번 시도했어요. 15분 뒤 다시 시도해 주세요.");
        if (!(await verifyPassword(String(input.password || ""), me.password_hash)))
          throw httpError(403, "비밀번호가 올바르지 않아요.");
      }
      requireUser(req);
      const id = withdraw(db,me,typeof input.successor === "string" ? input.successor.trim().toLowerCase() : "");
      send({ ok: true, kakao: id ? "pending" : "not_linked" });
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
