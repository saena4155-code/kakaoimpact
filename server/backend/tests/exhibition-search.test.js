const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../database");
const { createEvents, exhibitionSchedule } = require("../events");
const { todayKST } = require("../http");

const day = (offset) => new Date(Date.parse(todayKST()) + offset * 86400000).toISOString().slice(0, 10);

test("검색은 현재·예정 전시와 관람 기간의 겹침을 페이지 나누기 전에 적용한다", (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const events = createEvents(db);
  const insert = (id, from, to, region = "서울", title = "미술 전시") => db.run(
    "INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)",
    [id, id, JSON.stringify(Object.fromEntries(Object.entries({
      title, venue: "미술관", genre: "전시", region, start: from, end: to,
    }).map(([key,value]) => [key,{ value }]))), todayKST()],
  );
  insert("covers", day(-2), day(30));
  insert("edge", day(2), day(10));
  insert("inside", day(12), day(18));
  insert("after", day(21), day(31));
  insert("before", day(-1), day(9));
  insert("today", day(0), day(0));
  insert("ended", day(-20), day(-1));
  insert("invalid", day(20), day(5));
  insert("missing", "", "");
  insert("gyeonggi", day(10), day(20), "경기");
  insert("different", day(10), day(20), "서울", "사진 전시");
  for (let i = 0; i < 25; i++) insert("other-"+i, day(40), day(50), "경기");
  const search = (params = {}) => events.list(new URLSearchParams({ includeAccessibility:"0", ...params }));
  const ids = (params) => search(params).items.map((event) => event.id).sort();
  assert.equal(exhibitionSchedule(day(0), day(0), todayKST()).status, "ongoing");
  assert.deepEqual(ids({ status:"ongoing" }), ["before","covers","today"]);
  assert.equal(search({ status:"upcoming" }).total, 30);
  assert.equal(search().total, 33);
  assert.equal(search({page:"2"}).items.length, 9);
  const filters = { region:"서울", q:"미술 전시", visitStart:day(10), visitEnd:day(20) };
  assert.deepEqual(ids(filters), ["covers","edge","inside"]);
  assert.deepEqual(ids({...filters,status:"upcoming"}), ["edge","inside"]);
  assert.deepEqual(ids({...filters,visitEnd:""}), ["after","covers","edge","inside"]);
  assert.deepEqual(ids({...filters,visitStart:""}), ["before","covers","edge","inside","today"]);
  assert.throws(() => search({visitStart:day(20),visitEnd:day(10)}), /날짜/);
  assert.throws(() => search({visitStart:"2026-02-31"}), /날짜/);
  assert.deepEqual(ids({ ids:"ended" }), ["ended"]);
  assert.equal(createEvents(db,{forFields:()=>({})}).detail("ended").id, "ended");
});
