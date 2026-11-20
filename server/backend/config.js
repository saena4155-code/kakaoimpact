const path = require("node:path");
const fs = require("node:fs");
const ROOT = path.resolve(__dirname, "..");
// Node.js 22 reads .env itself; no third-party environment loader is required.
if (fs.existsSync(path.join(ROOT, ".env"))) process.loadEnvFile(path.join(ROOT, ".env"));
function number(name, fallback, min = 1, max = 100000) {
  const v = Number(process.env[name] || fallback);
  if (!Number.isFinite(v) || v < min || v > max) throw Error(`환경변수 ${name} 범위를 확인하세요.`);
  return Math.floor(v);
}
const port = number("PORT", 3001, 1, 65535);
const config = {
  root: ROOT,
  port,
  host: process.env.HOST || "0.0.0.0",
  origins: (process.env.PUBLIC_ORIGINS || `http://localhost:${port},http://127.0.0.1:${port}`)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  db: path.resolve(ROOT, process.env.MUSEUM_DB || "data/museum.sqlite3"),
  apiKey: (process.env.DATA_SERVICE_KEY || "").trim(),
  aiKey: (process.env.GEMINI_API_KEY || "").trim(),
  naverId: (process.env.NAVER_CLIENT_ID || "").trim(),
  naverSecret: (process.env.NAVER_CLIENT_SECRET || "").trim(),
  accessibilityKey: (process.env.ACCESSIBILITY_SERVICE_KEY || "").trim(),
  aiProvider: (process.env.AI_PROVIDER || "gemini").trim().toLowerCase(),
  // AI_MODEL이 우선, GEMINI_MODEL은 예전 이름(호환용)
  model: (process.env.AI_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim(),
  aiIntervalMs: number("AI_REQUEST_INTERVAL_MS", 15000, 12000, 600000),
  pageSize: number("API_PAGE_SIZE", 100, 1, 1000),
  maxPages: number("MAX_SYNC_PAGES", 1000),
  attempts: number("MAX_ATTEMPTS", 5, 1, 20),
  apiLimit: number("DAILY_API_LIMIT", 8000),
  // AI_DAILY_LIMIT이 우선, DAILY_AI_LIMIT은 예전 이름(호환용)
  aiLimit: number("AI_DAILY_LIMIT", process.env.DAILY_AI_LIMIT || 15, 1, 100000),
  naverDailyLimit: number("NAVER_DAILY_LIMIT", 100, 1, 1000),
  lookback: number("LOOKBACK_DAYS", 90, 0),
  lookahead: number("LOOKAHEAD_DAYS", 365, 0),
  interval: number("SYNC_INTERVAL_HOURS", 24, 1, 8760),
};
function redact(value) {
  let out = String(value);
  for (const key of [config.apiKey, config.aiKey, config.accessibilityKey, config.naverId, config.naverSecret])
    if (key) for (const k of [key, encodeURIComponent(key)]) out = out.split(k).join("[REDACTED]");
  return out;
}
module.exports = { config, redact };
