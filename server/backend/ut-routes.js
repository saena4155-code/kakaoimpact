"use strict";
// /ut 화면(지원자·참여자) API.
//   /api/worker/photos/:eventId          지원자 대표 사진 1장 (예전 방식)
//   /api/worker/photo-gallery/:eventId   지원자 사진 여러 장 + 원래 전시 사진 포함 여부
//   /api/ut/uploads[/:id/complete]       사진 한 장 올리기 시작·완료(media.js)
//   /api/worker/explanations/:eventId    지원자별 쉬운 설명
//   /api/worker/accessibility-*          배리어프리 연결 점검
//   /api/ut/*                            투표 열기·참여·결과
const crypto = require("node:crypto");
const QRCode = require("qrcode");
const { config, publicLinkBase } = require("./config");
const { httpError, readJson, pathTail, nowIso, rateLimiter, todayKST } = require("./http");
const { createAccessCommunity } = require("./access-community");
const { catalogGroups, canReadGroupActivity } = require("./catalog-access");
const { participantEasyText } = require("./easy-description");
const { exhibitionSchedule, publicExhibitionFields } = require("./events");
const { publicUrl } = require("./media");
const isDiscoverable = ({ fields }) => {
  if (fields.exhibitionStatus?.value === "cancelled") return false;
  const schedule = exhibitionSchedule(fields.start?.value, fields.end?.value, todayKST());
  return schedule && schedule.status !== "ended";
};

const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const PHOTO_MAX = 1250000; // data URL 길이(약 900KB 파일)
const GALLERY_MAX = 10;
const validPhoto = (p) => typeof p === "string" && PHOTO_RE.test(p) && p.length <= PHOTO_MAX;

