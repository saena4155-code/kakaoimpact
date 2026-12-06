const test = require("node:test");
const assert = require("node:assert/strict");
const { mapAccessibility, matchFacility, createAccessibilityAPI } = require("../accessibility-api");
test("공공데이터 실제 한글 필드를 지원 여부로 매핑", () => {
  const mapped = mapAccessibility({
    "장애인용 출입문": "Y",
    "휠체어 대여 가능 여부": "N",
    "점자 가이드 여부": "N",
    "시각장애인 안내견 동반 가능 여부": "Y",
    "오디오 가이드(한국어)": "N",
  });
  assert.deepEqual(Object.keys(mapped), [
    "disabledEntrance", "wheelchairRental", "accessibleRestroom", "accessibleParking",
  ]);
  assert.equal(mapped.disabledEntrance.status, "AVAILABLE");
  assert.equal(mapped.wheelchairRental.status, "UNAVAILABLE");
  assert.equal(mapped.accessibleRestroom.status, "UNKNOWN");
});
test("시설명 정확 일치 및 동명이시설 오매칭 방지", () => {
  const facilities = [{ 시설명: "001스테이지", 도로명주소: "서울특별시 종로구 대학로 116" }, { 시설명: "다른 시설" }];
  assert.equal(matchFacility("001 스테이지", "", facilities), facilities[0]);
  assert.equal(matchFacility("001스테이지 공연장", "", facilities), null);
  assert.equal(matchFacility("같은이름", "", [{ 시설명: "같은이름" }, { 시설명: "같은이름" }]), null);
});
test("odcloud serviceKey 쿼리로 요청하고 페이지 데이터를 수집", async () => {
  const original = global.fetch;
  global.fetch = async (url) => {
    const u = new URL(url);
    assert.equal(u.searchParams.get("serviceKey"), "test-key");
    assert.equal(u.searchParams.get("page"), "1");
    return { ok: true, json: async () => ({ totalCount: 1, data: [{ 시설명: "001스테이지" }] }) };
  };
  try {
    const api = createAccessibilityAPI("test-key");
    const rows = await api.fetchAllFacilities();
    assert.equal(rows.length, 1);
    assert.equal(api.diagnostics().status, "ok");
  } finally {
    global.fetch = original;
  }
});

// ── 1.2.0: 시설 목록 DB 보관 + 즉시 계산 + 상태 구분 ──────────────────
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../database");
const { createAccessibilityStore, evaluate } = require("../accessibility-api");
const { startAccessibilityRefresh } = require("../accessibility-refresh");
const { createCore } = require("../core");
const { createWorker } = require("../worker");

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-a11y-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  return {
    db,
    done() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
const FAC = [
  { 시설명: "고루다미술관", 도로명주소: "서울특별시 종로구 1", "장애인용 출입문": "Y", "휠체어 대여 가능 여부": "N" },
  { 시설명: "같은이름홀", 도로명주소: "부산광역시 해운대구 2", "장애인 화장실 유무": "Y" },
  { 시설명: "같은이름홀", 도로명주소: "대구광역시 중구 3", "장애인 화장실 유무": "N" },
];

test("이전 장소 연결의 주소가 충돌하면 시설 정보를 상속하지 않고 관리자 승인값은 보존한다", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const store = createAccessibilityStore(db);
  store.replaceFacilities([],[]);
  const id = createCore(db).merge("access-place",{
    title:"장소가 바뀐 전시",venue:"고루다미술관",address:"서울 종로구 미술로 12",region:"서울",
  },{provider:"fixture"});
  db.run("INSERT INTO institutions(id,name,api_address,catalog_region,catalog_access) VALUES(?,?,?,?,?)",
    ["venue","고루다미술관","서울 종로구 미술로 12","서울",'{"items":{"wheelchairRental":"UNAVAILABLE"}}']);
  db.run("INSERT INTO links(event_id,institution_id) VALUES(?,?)",[id,"venue"]);
  assert.equal(store.forEvent(id).items.wheelchairRental.status,"UNAVAILABLE");
  const moved = {venue:{value:"고루다미술관"},address:{value:"서울 종로구 미술로 120"}};
  assert.equal(store.forFields(moved,id).items.wheelchairRental.status,"UNKNOWN");
  db.run("INSERT INTO accessibility_event_overrides(event_id,items,updated_at) VALUES(?,?,?)",
    [id,'{"wheelchairRental":"AVAILABLE"}',new Date().toISOString()]);
  assert.equal(store.forFields(moved,id).items.wheelchairRental.source,"admin");
});

