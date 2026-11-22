"use strict";
// 이메일 회원가입·로그인과 세션 관리. 세션 토큰 원문은 쿠키에만 있고 DB에는 SHA-256 해시만 저장한다.
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const scrypt = promisify(crypto.scrypt);

// 로그인 유지: 30일 세션. 남은 기간이 15일 아래면 사용할 때 30일로 연장(슬라이딩 만료).
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const RENEW_BELOW_MS = SESSION_MS / 2;
const DUMMY_HASH = "scrypt$" + "0".repeat(32) + "$" + "0".repeat(128); // 계정 존재 여부를 응답 시간으로 드러내지 않기 위함

const { sha256: sha, nowIso: now, newToken, httpError: fail } = require("./http");
const later = (ms) => new Date(Date.now() + ms).toISOString();
const emailOf = (value) =>
  String(value || "")
    .trim()
    .toLowerCase();
const publicUser = (row) => ({ id: row.id, email: row.email, nickname: row.nickname, createdAt: row.created_at });
const validToken = (token) => typeof token === "string" && token.length > 0 && token.length <= 256;
const commonPasswords = new Set([
  "abc12345!",
  "password123!",
  "password1234!",
  "qwerty123!",
  "admin123!",
  "letmein123!",
]);

function validateSignupPassword(password, accountName) {
  if (typeof password !== "string" || password.length < 8 || password.length > 15 || /[^!-~]/.test(password) ||
      (password.match(/[A-Za-z]/g) || []).length < 3 ||
      (password.match(/[0-9]/g) || []).length < 3 ||
      !/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/.test(password)) {
    throw fail(400, "비밀번호는 8~15자로, 영문 3자 이상, 숫자 3자 이상, 특수문자 1자 이상을 넣어 주세요.");
  }
  const normalized = password.toLowerCase();
  if (normalized === accountName.toLowerCase() || commonPasswords.has(normalized))
    throw fail(400, "너무 쉽게 추측할 수 있는 비밀번호예요. 다른 비밀번호를 입력해 주세요.");
}

async function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await scrypt(password, salt, 64)).toString("hex")}`;
}
async function verifyPassword(password, encoded) {
  const [type, salt, hex] = String(encoded || "").split("$");
  if (type !== "scrypt" || !/^[a-f0-9]{32}$/.test(salt || "") || !/^[a-f0-9]{128}$/.test(hex || "")) return false;
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), Buffer.from(hex, "hex"));
}

function createAuth(db) {
  const userById = (id) => db.get("SELECT * FROM auth_users WHERE id=?", [id]);
  const userByEmail = (email) => db.get("SELECT * FROM auth_users WHERE email=?", [email]);

  function newSession(userId) {
    const token = newToken();
    const expiresAt = later(SESSION_MS);
    db.run("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [
      sha(token),
      userId,
      expiresAt,
      now(),
    ]);
    return { token, expiresAt };
  }
  const signedIn = (row) => ({ user: publicUser(row), ...newSession(row.id) });

  async function register({ email, password, nickname }) {
    email = emailOf(email);
    nickname = String(nickname || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw fail(400, "올바른 이메일을 입력하세요.");
    validateSignupPassword(password, email);
    if (nickname.length < 2 || nickname.length > 24) throw fail(400, "닉네임은 2~24자로 입력하세요.");
    const duplicate = fail(409, "이미 가입된 이메일입니다.");
    if (userByEmail(email)) throw duplicate;
    const id = crypto.randomUUID();
    const hash = await passwordHash(password);
    try {
      db.run("INSERT INTO auth_users(id,email,nickname,password_hash,created_at) VALUES(?,?,?,?,?)", [
        id,
        email,
        nickname,
        hash,
        now(),
      ]);
    } catch (e) {
      if (userByEmail(email)) throw duplicate; // 동시에 같은 이메일로 가입한 경우
      throw e;
    }
    return signedIn(userById(id));
  }

  async function login({ email, password }) {
    const row = userByEmail(emailOf(email));
    const valid = await verifyPassword(String(password || ""), row?.password_hash || DUMMY_HASH);
    if (!row || !valid) throw fail(401, "이메일 또는 비밀번호가 올바르지 않습니다.");
    return signedIn(row);
  }

  // 유효한 세션이면 { user, renewedUntil } (연장된 경우에만 renewedUntil), 아니면 null
  function touch(token) {
    if (!validToken(token)) return null;
    const hash = sha(token);
    const row = db.get(
      "SELECT u.*, s.expires_at AS session_expires FROM auth_sessions s JOIN auth_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?",
      [hash, now()],
    );
    if (!row) return null;
    let renewedUntil = null;
    if (Date.parse(row.session_expires) - Date.now() < RENEW_BELOW_MS) {
      renewedUntil = later(SESSION_MS);
      db.run("UPDATE auth_sessions SET expires_at=? WHERE token_hash=?", [renewedUntil, hash]);
    }
    return { user: publicUser(row), renewedUntil };
  }

  return {
    register,
    login,
    touch,
    current: (token) => touch(token)?.user ?? null,
    logout: (token) => validToken(token) && db.run("DELETE FROM auth_sessions WHERE token_hash=?", [sha(token)]),
    cleanup: () => db.run("DELETE FROM auth_sessions WHERE expires_at<=?", [now()]).changes, // 서버 시작 시 + 6시간마다
    socialSession: (userId) => signedIn(userById(userId)),
  };
}
module.exports = { createAuth, passwordHash, verifyPassword, validateSignupPassword, SESSION_MS };
