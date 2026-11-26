"use strict";
const { randomUUID } = require("node:crypto");
const { httpError, nowIso, readJson } = require("./http");

function canManageGroup(db, groupId, workerId) {
  if (!groupId) return true;
  const group = db.get(`SELECT og.organization_id,m.role FROM organization_groups og
    LEFT JOIN organization_members m ON m.organization_id=og.organization_id AND m.user_id=? AND m.active=1
    WHERE og.group_id=?`, [workerId,groupId]);
  return !group || ["worker","admin"].includes(group.role);
}

function canReadGroupActivity(db, groupId, participantId) {
  if (!groupId) return true;
  const org = db.get("SELECT organization_id FROM organization_groups WHERE group_id=?", [groupId]);
  if (!org) return true;
  if (!participantId) return false;
  return !!db.get(`SELECT 1 FROM organization_consents c JOIN organization_members m
    ON m.organization_id=c.organization_id AND m.user_id=c.participant_id AND m.active=1
    WHERE c.organization_id=? AND c.participant_id=? AND c.purpose='staff_review'
    AND c.scope='activity' AND c.revoked_at IS NULL`, [org.organization_id,participantId]);
}

async function serviceOrganizations(db, req, sameOrigin) {
  if (req.method === "GET") return {
    items: db.all("SELECT * FROM organizations ORDER BY name"),
    memberships: db.all("SELECT * FROM organization_members"),
    accounts: db.all("SELECT id,nickname,username,role FROM mobile_users ORDER BY nickname"),
    groups: db.all("SELECT g.id,g.name,g.worker_id,o.organization_id FROM ut_groups g LEFT JOIN organization_groups o ON o.group_id=g.id WHERE g.deleted_at IS NULL"),
  };
  if (req.method !== "POST" || !sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
  const data = await readJson(req, 4096);
  if (data.action === "create") {
    const name = typeof data.name === "string" ? data.name.trim() : "";
    if (!name || name.length > 100) throw httpError(400, "기관명을 확인해 주세요.");
    const id = randomUUID();
    db.run("INSERT INTO organizations(id,name) VALUES(?,?)", [id, name]);
    return { id, name };
  }
  if (!db.get("SELECT id FROM organizations WHERE id=?", [data.organizationId || ""]))
    throw httpError(404, "이용 기관을 찾을 수 없어요.");
  if (data.action === "member") {
    const account = db.get("SELECT role FROM mobile_users WHERE id=?", [data.userId || ""]);
    if (!account || !(account.role === "worker" ? ["admin", "worker"].includes(data.role) : data.role === "participant"))
      throw httpError(400, "계정과 역할을 확인해 주세요.");
    db.run("INSERT INTO organization_members(organization_id,user_id,role,active) VALUES(?,?,?,?) ON CONFLICT(organization_id,user_id) DO UPDATE SET role=excluded.role,active=excluded.active",
      [data.organizationId, data.userId, data.role, data.active === false ? 0 : 1]);
    return { ok: true };
  }
  if (data.action === "group") {
    const group = db.get("SELECT worker_id FROM ut_groups WHERE id=? AND deleted_at IS NULL", [data.groupId || ""]);
    if (!group || !db.get("SELECT 1 FROM organization_members WHERE organization_id=? AND user_id=? AND active=1 AND role IN ('admin','worker')", [data.organizationId, group.worker_id]))
      throw httpError(400, "그룹 담당 지원자를 먼저 기관에 배정해 주세요.");
    const existing = db.get("SELECT organization_id FROM organization_groups WHERE group_id=?", [data.groupId]);
    if (existing && existing.organization_id !== data.organizationId)
      throw httpError(409, "기존 활동이 연결된 그룹은 다른 기관으로 옮길 수 없어요.");
    db.run("INSERT OR IGNORE INTO organization_groups(group_id,organization_id) VALUES(?,?)", [data.groupId, data.organizationId]);
    return { ok: true };
  }
  throw httpError(400, "요청을 확인해 주세요.");
}

function createOrganizations(db, mobile) {
  const membership = (organizationId, userId) => db.get("SELECT role FROM organization_members WHERE organization_id=? AND user_id=? AND active=1", [organizationId, userId]);
  function groupOf(user, groupId, participantId = user.id) {
    const group = db.get(`SELECT g.id,g.worker_id,o.organization_id,s.proposals_enabled
      FROM ut_groups g JOIN organization_groups o ON o.group_id=g.id
      LEFT JOIN organization_settings s ON s.organization_id=o.organization_id
      WHERE g.id=? AND g.deleted_at IS NULL`, [groupId]);
    const role = group && membership(group.organization_id, user.id)?.role;
    if (!role) throw httpError(404, "그룹을 찾을 수 없어요.");
    if (role !== "participant" && group.worker_id !== user.id) throw httpError(404, "담당 그룹을 찾을 수 없어요.");
    if (participantId !== null && (!db.get("SELECT 1 FROM ut_group_members WHERE group_id=? AND user_id=?", [group.id, participantId]) ||
      membership(group.organization_id, participantId)?.role !== "participant")) throw httpError(404, "참여자를 찾을 수 없어요.");
    return group;
  }
  async function route(req, action, sameOrigin, u) {
    const user = mobile.requireUser(req);
    if (req.method !== "GET" && !sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
    if (action === "overview" && req.method === "GET") {
      const institutions = db.all(`SELECT o.id,o.name,m.role,coalesce(s.proposals_enabled,0) AS enabled
        FROM organization_members m JOIN organizations o ON o.id=m.organization_id
        LEFT JOIN organization_settings s ON s.organization_id=o.id WHERE m.user_id=? AND m.active=1`, [user.id]);
      return { institutions, groups: db.all(`SELECT g.id,g.name,og.organization_id,coalesce(s.proposals_enabled,0) AS enabled
        FROM organization_groups og JOIN ut_groups g ON g.id=og.group_id
        JOIN organization_members om ON om.organization_id=og.organization_id AND om.user_id=? AND om.active=1
        LEFT JOIN organization_settings s ON s.organization_id=og.organization_id
        WHERE g.deleted_at IS NULL AND (g.worker_id=? OR EXISTS(SELECT 1 FROM ut_group_members gm WHERE gm.group_id=g.id AND gm.user_id=?))`,
        [user.id,user.id,user.id]) };
    }
    if (action === "settings" && req.method === "POST") {
      const input = await readJson(req, 2048);
      if (membership(input.organizationId || "", user.id)?.role !== "admin") throw httpError(403, "기관 관리자만 설정할 수 있어요.");
      if (typeof input.enabled !== "boolean") throw httpError(400, "설정을 확인해 주세요.");
      db.run("INSERT INTO organization_settings(organization_id,proposals_enabled) VALUES(?,?) ON CONFLICT(organization_id) DO UPDATE SET proposals_enabled=excluded.proposals_enabled", [input.organizationId, +input.enabled]);
      return { ok: true };
    }
    if (action === "manage" && req.method === "GET") {
      const id = u.searchParams.get("organization") || "";
      if (membership(id,user.id)?.role !== "admin") throw httpError(403, "기관 관리자만 관리할 수 있어요.");
      return {
        workers: db.all("SELECT u.id,u.nickname,m.active FROM organization_members m JOIN mobile_users u ON u.id=m.user_id WHERE m.organization_id=? AND m.role='worker' ORDER BY u.nickname", [id]),
        groups: db.all("SELECT g.id,g.name,g.worker_id FROM organization_groups o JOIN ut_groups g ON g.id=o.group_id WHERE o.organization_id=? AND g.deleted_at IS NULL ORDER BY g.name", [id]),
      };
    }
    if (action === "manage" && req.method === "POST") {
      const input = await readJson(req, 2048);
      const org = String(input.organizationId || "");
      if (membership(org,user.id)?.role !== "admin") throw httpError(403, "기관 관리자만 관리할 수 있어요.");
      if (typeof input.active !== "boolean") throw httpError(400, "소속 상태를 확인해 주세요.");
      const changed = db.run("UPDATE organization_members SET active=? WHERE organization_id=? AND user_id=? AND role='worker'", [+input.active,org,String(input.userId || "")]);
      if (!changed.changes) throw httpError(404, "소속 지원자를 찾을 수 없어요.");
      return {ok:true};
    }
    if (action === "proposals" && req.method === "GET") {
      const group = groupOf(user, u.searchParams.get("group") || "", user.role === "worker" ? null : user.id);
      return { items: db.all(`SELECT p.id,p.event_id,p.status,p.assisted,e.fields FROM organization_proposals p JOIN events e ON e.id=p.event_id
        WHERE p.group_id=? AND p.organization_id=? AND (?='worker' OR p.participant_id=?) ORDER BY p.id DESC LIMIT 100`, [group.id,group.organization_id,user.role,user.id]).map(({fields,...p})=>({...p,title:JSON.parse(fields).title?.value || p.event_id})) };
    }
    if (action === "proposals" && req.method === "POST") {
      const input = await readJson(req, 4096);
      const participant = user.role === "participant" ? user.id : String(input.participantId || "");
      const group = groupOf(user, String(input.groupId || ""), participant);
      if (!group.proposals_enabled) throw httpError(403, "이 기관에서는 전시 제안을 받지 않아요.");
      if (!db.get("SELECT id FROM events WHERE id=?", [String(input.eventId || "")])) throw httpError(404, "전시를 찾을 수 없어요.");
      db.run("INSERT OR IGNORE INTO organization_proposals(organization_id,group_id,participant_id,event_id,assisted,created_at) VALUES(?,?,?,?,?,?)", [group.organization_id,group.id,participant,input.eventId, +(user.role === "worker" || input.assisted === true),nowIso()]);
      return { ok: true };
    }
    if (action === "proposal-status" && req.method === "POST" && user.role === "worker") {
      const input = await readJson(req, 2048);
      const group = groupOf(user, String(input.groupId || ""), null);
      if (!["seen","candidate","declined"].includes(input.status) || !Number.isSafeInteger(input.id)) throw httpError(400, "제안 상태를 확인해 주세요.");
      const changed = db.run("UPDATE organization_proposals SET status=? WHERE id=? AND group_id=? AND organization_id=?", [input.status,input.id,group.id,group.organization_id]);
      if (!changed.changes) throw httpError(404, "제안을 찾을 수 없어요.");
      return { ok: true };
    }
    if (action === "consents" && user.role === "participant") {
      if (req.method === "GET") return { items: db.all("SELECT c.*,o.name FROM organization_consents c JOIN organizations o ON o.id=c.organization_id WHERE c.participant_id=? ORDER BY c.id DESC", [user.id]) };
      if (req.method === "POST") {
        const input = await readJson(req, 4096);
        if (Number.isSafeInteger(input.revoke)) {
          db.tx(() => {
            const consent = db.get("SELECT organization_id FROM organization_consents WHERE id=? AND participant_id=? AND revoked_at IS NULL",[input.revoke,user.id]);
            if (!consent) return;
            const at = nowIso();
            db.run("UPDATE organization_consents SET revoked_at=? WHERE id=?", [at,input.revoke]);
            db.run("INSERT INTO organization_record_audit(organization_id,actor_id,participant_id,operation,record_id,at) VALUES(?,?,?,'revoke',?,?)",[consent.organization_id,user.id,user.id,String(input.revoke),at]);
          });
          return { ok: true };
        }
        const id = String(input.organizationId || "");
        if (membership(id,user.id)?.role !== "participant" || input.version !== "activity-v1" || input.scope !== "activity")
          throw httpError(403, "동의할 기관과 항목을 확인해 주세요.");
        db.run(`INSERT INTO organization_consents(organization_id,participant_id,purpose,scope,version,assisted,granted_at)
          SELECT ?,?,'staff_review','activity',?,?,? WHERE NOT EXISTS(SELECT 1 FROM organization_consents WHERE organization_id=? AND participant_id=? AND purpose='staff_review' AND scope='activity' AND revoked_at IS NULL)`,
          [id,user.id,input.version,+(input.assisted === true),nowIso(),id,user.id]);
        return { ok: true };
      }
    }
    if (action === "audit" && req.method === "GET" && user.role === "participant") {
      return {items:db.all("SELECT o.name,a.operation,a.at FROM organization_record_audit a JOIN organizations o ON o.id=a.organization_id WHERE a.participant_id=? ORDER BY a.id DESC LIMIT 100",[user.id])};
    }
    if (action === "records" && req.method === "GET" && user.role === "worker") {
      const participant = u.searchParams.get("participant") || "";
      const group = groupOf(user, u.searchParams.get("group") || "", participant);
      if (!db.get("SELECT 1 FROM organization_consents WHERE organization_id=? AND participant_id=? AND purpose='staff_review' AND scope='activity' AND revoked_at IS NULL", [group.organization_id,participant]))
        throw httpError(403, "참여자가 활동 기록 열람에 동의해야 볼 수 있어요.");
      return db.tx(() => {
        const items = db.all(`SELECT s.id,r.round_no,p.event_id,p.value,p.confirmed_at,e.fields,p.client_id,
          d.event_id AS decided_event,v.details,review.mood
          FROM ut_sessions s JOIN play_rounds r ON r.session_id=s.id JOIN play_responses p ON p.round_id=r.id
          JOIN ut_group_members m ON m.client_id=p.client_id AND m.group_id=s.group_id
          LEFT JOIN events e ON e.id=p.event_id
          LEFT JOIN play_decisions d ON d.id=(SELECT max(id) FROM play_decisions WHERE session_id=s.id)
          LEFT JOIN play_visit_prep v ON v.session_id=s.id
          LEFT JOIN play_visit_reviews review ON review.session_id=s.id AND review.client_id=p.client_id AND review.event_id=p.event_id
          WHERE s.group_id=? AND m.user_id=? AND p.submission=(SELECT max(submission) FROM play_responses
            WHERE round_id=p.round_id AND client_id=p.client_id) ORDER BY p.id DESC LIMIT 100`,[group.id,participant])
          .map(({fields,details,client_id,decided_event,...item}) => {
            const display = JSON.parse(fields || "{}");
            const plan = JSON.parse(details || "{}");
            const selected = item.event_id === decided_event;
            const valid = selected && plan.eventId === decided_event;
            return { ...item, title: display.title?.value || item.event_id, image: display.image?.value || "", selected,
              scheduledDate: valid ? plan.date?.[0] || "" : "", actualDate: valid ? plan.actualDate || "" : "",
              attended: valid && plan.status === "completed" && plan.actualAttendees ? plan.actualAttendees.includes(client_id) : null,
              activityNote: valid ? plan.internal || "" : "" };
          });
        db.run("INSERT INTO organization_record_audit(organization_id,actor_id,participant_id,operation,record_id,at) VALUES(?,?,?,'read',?,?)",[group.organization_id,user.id,participant,group.id,nowIso()]);
        const actual = new Map(items.filter((item) => item.attended === true)
          .map((item) => [item.id, item]));
        const likedVisits = [...actual.values()].filter((item) => item.value === "like").length;
        return {items, stats:{visits:actual.size,likedVisits,limit:100}};
      });
    }
    throw httpError(404, "요청을 찾을 수 없어요.");
  }
  return { route };
}
module.exports = { createOrganizations, serviceOrganizations, canManageGroup, canReadGroupActivity };
