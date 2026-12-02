const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");
const { importVenueCatalog } = require("../venue-catalog");
const { createAccessibilityStore } = require("../accessibility-api");

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-"));
  return { file: path.join(dir, "test.sqlite3"), dir };
}

test("전시장 CSV는 시설을 공유하고 동명 시설을 주소로 구분하며 빈 갱신을 보존한다", (t) => {
  const db = openDatabase(":memory:");
  const { dir } = tempDb();
  const csv = path.join(dir, "venues.csv");
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const venue = "서울특별시 종로구 자하문로 55";
  const field = (address, name = "합 HAB") => Object.fromEntries(Object.entries({
    title: "공식 전시", venue: name, address, region: "서울", genre: "전시",
  }).map(([key, value]) => [key, { value }]));
  const fixtures = { a: field(venue), b: field(venue, "합(HAB)"), c: field("서울특별시 중구 세종대로 110"), d: field("") };
  for (const [id, fields] of Object.entries(fixtures))
    db.run("INSERT INTO events(id,seq,fields) VALUES(?,?,?)", [id, id, JSON.stringify(fields)]);
  const write = (entrance, parking) => fs.writeFileSync(csv, [
    "시설 ID,시설명,지역,시설 주소,전시 목록 URL,장애인용 출입문,장애인 전용 주차장,배리어프리 상세정보",
    `F001,합 HAB,서울,${venue},https://museum.example/list,${entrance},${parking},"공용 시설, 위치 확인"`,
    "F002,합 HAB,서울,서울특별시 중구 세종대로 110,,,,",
  ].join("\n"));
  write("가능", "");
  assert.deepEqual(importVenueCatalog(db, csv), { venues: 2, withAccessibility: 1, matched: 3, unmatched: 1 });
  const store = createAccessibilityStore(db);
  assert.equal(store.forEvent("a").facility.id, store.forEvent("b").facility.id);
  assert.equal(store.forEvent("a").details, "공용 시설, 위치 확인");
  assert.equal(store.forEvent("c").facility.id, "csv:F002");
  assert.equal(store.forEvent("c").items.disabledEntrance.status, "UNKNOWN");
  assert.equal(store.forEvent("d").facility, null);
  write("", "불가능");
  importVenueCatalog(db, csv);
  assert.equal(store.forEvent("b").items.disabledEntrance.status, "AVAILABLE");
  assert.equal(store.forEvent("b").items.accessibleParking.status, "UNAVAILABLE");
});

test("node:sqlite: 스키마 생성, 파일에 바로 저장, 재오픈 후 유지", () => {
  const { file, dir } = tempDb();
  const db = openDatabase(file);
  db.run("INSERT INTO meta(key,value) VALUES(?,?)", ["k", "v"]);
  assert.equal(db.get("SELECT value FROM meta WHERE key=?", ["k"]).value, "v");
  db.close();
  const again = openDatabase(file);
  assert.equal(again.get("SELECT value FROM meta WHERE key=?", ["k"]).value, "v");
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("기존 전시 전체에서 소개와 문의를 정리하고 출처 정보와 검토용 원문을 보존한다", (t) => {
  const { file, dir } = tempDb();
  let db = openDatabase(file);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const intro = "이 전시는 오래된 부엌 가구와 현대 작가의 작품을 소개합니다.";
  const phone = "031-324-9114~5";
  const expanded = "031-324-9114, 031-324-9115";
  const fields = JSON.stringify({ description: { value: intro + "\n위치 및 교통 안내\n카카오맵\n지하철" }, phone: { value: phone } });
  const source = "https://museum.example/exhibition";
  for (const id of ["exhibit-a", "exhibit-b"]) {
    db.run("INSERT INTO events(id,seq,fields) VALUES(?,?,?)", [id, id, fields]);
    db.run("INSERT INTO gw_verified_sources VALUES(?, ?, ?, 'human_verified', '2026-11-28')",
      [id, id === "exhibit-a" ? intro + "\n안내사항\n하단메뉴" : "하단메뉴", source]);
  }
  db.run("INSERT INTO gw_source_facts VALUES('exhibit-a','intro_draft',?,?,'2026-11-28')",
    [intro + "\n전시 제목: 찬탁", source]);
  db.run("INSERT INTO institutions(id,api_phone) VALUES('museum',?)", [phone]);
  db.run("DELETE FROM gw_auto_migrations WHERE name='normalize-exhibition-descriptions-and-phones-v3'");
  db.close();
  db = openDatabase(file);
  for (const { fields } of db.all("SELECT fields FROM events")) {
    assert.deepEqual(JSON.parse(fields), { description: { value: intro }, phone: { value: expanded } });
  }
  const sources = db.all("SELECT original,source_url,verification FROM gw_verified_sources ORDER BY event_id");
  assert.deepEqual(sources.map((row) => [row.original, row.source_url, row.verification]),
    [[intro, source, "human_verified"], ["하단메뉴", source, "human_verified"]]);
  assert.equal(db.get("SELECT value FROM gw_source_facts").value, intro);
  assert.equal(db.get("SELECT api_phone FROM institutions").api_phone, expanded);
});

test("트랜잭션: 오류 시 전체 롤백, 중첩 호출 허용, 비동기 콜백 거부", () => {
  const { file, dir } = tempDb();
  const db = openDatabase(file);
  assert.throws(() =>
    db.tx(() => {
      db.run("INSERT INTO meta(key,value) VALUES(?,?)", ["a", "1"]);
      db.tx(() => db.run("INSERT INTO meta(key,value) VALUES(?,?)", ["b", "2"]));
      throw Error("boom");
    }),
  );
  assert.equal(db.get("SELECT count(*) AS n FROM meta").n, 0);
  db.tx(() => db.tx(() => db.run("INSERT INTO meta(key,value) VALUES(?,?)", ["c", "3"])));
  assert.equal(db.get("SELECT count(*) AS n FROM meta").n, 1);
  assert.throws(() => db.tx(async () => {}), /synchronous/);
  // undefined·boolean 값도 바인딩 가능
  db.run("INSERT INTO usage(day,kind,count) VALUES(?,?,?)", ["d", undefined, true]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
