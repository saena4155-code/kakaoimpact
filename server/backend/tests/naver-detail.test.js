const test = require("node:test");
const assert = require("node:assert/strict");
const network = require("../network");
const { enrich, createRunner } = require("../../../admin/backend/naver-auto");
const { openDatabase } = require("../database");
const { fingerprint } = require("../../../admin/backend/naver-search");
const { createEvents } = require("../events");

test("지원자 공식 안내는 빈 화면이 보고된 Archivist 링크를 검증된 전시 상세로 대체한다", () => {
  const db = openDatabase(":memory:");
  try {
    const fields = {
      eventUrl: { value: "https://archivist.kr/exi?m=gov&amp;i=1793653275" },
      placeUrl: { value: "https://archivist.kr/exi?m=gov&i=1778555809" },
    };
    db.run("INSERT INTO events(id,seq,fields,created) VALUES('culture:405885','405885',?,'2026-11-06')", [JSON.stringify(fields)]);
    const events = createEvents(db, { forFields: () => ({}) });
    const event = events.detail("culture:405885");
    assert.equal(event.officialEventUrl, "https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pRo=462&pSeq=77547");
    assert.equal(event.publicPlaceUrl, "");
  } finally { db.close(); }
});

test("공식 목록에서 전시 제목 링크를 따라가 상세 페이지의 소개와 URL을 저장한다", async (t) => {
  const home = "https://gallery.example/exhibitions";
  const detail = "https://gallery.example/exhibitions/42";
  const title = "걷기와 기억 사이";
  const description = "골목을 걸으며 마주한 풍경과 사람들의 기억을 그림으로 들려주는 전시입니다.";
  const fields = {
    title: { value: title },
    venue: { value: "한빛 갤러리" },
    start: { value: "2026-11-01" },
    end: { value: "2026-11-30" },
    eventUrl: { value: home },
  };
  const text = `${title} 한빛 갤러리 전시 기간 2026-11-01 ~ 2026-11-30`;
  t.mock.method(network, "document", async (url) => ({
    url,
    text,
    headings: [url === home ? "전시 목록" : title],
    paragraphs: url === home
      ? ["이번 전시는 목록에 섞여 있는 다른 전시의 소개입니다."]
      : ["전시 내용", description, "관람 안내", "별도 예약이 필요합니다."],
    labeledLinks: url === home ? [{ url: detail, label: title }, { url: "https://other.example/42", label: title }] : [],
  }));
  let source;
  const db = {
    get(sql) {
      if (sql.startsWith("SELECT fields")) return { fields: JSON.stringify(fields) };
      if (sql.startsWith("SELECT verification")) return source;
    },
    run(sql, args) {
      if (sql.startsWith("INSERT INTO gw_verified_sources"))
        source = { original: args[1], url: args[2], verification: args[3] };
    },
    tx: (callback) => callback(),
  };
  assert.equal(await enrich(db, "example:42", fields, []), "auto_matched_official_url");
  assert.deepEqual(source, { original: description, url: detail, verification: "auto_matched_official_url" });
  assert.equal(network.document.mock.callCount(), 2);
});

test("기존 전시 다시 확인에서 관리자 편집과 승인 기록을 제외하고 검색 캐시를 재사용한다", async (t) => {
  const db = openDatabase(":memory:");
  const runner = createRunner(db);
  t.after(() => { runner.stop(); db.close(); });
  const fields = {
    title: { value: "걷기와 기억 사이" }, venue: { value: "한빛 갤러리" },
    start: { value: "2026-11-01" }, end: { value: "2026-11-30" },
    eventUrl: { value: "https://gallery.example/detail" }, region: { value: "서울" }, genre: { value: "전시" },
  };
  for (const id of ["untouched", "edited", "approved", "access"]) {
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [id, id, JSON.stringify(fields), "2026-11-01"]);
    db.run("INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates) VALUES(?,?,'2026-11-01','empty','[]')",
      [id, fingerprint(fields)]);
  }
  db.run("INSERT INTO changes(event_id,actor) VALUES('edited','super-admin')");
  db.run("INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES('approved','보존할 원문','https://gallery.example/manual','human_verified','2026-11-01')");
  db.run("INSERT INTO accessibility_event_overrides(event_id,items,updated_at) VALUES('access','{}','2026-11-01')");
  const document = t.mock.method(network, "document", async (url) => ({
    url, text: "걷기와 기억 사이 한빛 갤러리 전시 기간 2026-11-01 ~ 2026-11-30",
    headings: ["걷기와 기억 사이"],
    paragraphs: ["전시 내용", "골목을 걸으며 마주한 풍경과 사람들의 기억을 그림으로 들려주는 전시입니다."],
  }));
  await runner.run(true);
  assert.equal(runner.recheck.skipped, 3);
  assert.equal(runner.recheck.processed, 1);
  assert.equal(runner.recheck.apiCalls, 0);
  assert.equal(document.mock.callCount(), 1);
  assert.equal(db.get("SELECT original FROM gw_verified_sources WHERE event_id='approved'").original, "보존할 원문");
  assert.equal(db.get("SELECT verification FROM gw_verified_sources WHERE event_id='untouched'").verification, "auto_matched_official_url");
});

test("등록된 박물관 전시 목록에서 제목과 기간이 맞는 상세 링크를 저장한다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const title = "천년의 봉인을 열다";
  const detail = "https://www.museum.go.kr/MUSEUM/contents/M0202010000.do?exhiSpThemId=3832496&schM=view";
  const fields = Object.fromEntries(Object.entries({
    title, venue: "국립중앙박물관", region: "서울", start: "2026-10-23", end: "2027-01-24",
  }).map(([key, value]) => [key, { value }]));
  db.run("INSERT INTO events(id,seq,fields) VALUES('museum','museum',?)", [JSON.stringify(fields)]);
  let period = "2026-10-23~2027-01-23";
  t.mock.method(network, "document", async (url) => ({
    url,
    text: url === detail ? `전시기간 ${period}` : "현재 전시",
    exhibitionNames: url === detail ? [title] : [],
    labeledLinks: url === detail ? [] : [{ url: detail, label: title }],
  }));
  const check = () => enrich(db, "museum", fields, [], { protectEdits: true, registeredOnly: true });
  assert.equal(await check(), "needs_review");
  assert.equal(db.get("SELECT source_url FROM gw_source_facts WHERE event_id='museum'"), undefined);
  period = "2026-10-23~2027-01-24";
  assert.equal(await check(), "official_detail_matched");
  const view = createEvents(db, { forFields: () => ({}) });
  assert.equal(view.detail("museum").officialEventUrl, detail);
});