function createUtRoutes({ db, events, cards, mobile, play, accessibility, accessibilityAPI, easy, requestBasicRefresh, live, media }) {
  const basicRefreshLimit=rateLimiter(12,60*1000);
  const uploadLimit = rateLimiter(60, 10 * 60 * 1000);
  const joinLimit = rateLimiter(20, 10 * 60 * 1000);
  const community = createAccessCommunity(db, mobile, media);
  const requireWorker = (req, msg) => mobile.requireUser(req, "worker", msg);
  const requireEvent = (id) => {
    if (!events.exists(id)) throw httpError(404, "전시를 찾을 수 없어요.");
    return id;
  };
  const sessionState = (row) => (play.sessionOpen(row) ? "open" : "closed");
  // 삭제된 그룹도 이름은 남겨서 이전 투표 기록에 보여 준다.
  const groupRow = (groupId) => (groupId ? db.get("SELECT name,deleted_at FROM ut_groups WHERE id=?", [groupId]) : null);
  const groupName = (groupId) => groupRow(groupId)?.name || "";
  const sessionJson = (r) => ({
    id: r.id,
    code: r.code,
    groupId: r.group_id || null,
    title: r.title || "",
    groupName: groupName(r.group_id),
    groupDeleted: !!groupRow(r.group_id)?.deleted_at,
    eventIds: play.latestRound(r).eventIds,
    createdAt: r.created_at,
    expiresAt: r.expires_at,
    closedAt: r.closed_at,
    status: sessionState(r),
    canExpandAudience: Boolean(r.group_id && r.selected_recipients && play.sessionOpen(r) && play.latestRound(r).round_no === 1),
  });

  // ── 사진 ────────────────────────────────────────────────────────────────
  const workerGallery = (workerId, eventId) => {
    const images = db
      .all("SELECT image_data FROM gw_worker_photo_gallery WHERE worker_id=? AND event_id=? ORDER BY position", [
        workerId,
        eventId,
      ])
      .map((x) => x.image_data);
    if (images.length) return images;
    const old = db.get("SELECT image_data FROM gw_worker_photos WHERE worker_id=? AND event_id=?", [workerId, eventId]);
    return old?.image_data ? [old.image_data] : [];
  };

  async function photoGallery(req, eventId) {
    const user = requireWorker(req, "지원자만 사진을 추가할 수 있어요.");
    requireEvent(eventId);
    if (req.method === "GET") {
      const images = workerGallery(user.id, eventId);
      const setting = db.get("SELECT include_original FROM gw_worker_photo_settings WHERE worker_id=? AND event_id=?", [
        user.id,
        eventId,
      ]);
      return { images: images.map(publicUrl), includeOriginal: !images.length || setting?.include_original !== 0 };
    }
    if (req.method !== "POST") throw httpError(405, "허용되지 않는 요청이에요.");
    const input = await readJson(req, 16000000, "사진 용량이 너무 커요.");
    if (!Array.isArray(input.images) || input.images.length > GALLERY_MAX)
      throw httpError(400, "한 번에 최대 10장의 사진을 선택해 주세요.");
    // 새 앱은 먼저 올린 사진의 "media:<id>"를, 예전 앱은 data URL을 보낸다.
    const added = await media.accept(input.images, { owners: ["user:" + user.id], kind: "gallery", legacy: validPhoto });
    const images = [...workerGallery(user.id, eventId), ...added];
    if (images.length > GALLERY_MAX) throw httpError(400, "전시당 사진은 최대 10장까지 저장할 수 있어요.");
    const includeOriginal = images.length === 0 || input.includeOriginal !== false;
    db.tx(() => {
      db.run("DELETE FROM gw_worker_photo_gallery WHERE worker_id=? AND event_id=?", [user.id, eventId]);
      images.forEach((photo, i) =>
        db.run("INSERT INTO gw_worker_photo_gallery(worker_id,event_id,position,image_data) VALUES(?,?,?,?)", [
          user.id,
          eventId,
          i,
          photo,
        ]),
      );
      if (images.length) upsertWorkerPhoto(user.id, eventId, images[0]);
      db.run(
        "INSERT INTO gw_worker_photo_settings(worker_id,event_id,include_original) VALUES(?,?,?) ON CONFLICT(worker_id,event_id) DO UPDATE SET include_original=excluded.include_original",
        [user.id, eventId, includeOriginal ? 1 : 0],
      );
    });
    return { ok: true, count: images.length };
  }

  const upsertWorkerPhoto = (workerId, eventId, photo) =>
    db.run(
      "INSERT INTO gw_worker_photos(worker_id,event_id,image_data,updated_at) VALUES(?,?,?,?) ON CONFLICT(worker_id,event_id) DO UPDATE SET image_data=excluded.image_data,updated_at=excluded.updated_at",
      [workerId, eventId, photo, nowIso()],
    );

  async function singlePhoto(req, eventId) {
    const user = requireWorker(req, "지원자만 사진을 추가할 수 있어요.");
    requireEvent(eventId);
    const read = () =>
      db.get("SELECT image_data FROM gw_worker_photos WHERE worker_id=? AND event_id=?", [user.id, eventId])
        ?.image_data || "";
    if (req.method === "GET") {
      const image = read();
      return { image: publicUrl(image), saved: !!image };
    }
    if (req.method !== "POST") throw httpError(405, "허용되지 않는 요청이에요.");
    const input = await readJson(req, 1500000, "사진 크기가 너무 커요.");
    const [photo] = await media.accept([String(input.image || "")], { owners: ["user:" + user.id], kind: "gallery", legacy: validPhoto })
      .catch(() => { throw httpError(400, "JPG, PNG 또는 WEBP 사진(약 900KB 이하)을 선택해 주세요."); });
    upsertWorkerPhoto(user.id, eventId, photo);
    if (read() !== photo) throw httpError(500, "사진을 DB에 저장하지 못했습니다.");
    return { ok: true, saved: true, eventId };
  }

  // ── 쉬운 설명(지원자별) ──────────────────────────────────────────────────
  async function explanation(req, eventId, sameOrigin) {
    const user = requireWorker(req, "지원자만 설명을 편집할 수 있어요.");
    if (!events.exists(eventId)) throw httpError(404, "전시를 찾지 못했어요.");
    if (req.method === "GET") {
      const row = db.get("SELECT explanation,updated_at FROM gw_worker_explanations WHERE event_id=? AND worker_id=?", [
        eventId,
        user.id,
      ]);
      return { text: row?.explanation || "", updatedAt: row?.updated_at || null };
    }
    if (req.method !== "POST") throw httpError(405, "지원하지 않는 요청입니다.");
    if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
    const data = await readJson(req, 10000, "설명이 너무 길어요.");
    if (typeof data.text !== "string" || data.text.length > 4000)
      throw httpError(400, "설명은 4000자 이내로 작성해 주세요.");
    const text = data.text.trim();
    db.run(
      "INSERT INTO gw_worker_explanations(event_id,worker_id,explanation,updated_at) VALUES(?,?,?,?) ON CONFLICT(event_id,worker_id) DO UPDATE SET explanation=excluded.explanation,updated_at=excluded.updated_at",
      [eventId, user.id, text, nowIso()],
    );
    return { ok: true, text };
  }

  // ── 투표(/api/ut) ────────────────────────────────────────────────────────
  // 투표 코드와 그룹 초대코드는 같은 입력칸(?join=)을 쓰므로 서로 겹치지 않게 만든다.
  function newCode() {
    for (let i = 0; i < 10; i++) {
      const c = crypto.randomBytes(4).toString("hex").slice(0, 6).toUpperCase();
      if (!db.get("SELECT id FROM ut_sessions WHERE code=?", [c]) && !db.get("SELECT id FROM ut_groups WHERE code=?", [c]))
        return c;
    }
    throw httpError(503, "코드 생성에 실패했어요. 다시 시도해 주세요.");
  }

  // ── 그룹 ────────────────────────────────────────────────────────────────
  const groupMembers = (groupId) =>
    db.all(
      `SELECT m.user_id,m.client_id,m.joined_at,u.nickname,m.catalog_access_override FROM ut_group_members m JOIN mobile_users u ON u.id=m.user_id WHERE m.group_id=?
      UNION ALL SELECT NULL,m.client_id,m.joined_at,c.alias,NULL FROM ut_group_guests m JOIN clients c ON c.id=m.client_id
      WHERE m.group_id=? ORDER BY joined_at`,
      [groupId, groupId],
    );
  const groupJson = (g, withMembers) => {
    const members = groupMembers(g.id);
    return {
      id: g.id,
      name: g.name,
      code: g.code,
      createdAt: g.created_at,
      memberCount: members.length,
      profileColor: g.profile_color || "green",
      canBrowseExhibitions: Boolean(g.can_browse_exhibitions),
      ...(withMembers ? { members: members.map((m) => ({ nickname: m.nickname, userId: m.user_id || null, joinedAt: m.joined_at,
        clientId: m.client_id, guestClientId: m.user_id ? null : m.client_id,
        ...(m.user_id ? { canBrowseExhibitions: Boolean(m.catalog_access_override ?? g.can_browse_exhibitions) } : {}),
      })) } : {}),
    };
  };

  function listGroups(user) {
    if (user.role === "worker")
      return db
        .all("SELECT * FROM ut_groups WHERE worker_id=? AND deleted_at IS NULL ORDER BY created_at DESC", [user.id])
        .map((g) => groupJson(g, true));
    return db
      .all(
        `SELECT g.*,COALESCE(m.catalog_access_override,g.can_browse_exhibitions) AS catalog_access
         FROM ut_groups g JOIN ut_group_members m ON m.group_id=g.id WHERE m.user_id=? AND g.deleted_at IS NULL ORDER BY m.joined_at`,
        [user.id],
      )
      .map((g) => ({ id: g.id, name: g.name, canBrowseExhibitions: Boolean(g.catalog_access) }));
  }

  async function createGroup(req, user) {
    if (user.role !== "worker") throw httpError(403, "지원자만 그룹을 만들 수 있어요.");
    const input = await readJson(req, 1024);
    const name = String(input.name || "").trim();
    if (name.length < 1 || name.length > 30) throw httpError(400, "그룹명을 1~30자로 적어 주세요.");
    const group = { id: crypto.randomUUID(), worker_id: user.id, name, code: newCode(), created_at: nowIso() };
    db.run("INSERT INTO ut_groups(id,worker_id,name,code,created_at) VALUES(?,?,?,?,?)", [
      group.id,
      group.worker_id,
      group.name,
      group.code,
      group.created_at,
    ]);
    return groupJson(group, true);
  }

  // 참여자가 그룹 초대코드를 입력하면 그룹에 넣고, 그 그룹에서 진행 중인 투표에도 바로 초대한다.
  function joinGroup(group, user) {
    const joined = db.tx(() => {
      const member = db.get("SELECT client_id FROM ut_group_members WHERE group_id=? AND user_id=?", [group.id,user.id]);
      const client = member ? { id: member.client_id } : play.clientForUser(group.worker_id, user);
      db.run("INSERT OR IGNORE INTO ut_group_members(group_id,user_id,client_id,joined_at) VALUES(?,?,?,?)", [
        group.id,
        user.id,
        client.id,
        nowIso(),
      ]);
      let changed = !member;
      for (const s of db.all("SELECT * FROM ut_sessions WHERE group_id=?", [group.id]))
        if (!s.selected_recipients && play.sessionOpen(s)) changed = play.invite(s.id, client.id) || changed;
      return changed;
    });
    if (joined) live?.publish(group.id, "membership", { participantId: user.id });
    return { group: { id: group.id, name: group.name } };
  }

  // 참여자: 그룹 해제. 이미 한 투표 응답은 그대로 남고, 그 그룹의 새 투표는 더 보이지 않는다.
  function leaveGroup(user, groupId) {
    if (user.role !== "participant") throw httpError(403, "참여자만 그룹을 해제할 수 있어요.");
    const left = db.run("DELETE FROM ut_group_members WHERE group_id=? AND user_id=?", [groupId, user.id]);
    if (left.changes) live?.publish(groupId, "membership", { formerUserIds: [user.id] });
    if (!left.changes) throw httpError(404, "가입한 그룹이 아니에요.");
    return { ok: true };
  }

  // 지원자: 그룹 삭제. 모든 참여자의 그룹에서도 빠지고, 진행 중이던 그 그룹 투표는 끝낸다.
  // 그룹으로 했던 투표·응답·결과는 지우지 않는다.
  function deleteGroup(user, groupId) {
    if (user.role !== "worker") throw httpError(403, "지원자만 그룹을 삭제할 수 있어요.");
    const group = db.get("SELECT * FROM ut_groups WHERE id=? AND deleted_at IS NULL", [groupId]);
    if (!group || group.worker_id !== user.id) throw httpError(404, "그룹을 찾을 수 없어요.");
    const at = nowIso();
    const formerUserIds = db.tx(() => {
      const members = db.all("SELECT user_id FROM ut_group_members WHERE group_id=?", [group.id]);
      const guests = db.all(`SELECT client_id FROM ut_group_guests WHERE group_id=?
        UNION SELECT i.client_id FROM play_invites i JOIN ut_sessions s ON s.id=i.session_id
        JOIN clients c ON c.id=i.client_id WHERE s.group_id=? AND c.user_id IS NULL`, [group.id, group.id]);
      for (const { client_id } of guests)
        play.revokeGroupGuest(group.id, client_id, at);
      db.run("UPDATE ut_groups SET deleted_at=? WHERE id=?", [at, group.id]);
      db.run("DELETE FROM play_visit_shares WHERE session_id IN (SELECT id FROM ut_sessions WHERE group_id=?)", [group.id]);
      db.run("DELETE FROM ut_group_members WHERE group_id=?", [group.id]);
      db.run("DELETE FROM ut_group_guests WHERE group_id=?", [group.id]);
      db.run("UPDATE ut_sessions SET closed_at=? WHERE group_id=? AND closed_at IS NULL", [at, group.id]);
      return members.map(({ user_id }) => user_id);
    });
    live?.revalidate();
    live?.publish(group.id, "membership", { formerUserIds, groupDeleted: true });
    return { ok: true };
  }

  async function createSession(req, user) {
    if (user.role !== "worker") throw httpError(403, "지원자만 후보를 등록할 수 있어요.");
    const input = await readJson(req, 4096);
    let group = null;
    if (input.groupId != null) {
      group = db.get("SELECT * FROM ut_groups WHERE id=? AND deleted_at IS NULL", [String(input.groupId)]);
      if (!group || group.worker_id !== user.id) throw httpError(404, "그룹을 찾을 수 없어요.");
    }
    const ids = input.eventIds;
    const members = group ? groupMembers(group.id) : [];
    const hasRecipientList = input.recipientIds !== undefined;
    const recipients = hasRecipientList ? input.recipientIds : members.map((member) => member.client_id);
    if (hasRecipientList && (!group || !Array.isArray(recipients) || !recipients.length ||
        new Set(recipients).size !== recipients.length ||
        recipients.some((id) => !members.some((member) => member.client_id === id))))
      throw httpError(400, "그룹에서 받을 사람을 선택해 주세요.");
    const restricted = hasRecipientList && recipients.length < members.length;
    const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
    if (title.length > 40) throw httpError(400, "일정 이름은 40자까지 쓸 수 있어요.");
    const minutes = Number(input.durationMinutes);
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 43200)
      throw httpError(400, "투표 시간은 5분부터 30일까지 설정할 수 있어요.");
    if (
      !Array.isArray(ids) ||
      ids.length < 2 ||
      ids.length > (hasRecipientList ? 4 : 10) ||
      new Set(ids).size !== ids.length ||
      ids.some((x) => typeof x !== "string" || x.length > 200)
    )
      throw httpError(400, hasRecipientList ? "전시는 2~4개 선택해 주세요." : "전시는 2~10개 선택해 주세요.");
    for (const id of ids) if (!events.exists(id)) throw httpError(400, "목록에 없는 전시가 포함되어 있어요.");
    cards.requireExplanations(user.id, ids);
    const id = crypto.randomUUID();
    const code = newCode();
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + minutes * 60000).toISOString();
    db.tx(() => {
      if (ids.some(events.isCancelled)) throw httpError(409,"취소된 전시는 새로운 투표에 넣을 수 없어요.");
      db.run(
        "INSERT INTO ut_sessions(id,code,worker_id,event_ids,created_at,expires_at,group_id,selected_recipients,title) VALUES(?,?,?,?,?,?,?,?,?)",
        [id, code, user.id, JSON.stringify(ids), createdAt, expiresAt, group?.id || null, Number(restricted), title],
      );
      cards.snapshot(user.id, id, ids);
      play.createFirstRound(id, ids, user.id, createdAt);
      for (const clientId of recipients) play.invite(id, clientId);
    });
    return {
      id,
      code,
      eventIds: ids,
      expiresAt,
      title,
      status: "open",
      groupId: group?.id || null,
      groupName: group?.name || "",
      memberCount: recipients.length,
    };
  }

  // 참여자 계정으로 코드 입력. 그룹 초대코드면 그룹에 들어가고,
  // 예전 투표 참여코드면 응답 화면(/play)으로 이어진다.
  function requireSelectedRecipient(session, userId) {
    if (session.selected_recipients && !db.get(
      `SELECT 1 FROM play_invites i
       JOIN ut_group_members m ON m.client_id=i.client_id AND m.group_id=?
       WHERE i.session_id=? AND m.user_id=?`,
      [session.group_id, session.id, userId],
    )) throw httpError(403, "이 투표의 받는 사람으로 선택되지 않았어요.");
  }

  async function groupQr(user, groupId, rotate) {
    if (user.role !== "worker") throw httpError(403, "지원자만 그룹 QR코드를 관리할 수 있어요.");
    const group = db.get("SELECT id FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, user.id]);
    if (!group) throw httpError(404, "그룹을 찾을 수 없어요.");
    const base = publicLinkBase();
    if (!base) throw httpError(503, "휴대폰에서 열 수 있는 주소를 PUBLIC_ORIGINS에 추가해 주세요. 주소가 여러 개라면 PUBLIC_BASE_URL도 설정해 주세요.");
    const url = new URL(base);

    const token = db.tx(() => {
      const existing = db.get("SELECT token FROM ut_group_qr WHERE group_id=?", [group.id]);
      if (existing && !rotate) return existing.token;
      const value = crypto.randomBytes(32).toString("base64url");
      db.run("INSERT INTO ut_group_qr(group_id,token) VALUES(?,?) ON CONFLICT(group_id) DO UPDATE SET token=excluded.token",
        [group.id, value]);
      return value;
    });
    url.pathname = "/main";
    url.searchParams.set("qr", token);
    return { url: url.href, image: await QRCode.toDataURL(url.href, { margin: 4, width: 512, errorCorrectionLevel: "M" }) };
  }

  async function join(req, user) {
    if (user.role !== "participant") throw httpError(403, "참여자 계정으로 접속해 주세요.");
    const input = await readJson(req, 1024);
    if (Object.hasOwn(input, "qr")) {
      const token = typeof input.qr === "string" ? input.qr : "";
      const group = /^[A-Za-z0-9_-]{43}$/.test(token) && db.get(
        "SELECT g.* FROM ut_group_qr q JOIN ut_groups g ON g.id=q.group_id WHERE q.token=? AND g.deleted_at IS NULL",
        [token],
      );
      if (!group) throw httpError(410, "이 QR코드는 사용할 수 없어요. 지원자에게 새 QR코드를 요청해 주세요.");
      return joinGroup(group, user);
    }
    const code = String(input.code || "")
      .trim()
      .toUpperCase();
    const group = db.get("SELECT * FROM ut_groups WHERE code=? AND deleted_at IS NULL", [code]);
    if (group) return input.preview === true ? {group:{name:group.name}} : joinGroup(group, user);
    const row = db.get("SELECT * FROM ut_sessions WHERE code=?", [code]);
    if (!row) throw httpError(404, "참여 코드를 확인해 주세요.");
    if (!play.sessionOpen(row)) throw httpError(410, "종료된 투표예요. 참여코드와 초대 링크가 만료되었어요.");
    const round = play.latestRound(row);
    requireSelectedRecipient(row, user.id);
    if (input.preview === true) return {legacy:true};
    const invited = db.tx(() => play.invite(row.id, play.clientForUser(row.worker_id, user).id));
    if (invited) live?.publish(row.group_id, "membership", { sessionId: row.id });
    return {
      id: row.id,
      code: row.code,
      events: round.eventIds.map((id) => cards.legacyCard(row.id, id)),
      votes: db.all("SELECT event_id,vote FROM ut_votes WHERE session_id=? AND participant_id=?", [row.id, user.id]),
      play: { roundId: round.id, url: "/play#round=" + round.id },
    };
  }

  // 예전 즉시 저장 방식(Expo 앱 호환용). 새 화면은 /api/play/rounds/:id/confirm을 쓴다.
  async function legacyVote(req, user) {
    if (user.role !== "participant") throw httpError(403, "참여자 계정으로 선택해 주세요.");
    const input = await readJson(req, 1024);
    const row = db.get("SELECT * FROM ut_sessions WHERE id=?", [String(input.sessionId || "")]);
    if (!row || !play.latestRound(row).eventIds.includes(input.eventId))
      throw httpError(404, "전시 또는 세션을 찾지 못했어요.");
    requireSelectedRecipient(row, user.id);
    if (!play.sessionOpen(row)) throw httpError(410, "투표 시간이 종료되어 더 이상 선택할 수 없어요.");
    if (!["like", "dislike", "unsure"].includes(input.vote)) throw httpError(400, "선택을 확인해 주세요.");
    const saved = db.run(
      "INSERT INTO ut_votes(session_id,participant_id,event_id,vote,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(session_id,participant_id,event_id) DO UPDATE SET vote=excluded.vote,updated_at=excluded.updated_at WHERE ut_votes.vote<>excluded.vote",
      [row.id, user.id, input.eventId, input.vote, nowIso()],
    );
    if (saved.changes) live?.publish(row.group_id, "vote", { sessionId: row.id, participantId: user.id });
    return { ok: true };
  }

  function results(user, sessionId) {
    const row = db.get("SELECT * FROM ut_sessions WHERE id=?", [sessionId]);
    if (!row || row.worker_id !== user.id) throw httpError(403, "해당 세션을 조회할 수 없어요.");
    const round = play.latestRound(row);
    const legacy = db
      .all(
        "SELECT v.event_id,v.vote,v.updated_at,u.nickname,u.id AS user_id FROM ut_votes v JOIN mobile_users u ON u.id=v.participant_id WHERE v.session_id=? ORDER BY v.updated_at",
        [row.id],
      )
      .filter((v) => round.eventIds.includes(v.event_id))
      .map(({ user_id, ...vote }) => canReadGroupActivity(db,row.group_id,user_id) ? vote : { ...vote, nickname: "익명", updated_at: null });
    return {
      id: row.id,
      code: row.code,
      groupName: groupName(row.group_id),
      groupDeleted: !!groupRow(row.group_id)?.deleted_at,
      eventIds: round.eventIds,
      roundNo: round.round_no,
      events: round.eventIds.map((id) => cards.thumb(row.id, id)),
      votes: [...legacy, ...play.latestVotesForResults(row)],
      status: sessionState(row),
      expiresAt: row.expires_at,
      closedAt: row.closed_at,
    };
  }

  async function ut(req, action, sameOrigin, url) {
    const user = mobile.requireUser(req);
    const basicRefresh=/^events\/([^/]+)\/basic-refresh$/u.exec(action);
    if (basicRefresh && req.method==="POST") {
      if (!sameOrigin || user.role!=="worker") throw httpError(403,"지원자만 기본정보를 확인할 수 있어요.");
      if (!basicRefreshLimit(user.id)) throw httpError(429,"잠시 후 다시 확인해 주세요.");
      const id=requireEvent(decodeURIComponent(basicRefresh[1]));
      return [200,{pending:!!requestBasicRefresh?.(id)}];
    }
    const catalog = /^catalog\/events(?:\/([^/]+))?$/.exec(action);
    if (catalog && req.method === "GET") {
      const groups = user.role === "participant" ? catalogGroups(db, user.id) : [];
      const groupId = url.searchParams.get("groupId");
      const group = groupId ? groups.find((entry) => entry.id === groupId) : groups[0];
      if (!group)
        throw httpError(403, "전체 전시 보기 권한이 꺼져 있어요.");
      const explanationFor = (eventId) => {
        const manual=cards.workerExplanation(group.worker_id,eventId);
        return manual ? {text:manual,status:"available"} : easy.participantExplanation(eventId);
      };
      const participantEvent = (event) => {
        const explanation=explanationFor(event.id);
        return {
        id: event.id,
        venueIdentity: event.venueIdentity ? {kind:event.venueIdentity.kind,facilityName:event.venueIdentity.facilityName,subVenue:event.venueIdentity.subVenue} : undefined,
        fields: publicExhibitionFields(Object.fromEntries(["title", "artist", "venue", "image", "poster", "thumbnail",
          ...(catalog[1] ? ["address","start","end","hours","price","phone"] : [])].map((key) =>
          [key, { value: event.fields[key]?.value || "" }]))),
        ...(catalog[1] ? {publisherEventUrl:event.publisherEventUrl || ""} : {}),
        easyExplanation: participantEasyText(explanation.text),
        easyExplanationStatus: explanation.status,
        proposed: Boolean(db.get("SELECT 1 FROM ut_exhibition_proposals WHERE group_id=? AND participant_id=? AND event_id=?",
          [group.id, user.id, event.id])),
        };
      };
      if (catalog[1]) {
        const event = events.detail(decodeURIComponent(catalog[1]));
        if (!isDiscoverable(event)) throw httpError(404, "현재 또는 예정인 전시만 찾아볼 수 있어요.");
        return [200, participantEvent(event)];
      }
      const query = new URLSearchParams(url.searchParams);
      const status = query.get("status") || "ongoing";
      if (!["ongoing", "upcoming"].includes(status)) throw httpError(400, "현재 또는 예정인 전시를 선택해 주세요.");
      query.set("status", status);
      query.set("includeAccessibility", "0");
      // 참여자 전시 찾기: 쉬운 소개가 있는 전시를 먼저 보여 준다.
      const page = events.list(query, { first: (event) => Boolean(participantEasyText(explanationFor(event.id).text)) });
      return [200, { ...page, items: page.items.map((event) => ({ ...participantEvent(event), schedule: event.schedule })) }];
    }
    const proposalGroup = /^groups\/([0-9a-f-]{36})\/proposals$/.exec(action);
    if (proposalGroup && req.method === "POST") {
      if (user.role !== "participant") throw httpError(403, "참여자만 전시를 제안할 수 있어요.");
      const { eventId } = await readJson(req, 1024);
      const groupId = proposalGroup[1];
      const response = db.tx(() => {
        if (!catalogGroups(db, user.id).some((group) => group.id === groupId))
          throw httpError(403, "이 그룹의 전시 찾아보기가 꺼져 있어요.");
        if (typeof eventId !== "string" || !events.exists(eventId)) throw httpError(404, "전시를 찾을 수 없어요.");
        if (!isDiscoverable(events.easySource(eventId))) throw httpError(404, "현재 또는 예정인 전시만 제안할 수 있어요.");
        const result = db.run(`INSERT INTO ut_exhibition_proposals(group_id,participant_id,event_id,created_at)
          VALUES(?,?,?,?) ON CONFLICT(group_id,participant_id,event_id) DO NOTHING`, [groupId, user.id, eventId, nowIso()]);
        return [result.changes ? 201 : 200, { proposed: true }];
      });
      if (response[0] === 201) live?.publish(groupId, "proposal", { participantId: user.id });
      return response;
    }
    if (["proposals", "proposals/unread", "proposals/read", "proposals/candidate"].includes(action)) {
      if (user.role !== "worker") throw httpError(403, "지원자만 제안을 확인할 수 있어요.");
      const owned = "SELECT id FROM ut_groups WHERE worker_id=? AND deleted_at IS NULL";
      if (action === "proposals/unread" && req.method === "GET") return [200, {
        unread: db.get(`SELECT count(*) AS n FROM ut_exhibition_proposals p JOIN events e ON e.id=p.event_id
          WHERE p.read_at IS NULL AND p.group_id IN (${owned})`, [user.id]).n,
      }];
      if (action === "proposals" && req.method === "GET") {
        const rows = db.all(`SELECT p.id,p.event_id AS eventId,p.participant_id AS participantId,p.created_at AS createdAt,
          p.read_at AS readAt,p.status,g.name AS groupName,u.nickname,e.fields
          FROM ut_exhibition_proposals p JOIN ut_groups g ON g.id=p.group_id
          JOIN mobile_users u ON u.id=p.participant_id JOIN events e ON e.id=p.event_id
          WHERE p.group_id IN (${owned}) ORDER BY p.id DESC`, [user.id]);
        const grouped = new Map();
        for (const { fields, eventId, ...proposal } of rows) {
          if (!grouped.has(eventId)) {
            const exhibition = JSON.parse(fields);
            grouped.set(eventId, { event: { id: eventId, fields: Object.fromEntries(
              ["title", "venue", "image", "poster", "thumbnail"].map((key) => [key, exhibition[key]])) }, proposals: [] });
          }
          grouped.get(eventId).proposals.push(proposal);
        }
        return [200, { items: [...grouped.values()], unread: rows.filter((row) => !row.readAt).length }];
      }
      if (action === "proposals/read" && req.method === "POST") {
        const { throughId } = await readJson(req, 1024);
        if (!Number.isSafeInteger(throughId) || throughId < 0) throw httpError(400, "알림을 다시 확인해 주세요.");
        db.run(`UPDATE ut_exhibition_proposals SET read_at=? WHERE read_at IS NULL AND id<=? AND group_id IN (${owned})`,
          [nowIso(), throughId, user.id]);
        return [200, { ok: true }];
      }
      if (action === "proposals/candidate" && req.method === "POST") {
        const { eventId } = await readJson(req, 1024);
        const result = db.run(`UPDATE ut_exhibition_proposals SET status='candidate' WHERE event_id=? AND group_id IN (${owned})`,
          [typeof eventId === "string" ? eventId : "", user.id]);
        if (!result.changes) throw httpError(404, "해당 전시의 제안을 찾을 수 없어요.");
        return [200, { ok: true }];
      }
    }
    const groupProfile = /^groups\/([0-9a-f-]{36})\/profile-color$/.exec(action);
    if (groupProfile && req.method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      if (user.role !== "worker") throw httpError(403, "지원자만 그룹 사진을 바꿀 수 있어요.");
      const { color } = await readJson(req, 1024);
      if (!["green", "pink", "yellow"].includes(color)) throw httpError(400, "그룹 사진 색을 골라 주세요.");
      const saved = db.run("UPDATE ut_groups SET profile_color=? WHERE id=? AND worker_id=? AND deleted_at IS NULL",
        [color, groupProfile[1], user.id]);
      if (!saved.changes) throw httpError(404, "그룹을 찾을 수 없어요.");
      return [200, { profileColor: color }];
    }
    const catalogSetting = /^groups\/([0-9a-f-]{36})\/catalog-access$/.exec(action);
    if (catalogSetting && req.method === "POST") {
      if (user.role !== "worker") throw httpError(403, "지원자만 전체 전시 보기 권한을 설정할 수 있어요.");
      const { enabled, participantId } = await readJson(req, 1024);
      if (typeof enabled !== "boolean" || (participantId !== undefined && typeof participantId !== "string"))
        throw httpError(400, "전시 탐색 설정을 확인해 주세요.");
      const groupId = catalogSetting[1];
      const changed = db.tx(() => {
        if (!db.get("SELECT 1 FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, user.id]))
          throw httpError(404, "그룹을 찾을 수 없어요.");
        if (participantId === undefined) {
          const group = db.run("UPDATE ut_groups SET can_browse_exhibitions=? WHERE id=? AND can_browse_exhibitions<>?", [Number(enabled), groupId, Number(enabled)]);
          const members = db.run("UPDATE ut_group_members SET catalog_access_override=NULL WHERE group_id=? AND catalog_access_override IS NOT NULL", [groupId]);
          return group.changes + members.changes;
        }
        if (!db.get("SELECT 1 FROM ut_group_members WHERE group_id=? AND user_id=?", [groupId, participantId]))
          throw httpError(404, "개인 기기 참여자를 찾을 수 없어요.");
        return db.run("UPDATE ut_group_members SET catalog_access_override=? WHERE group_id=? AND user_id=? AND catalog_access_override IS NOT ?",
          [Number(enabled), groupId, participantId, Number(enabled)]).changes;
      });
      if (changed) live?.publish(groupId, "catalog", { participantId });
      return [200, { enabled }];
    }
    if (action === "sessions" && req.method === "GET") {
      const rows =
        user.role === "worker"
          ? db.all("SELECT * FROM ut_sessions WHERE worker_id=? ORDER BY created_at DESC, id DESC", [user.id])
          : db.all(
              `SELECT s.* FROM ut_sessions s WHERE EXISTS(SELECT 1 FROM ut_votes v WHERE v.session_id=s.id AND v.participant_id=?)
               OR EXISTS(SELECT 1 FROM play_invites i JOIN clients c ON c.id=i.client_id WHERE i.session_id=s.id AND c.user_id=?)
               ORDER BY s.created_at DESC LIMIT 30`,
              [user.id, user.id],
            );
      // 참여자: 그룹을 해제했거나 그룹이 삭제됐으면 member=false(기록은 남지만 새로 고를 수는 없다)
      const member = (r) =>
        !r.group_id ||
        !!db.get("SELECT 1 AS x FROM ut_group_members WHERE group_id=? AND user_id=?", [r.group_id, user.id]);
      return [
        200,
        { items: rows.map((r) => (user.role === "worker" ? sessionJson(r) : { ...sessionJson(r), member: member(r) })) },
      ];
    }
    if (action === "sessions" && req.method === "POST") {
      const session = await createSession(req, user);
      live?.publish(session.groupId, "round", { sessionId: session.id });
      return [201, session];
    }
    if (action === "groups" && req.method === "GET") return [200, { canBrowseExhibitions: user.role === "participant" && catalogGroups(db, user.id).length > 0, items: listGroups(user).map((group) => user.role !== "worker" ? group : {
      ...group, openVotes: db.all("SELECT * FROM ut_sessions WHERE group_id=? AND worker_id=? ORDER BY created_at DESC",[group.id,user.id])
        .filter(play.sessionOpen).map((session) => ({ id: session.id, date: session.created_at, code: session.code })),
    }) }];
    if (action === "groups" && req.method === "POST") return [201, await createGroup(req, user)];
    const leave = /^groups\/([0-9a-f-]{36})\/leave$/.exec(action);
    if (leave && req.method === "POST") return [200, leaveGroup(user, leave[1])];
    const groupAction = /^groups\/([0-9a-f-]{36})$/.exec(action);
    if (groupAction && req.method === "DELETE") return [200, deleteGroup(user, groupAction[1])];
    const removeMember = /^groups\/([0-9a-f-]{36})\/members\/([0-9a-f-]{36})$/.exec(action);
    if (removeMember && req.method === "DELETE") {
      if (!sameOrigin || user.role !== "worker") throw httpError(403, "그룹을 관리하는 지원자만 멤버를 제외할 수 있어요.");
      const [, groupId, clientId] = removeMember;
      const formerUserIds = db.tx(() => {
        if (!db.get("SELECT 1 FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, user.id]))
          throw httpError(404, "그룹을 찾을 수 없어요.");
        const account = db.get("SELECT user_id FROM ut_group_members WHERE group_id=? AND client_id=?", [groupId, clientId]);
        const member = db.run("DELETE FROM ut_group_members WHERE group_id=? AND client_id=?", [groupId, clientId]);
        const guest = db.run("DELETE FROM ut_group_guests WHERE group_id=? AND client_id=?", [groupId, clientId]);
        if (!member.changes && !guest.changes) throw httpError(404, "참여 중인 멤버를 찾을 수 없어요.");
        if (guest.changes) play.revokeGroupGuest(groupId, clientId, nowIso());
        db.run(`DELETE FROM client_sessions WHERE client_id=? AND token_hash IN (
          SELECT p.token_hash FROM shared_play_sessions p JOIN play_rounds r ON r.id=p.round_id
          JOIN ut_sessions s ON s.id=r.session_id WHERE s.group_id=?)`, [clientId, groupId]);
        return account ? [account.user_id] : [];
      });
      live?.revalidate();
      live?.publish(groupId, "membership", { formerUserIds });
      return [200, { ok: true }];
    }
    const qr = /^groups\/([0-9a-f-]{36})\/qr$/.exec(action);
    if (qr && ["GET", "POST"].includes(req.method)) {
      if (req.method === "POST" && !sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      return [200, await groupQr(user, qr[1], req.method === "POST")];
    }
    if (action === "join" && req.method === "POST") {
      if (!joinLimit(user.id)) throw httpError(429, "참여 시도가 너무 많아요. 잠시 후 다시 시도해 주세요.");
      return [200, await join(req, user)];
    }
    if (action === "vote" && req.method === "POST") return [200, await legacyVote(req, user)];
    const expandAudience = /^sessions\/([0-9a-f-]{36})\/all-members$/.exec(action);
    if (expandAudience && req.method === "POST") {
      if (!sameOrigin || user.role !== "worker") throw httpError(403, "투표를 만든 지원자만 참여 대상을 변경할 수 있어요.");
      const changedGroup = db.tx(() => {
        const session = db.get("SELECT * FROM ut_sessions WHERE id=? AND worker_id=?", [expandAudience[1], user.id]);
        if (!session || !session.group_id || !db.get("SELECT 1 FROM ut_groups WHERE id=? AND deleted_at IS NULL", [session.group_id]))
          throw httpError(404, "그룹 투표를 찾을 수 없어요.");
        if (!play.sessionOpen(session) || play.latestRound(session).round_no !== 1)
          throw httpError(409, "진행 중인 첫 투표에서만 참여 대상을 변경할 수 있어요.");
        let changed = db.run("UPDATE ut_sessions SET selected_recipients=0 WHERE id=? AND selected_recipients<>0", [session.id]).changes > 0;
        for (const member of groupMembers(session.group_id)) changed = play.invite(session.id, member.client_id) || changed;
        return changed ? session.group_id : null;
      });
      if (changedGroup) live?.publish(changedGroup, "round", { sessionId: expandAudience[1] });
      return [200, { ok: true }];
    }
    const close = /^sessions\/([0-9a-f-]{36})\/close$/.exec(action);
    if (close && req.method === "POST") {
      if (user.role !== "worker") throw httpError(403, "지원자만 투표를 종료할 수 있어요.");
      const row = db.get("SELECT * FROM ut_sessions WHERE id=?", [close[1]]);
      if (!row || row.worker_id !== user.id) throw httpError(404, "투표를 찾을 수 없어요.");
      if (!row.closed_at) {
        db.run("UPDATE ut_sessions SET closed_at=? WHERE id=?", [nowIso(), row.id]);
        live?.publish(row.group_id, "round", { sessionId: row.id });
      }
      return [200, { ok: true, status: "closed" }];
    }
    const result = /^results\/([0-9a-f-]{36})$/.exec(action);
    if (result && req.method === "GET") return [200, results(user, result[1])];
    throw httpError(404, "NOT_FOUND");
  }

  // ── 배리어프리 점검(지원자) ──────────────────────────────────────────────
  async function accessibilityCheck(req, u, sameOrigin) {
    requireWorker(req, "지원자만 확인할 수 있어요.");
    if (u.pathname.endsWith("-check") && req.method === "GET") {
      const id = u.searchParams.get("eventId");
      const event = id ? events.detail(id) : null;
      const external = accessibilityAPI.diagnostics();
      return [
        200,
        {
          configured: external.configured,
          externalStatus: external.status,
          lastChecked: external.lastChecked,
          lastError: external.lastError,
          stored: accessibility.stats(),
          event: event
            ? {
                id: event.id,
                venue: event.fields.venue?.value || "",
                address: event.fields.address?.value || "",
                matching: event.accessibility,
              }
            : null,
        },
      ];
    }
    if (u.pathname.endsWith("-test") && req.method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      if (!config.accessibilityKey) return [503, { ok: false, error: "배리어프리 API 키가 설정되지 않았어요." }];
      try {
        const probe = await accessibilityAPI.probe();
        return [200, { ok: true, ...probe, stored: accessibility.stats() }];
      } catch (e) {
        accessibilityAPI.recordError(e);
        return [502, { ok: false, error: String(e.message || e).slice(0, 150) }];
      }
    }
    throw httpError(405, "METHOD_NOT_ALLOWED");
  }

  // ── 사진 올리기: 시작하면 올릴 주소를 주고, 다 올리면 완료를 확인한다(media.js)
  async function upload(req, tail) {
    const user = requireWorker(req, "지원자만 사진을 올릴 수 있어요.");
    if (req.method !== "POST") throw httpError(405, "허용되지 않는 요청이에요.");
    if (!uploadLimit(user.id)) throw httpError(429, "사진을 너무 많이 올렸어요. 잠시 후 다시 시도해 주세요.");
    const owners = ["user:" + user.id];
    const done = /^([A-Za-z0-9_-]{22})\/complete$/.exec(tail);
    if (done) return media.complete({ id: done[1], owners });
    if (tail) throw httpError(404, "NOT_FOUND");
    const input = await readJson(req, 1024);
    if (!["gallery", "access"].includes(input.kind)) throw httpError(400, "올릴 수 없는 사진 종류예요.");
    return media.begin({ owner: owners[0], kind: input.kind, contentType: input.contentType, size: input.size });
  }

  // 처리했으면 true. ctx.sameOrigin은 Host가 PUBLIC_ORIGINS에 있을 때만 참이다.
  async function route({ req, u, send, sameOrigin }) {
    const p = u.pathname;
    const reply = ([status, data]) => (send(data, status), true);
    if (p === "/api/ut/uploads" || p.startsWith("/api/ut/uploads/"))
      return (send(await upload(req, p.slice("/api/ut/uploads".length).replace(/^\//, ""))), true);
    if (p.startsWith("/api/worker/photo-gallery/"))
      return (send(await photoGallery(req, pathTail(p, "/api/worker/photo-gallery/"))), true);
    if (p.startsWith("/api/worker/photos/"))
      return (send(await singlePhoto(req, pathTail(p, "/api/worker/photos/"))), true);
    if (p.startsWith("/api/worker/explanations/"))
      return (send(await explanation(req, pathTail(p, "/api/worker/explanations/"), sameOrigin)), true);
    if (p === "/api/worker/accessibility-check" || p === "/api/worker/accessibility-test")
      return reply(await accessibilityCheck(req, u, sameOrigin));
    if (p.startsWith("/api/ut/access-community/"))
      return (send(await community.route(req, p.slice("/api/ut/access-community/".length), sameOrigin)), true);
    if (p.startsWith("/api/ut/")) return reply(await ut(req, p.slice("/api/ut/".length), sameOrigin, u));
    return false;
  }

  return { route };
}

module.exports = { createUtRoutes };
