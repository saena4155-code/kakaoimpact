"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { AsyncLocalStorage } = require("node:async_hooks");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { normalizeExhibitionPhone } = require("./exhibition-phone");
// schema.sql의 CREATE TABLE IF NOT EXISTS는 예전 테이블에 컬럼을 더하지 못한다. 빠진 컬럼만 추가한다.
const ADDED_COLUMNS = [
  ["mobile_users", "nickname_set_at", "TEXT"],
  ["ut_groups", "can_browse_exhibitions", "INTEGER NOT NULL DEFAULT 0 CHECK(can_browse_exhibitions IN (0,1))"],
  ["ut_group_members", "catalog_access_override", "INTEGER CHECK(catalog_access_override IN (0,1))"],
  ["ut_sessions", "expires_at", "TEXT"],
  ["ut_sessions", "closed_at", "TEXT"],
  ["play_responses", "submission", "INTEGER NOT NULL DEFAULT 1"],
  ["ut_sessions", "group_id", "TEXT"],
  ["ut_sessions", "selected_recipients", "INTEGER NOT NULL DEFAULT 0"],
  ["ut_sessions", "title", "TEXT NOT NULL DEFAULT ''"], // 지원자가 투표를 열 때 붙이는 일정 이름
  // 다시 고르기 라운드의 받는 사람(JSON 배열). NULL이면 투표에 초대된 모두
  ["play_rounds", "recipient_ids", "TEXT"],
  ["ut_groups", "deleted_at", "TEXT"],
  ["ut_groups", "profile_color", "TEXT NOT NULL DEFAULT 'green' CHECK(profile_color IN ('green','pink','yellow'))"],
  ["gw_access_posts", "author_id", "TEXT"],
  ["gw_access_requests", "requester_id", "TEXT"],
  ["gw_access_requests", "rejected_at", "TEXT"],
  ["gw_access_observations", "institution_id", "TEXT"],
  ["gw_access_observations", "visit_session_id", "TEXT"],
  ["institutions", "catalog_region", "TEXT"],
  ["institutions", "catalog_url", "TEXT"],
  ["institutions", "catalog_list_url", "TEXT"],
  ["institutions", "catalog_aliases", "TEXT"],
  ["institutions", "catalog_access", "TEXT"],
  ["facility_social_channels", "blog_verification_source", "TEXT NOT NULL DEFAULT ''"],
  ["jobs", "created_at", "TEXT"],
  ["jobs", "enqueued_at", "TEXT"],
  ["jobs", "started_at", "TEXT"],
  ["jobs", "finished_at", "TEXT"],
  ["jobs", "completion_reason", "TEXT"],
  ["jobs", "worker_id", "TEXT"],
  ["jobs", "run_token", "TEXT"],
  ["jobs", "heartbeat_at", "TEXT"],
  ["jobs", "lease_until", "INTEGER"],
  ["jobs", "recovery_count", "INTEGER NOT NULL DEFAULT 0"],
  ["gw_job_attempts", "worker_id", "TEXT"],
  ["gw_job_attempts", "run_token", "TEXT"],
  ["gw_job_attempts", "recovered_at", "TEXT"],
  ["play_invites", "revoked_at", "TEXT"],
];
function migrate(db) {
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const [table, column, type] of ADDED_COLUMNS) {
      const cols = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name);
      if (cols.length && !cols.includes(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        if (column === "catalog_access_override" && cols.includes("can_browse_exhibitions"))
          db.exec("UPDATE ut_group_members SET catalog_access_override=1 WHERE can_browse_exhibitions=1");
      }
    }
    const withdrawalMigration = "withdrawal-history-guards-v1";
    if (!db.prepare("SELECT 1 FROM gw_auto_migrations WHERE name=?").get(withdrawalMigration)) {
      db.exec(`
        DROP TRIGGER play_responses_no_delete;
        CREATE TRIGGER play_responses_no_delete BEFORE DELETE ON play_responses
        WHEN NOT EXISTS (SELECT 1 FROM clients c JOIN mobile_deletion_records d ON d.user_id=c.user_id WHERE c.id=OLD.client_id)
        BEGIN SELECT RAISE(ABORT,'play_responses is append-only'); END;
        DROP TRIGGER play_decisions_no_update;
        CREATE TRIGGER play_decisions_no_update BEFORE UPDATE ON play_decisions
        WHEN NOT EXISTS (SELECT 1 FROM mobile_deletion_records d WHERE d.user_id=OLD.created_by AND d.archive_id=NEW.created_by
          AND NEW.reason='' AND NEW.id=OLD.id AND NEW.session_id=OLD.session_id AND NEW.round_id IS OLD.round_id
          AND NEW.decision=OLD.decision AND NEW.event_id IS OLD.event_id AND NEW.created_at=OLD.created_at)
        BEGIN SELECT RAISE(ABORT,'play_decisions is append-only'); END;
      `);
      db.prepare("INSERT INTO gw_auto_migrations(name) VALUES(?)").run(withdrawalMigration);
    }
    // v1.3.0 초기판은 응답을 한 번만 받았다. 완료 후 수정을 허용하면서 유일 인덱스를 제출 번호 기준으로 바꾼다.
    db.exec("CREATE INDEX IF NOT EXISTS ut_sessions_group ON ut_sessions(group_id)");
    db.exec("CREATE INDEX IF NOT EXISTS gw_access_requests_owner ON gw_access_requests(requester_id,event_id,id)");
    // 예전 캐시는 보존한다. 현재 가이드와 원문이 일치하는 해시만 조회된다.
    const reset = "easy-ai-cache-reset-guide-2026-11-22";
    if (!db.prepare("SELECT 1 AS x FROM gw_auto_migrations WHERE name=?").get(reset)) {
      db.prepare("INSERT INTO gw_auto_migrations(name) VALUES(?)").run(reset);
    }
    db.exec("DROP INDEX IF EXISTS play_responses_once");
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS play_responses_submission ON play_responses(round_id,client_id,submission,event_id)",
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function normalizeStoredExhibitions(db) {
  const migration = "normalize-exhibition-descriptions-and-phones-v3";
  if (db.get("SELECT 1 FROM gw_auto_migrations WHERE name=?", [migration])) return;
  db.tx(() => {
    if (!db.run("INSERT OR IGNORE INTO gw_auto_migrations(name) VALUES(?)", [migration]).changes) return;

    for (const { id, fields } of db.all("SELECT id,fields FROM events WHERE json_valid(fields)")) {
      const event = JSON.parse(fields);
      const description = event?.description?.value;
      const phone = event?.phone?.value;
      const cleaned = typeof description === "string" ? cleanExhibitionDescription(description) : "";
      const normalized = typeof phone === "string" ? normalizeExhibitionPhone(phone) : "";
      if (cleaned && cleaned !== description) event.description.value = cleaned;
      if (normalized && normalized !== phone) event.phone.value = normalized;
      if (event?.description?.value !== description || event?.phone?.value !== phone)
        db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(event), id]);
    }
    // A rejected source extract can still help a reviewer find the correct original later.
    for (const { event_id, original } of db.all("SELECT event_id,original FROM gw_verified_sources")) {
      const cleaned = cleanExhibitionDescription(original);
      if (cleaned && cleaned !== original)
        db.run("UPDATE gw_verified_sources SET original=? WHERE event_id=?", [cleaned, event_id]);
    }
    for (const { event_id, field, value } of db.all(
      "SELECT event_id,field,value FROM gw_source_facts WHERE field IN ('description','intro_draft','phone')",
    )) {
      const cleaned = field === "phone" ? normalizeExhibitionPhone(value) : cleanExhibitionDescription(value);
      if (cleaned && cleaned !== value)
        db.run("UPDATE gw_source_facts SET value=? WHERE event_id=? AND field=?", [cleaned, event_id, field]);
    }
    for (const { id, api_phone } of db.all("SELECT id,api_phone FROM institutions WHERE api_phone IS NOT NULL")) {
      const phone = normalizeExhibitionPhone(api_phone);
      if (phone !== api_phone) db.run("UPDATE institutions SET api_phone=? WHERE id=?", [phone, id]);
    }
  });
}
const bindable = (params = []) => params.map((p) => (p === undefined ? null : typeof p === "boolean" ? Number(p) : p));
function openDatabase(filename) {
  if (filename !== ":memory:") fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec(
    "PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
  );
  db.exec(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  migrate(db);
  const cache = new Map();
  function prepare(sql) {
    let stmt = cache.get(sql);
    if (!stmt) {
      stmt = db.prepare(sql);
      if (cache.size > 500) cache.clear();
      cache.set(sql, stmt);
    }
    return stmt;
  }
  let txDepth = 0;
  let closed = false;
  const writeGuard = new AsyncLocalStorage();
  const connection = {
    all: (sql, params) => prepare(sql).all(...bindable(params)),
    get: (sql, params) => prepare(sql).get(...bindable(params)),
    run(sql, params) {
      const run = () => prepare(sql).run(...bindable(params));
      return !txDepth && writeGuard.getStore() ? connection.tx(run) : run();
    },
    withWriteGuard: (guard, fn) => writeGuard.run(guard, fn),
    tx(fn) {
      const depth = txDepth;
      const savepoint = `gw_tx_${depth}`;
      db.exec(depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${savepoint}`);
      txDepth++;
      try {
        if (depth === 0) writeGuard.getStore()?.();
        const result = fn();
        if (result?.then) throw Error("Transaction callback must be synchronous");
        db.exec(depth === 0 ? "COMMIT" : `RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        db.exec(depth === 0 ? "ROLLBACK" : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
        throw error;
      } finally {
        txDepth--;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch {}
      db.close();
    },
    raw: db,
  };
  const accessibilityCleanup = "remove-deprecated-accessibility-fields";
  if (!connection.get("SELECT 1 FROM gw_auto_migrations WHERE name=?", [accessibilityCleanup])) {
    connection.tx(() => {
      if (!connection.run("INSERT OR IGNORE INTO gw_auto_migrations(name) VALUES(?)", [accessibilityCleanup]).changes)
        return;
      db.exec(`
        UPDATE accessibility_facilities
        SET record=json_remove(record, '$."시각장애인 안내견 동반 가능 여부"', '$."오디오 가이드(한국어)"', '$."점자 가이드 여부"')
        WHERE json_type(record, '$."시각장애인 안내견 동반 가능 여부"') IS NOT NULL
           OR json_type(record, '$."오디오 가이드(한국어)"') IS NOT NULL OR json_type(record, '$."점자 가이드 여부"') IS NOT NULL;
        UPDATE accessibility_results SET result=json_remove(result, '$.items.guideDog', '$.items.audioGuide', '$.items.brailleGuide')
        WHERE json_type(result, '$.items.guideDog') IS NOT NULL OR json_type(result, '$.items.audioGuide') IS NOT NULL OR json_type(result, '$.items.brailleGuide') IS NOT NULL;
        UPDATE accessibility_event_overrides SET items=json_remove(items, '$.guideDog', '$.audioGuide', '$.brailleGuide')
        WHERE json_type(items, '$.guideDog') IS NOT NULL OR json_type(items, '$.audioGuide') IS NOT NULL OR json_type(items, '$.brailleGuide') IS NOT NULL;
        DELETE FROM gw_access_requests WHERE field IN ('guideDog', 'audioGuide', 'brailleGuide');
        DELETE FROM gw_access_observations WHERE field IN ('guideDog', 'audioGuide', 'brailleGuide');
      `);
    });
  }
  normalizeStoredExhibitions(connection);
  require("./exhibition-duplicates").reconcile(connection);
  const easySourceMigration = "link-existing-easy-cache-restrictions-v1";
  if (!connection.get("SELECT 1 FROM gw_auto_migrations WHERE name=?", [easySourceMigration])) {
    connection.tx(() => {
      if (!connection.run("INSERT OR IGNORE INTO gw_auto_migrations(name) VALUES(?)", [easySourceMigration]).changes) return;
      if (!connection.get("SELECT 1 FROM gw_easy_source_decisions WHERE terms IN ('restricted','kogl3','kogl4') LIMIT 1")) return;
      const { createEvents } = require("./events");
      const { createEasyDescription } = require("./easy-description");
      createEasyDescription({db:connection},createEvents(connection),undefined,{}).linkExistingRestrictions();
    });
  }
  return connection;
}
module.exports = { openDatabase };
