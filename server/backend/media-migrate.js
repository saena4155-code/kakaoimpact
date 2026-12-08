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

module.exports = { migrateMedia };
