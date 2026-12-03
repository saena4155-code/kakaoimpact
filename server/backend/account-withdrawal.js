"use strict";

const { randomUUID } = require("node:crypto");
const { httpError, nowIso } = require("./http");

const personalRows = {
  mobile_sessions: "user_id", mobile_social_accounts: "user_id",
  ut_group_members: "user_id", ut_votes: "participant_id",
  ut_exhibition_proposals: "participant_id", organization_members: "user_id",
  organization_proposals: "participant_id", organization_consents: "participant_id",
  gw_access_requests: "requester_id", gw_access_observations: "worker_id",
  gw_worker_explanations: "worker_id", gw_worker_photos: "worker_id",
  gw_worker_photo_settings: "worker_id", gw_worker_photo_gallery: "worker_id",
};
const clientRows = {
  client_links: "client_id", client_sessions: "client_id", play_invites: "client_id",
  play_responses: "client_id", play_visit_reviews: "client_id", play_submission_context: "client_id",
  play_coordination_messages: "client_id", ut_group_guests: "client_id",
};

function transferTarget(db, user, username) {
  if (!username) return null;
  if (user.role !== "worker") throw httpError(400, "그룹 인계는 지원자만 할 수 있어요.");
  const target = db.get("SELECT id FROM mobile_users WHERE username=? AND role='worker' AND id<>?", [username, user.id]);
  if (!target || !db.get(`
    SELECT 1 FROM organization_members a JOIN organization_members b USING (organization_id)
    WHERE a.user_id=? AND b.user_id=? AND a.active=1 AND b.active=1 AND b.role IN ('worker','admin')
  `, [user.id,target.id])) throw httpError(400, "같은 기관에 등록된 지원자의 아이디를 입력해 주세요.");
  if (db.get(`
    SELECT 1 FROM ut_groups g JOIN organization_groups og ON og.group_id=g.id
    WHERE g.worker_id=? AND g.deleted_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM organization_members m WHERE m.organization_id=og.organization_id AND m.user_id=?
      AND m.active=1 AND m.role IN ('worker','admin'))
  `, [user.id,target.id])) throw httpError(400, "인계받는 지원자는 모든 인계 대상 기관에 소속되어야 해요.");
  return target.id;
}

function removeAccount(db, record) {
  const { userId, successor, archiveId, deletedAt } = record;
  const clients = db.all("SELECT id FROM clients WHERE user_id=?", [userId]).map(({id}) => id);
  const ids = new Set(clients);
  for (const { id, recipient_ids } of db.all("SELECT id,recipient_ids FROM play_rounds WHERE recipient_ids IS NOT NULL")) {
    const previous = JSON.parse(recipient_ids);
    const recipients = previous.filter((id) => !ids.has(id));
    if (recipients.length !== previous.length) db.run("UPDATE play_rounds SET recipient_ids=? WHERE id=?", [JSON.stringify(recipients),id]);
  }
  for (const row of db.all("SELECT session_id,details FROM play_visit_prep")) {
    const prep = JSON.parse(row.details);
    let changed = false;
    for (const key of ["visitParticipants", "actualAttendees"]) {
      if (!Array.isArray(prep[key])) continue;
      const left = prep[key].filter((entry) => !ids.has(typeof entry === "object" && entry ? entry.id : entry));
      if (left.length !== prep[key].length) { prep[key] = left; changed = true; }
    }
    if (changed) db.run("UPDATE play_visit_prep SET details=? WHERE session_id=?", [JSON.stringify(prep),row.session_id]);
  }
  for (const id of clients) {
    for (const [table,column] of Object.entries(clientRows)) db.run("DELETE FROM " + table + " WHERE " + column + "=?", [id]);
  }
  for (const [table,column] of Object.entries(personalRows)) db.run("DELETE FROM " + table + " WHERE " + column + "=?", [userId]);
  for (const id of clients) db.run("DELETE FROM clients WHERE id=?", [id]);
  db.run("DELETE FROM organization_record_audit WHERE actor_id=? OR participant_id=?", [userId,userId]);
  db.run("DELETE FROM gw_access_review_photos WHERE post_id IN (SELECT id FROM gw_access_posts WHERE author_id=?)", [userId]);
  db.run("DELETE FROM gw_access_posts WHERE author_id=? AND parent_id IS NOT NULL", [userId]);
  db.run("UPDATE gw_access_posts SET author_id=NULL,body='삭제된 글' WHERE author_id=? AND id IN (SELECT parent_id FROM gw_access_posts WHERE parent_id IS NOT NULL)", [userId]);
  db.run("DELETE FROM gw_access_posts WHERE author_id=?", [userId]);

  if (successor) {
    db.run("UPDATE ut_sessions SET worker_id=? WHERE worker_id=? AND group_id IN (SELECT id FROM ut_groups WHERE worker_id=? AND deleted_at IS NULL)", [successor,userId,userId]);
    db.run("UPDATE clients SET worker_id=? WHERE user_id IS NULL AND worker_id=? AND id IN (SELECT m.client_id FROM ut_group_guests m JOIN ut_groups g ON g.id=m.group_id WHERE g.worker_id=? AND g.deleted_at IS NULL)", [successor,userId,userId]);
    db.run("UPDATE ut_groups SET worker_id=? WHERE worker_id=? AND deleted_at IS NULL", [successor,userId]);
  }
  db.run("DELETE FROM ut_group_qr WHERE group_id IN (SELECT id FROM ut_groups WHERE worker_id=?)", [userId]);
  db.run("UPDATE ut_groups SET worker_id=?,deleted_at=COALESCE(deleted_at,?) WHERE worker_id=?", [archiveId,deletedAt,userId]);
  db.run("DELETE FROM play_visit_shares WHERE session_id IN (SELECT id FROM ut_sessions WHERE worker_id=?)", [userId]);
  db.run("UPDATE ut_sessions SET worker_id=?,closed_at=COALESCE(closed_at,?) WHERE worker_id=?", [archiveId,deletedAt,userId]);
  db.run("UPDATE clients SET worker_id=? WHERE worker_id=?", [archiveId,userId]);
  db.run("DELETE FROM client_links WHERE created_by=?", [userId]);
  db.run("UPDATE play_rounds SET created_by=?,reason='' WHERE created_by=?", [archiveId,userId]);
  db.run("UPDATE play_decisions SET created_by=?,reason='' WHERE created_by=?", [archiveId,userId]);
  db.run("DELETE FROM mobile_users WHERE id=?", [userId]);
}

