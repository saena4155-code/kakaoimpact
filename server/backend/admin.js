const { config, redact } = require("./config");
const { openDatabase } = require("./database");
const { createCore, loads, now } = require("./core");
const { createCultureAPI } = require("./culture-api");
const { createAI } = require("./ai");
const { createWorker } = require("./worker");
const network = require("./network");
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const commands = [
    "reviews",
    "show",
    "approve",
    "reject",
    "approve-many",
    "institutions",
    "jobs",
    "sync",
    "work",
    "retry",
    "rediscover",
    "history",
    "import-venues",
    "sync-seoul",
    "sync-official-venues",
    "fill-exhibitions",
    "generate-easy-exhibitions",
    "audit-exhibition-browser",
  ];
  if (!commands.includes(command)) {
    console.log("사용법: node admin.js " + commands.join(" | "));
    return;
  }
  if (command === "audit-exhibition-browser") {
    if (args.includes("--write")) throw Error("전시 검증은 읽기 전용입니다.");
    const { DatabaseSync } = require("node:sqlite");
    const connection = new DatabaseSync(config.db, { readOnly:true });
    const db = { get: (sql, args = []) => connection.prepare(sql).get(...args), all: (sql, args = []) => connection.prepare(sql).all(...args) };
    const ids = args.filter(arg => !arg.startsWith("--"));
    try {
      const { runBrowserPilot } = require("../../admin/backend/browser-pilot");
      await runBrowserPilot(createCore(db), { ...(ids.length ? { ids } : {}),
        ocr:args.includes("--ocr"), freshSearch:args.includes("--fresh-search"), onResult:row => console.log(JSON.stringify(row)) });
    } finally { connection.close(); }
    return;
  }
  const db = await openDatabase(config.db),
    core = createCore(db),
    worker = createWorker(core, createCultureAPI(core), createAI(core));
  const print = (rows) => console.log(JSON.stringify(rows, null, 2));
  const id = () => {
    if (!/^\d+$/.test(args[0] || "")) throw Error("숫자 ID가 필요합니다.");
    return Number(args[0]);
  };
  try {
    if (command === "generate-easy-exhibitions") {
      const { createEvents } = require("./events");
      const { createEasyDescription } = require("./easy-description");
      const events = createEvents(db);
      const easy = createEasyDescription(core, events);
      const ids = new Set();
      const query = new URLSearchParams({ status: "ongoing", includeAccessibility: "0" });
      for (let page = 1; ; page++) {
        query.set("page", String(page));
        const result = events.list(query);
        for (const event of result.items) ids.add(event.id);
        if (!result.items.length) break;
      }
      const queue = [...ids].filter((id) => events.easySource(id).descriptionText && !easy.cachedText(id));
      const report = { exhibitions: ids.size, pending: queue.length, generated: 0, failed: 0 };
      print(report);
      if (!args.includes("--dry-run")) {
        if (!config.aiKey) throw Error("AI 키가 설정되지 않았어요.");
        let next = 0;
        let consecutiveFailures = 0;
        await Promise.all(Array.from({ length: 4 }, async () => {
          while (next < queue.length && consecutiveFailures < 4) {
            const [status, result] = await easy.generate(queue[next++]);
            if (status === 200) {
              if (!result.cached) report.generated++;
              consecutiveFailures = 0;
            } else {
              report.failed++;
              consecutiveFailures++;
            }
            if ((report.generated + report.failed) % 20 === 0) print(report);
          }
        }));
        print({ ...report, remaining: queue.length - next });
        if (report.failed) process.exitCode = 1;
      }
    }
    if (command === "fill-exhibitions") {
      const runner = require("../../admin/backend/naver-auto").createRunner(db);
      try {
        await runner.run(true, { fillOnly: true });
        print(runner.recheck);
        if (runner.recheck.lastError) process.exitCode = 1;
      } finally { runner.stop(); }
    }
    if (command === "sync-seoul") print(await require("./seoul-portal").syncSeoulPortal(db));
    if (command === "sync-official-venues")
      print(await require("../../admin/backend/official-registration").syncOfficialListings(db));
    if (command === "import-venues") {
      const report = require("./venue-catalog").importVenueCatalog(db, args[0]);
      if (!report) throw Error("전시장 CSV 파일을 찾지 못했습니다.");
      print(report);
    }
    if (command === "reviews") print(db.all("SELECT * FROM reviews WHERE status='pending' ORDER BY id"));
    if (command === "show") print(db.all("SELECT * FROM reviews WHERE id=?", [id()]));
    if (command === "institutions") print(db.all("SELECT id,name,status,official_url,updated FROM institutions"));
    if (command === "jobs")
      print(db.all("SELECT id,kind,status,attempts,last_error,updated FROM jobs ORDER BY id DESC LIMIT 100"));
    if (command === "history") {
      if (!args[0]) throw Error("culture:번호가 필요합니다.");
      print(db.all("SELECT * FROM changes WHERE event_id=? ORDER BY id", [args[0]]));
    }
    if (command === "sync") {
      worker.schedule();
      console.log("수집 작업 등록 완료. work 또는 서버 실행으로 처리합니다.");
    }
    if (command === "work") {
      worker.recover();
      while (await worker.processOne()) {}
      console.log("현재 실행 가능한 작업 처리 완료. 지연 재시도는 jobs에서 확인하세요.");
    }
    if (command === "retry")
      db.run(
        "UPDATE jobs SET status='queued',attempts=0,next_at=0,last_error=NULL,updated=? WHERE id=? AND status IN ('failed','retry')",
        [now(), id()],
      );
    if (command === "rediscover") {
      if (!args[0]) throw Error("기관 ID가 필요합니다.");
      core.enqueue("discover", { institution: args[0] }, null, true);
    }
    if (command === "approve-many") {
      if (!args.length || args.some((a) => !/^\d+$/.test(a))) throw Error("검토 ID를 공백으로 나열하세요.");
      core.approveMany(args.map(Number));
      console.log("일괄 승인 완료");
    }
    if (["approve", "reject"].includes(command)) {
      const rid = id(),
        r = db.get("SELECT * FROM reviews WHERE id=? AND status='pending'", [rid]);
      if (!r) throw Error("검토 대기 항목이 없습니다.");
      if (command === "approve" && r.kind === "institution") {
        const proposal = loads(r.proposed),
          evidence = loads(r.evidence),
          inst = db.get("SELECT * FROM institutions WHERE id=?", [r.target]);
        const doc = await network.document(proposal.url, evidence.hosts);
        if (!doc.text.includes(network.normalize(inst.name)))
          throw Error("현재 원문에서 기관명을 확인하지 못했습니다.");
      }
      core.decide(rid, command === "approve");
      console.log("처리 완료");
    }
  } finally {
    db.close();
  }
}
main().catch((e) => {
  console.error("실패:", redact(e.message));
  process.exitCode = 1;
});
