"use strict";
// 서버를 끄지 않고 전시 정보만 따로 사본 DB로 뽑는다.
// 쓰는 법(server 폴더에서): node tools/export-exhibitions.js
// 결과: data/exhibitions-export-<날짜시간>.sqlite3
// 원본 DB는 읽기만 한다(WAL 모드라 서버가 쓰는 중에도 한 시점의 내용을 그대로 읽는다).
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.join(__dirname, "..");
const source = path.resolve(ROOT, process.argv[2] || process.env.MUSEUM_DB || "data/museum.sqlite3");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const target = path.resolve(ROOT, process.argv[3] || `data/exhibitions-export-${stamp}.sqlite3`);

// 전시 본문(events)과 관리자 수정 기록, 전시에 딸린 정보만 담는다. 회원·투표·세션 등은 넣지 않는다.
const TABLES = [
  "events", // 전시 기본정보(관리자 화면에서 고친 값이 여기 들어감)
  "changes", // 누가 어떤 항목을 무엇에서 무엇으로 바꿨는지
  "institutions", // 기관(박물관·미술관)
  "links", // 전시 ↔ 기관 연결
  "accessibility_event_overrides", // 관리자가 고친 접근성 정보
  "gw_verified_sources", // 승인한 원문
];

if (!fs.existsSync(source)) {
  console.error("원본 DB를 찾지 못했습니다:", source);
  process.exit(1);
}
if (fs.existsSync(target)) {
  console.error("같은 이름의 사본이 이미 있습니다:", target);
  process.exit(1);
}

const out = new DatabaseSync(target);
out.exec("PRAGMA foreign_keys = OFF");
out.exec(`ATTACH DATABASE '${source.replace(/'/g, "''")}' AS src`);
out.exec("BEGIN"); // 모든 표를 같은 시점 기준으로 읽는다
const counts = {};
for (const table of TABLES) {
  const row = out.prepare("SELECT sql FROM src.sqlite_master WHERE type='table' AND name=?").get(table);
  if (!row) {
    counts[table] = "없음(건너뜀)";
    continue;
  }
  out.exec(row.sql);
  out.exec(`INSERT INTO main."${table}" SELECT * FROM src."${table}"`);
  counts[table] = out.prepare(`SELECT COUNT(*) AS n FROM main."${table}"`).get().n;
}
out.exec("COMMIT");
out.exec("DETACH DATABASE src");
out.close();

console.log("사본을 만들었습니다:", target);
for (const [t, n] of Object.entries(counts)) console.log(`  ${t}: ${n}`);
