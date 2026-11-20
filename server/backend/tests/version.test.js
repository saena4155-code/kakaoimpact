// 버전 표기가 한곳(package.json)을 따르는지 확인한다. 버전을 올릴 때 하나라도 빠지면 실패한다.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SERVER = path.join(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(SERVER, ...p), "utf8");
const { version } = require("../../package.json");

test("package-lock.json 버전이 package.json과 같다", () => {
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, version);
  assert.equal(lock.packages[""].version, version);
});

test("서비스워커 캐시 이름이 package.json 버전을 따른다", () => {
  assert.match(read("frontend", "sw.js"), new RegExp(`const VERSION = "gwittum-${version.replace(/\./g, "\\.")}";`));
  assert.match(
    read("frontend", "ut-sw.js"),
    new RegExp(`const CACHE = "gwittum-ut-${version.replace(/\./g, "\\.")}";`),
  );
});

test("README 제목의 버전이 package.json과 같다", () => {
  assert.match(
    fs.readFileSync(path.join(SERVER, "..", "README.md"), "utf8").split("\n")[0],
    new RegExp(`\\(v${version}\\)`),
  );
});

test("HTML이 ?v= 캐시 문자열을 따로 두지 않는다(서버가 ETag로 갱신)", () => {
  for (const f of fs.readdirSync(path.join(SERVER, "frontend")).filter((x) => x.endsWith(".html")))
    assert.doesNotMatch(read("frontend", f), /\?v=/, f);
});
