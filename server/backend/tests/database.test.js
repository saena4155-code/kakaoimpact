const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-"));
  return { file: path.join(dir, "test.sqlite3"), dir };
}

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