function withdraw(db, user, username) {
  return db.tx(() => {
    if (!db.get("SELECT id FROM mobile_users WHERE id=?", [user.id])) throw httpError(401, "로그인 후 이용해 주세요.");
    const successor = transferTarget(db,user,username);
    const record = { userId: user.id, successor, archiveId: randomUUID(), deletedAt: nowIso() };
    const kakao = db.get("SELECT provider_id FROM mobile_social_accounts WHERE user_id=? AND provider='kakao'", [user.id]);
    if (kakao) db.run("INSERT OR IGNORE INTO kakao_unlink_jobs(provider_id) VALUES(?)", [kakao.provider_id]);
    db.run("INSERT INTO mobile_deletion_records(user_id,successor_id,archive_id,deleted_at) VALUES(?,?,?,?)", [record.userId,record.successor,record.archiveId,record.deletedAt]);
    removeAccount(db,record);
    return kakao?.provider_id;
  });
}

const runningUnlinks = new Set();
async function retryKakaoUnlink(db, providerId) {
  const secret = process.env.KAKAO_UNLINK_ADMIN_KEY?.trim();
  if (!secret || runningUnlinks.has(providerId)) return false;
  if (!db.get("SELECT 1 FROM kakao_unlink_jobs WHERE provider_id=?", [providerId])) return true;
  runningUnlinks.add(providerId);
  try {
    const response = await fetch("https://kapi.kakao.com/v1/user/unlink", {
      method:"POST", headers:{Authorization:"KakaoAK "+secret,"Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({target_id_type:"user_id",target_id:providerId}), signal:AbortSignal.timeout(5000),
    });
    const alreadyUnlinked = response.status === 400 && (await response.json().catch(() => null))?.code === -101;
    if (!response.ok && !alreadyUnlinked) return false;
    db.run("DELETE FROM kakao_unlink_jobs WHERE provider_id=?", [providerId]);
    return true;
  } catch { return false; }
  finally { runningUnlinks.delete(providerId); }
}

function replayDeletions(db, entries) {
  const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
  if (!Array.isArray(entries) || entries.some((entry) => !entry || !uuid(entry.userId) || !uuid(entry.archiveId) ||
    (entry.successor !== null && (!uuid(entry.successor) || entry.successor === entry.userId)) || typeof entry.deletedAt !== "string" || !Number.isFinite(Date.parse(entry.deletedAt))))
    throw Error("Invalid withdrawal journal.");
  return db.tx(() => {
    let applied = 0;
    for (const record of [...entries].sort((a,b) => a.deletedAt.localeCompare(b.deletedAt))) {
      const inserted = db.run("INSERT OR IGNORE INTO mobile_deletion_records(user_id,successor_id,archive_id,deleted_at) VALUES(?,?,?,?)", [record.userId,record.successor,record.archiveId,record.deletedAt]);
      if (!inserted.changes) continue;
      const kakao = db.get("SELECT provider_id FROM mobile_social_accounts WHERE user_id=? AND provider='kakao'", [record.userId]);
      if (kakao) db.run("INSERT OR IGNORE INTO kakao_unlink_jobs(provider_id) VALUES(?)", [kakao.provider_id]);
      const successor = record.successor && db.get("SELECT id FROM mobile_users WHERE id=? AND role='worker'", [record.successor]) ? record.successor : null;
      removeAccount(db,{...record,successor});
      applied++;
    }
    return applied;
  });
}

module.exports = { withdraw, replayDeletions, retryKakaoUnlink };