test("evaluate: 확인 전 / 데이터에 없음 / 동명 시설 / 찾음을 구분", () => {
  assert.equal(evaluate("고루다미술관", "", FAC, false).state, "pending");
  const none = evaluate("없는극장", "", FAC, true);
  assert.equal(none.state, "not_listed");
  assert.equal(none.reason, "no_match");
  const amb = evaluate("같은이름홀", "", FAC, true);
  assert.equal(amb.state, "not_listed");
  assert.equal(amb.reason, "ambiguous");
  const ok = evaluate("고루다미술관", "", FAC, true);
  assert.equal(ok.state, "matched");
  assert.equal(ok.facility.name, "고루다미술관");
  assert.equal(ok.items.disabledEntrance.status, "AVAILABLE");
  assert.equal(ok.items.wheelchairRental.status, "UNAVAILABLE");
  assert.equal(ok.items.accessibleParking.status, "UNKNOWN");
});

test("갱신 뒤에 들어온 새 장소도 저장된 시설 목록으로 즉시 판정(24시간 대기 없음)", () => {
  const t = tempDb();
  const store = createAccessibilityStore(t.db);
  // 시설 목록을 받기 전: 확인 전, 결과를 저장하지 않음
  assert.equal(store.lookup("고루다미술관", "").state, "pending");
  assert.equal(t.db.get("SELECT count(*) AS n FROM accessibility_results").n, 0);
  // 갱신 시점에는 다른 장소만 있었음
  store.replaceFacilities(FAC, [{ venue: "없는극장", address: "" }]);
  // 갱신 이후 처음 보는 장소 → 바로 찾음 + 저장
  const r = store.lookup("고루다미술관", "서울특별시 종로구 1");
  assert.equal(r.state, "matched");
  assert.ok(r.checkedAt);
  assert.equal(t.db.get("SELECT count(*) AS n FROM accessibility_results").n, 2);
  // 같은 이름이라도 주소가 다르면 각각 다른 시설로 판정
  assert.equal(store.lookup("같은이름홀", "부산광역시 해운대구 2").items.accessibleRestroom.status, "AVAILABLE");
  assert.equal(store.lookup("같은이름홀", "대구광역시 중구 3").items.accessibleRestroom.status, "UNAVAILABLE");
  const s = store.stats();
  assert.equal(s.facilities, 3);
  assert.equal(s.places.matched, 3);
  assert.equal(s.places.not_listed, 1);
  // 다음 갱신 때 현재 전시에 없는 장소 결과는 정리됨
  store.replaceFacilities(FAC, [{ venue: "고루다미술관", address: "" }]);
  assert.equal(t.db.get("SELECT count(*) AS n FROM accessibility_results").n, 1);
  t.done();
});

test("작업 큐: 전시 상세가 저장되면 배리어프리 결과를 바로 계산", async () => {
  const t = tempDb();
  const core = createCore(t.db);
  const store = createAccessibilityStore(t.db);
  store.replaceFacilities(FAC, []);
  const api = {
    detail: async (seq) => ({ seq, title: "새 전시", place: "고루다미술관", placeAddr: "서울특별시 종로구 1" }),
  };
  const worker = createWorker(
    core,
    api,
    {},
    {
      onEventSaved(id) {
        const f = JSON.parse(t.db.get("SELECT fields FROM events WHERE id=?", [id]).fields);
        store.lookup(f.venue.value, f.address.value);
      },
    },
  );
  const id = core.merge("777", { title: "새 전시", region: "서울", genre: "전시" }, { provider: "test" });
  core.enqueue("detail", { event: id });
  assert.equal(await worker.processOne(), true);
  const row = t.db.get("SELECT result FROM accessibility_results WHERE venue=?", ["고루다미술관"]);
  assert.equal(JSON.parse(row.result).state, "matched");
  t.done();
});

test("갱신 루프: 이전 버전 DB처럼 시설 목록이 비어 있으면 마지막 갱신이 최근이어도 바로 받음", async () => {
  const t = tempDb();
  t.db.run("INSERT INTO app_metadata(key,value) VALUES('accessibility_last_sync',?)", [new Date().toISOString()]);
  let calls = 0;
  const api = {
    fetchAllFacilities: async () => {
      calls++;
      return FAC;
    },
    recordError() {},
    diagnostics: () => ({}),
  };
  const stop = startAccessibilityRefresh(t.db, api);
  for (let i = 0; i < 50 && !calls; i++) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 20));
  await stop();
  assert.equal(calls, 1);
  assert.equal(t.db.get("SELECT count(*) AS n FROM accessibility_facilities").n, 3);
  t.done();
});

test("Encoding 키(%가 들어간 키)도 풀어서 전송", async () => {
  const original = global.fetch;
  global.fetch = async (url) => {
    assert.equal(new URL(url).searchParams.get("serviceKey"), "a+b/c=");
    return { ok: true, json: async () => ({ totalCount: 0, data: [] }) };
  };
  try {
    await createAccessibilityAPI("a%2Bb%2Fc%3D").fetchAllFacilities();
  } finally {
    global.fetch = original;
  }
});
