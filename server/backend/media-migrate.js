"use strict";
// 기존 base64(data URL) 사진을 저장소(S3)로 옮기고, DB 칸을 "media:<id>"로 바꾼다.
//   node backend/admin.js media-migrate --dry-run   옮길 사진 수와 용량만 보여 준다(쓰기 없음)
//   node backend/admin.js media-migrate [--limit N] 실제로 옮긴다. 여러 번 실행해도 안전하다.
// 같은 사람의 같은 사진(투표용 복사본 포함)은 한 번만 올린다. 행을 바꿀 때 값이 그대로인지 다시 확인한다.
const crypto = require("node:crypto");
const { DATA_RE } = require("./media");

const TABLES = [
  { table: "gw_worker_photos", column: "image_data", kind: "gallery", owner: "'user:'||worker_id" },
  { table: "gw_worker_photo_gallery", column: "image_data", kind: "gallery", owner: "'user:'||worker_id" },
  { table: "gw_session_photos", column: "image_data", kind: "gallery",
    owner: "COALESCE((SELECT 'user:'||worker_id FROM ut_sessions s WHERE s.id=session_id),'legacy')" },
  { table: "gw_session_photo_gallery", column: "image_data", kind: "gallery",
    owner: "COALESCE((SELECT 'user:'||worker_id FROM ut_sessions s WHERE s.id=session_id),'legacy')" },
  { table: "gw_access_review_photos", column: "data", kind: "access",
    owner: "COALESCE((SELECT 'user:'||author_id FROM gw_access_posts p WHERE p.id=post_id AND author_id IS NOT NULL),'legacy')" },
  { table: "gw_access_request_photos", column: "data", kind: "access",
    owner: "COALESCE((SELECT 'user:'||requester_id FROM gw_access_requests r WHERE r.id=request_id AND requester_id IS NOT NULL),'legacy')" },
];

async function migrateMedia(db, media, { dryRun = true, limit = Infinity, log = () => {} } = {}) {
  if (!dryRun && !media.enabled) throw Error("MEDIA_STORAGE=s3, S3_BUCKET, S3_REGION을 설정한 서버에서만 옮길 수 있습니다.");
  const report = [];
  let moved = 0;
  const store = async (value, owner, kind) => {
    const match = DATA_RE.exec(value);
    if (!match) throw Error("DATA_URL_FORMAT");
    const bytes = Buffer.from(match[2], "base64");
    const sha = crypto.createHash("sha256").update(bytes).digest("hex");
    return "media:" + await media.storeBuffer(bytes, { owner, kind, sha });
  };

  for (const { table, column, kind, owner } of TABLES) {
    const stat = db.get(`SELECT count(*) AS rows, COALESCE(sum(length(${column})),0) AS chars FROM ${table} WHERE ${column} LIKE 'data:%'`);
    const entry = { table, rows: stat.rows, megabytes: Math.round(stat.chars * 0.75 / 1048576 * 10) / 10, moved: 0, failed: 0 };
    report.push(entry);
    if (dryRun) continue;
    let after = 0;
    while (moved < limit) {
      const batch = db.all(`SELECT rowid AS rid, ${column} AS value, ${owner} AS owner FROM ${table}
        WHERE ${column} LIKE 'data:%' AND rowid>? ORDER BY rowid LIMIT 50`, [after]);
      if (!batch.length) break;
      for (const row of batch) {
        after = row.rid;
        if (moved >= limit) break;
        try {
          const token = await store(row.value, row.owner, kind);
          const changed = db.run(`UPDATE ${table} SET ${column}=? WHERE rowid=? AND ${column}=?`, [token, row.rid, row.value]);
          if (changed.changes) { entry.moved++; moved++; }
        } catch (error) {
          entry.failed++;
          log(`${table} ${row.rid}: ${error.message}`);
        }
      }
    }
  }

  // 관람 후기 사진은 JSON 배열 한 칸에 여러 장이 들어 있다.
  const visitRows = db.all("SELECT rowid AS rid, client_id, photos FROM play_visit_reviews WHERE photos LIKE '%data:%'");
  const visit = { table: "play_visit_reviews", rows: visitRows.length,
    megabytes: Math.round(visitRows.reduce((sum, row) => sum + row.photos.length, 0) * 0.75 / 1048576 * 10) / 10, moved: 0, failed: 0 };
  report.push(visit);
  if (!dryRun) {
    for (const row of visitRows) {
      if (moved >= limit) break;
      try {
        const photos = JSON.parse(row.photos);
        const next = [];
        for (const photo of photos) next.push(/^data:/.test(photo) ? await store(photo, "client:" + row.client_id, "visit") : photo);
        const changed = db.run("UPDATE play_visit_reviews SET photos=? WHERE rowid=? AND photos=?", [JSON.stringify(next), row.rid, row.photos]);
        if (changed.changes) { visit.moved++; moved++; }
      } catch (error) {
        visit.failed++;
        log(`play_visit_reviews ${row.rid}: ${error.message}`);
      }
    }
  }
  return report;
}

