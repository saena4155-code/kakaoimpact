"use strict";
const network = require("../../server/backend/network");
const { config } = require("../../server/backend/config");
const candidateLimit = 3;
const dailyLimit = 100;
function usageToday(db) {
  return db.get("SELECT count(*) AS n FROM gw_naver_usage WHERE date(called_at,'+9 hours')=date('now','+9 hours')").n;
}
function reserve(db, id) {
  return db.tx(() => {
    if (usageToday(db) >= dailyLimit) return false;
    db.run("INSERT INTO gw_naver_usage(event_id,called_at) VALUES(?,?)", [id, new Date().toISOString()]);
    return true;
  });
}
function fingerprint(fields) {
  return JSON.stringify(["title", "venue", "start", "end"].map((k) => String(fields[k]?.value || "")));
}
async function lookup(title, venue, year) {
  if (!config.naverId || !config.naverSecret) throw Error("NAVER_NOT_CONFIGURED");
  const url = new URL("https://naverapihub.apigw.ntruss.com/search/v1/webkr");
  url.searchParams.set("query", [title, venue, year, "전시"].filter(Boolean).join(" "));
  url.searchParams.set("display", String(candidateLimit));
  url.searchParams.set("start", "1");
  const response = await network.request(url.href, {
    hosts: ["naverapihub.apigw.ntruss.com"],
    timeout: 12000,
    limit: 300000,
    headers: { "X-NCP-APIGW-API-KEY-ID": config.naverId, "X-NCP-APIGW-API-KEY": config.naverSecret },
  });
  const data = JSON.parse(response.raw.toString("utf8"));
  return (data.items || [])
    .slice(0, candidateLimit)
    .map((x) => ({
      title: String(x.title || "").replace(/<[^>]*>/g, ""),
      url: String(x.link || ""),
      snippet: String(x.description || "").replace(/<[^>]*>/g, ""),
    }))
    .filter((x) => {
      try {
        network.urlcheck(x.url);
        return true;
      } catch {
        return false;
      }
    });
}
module.exports = { candidateLimit, dailyLimit, usageToday, reserve, fingerprint, lookup };
