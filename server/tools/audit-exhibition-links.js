"use strict";

const fs = require("node:fs");
const { parseArgs } = require("node:util");
const { DatabaseSync } = require("node:sqlite");
const { config } = require("../backend/config");
const { createEvents } = require("../backend/events");
const { exhibitionUrl } = require("../backend/exhibition-url");
const { document } = require("../backend/network");

const compact = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const missingPage = /페이지(?:가|를)?\s*(?:없거나|찾을\s*수\s*없|존재하지\s*않)|요청하신\s*페이지가\s*없|등록된\s*(?:게시물|전시)가\s*없|\b404\s+not found\b/iu;
const csv = (value) => {
  const text = String(value ?? "");
  return '"' + (/^\s*[=+@-]/u.test(text) ? "'" : "") + text.replaceAll('"', '""') + '"';
};

function inventory(eventId) {
  const db = new DatabaseSync(config.db, { readOnly: true });
  try {
    const events = createEvents({
      get: (sql, params = []) => db.prepare(sql).get(...params),
      all: (sql, params = []) => db.prepare(sql).all(...params),
    }, { forFields: () => null });
    const rows = db.prepare(`SELECT e.id, i.official_url AS institution_url,
      f.source_url AS matched_url, v.source_url AS verified_url, v.verification
      FROM events e LEFT JOIN links l ON l.event_id=e.id
      LEFT JOIN institutions i ON i.id=l.institution_id
      LEFT JOIN gw_source_facts f ON f.event_id=e.id AND f.field='official_detail'
      LEFT JOIN gw_verified_sources v ON v.event_id=e.id
      WHERE (? IS NULL OR e.id=?) ORDER BY e.id`).all(eventId || null, eventId || null);
    return rows.flatMap((row) => {
      const detail = events.detail(row.id);
      const title = detail.fields.title?.value || "";
      const venue = detail.fields.venue?.value || "";
      const institution = exhibitionUrl(row.institution_url);
      const links = [
        ["지원자 화면 전시 상세", detail.officialEventUrl],
        ["자동 연결 전시 상세", row.matched_url],
        [`저장된 출처 (${row.verification || "미확인"})`, row.verified_url],
        ["전시 원본 주소", detail.fields.eventUrl?.value],
        ["문화정보 원본 주소", detail.fields.url?.value],
        ["장소 홈페이지", detail.fields.placeUrl?.value],
        ["연결된 기관 홈페이지", row.institution_url],
      ];
      return links.filter(([role, url], index) => index === 0 || url).map(([role, raw]) => {
        const url = exhibitionUrl(raw);
        return { id: row.id, title, venue, role, url, institution, sameInstitution: !!url && url === institution };
      });
    });
  } finally {
    db.close();
  }
}

async function audit(rows, inventoryOnly) {
  const pages = new Map();
  async function inspect(row) {
    if (!row.url) return { ...row, status: "주소 없음" };
    if (inventoryOnly) return { ...row, status: "미검사" };
    if (!pages.has(row.url)) {
      pages.set(row.url, document(row.url, undefined, { includeDetails: true })
        .then((page) => ({ page }), (error) => ({ error })));
    }
    const { page, error } = await pages.get(row.url);
    if (error) {
      const status = /^HTTP_(404|410)$/u.test(error.message) ? "페이지 없음" : "접속 실패 · 재확인";
      return { ...row, status, note: error.message };
    }
    const headings = [...page.headings, ...page.exhibitionNames];
    const title = compact(row.title.replace(/^\[\s*전시\s*\]/u, ""));
    const titleMatches = title.length >= 2 && headings.some((heading) => compact(heading).includes(title));
    const bodyMatches = title.length >= 2 && compact(page.text).includes(title);
    const institutionPage = row.sameInstitution || /홈페이지$/u.test(row.role);
    const status = missingPage.test(headings.join(" ")) || (page.text.length < 600 && missingPage.test(page.text))
      ? "오류 페이지"
      : titleMatches ? "제목 확인"
        : institutionPage ? "기관 주소 · 상세 아님"
          : bodyMatches ? "본문에만 제목 · 확인 필요" : "제목 불일치 · 확인 필요";
    return { ...row, status, finalUrl: page.url, pageTitle: headings[0] || "" };
  }
  const results = new Array(rows.length);
  let next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < rows.length) {
      const index = next++;
      results[index] = await inspect(rows[index]);
    }
  }));
  return results;
}

async function main() {
  const { values } = parseArgs({
    options: { output: { type: "string" }, event: { type: "string" }, inventory: { type: "boolean" } },
  });
  if (!values.output) throw Error("사용법: node server/tools/audit-exhibition-links.js --output 결과.csv [--event culture:409449] [--inventory]");
  const rows = inventory(values.event);
  if (values.event && !rows.length) throw Error("해당 전시 ID를 찾을 수 없어요.");
  const results = await audit(rows, values.inventory);
  writeReport(values.output, results);
  console.log(`전시 ${new Set(rows.map((row) => row.id)).size}건, 주소 항목 ${rows.length}개 → ${values.output}`);
}

function writeReport(output, results) {
  const header = ["전시 ID", "전시 제목", "장소", "주소 종류", "저장 주소", "연결 기관 주소", "기관 주소와 동일", "검사 결과", "최종 주소", "페이지 제목", "비고"];
  const lines = [header, ...results.map((r) => [
    r.id, r.title, r.venue, r.role, r.url, r.institution, r.sameInstitution ? "예" : "아니요",
    r.status, r.finalUrl, r.pageTitle, r.note,
  ])];
  fs.writeFileSync(output, "\uFEFF" + lines.map((line) => line.map(csv).join(",")).join("\r\n") + "\r\n", { flag: "wx" });
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { audit, writeReport };
