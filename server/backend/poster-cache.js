"use strict";
// 전시 포스터를 우리 S3에 보관한다(POSTER_CACHE=1, MEDIA_STORAGE=s3일 때).
// 원본 사이트가 막히거나 주소가 바뀌어도 화면의 포스터가 깨지지 않게 한다.
// 보관에 성공한 포스터는 응답에서 /media/<id> 주소로 바뀐다(events.js publicEvent).
const network = require("./network");
const { config } = require("./config");
const { todayKST, nowIso } = require("./http");

const FIELDS = ["image", "poster", "thumbnail"];

function posterUrl(db, url) {
  if (!config.media.posterCache || !url) return url;
  const id = db.get("SELECT media_id FROM gw_poster_cache WHERE source_url=? AND status='ready'", [url])?.media_id;
  return id ? "/media/" + id : url;
}

// 아직 끝나지 않은 전시의 포스터 중 보관하지 않은 것을 한 번에 limit개까지 받는다.
// 실패하면 1시간·4시간·16시간… 뒤(최대 7일)에 다시 시도한다.
async function cachePosters(db, media, { limit = 30, request = network.request } = {}) {
  const now = nowIso();
  const urls = db.all(
    `SELECT DISTINCT u.url FROM (
       ${FIELDS.map((f) => `SELECT json_extract(fields,'$.${f}.value') AS url, json_extract(fields,'$.end.value') AS ends FROM events`).join(" UNION ALL ")}
     ) u LEFT JOIN gw_poster_cache c ON c.source_url=u.url
     WHERE u.url LIKE 'http%' AND (u.ends IS NULL OR u.ends>=?)
       AND (c.source_url IS NULL OR (c.status='failed' AND c.next_at<=?))
     LIMIT ?`,
    [todayKST(), now, limit],
  ).map((row) => row.url);
  let saved = 0;
  for (const url of urls) {
    try {
      const host = new URL(url).hostname;
      const data = await request(url, { hosts: [host], limit: 2500000, timeout: 10000 });
      const id = await media.storeBuffer(Buffer.from(data.raw), { owner: "system", kind: "poster" });
      db.run(`INSERT INTO gw_poster_cache(source_url,media_id,status,attempts,next_at,error,updated_at) VALUES(?,?,'ready',0,NULL,NULL,?)
        ON CONFLICT(source_url) DO UPDATE SET media_id=excluded.media_id,status='ready',error=NULL,next_at=NULL,updated_at=excluded.updated_at`,
        [url, id, nowIso()]);
      saved++;
    } catch (error) {
      const attempts = (db.get("SELECT attempts FROM gw_poster_cache WHERE source_url=?", [url])?.attempts || 0) + 1;
      const wait = Math.min(7 * 24, 4 ** (attempts - 1)) * 60 * 60 * 1000;
      db.run(`INSERT INTO gw_poster_cache(source_url,media_id,status,attempts,next_at,error,updated_at) VALUES(?,NULL,'failed',?,?,?,?)
        ON CONFLICT(source_url) DO UPDATE SET status=CASE WHEN status='ready' THEN 'ready' ELSE 'failed' END,
          attempts=excluded.attempts,next_at=excluded.next_at,error=excluded.error,updated_at=excluded.updated_at`,
        [url, attempts, new Date(Date.now() + wait).toISOString(), String(error.message || "ERROR").slice(0, 80), nowIso()]);
    }
  }
  return saved;
}

module.exports = { posterUrl, cachePosters };