// 저장소에서 파일이 사라진 사진(S3 콘솔에서 직접 지운 경우 등)을 찾아 DB에서 빼 준다.
//   node backend/admin.js media-check          사라진 사진과 쓰이는 곳만 보여 준다(쓰기 없음)
//   node backend/admin.js media-check --fix    사진 목록·후기·투표 카드에서 그 사진을 뺀다
// 대표 사진이 빠지면 남은 첫 사진으로 바꾸고, 추가 사진이 하나도 안 남으면 원래 전시 사진을 다시 보이게 한다.
const PLACES = [
  ["gw_worker_photo_gallery", "image_data"], ["gw_worker_photos", "image_data"],
  ["gw_session_photo_gallery", "image_data"], ["gw_session_photos", "image_data"],
  ["gw_access_review_photos", "data"], ["gw_access_request_photos", "data"],
];

async function pruneMissingMedia(db, media, { fix = false } = {}) {
  const rows = db.all("SELECT * FROM gw_media WHERE status='ready' AND kind<>'poster' ORDER BY created_at");
  const missing = [];
  for (const row of rows) if (!(await media.exists(row))) missing.push(row);
  // 권한 문제로 S3가 모두 403을 주면 전부 "없음"으로 보인다. 그때는 지우지 않는다.
  if (fix && rows.length > 1 && missing.length === rows.length)
    throw Error("모든 사진이 저장소에 없다고 나옵니다. S3 권한·버킷 설정을 먼저 확인하세요(아무것도 바꾸지 않았습니다).");
  const report = [];
  for (const row of missing) {
    const token = "media:" + row.id;
    const used = {};
    for (const [table, column] of PLACES) {
      const n = db.get(`SELECT count(*) AS n FROM ${table} WHERE ${column}=?`, [token]).n;
      if (n) used[table] = n;
    }
    const visits = db.all("SELECT rowid AS rid, photos FROM play_visit_reviews WHERE instr(photos,?)>0", ['"' + token + '"']);
    if (visits.length) used.play_visit_reviews = visits.length;
    report.push({ id: row.id, kind: row.kind, key: row.object_key, created_at: row.created_at, used });
    if (!fix) continue;
    db.tx(() => {
      const workers = db.all("SELECT DISTINCT worker_id, event_id FROM gw_worker_photo_gallery WHERE image_data=? UNION SELECT worker_id, event_id FROM gw_worker_photos WHERE image_data=?", [token, token]);
      const sessions = db.all("SELECT DISTINCT session_id, event_id FROM gw_session_photo_gallery WHERE image_data=? UNION SELECT session_id, event_id FROM gw_session_photos WHERE image_data=?", [token, token]);
      db.run("DELETE FROM gw_worker_photo_gallery WHERE image_data=?", [token]);
      db.run("DELETE FROM gw_session_photo_gallery WHERE image_data=?", [token]);
      db.run("DELETE FROM gw_access_review_photos WHERE data=?", [token]);
      db.run("DELETE FROM gw_access_request_photos WHERE data=?", [token]);
      for (const { worker_id: w, event_id: e } of workers) {
        const first = db.get("SELECT image_data FROM gw_worker_photo_gallery WHERE worker_id=? AND event_id=? ORDER BY position LIMIT 1", [w, e])?.image_data;
        if (first) db.run("UPDATE gw_worker_photos SET image_data=? WHERE worker_id=? AND event_id=? AND image_data=?", [first, w, e, token]);
        else {
          db.run("DELETE FROM gw_worker_photos WHERE worker_id=? AND event_id=? AND image_data=?", [w, e, token]);
          db.run("UPDATE gw_worker_photo_settings SET include_original=1 WHERE worker_id=? AND event_id=?", [w, e]);
        }
      }
      for (const { session_id: s, event_id: e } of sessions) {
        const first = db.get("SELECT image_data FROM gw_session_photo_gallery WHERE session_id=? AND event_id=? ORDER BY position LIMIT 1", [s, e])?.image_data;
        if (first) db.run("UPDATE gw_session_photos SET image_data=? WHERE session_id=? AND event_id=? AND image_data=?", [first, s, e, token]);
        else {
          db.run("DELETE FROM gw_session_photos WHERE session_id=? AND event_id=? AND image_data=?", [s, e, token]);
          db.run("UPDATE gw_session_photo_settings SET include_original=1 WHERE session_id=? AND event_id=?", [s, e]);
        }
      }
      for (const visit of visits) {
        const photos = JSON.parse(visit.photos).filter((photo) => photo !== token);
        db.run("UPDATE play_visit_reviews SET photos=? WHERE rowid=?", [JSON.stringify(photos), visit.rid]);
      }
      db.run("DELETE FROM gw_media WHERE id=?", [row.id]);
    });
  }
  return { checked: rows.length, missing: report, fixed: fix };
}

module.exports = { migrateMedia, pruneMissingMedia };
