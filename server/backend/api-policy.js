"use strict";
const { AsyncLocalStorage } = require("node:async_hooks");
const { todayKST } = require("./http");
const { config } = require("./config");

const background = new AsyncLocalStorage();
const providers = ["culture", "openai", "gemini", "naver", "naver_local"];
const apiError = (message, provider, retryAt) => Object.assign(Error(message), { provider, retryAt });

function configured(provider) {
  if (provider === "culture") return !!config.apiKey;
  if (provider === "naver" || provider === "naver_local") return !!(config.naverId && config.naverSecret);
  return provider === config.aiProvider && !!(config.aiKey && config.model);
}

function resumeProvider(db, provider) {
  if (!providers.includes(provider) || !configured(provider)) throw Error("API_PROVIDER_NOT_CONFIGURED");
  return db.tx(() => {
    db.run("DELETE FROM gw_api_holds WHERE provider=? AND reason='admin_review'", [provider]);
    const queued = new Date().toISOString();
    return db.run(`UPDATE jobs SET status='queued',next_at=0,updated=?,enqueued_at=?,started_at=NULL,finished_at=NULL,
      completion_reason=NULL WHERE status='admin_review' AND
      (SELECT provider FROM gw_job_attempts WHERE job_id=jobs.id ORDER BY id DESC LIMIT 1)=?`,
      [queued,queued,provider]).changes;
  });
}

function classify(error) {
  const message = String(error?.message || "");
  const provider = providers.includes(error?.provider) ? error.provider : null;
  const retryAt = Number.isFinite(error?.retryAt) ? error.retryAt : 0;
  const http = /^HTTP_([1-5]\d\d)$/.exec(message)?.[1];
  if (/^(AI_NOT_CONFIGURED|AI_BACKGROUND_BUDGET_NOT_CONFIGURED|DATA_SERVICE_KEY_MISSING|NAVER_NOT_CONFIGURED)$/.test(message))
    return { type:"config_wait", code:message, provider };
  if ((provider && ["401","403"].includes(http)) || /^(API_AUTH_ERROR|API_AUTH_OR_GATEWAY_ERROR|API_QUOTA_REVIEW)$/.test(message))
    return { type:"admin_review", code:http ? "HTTP_" + http : message, provider };
  if (http === "429" || /^(API_RATE_LIMIT|AI_BACKGROUND_DAILY_LIMIT|NAVER_DAILY_LIMIT|NAVER_BACKGROUND_PACING)$/.test(message))
    return { type:"rate_limit", code:http ? "HTTP_429" : message, provider, retryAt };
  if (http === "408" || http?.startsWith("5") ||
      /^(NETWORK_TIMEOUT|EASY_DESCRIPTION_TEMPORARY|EXHIBITION_REFRESH_TEMPORARY|API_UPSTREAM_ERROR)$/.test(message) ||
      /^(ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|EPIPE|ENOTFOUND)$/.test(error?.code || "") ||
      error?.name === "TimeoutError")
    return { type:"transient", code:http ? "HTTP_" + http :
      /^(NETWORK_TIMEOUT|EASY_DESCRIPTION_TEMPORARY|EXHIBITION_REFRESH_TEMPORARY|API_UPSTREAM_ERROR)$/.test(message) ? message : "NETWORK_ERROR", provider, retryAt };
  return { type:"permanent", code:http ? "HTTP_" + http : "REQUEST_FAILED", provider };
}

function nextKoreaDay(day) {
  return Date.parse(day + "T00:00:00+09:00") + 86400000;
}

async function trackedRequest(db, provider, send) {
  if (!db?.tx) return send();
  const day = todayKST();
  const traffic = background.getStore() ? "background" : "interactive";
  const isBackgroundAi = traffic === "background" && ["openai", "gemini"].includes(provider);
  db.tx(() => {
    const hold = db.get("SELECT reason,retry_at FROM gw_api_holds WHERE provider=?", [provider]);
    if (hold?.reason === "admin_review") throw apiError("API_AUTH_ERROR", provider);
    if (hold?.retry_at > Date.now()) throw apiError("API_RATE_LIMIT", provider, hold.retry_at);
    if (isBackgroundAi) {
      if (!config.backgroundAiDaily) throw apiError("AI_BACKGROUND_BUDGET_NOT_CONFIGURED", provider);
      const used = db.get("SELECT requests FROM gw_api_metrics WHERE day=? AND provider=? AND traffic=?", [day,provider,traffic]);
      if ((used?.requests || 0) >= config.backgroundAiDaily)
        throw apiError("AI_BACKGROUND_DAILY_LIMIT", provider, nextKoreaDay(day));
    }
    db.run(`INSERT INTO gw_api_metrics(day,provider,traffic,requests) VALUES(?,?,?,1)
      ON CONFLICT(day,provider,traffic) DO UPDATE SET requests=requests+1`, [day,provider,traffic]);
  });
  try {
    const response = await send();
    db.run("UPDATE gw_api_metrics SET successes=successes+1 WHERE day=? AND provider=? AND traffic=?", [day,provider,traffic]);
    return response;
  } catch (error) {
    error.provider = provider;
    const { type, retryAt } = classify(error);
    db.tx(() => {
      db.run("UPDATE gw_api_metrics SET failures=failures+1,rate_limited=rate_limited+? WHERE day=? AND provider=? AND traffic=?",
        [type === "rate_limit" || error.message === "API_QUOTA_REVIEW" ? 1 : 0,day,provider,traffic]);
      if (type === "admin_review" || type === "rate_limit") {
        error.retryAt = type === "admin_review" ? null : Math.max(retryAt || 0, Date.now() + 60000);
        db.run(`INSERT INTO gw_api_holds(provider,reason,retry_at) VALUES(?,?,?)
          ON CONFLICT(provider) DO UPDATE SET reason=excluded.reason,retry_at=excluded.retry_at
          WHERE gw_api_holds.reason<>'admin_review' AND
            (excluded.reason='admin_review' OR excluded.retry_at>COALESCE(gw_api_holds.retry_at,0))`,
          [provider,type,error.retryAt]);
      }
    });
    throw error;
  }
}

module.exports = { background, providers, apiError, classify, configured, resumeProvider, trackedRequest };
