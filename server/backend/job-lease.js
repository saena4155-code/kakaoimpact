"use strict";
const { randomUUID } = require("node:crypto");
const { now } = require("./core");
const { config } = require("./config");

const recoveryLimit = 3;
const clearedLease = "worker_id=NULL,run_token=NULL,lease_until=NULL";

function createJobLease(db, { leaseMs = 60000, heartbeatMs = 10000 } = {}) {
  const workerId = randomUUID();
  const lost = () => Error("JOB_LEASE_LOST");
  function easyCapacity() {
    return config.backgroundEasyConcurrency > 0 &&
      db.get(`SELECT count(*) AS n FROM jobs WHERE kind='easy_description' AND status='running'
        AND (lease_until IS NULL OR lease_until>?)`,[Date.now()]).n < config.backgroundEasyConcurrency;
  }
  function claim(id, readyAt) {
    return db.tx(() => {
      if (db.get("SELECT kind FROM jobs WHERE id=?",[id])?.kind === "easy_description" && !easyCapacity()) return null;
      const started = now();
      const token = randomUUID();
      const claimed = db.run(`UPDATE jobs SET status='running',attempts=attempts+1,updated=?,started_at=?,
        finished_at=NULL,completion_reason=NULL,worker_id=?,run_token=?,heartbeat_at=?,lease_until=?
        WHERE id=? AND status IN ('queued','retry') AND next_at<=?`,
      [started,started,workerId,token,started,Date.now()+leaseMs,id,readyAt]);
      if (!claimed.changes) return null;
      const attempt = db.run("INSERT INTO gw_job_attempts(job_id,started_at,worker_id,run_token) VALUES(?,?,?,?)",
        [id,started,workerId,token]).lastInsertRowid;
      return { id, token, attempt };
    });
  }

  function assertOwner({ id, token }) {
    if (!db.get("SELECT 1 FROM jobs WHERE id=? AND status='running' AND worker_id=? AND run_token=? AND lease_until>?",
      [id,workerId,token,Date.now()])) throw lost();
  }

  function heartbeat({ id, token }) {
    const timer = setInterval(() => {
      try {
        const renewed = db.tx(() => {
          const current = Date.now();
          return db.run(`UPDATE jobs SET heartbeat_at=?,lease_until=? WHERE id=? AND status='running'
            AND worker_id=? AND run_token=? AND lease_until>?`, [now(),current+leaseMs,id,workerId,token,current]);
        });
        if (!renewed.changes) clearInterval(timer);
      } catch {
        // A temporary DB lock can clear before the next heartbeat. An expired lease cannot be renewed.
      }
    },heartbeatMs).unref();
    return () => clearInterval(timer);
  }

  function finish(run, { status, outcome, reason = outcome, attempts, retryAt = 0, provider = null, code = null }) {
    return db.tx(() => {
      const finished = now();
      const saved = db.run(`UPDATE jobs SET status=?,completion_reason=?,attempts=?,next_at=?,last_error=?,
        updated=?,finished_at=?,${clearedLease}
        WHERE id=? AND status='running' AND worker_id=? AND run_token=? AND lease_until>?`,
      [status,reason,attempts,retryAt,code,finished,finished,run.id,workerId,run.token,Date.now()]);
      if (!saved.changes) return false;
      db.run(`UPDATE gw_job_attempts SET finished_at=?,outcome=?,provider=?,error_code=?,retry_at=?
        WHERE id=? AND run_token=? AND finished_at IS NULL`, [finished,outcome,provider,code,retryAt || null,run.attempt,run.token]);
      return true;
    });
  }

  function recover() {
    return db.tx(() => {
      const cutoff = new Date(Date.now()-15*60000).toISOString();
      const stopped = db.all(`SELECT id,run_token,updated,recovery_count FROM jobs WHERE status='running' AND
        ((run_token IS NOT NULL AND lease_until<=?) OR (run_token IS NULL AND (updated IS NULL OR updated<?)))`,
      [Date.now(),cutoff]);
      const checkedAt = now();
      for (const row of stopped) {
        const unknown = !row.run_token && !row.updated;
        const status = unknown || row.recovery_count+1 >= recoveryLimit ? "admin_review" : "retry";
        const reason = unknown ? "LEGACY_LEASE_UNKNOWN" : status === "admin_review" ? "WORKER_RECOVERY_LIMIT" : "WORKER_INTERRUPTED";
        db.run(`UPDATE jobs SET status=?,attempts=MAX(0,attempts-?),next_at=0,last_error=?,completion_reason=?,
          recovery_count=recovery_count+?,updated=?,enqueued_at=CASE WHEN ?='retry' THEN ? ELSE enqueued_at END,
          finished_at=NULL,${clearedLease} WHERE id=?`,
        [status,row.run_token ? 1 : 0,reason,reason,unknown ? 0 : 1,checkedAt,status,checkedAt,row.id]);
        // Recovery time is when the interruption was detected, not when the lost process actually stopped.
        db.run(`UPDATE gw_job_attempts SET outcome=?,error_code=?,recovered_at=?
          WHERE job_id=? AND run_token IS ? AND finished_at IS NULL AND recovered_at IS NULL`,
        [unknown ? "legacy_unverified" : "interrupted",reason,checkedAt,row.id,row.run_token]);
      }
      return stopped.length;
    });
  }
  return { claim, assertOwner, heartbeat, finish, recover, easyCapacity };
}

module.exports = { createJobLease };
