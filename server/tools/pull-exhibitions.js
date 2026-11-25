"use strict";
// 다른 컴퓨터에서 돌고 있는 서버의 전시 정보를 공개 API로 받아 이 컴퓨터에 사본 DB로 저장한다.
// 쓰는 법(server 폴더에서): node tools/pull-exhibitions.js https://서버주소
// 결과: data/exhibitions-pull-<날짜시간>.sqlite3
// 한계: 공개 목록(/api/events)에 나오는 전시만 받는다. 관리자 수정 기록(changes)은 공개 API에 없어 받지 못한다.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const base = (process.argv[2] || "").replace(/\/+$/, "").replace(/\/admin$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("서버 주소를 넣어 주세요. 예: node tools/pull-exhibitions.js https://example.trycloudflare.com");
  process.exit(1);
}
const ROOT = path.join(__dirname, "..");
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const target = path.resolve(ROOT, process.argv[3] || `data/exhibitions-pull-${stamp}.sqlite3`);
if (fs.existsSync(target)) {
  console.error("같은 이름의 사본이 이미 있습니다:", target);
  process.exit(1);
}

async function getJson(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (error) {
      if (i >= tries) throw new Error(`${url}: ${error.message}`);
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}

async function main() {
  const ids = [];
  for (let page = 1; ; page++) {
    const data = await getJson(`${base}/api/events?includeAccessibility=0&page=${page}`);
    ids.push(...data.items.map((e) => e.id));
    if (!data.items.length || ids.length >= data.total) break;
  }
  console.log(`전시 ${ids.length}건 상세 정보를 받는 중...`);

  const details = [];
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      details.push(await getJson(`${base}/api/events/${encodeURIComponent(id)}`));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker)); // 서버에 부담이 덜 가도록 동시에 4개씩

  const out = new DatabaseSync(target);
  out.exec(`CREATE TABLE exhibitions(
    id TEXT PRIMARY KEY, title TEXT, fields TEXT NOT NULL, first_seen TEXT, last_seen TEXT,
    api_checked TEXT, official_checked TEXT, institution TEXT, verified_source TEXT, raw TEXT NOT NULL);
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);`);
  const insert = out.prepare("INSERT INTO exhibitions VALUES(?,?,?,?,?,?,?,?,?,?)");
  const json = (v) => (v == null ? null : JSON.stringify(v));
  out.exec("BEGIN");
  for (const d of details) {
    insert.run(d.id, d.fields?.title?.value ?? null, JSON.stringify(d.fields), d.firstSeen ?? null, d.lastSeen ?? null,
      d.apiCheckedAt ?? null, d.officialCheckedAt ?? null, json(d.institution), json(d.verifiedSource), JSON.stringify(d));
  }
  const meta = out.prepare("INSERT INTO meta VALUES(?,?)");
  meta.run("source", base);
  meta.run("pulled_at", new Date().toISOString());
  meta.run("count", String(details.length));
  out.exec("COMMIT");
  out.close();
  console.log("사본을 만들었습니다:", target);
  console.log(`  exhibitions: ${details.length}`);
}

main().catch((error) => {
  console.error("실패:", error.message);
  if (fs.existsSync(target)) fs.rmSync(target);
  process.exit(1);
});
