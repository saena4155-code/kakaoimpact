"use strict";
// pull-exhibitions.js로 받은 사본의 전시 정보를 로컬 DB(events)에 반영한다.
// 쓰는 법(server 폴더에서, 서버는 꺼 둔 상태로):
//   미리보기: node tools/apply-pulled-exhibitions.js data/exhibitions-pull-XXXX.sqlite3
//   반영:     node tools/apply-pulled-exhibitions.js data/exhibitions-pull-XXXX.sqlite3 --apply
// 관리자 화면에서 고칠 수 있는 항목만 반영하고, 바뀐 항목은 changes 표에 source='pull-sync'로 남긴다.
// 로컬 DB에 없는 전시는 추가하지 않고 목록만 알려 준다.
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { exhibitionUrl } = require("../backend/exhibition-url");

const pulledPath = process.argv[2];
const apply = process.argv.includes("--apply");
if (!pulledPath) {
  console.error("사본 파일 경로를 넣어 주세요.");
  process.exit(1);
}
const ROOT = path.join(__dirname, "..");
const localPath = path.resolve(ROOT, process.env.MUSEUM_DB || "data/museum.sqlite3");

// admin/backend/routes.js의 event PUT에서 허용하는 항목과 같다.
const KEYS = ["title", "description", "venue", "address", "start", "end", "price", "image", "poster", "thumbnail",
  "url", "placeUrl", "genre", "region"];
// 공개 API는 이 항목들의 주소를 exhibitionUrl로 다듬어 내보내므로, 같은 방식으로 다듬은 로컬 값과 비교한다.
const URL_KEYS = new Set(["url", "placeUrl", "eventUrl"]);

const pulled = new DatabaseSync(path.resolve(pulledPath), { readOnly: true });
const local = new DatabaseSync(localPath);
local.exec("PRAGMA busy_timeout = 5000");

const now = new Date().toISOString();
const updates = [];
const missing = [];
for (const row of pulled.prepare("SELECT id,title,fields FROM exhibitions").all()) {
  const localRow = local.prepare("SELECT fields FROM events WHERE id=?").get(row.id);
  if (!localRow) {
    missing.push(`${row.id}  ${row.title}`);
    continue;
  }
  const remote = JSON.parse(row.fields);
  const fields = JSON.parse(localRow.fields);
  const changed = [];
  for (const k of KEYS) {
    if (!(k in remote)) continue;
    const before = String(fields[k]?.value ?? "");
    const next = String(remote[k]?.value ?? "");
    const comparable = URL_KEYS.has(k) ? exhibitionUrl(before) : before;
    if (comparable === next) continue;
    changed.push({ k, before, next });
    const old = fields[k] && typeof fields[k] === "object" ? fields[k] : {};
    // 주소 항목은 다듬어진 값이라 값만 바꾸고, 나머지는 서버의 출처·수정자 정보까지 그대로 가져온다.
    fields[k] = URL_KEYS.has(k) ? { ...old, value: next } : { ...remote[k], value: next };
  }
  if (changed.length) updates.push({ id: row.id, title: row.title, fields, changed });
}

// 관리자 화면의 "전시 소개 원문"을 승인하면 events가 아니라 gw_verified_sources에 저장된다.
// 공개 API는 verified_at을 내보내지 않으므로 사본을 받은 시각을 쓴다.
const pulledAt = pulled.prepare("SELECT value FROM meta WHERE key='pulled_at'").get()?.value || now;
const sources = [];
for (const row of pulled.prepare("SELECT id,title,verified_source FROM exhibitions WHERE verified_source IS NOT NULL").all()) {
  if (!local.prepare("SELECT 1 AS x FROM events WHERE id=?").get(row.id)) continue;
  const v = JSON.parse(row.verified_source);
  const mine = local.prepare("SELECT original,source_url,verification FROM gw_verified_sources WHERE event_id=?").get(row.id);
  if (mine && mine.original === v.original && mine.verification === v.verification) continue;
  sources.push({ id: row.id, title: row.title, v, had: mine?.verification || "없음" });
}
const bySource = {};
for (const s of sources) bySource[`${s.had} → ${s.v.verification}`] = (bySource[`${s.had} → ${s.v.verification}`] || 0) + 1;
console.log(`바뀐 승인 원문 ${sources.length}건:`, bySource);

const byKey = {};
for (const u of updates) for (const c of u.changed) byKey[c.k] = (byKey[c.k] || 0) + 1;
console.log(`바뀐 전시 ${updates.length}건, 항목별:`, byKey);
console.log(`로컬 DB에 없는 전시 ${missing.length}건(추가하지 않음):`);
for (const m of missing) console.log("  " + m);

if (!apply) {
  for (const u of updates.slice(0, 10)) console.log(`  - ${u.title}: ${u.changed.map((c) => c.k).join(", ")}`);
  console.log("\n미리보기만 했습니다. 반영하려면 끝에 --apply를 붙여 다시 실행하세요.");
  process.exit(0);
}

const addChange = local.prepare(
  "INSERT INTO changes(event_id,field,old_value,new_value,source,actor,created) VALUES(?,?,?,?,?,?,?)",
);
const save = local.prepare("UPDATE events SET fields=? WHERE id=?");
local.exec("BEGIN IMMEDIATE");
try {
  for (const u of updates) {
    for (const c of u.changed) addChange.run(u.id, c.k, c.before, c.next, "pull-sync", "pull-sync", now);
    save.run(JSON.stringify(u.fields), u.id);
  }
  const saveSource = local.prepare(
    "INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,source_url=excluded.source_url,verification=excluded.verification,verified_at=excluded.verified_at",
  );
  for (const s of sources) saveSource.run(s.id, s.v.original, s.v.source_url, s.v.verification, pulledAt);
  local.exec("COMMIT");
} catch (error) {
  local.exec("ROLLBACK");
  throw error;
}
local.exec("PRAGMA wal_checkpoint(TRUNCATE)");
local.close();
console.log(`\n반영했습니다: 전시 ${updates.length}건, 승인 원문 ${sources.length}건 → ${localPath}`);
