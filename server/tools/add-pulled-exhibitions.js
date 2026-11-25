"use strict";
// pull-exhibitions.js로 받은 사본에서 로컬 DB에 없는 전시를 골라 추가한다.
// 쓰는 법(server 폴더에서, 서버는 꺼 둔 상태로):
//   미리보기: node tools/add-pulled-exhibitions.js data/exhibitions-pull-XXXX.sqlite3 [--ongoing | --ids culture:1,culture:2]
//   추가:     위 명령 끝에 --apply
// 전시 본문(events), 승인 원문(gw_verified_sources), 기관 연결(사본에 있을 때만 이름이 같은 로컬 기관)을 넣는다.
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { todayKST } = require("../backend/http");

const args = process.argv.slice(2);
const pulledPath = args[0];
const apply = args.includes("--apply");
const onlyOngoing = args.includes("--ongoing");
const idsArg = args.includes("--ids") ? args[args.indexOf("--ids") + 1] : "";
const wanted = idsArg ? new Set(idsArg.split(",").map((s) => s.trim()).filter(Boolean)) : null;
if (!pulledPath) {
  console.error("사본 파일 경로를 넣어 주세요.");
  process.exit(1);
}
const ROOT = path.join(__dirname, "..");
const localPath = path.resolve(ROOT, process.env.MUSEUM_DB || "data/museum.sqlite3");
const pulled = new DatabaseSync(path.resolve(pulledPath), { readOnly: true });
const local = new DatabaseSync(localPath);
local.exec("PRAGMA busy_timeout = 5000");

const today = todayKST();
const pulledAt = pulled.prepare("SELECT value FROM meta WHERE key='pulled_at'").get()?.value || new Date().toISOString();
const picks = [];
for (const row of pulled.prepare("SELECT id,raw FROM exhibitions").all()) {
  if (local.prepare("SELECT 1 AS x FROM events WHERE id=?").get(row.id)) continue;
  if (wanted && !wanted.has(row.id)) continue;
  const d = JSON.parse(row.raw);
  const start = d.fields.start?.value, end = d.fields.end?.value;
  if (onlyOngoing && !(start && end && start <= today && today <= end)) continue;
  if (!row.id.startsWith("culture:")) {
    console.log(`건너뜀(번호 형식이 다름): ${row.id}`);
    continue;
  }
  const inst = d.institution?.name
    ? local.prepare("SELECT id FROM institutions WHERE name=? LIMIT 1").get(d.institution.name)
    : null;
  picks.push({ d, seq: row.id.slice("culture:".length), institution: inst?.id || null });
}

console.log(`추가할 전시 ${picks.length}건:`);
for (const { d, institution } of picks) {
  const f = d.fields;
  console.log(`  ${d.id}  ${f.title?.value}  (${f.start?.value}~${f.end?.value})` +
    `  원문:${d.verifiedSource?.verification || "없음"}  기관연결:${institution || "없음"}`);
}
if (!apply) {
  console.log("\n미리보기만 했습니다. 추가하려면 끝에 --apply를 붙여 다시 실행하세요.");
  process.exit(0);
}

const addEvent = local.prepare(
  "INSERT INTO events(id,seq,fields,created,last_seen,api_checked,official_checked) VALUES(?,?,?,?,?,?,?)",
);
const addSource = local.prepare(
  "INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,source_url=excluded.source_url,verification=excluded.verification,verified_at=excluded.verified_at",
);
const addLink = local.prepare(
  "INSERT INTO links VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET institution_id=excluded.institution_id",
);
local.exec("BEGIN IMMEDIATE");
try {
  for (const { d, seq, institution } of picks) {
    addEvent.run(d.id, seq, JSON.stringify(d.fields), d.firstSeen ?? pulledAt, d.lastSeen ?? pulledAt,
      d.apiCheckedAt ?? null, d.officialCheckedAt ?? null);
    const v = d.verifiedSource;
    if (v?.original) addSource.run(d.id, v.original, v.source_url, v.verification, pulledAt);
    if (institution) addLink.run(d.id, institution);
  }
  local.exec("COMMIT");
} catch (error) {
  local.exec("ROLLBACK");
  throw error;
}
local.exec("PRAGMA wal_checkpoint(TRUNCATE)");
local.close();
console.log(`\n추가했습니다: 전시 ${picks.length}건 → ${localPath}`);
