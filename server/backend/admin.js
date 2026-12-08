const { config, redact } = require("./config");
const { openDatabase } = require("./database");
const { createCore, loads, now } = require("./core");
const { createCultureAPI } = require("./culture-api");
const { createAI } = require("./ai");
const { createWorker } = require("./worker");
const network = require("./network");
const { resumeProvider } = require("./api-policy");
async function main() {
  const [command, ...args] = process.argv.slice(2);
  const commands = [
    "reviews",
    "duplicate-reviews",
    "show",
    "approve",
    "reject",
    "approve-many",
    "institutions",
    "jobs",
    "job-attempts",
    "resume-api",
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
    "allow-easy-source",
    "record-easy-permission",
    "audit-exhibition-browser",
    "media-migrate",
    "media-check",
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
    // 기존 base64 사진을 S3로 옮긴다. 먼저 --dry-run으로 수와 용량을 확인하고, DB를 백업한 뒤 실행한다.
    if (command === "media-check") {
      const { mediaFromConfig } = require("./media");
      const { pruneMissingMedia } = require("./media-migrate");
      const result = await pruneMissingMedia(db, mediaFromConfig(db), { fix: args.includes("--fix") });
      print(result);
      if (!result.fixed && result.missing.length) console.log("DB를 백업한 뒤 --fix를 붙여 실행하면 위 사진을 화면에서 뺍니다.");
      return;
    }
    if (command === "media-migrate") {
      const { mediaFromConfig } = require("./media");
      const { migrateMedia } = require("./media-migrate");
      const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : Infinity;
      if (!(limit > 0)) throw Error("--limit 뒤에 1 이상의 숫자를 적어 주세요.");
      const report = await migrateMedia(db, mediaFromConfig(db), {
        dryRun: args.includes("--dry-run"), limit, log: (line) => console.error(line),
      });
      print(report);
      if (!args.includes("--dry-run")) console.log("다 옮겼으면 서버를 멈춘 상태에서 sqlite3로 VACUUM을 실행해 DB 파일 크기를 줄이세요.");
      return;
    }
    if (["generate-easy-exhibitions","allow-easy-source","record-easy-permission"].includes(command)) {
      const { createEvents } = require("./events");
      const { createEasyDescription } = require("./easy-description");
      const events = createEvents(db);
      const easy = createEasyDescription(core, events);
      if (command === "record-easy-permission") {
        const [eventId,terms,evidence] = args;
        if (!eventId || !terms || !evidence) throw Error("전시 ID, 이용 조건, HTTPS 근거가 필요합니다.");
        easy.recordPermission(eventId,terms,evidence);
        print({eventId,terms});
      } else if (command === "allow-easy-source") {
        const [eventId,evidence] = args;
        if (!eventId || !evidence) throw Error("전시 ID와 HTTPS 이용허락 근거가 필요합니다.");
        print(db.tx(() => {
          easy.allowSource(eventId,evidence);
          return { eventId,queued:easy.queueAutomatic(eventId) };
        }));
      } else {
        const rows = easy.scanAutomatic({ enqueue:!args.includes("--dry-run") });
        const counts = {};
        for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
        print({ exhibitions:rows.length,counts,queued:rows.filter(row=>row.queued).length,
          aiConfigured:!!(config.aiKey && config.model), backgroundAiDaily:config.backgroundAiDaily,
          backgroundEasyConcurrency:config.backgroundEasyConcurrency });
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
    if (command === "duplicate-reviews") print(db.all("SELECT * FROM gw_exhibition_duplicate_reviews ORDER BY created_at DESC,event_id,other_id"));
    if (command === "show") print(db.all("SELECT * FROM reviews WHERE id=?", [id()]));
    if (command === "institutions") print(db.all("SELECT id,name,status,official_url,updated FROM institutions"));
    if (command === "jobs")
      print(db.all(`SELECT id,kind,status,attempts,recovery_count,last_error,completion_reason,
        created_at,enqueued_at,started_at,finished_at,heartbeat_at,lease_until,worker_id,updated FROM jobs ORDER BY id DESC LIMIT 100`));
    if (command === "job-attempts")
      print(db.all(`SELECT started_at,finished_at,recovered_at,worker_id,outcome,provider,error_code,retry_at
        FROM gw_job_attempts WHERE job_id=? ORDER BY id DESC LIMIT 100`, [id()]));
    if (command === "resume-api") print({ resumed: resumeProvider(db,args[0]) });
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
    if (command === "retry") {
      const queued = now();
      db.run(`UPDATE jobs SET status='queued',attempts=0,recovery_count=0,next_at=0,last_error=NULL,
        updated=?,enqueued_at=?,started_at=NULL,finished_at=NULL,completion_reason=NULL WHERE id=? AND
        (status IN ('failed','retry') OR (status='admin_review' AND last_error IN ('WORKER_RECOVERY_LIMIT','LEGACY_LEASE_UNKNOWN')))`,
        [queued,queued,id()]);
    }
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
