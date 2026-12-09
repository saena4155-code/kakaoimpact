"use strict";
// 전시 포스터 사본을 우리 S3에 보관한다(POSTER_CACHE=1, MEDIA_STORAGE=s3일 때).
// 화면은 평소 원래 주소로 포스터를 띄우고, 원래 주소가 실패하거나 3초 안에 안 뜨면
// /media/poster?u=<원래 주소>로 이 사본을 받는다(goruda-runtime.js). 사본이 없으면 404 → 기본 이미지.
// 다녀온 전시에도 포스터가 보여야 하므로 끝난 전시도 보관하고 지우지 않는다.
const network = require("./network");
const { config } = require("./config");
const { todayKST, nowIso } = require("./http");

const FIELDS = ["image", "poster", "thumbnail"];

// 원래 포스터 주소로 보관한 사본의 번호를 찾는다. 없으면 null.
function posterMediaId(db, url) {
  if (!url || url.length > 2000) return null;
  return db.get("SELECT media_id FROM gw_poster_cache WHERE source_url=? AND status='ready'", [url])?.media_id || null;
}

// 보관하지 않은 포스터를 한 번에 limit개까지 받는다. 진행 중·예정 전시를 먼저, 끝난 전시는 그다음.
// 실패하면 1시간·4시간·16시간… 뒤(최대 7일)에 다시 시도한다.
async function cachePosters(db, media, { limit = 30, request = network.request } = {}) {
  const now = nowIso();
  const urls = db.all(
    `SELECT DISTINCT u.url FROM (
       ${FIELDS.map((f) => `SELECT json_extract(fields,'$.${f}.value') AS url, json_extract(fields,'$.end.value') AS ends FROM events`).join(" UNION ALL ")}
     ) u LEFT JOIN gw_poster_cache c ON c.source_url=u.url
     WHERE u.url LIKE 'http%'
       AND (c.source_url IS NULL OR (c.status='failed' AND c.next_at<=?))
     GROUP BY u.url
     ORDER BY min(CASE WHEN u.ends IS NULL OR u.ends>=? THEN 0 ELSE 1 END)
     LIMIT ?`,
    [now, todayKST(), limit],
  ).map((row) => row.url);
  let saved = 0;
  for (const url of urls) {
    try {
      // 포스터 주소가 다른 도메인으로 넘어가도(예: culture.go.kr → www.culture.go.kr) 받는다.
      // 넘어갈 때마다 공개 주소인지는 network.request가 다시 확인한다.
      const data = await request(url, { limit: 2500000, timeout: 10000 });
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
        [url, attempts, new Date(Date.now() + wait).toISOString(), String([error.message || "ERROR", error.cause?.code].filter(Boolean).join(" ")).slice(0, 80), nowIso()]);
    }
  }
  return saved;
}

module.exports = { posterMediaId, cachePosters };
