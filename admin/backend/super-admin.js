"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { verifyPassword } = require("../../server/backend/auth");
const { sha256, newToken, rateLimiter } = require("../../server/backend/http");
// Credentials are provisioned offline. Never exposed to public signup endpoints.
const creds = JSON.parse(fs.readFileSync(path.join(__dirname, "admin-credentials.json"), "utf8"));
function createSuperAdmin() {
  const sessions = new Map(); // 토큰 해시 → 만료 시각(ms). 서버를 다시 켜면 다시 로그인한다.
  const hash = sha256;
  const allowLogin = rateLimiter(6, 15 * 60 * 1000); // IP당 15분 6회
  return {
    actor: () => creds.username,
    allowLogin,
    async login(username, password) {
      const correct = await verifyPassword(String(password || ""), creds.password_hash);
      if (username !== creds.username || !correct) return null;
      const token = newToken();
      sessions.set(hash(token), Date.now() + 8 * 3600000);
      return token;
    },
    valid(token) {
      if (typeof token !== "string") return false;
      const key = hash(token);
      const until = sessions.get(key);
      if (!until) return false;
      if (until < Date.now()) {
        sessions.delete(key);
        return false;
      }
      return true;
    },
    logout(token) {
      if (typeof token === "string") sessions.delete(hash(token));
    },
  };
}
module.exports = { createSuperAdmin };
