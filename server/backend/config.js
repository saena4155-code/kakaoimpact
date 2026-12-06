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
const aiProvider = (process.env.AI_PROVIDER || "openai").trim().toLowerCase();
const config = {
  root: ROOT,
  port,
  host: process.env.HOST || "0.0.0.0",
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || "").trim(),
  origins: (process.env.PUBLIC_ORIGINS || `http://localhost:${port},http://127.0.0.1:${port}`)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  db: path.resolve(ROOT, process.env.MUSEUM_DB || "data/museum.sqlite3"),
  apiKey: (process.env.DATA_SERVICE_KEY || "").trim(),
  aiKey: ((aiProvider === "gemini" ? process.env.GEMINI_API_KEY : process.env.OPENAI_API_KEY) || "").trim(),
  naverId: (process.env.NAVER_CLIENT_ID || "").trim(),
  naverSecret: (process.env.NAVER_CLIENT_SECRET || "").trim(),
  accessibilityKey: (process.env.ACCESSIBILITY_SERVICE_KEY || "").trim(),
  aiProvider,
  model: (process.env.AI_MODEL || (aiProvider === "gemini" ? process.env.GEMINI_MODEL || "gemini-3.5-flash-lite" : "gpt-5.6-luna")).trim(),
  pageSize: number("API_PAGE_SIZE", 100, 1, 1000),
  maxPages: number("MAX_SYNC_PAGES", 1000),
  attempts: number("MAX_ATTEMPTS", 5, 1, 20),
  lookback: number("LOOKBACK_DAYS", 90, 0),
  lookahead: number("LOOKAHEAD_DAYS", 365, 0),
  interval: number("SYNC_INTERVAL_HOURS", 24, 1, 8760),
  backgroundAiDaily: number("AI_BACKGROUND_DAILY_REQUESTS", 0, 0),
  backgroundEasyConcurrency: number("AI_BACKGROUND_EASY_CONCURRENCY", 1, 0),
  naverEmptyCacheHours: number("NAVER_EMPTY_CACHE_HOURS", 24, 1, 8760),
  naverResultCacheHours: number("NAVER_RESULT_CACHE_HOURS", 168, 1, 8760),
  naverBackgroundSpacingSeconds: number("NAVER_BACKGROUND_SPACING_SECONDS", 30, 1, 86400),
};
function publicLinkBase() {
  const usable = (value) => {
    try {
      const url = new URL(value);
      if (!["https:", "http:"].includes(url.protocol) || url.origin !== value.replace(/\/$/, "") ||
          /^(localhost\.?|.*\.localhost\.?|0\.0\.0\.0|127\..*|\[::1\]|\[::\])$/i.test(url.hostname)) return null;
      return url.origin;
    } catch {
      return null;
    }
  };
  const allowed = [...new Set(config.origins.map(usable).filter(Boolean))];
  const base = config.publicBaseUrl ? usable(config.publicBaseUrl) : allowed.length === 1 ? allowed[0] : null;
  if (base && allowed.includes(base)) return base;
  return null;
}

function redact(value) {
  let out = String(value);
  for (const key of [config.apiKey,config.aiKey,config.accessibilityKey,config.naverId,config.naverSecret,
    process.env.KAKAO_CLIENT_SECRET?.trim(),process.env.KAKAO_UNLINK_ADMIN_KEY?.trim()])
    if (key) for (const k of [key, encodeURIComponent(key)]) out = out.split(k).join("[REDACTED]");
  return out;
}
module.exports = { config, redact, publicLinkBase };
