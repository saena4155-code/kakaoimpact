const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..", "..");
const { regionKey } = require("../regions");
const { rankEvents } = require("../recommend");
test("지역명 표준화", () => {
  assert.equal(regionKey("충청남도"), "충남");
  assert.equal(regionKey("서울특별시"), "서울");
});
test("취향 추천 우선순위", () => {
  const mk = (name, description) => ({
    fields: { title: { value: name }, description: { value: description }, genre: { value: "전시" } },
  });
  const out = rankEvents([mk("그림", "일상"), mk("숲 사진", "자연과 숲")], ["nature"]);
  assert.equal(out[0].fields.title.value, "숲 사진");
  assert.ok(out[0].recommendation.reason.includes("자연"));
});
test("모바일 뷰포트와 필수 화면 파일", () => {
  const html = fs.readFileSync(path.join(root, "frontend/index.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "frontend/styles.css"), "utf8");
  assert.match(html, /name="viewport"/);
  assert.match(css, /@media/);
  for (const file of [
    "backend/server.js",
    "frontend/app.js",
    "backend/accessibility-api.js",
    "backend/culture-api.js",
    "backend/schema.sql",
  ])
    assert.ok(fs.existsSync(path.join(root, file)));
});
test("의존성 명세 포함 (SQLite는 Node 내장 node:sqlite 사용)", () => {
  const p = require("../../package.json");
  for (const name of ["fast-xml-parser", "ipaddr.js", "cheerio"]) assert.ok(p.dependencies[name]);
  assert.equal(p.dependencies["better-sqlite3"], undefined);
});
