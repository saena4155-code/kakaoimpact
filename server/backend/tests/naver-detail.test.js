const test = require("node:test");
const assert = require("node:assert/strict");
const network = require("../network");
const { enrich } = require("../../../admin/backend/naver-auto");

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
