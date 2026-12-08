"use strict";
// ─────────────────────────────────────────────────────────────────────────────
// B 라인(고르기): 링크 진입 · 스티커 응답 확정 · 방문 결정/조율 · 당사자 홈
//
// 규칙
// - 당사자 링크(/j/<코드>)는 며칠 유효하고 여러 번 쓸 수 있다. DB에는 코드의 해시만 둔다.
//   들어오면 HttpOnly 쿠키(gw_play)를 주고 /play로 보내서 주소창에 코드가 남지 않게 한다.
// - 응답은 "추가만" 한다(play_responses는 UPDATE·DELETE 금지 트리거).
//   선택 완료 전 임시 상태는 서버에 두지 않는다(브라우저 저장소에서 복원).
// - 선택 완료는 라운드의 모든 후보에 스티커가 정확히 한 번씩 있어야 한다. 사진 사이의 제한(좋아요 1개 등)은 없다.
// - 완료 화면에서 스티커를 옮기거나 다시 고르면 새 제출(submission+1)로 쌓인다. 가장 최근 제출이 유효하다.
//   투표가 끝났거나 새 라운드가 생기면 그 라운드는 더 바꿀 수 없다.
// - 지원자가 후보를 바꾸려면 새 라운드를 만든다. 이전 라운드는 기록으로 남고, 화면에는 최신 라운드만 보인다.
// - 방문 결정은 지원자가 직접 고른다(다수결 자동 확정 없음). 결정도 추가만 하고 최신 결정이 유효하다.
// ─────────────────────────────────────────────────────────────────────────────
const crypto = require("node:crypto");
const { httpError, readJson, cookie, cookies, sha256, newToken, nowIso, secondsUntil, rateLimiter } = require("./http");

const QRCode = require("qrcode");
const { publicLinkBase } = require("./config");
const { validDate } = require("./core");
const { canBrowseExhibitions, canReadGroupActivity } = require("./catalog-access");
const { publicExhibitionUrl, publicExhibitionDetailUrl } = require("./exhibition-url");
const { todayKST } = require("./http");
const { publicUrl } = require("./media");

const PLAY_COOKIE = "gw_play";
const LINK_DAYS = 14; // 링크 유효 기간
const DEVICE_SESSION_DAYS = 30; // 링크로 들어온 기기의 로그인 유지 기간
const VALUES = ["like", "unsure", "dislike"];
const DECISIONS = ["visit", "hold", "skip"];
const MAX_EVENTS = 10;
const REOPEN_DAYS = 3; // 새 라운드를 만들면 마감된 투표를 이만큼 다시 연다
const LINK_RE = /^[A-Za-z0-9_-]{20,64}$/;
const ID_RE = /^[0-9a-f-]{36}$/;

// 새 라운드에서 남겨 둔 후보의 상대 순서가 이전과 같으면 두 후보를 바꾼다.
function reorderFrom(previous, ids) {
  const order = [...ids];
  if (order.length < 2) return order;
  for (let i = order.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }

  const chosen = new Set(ids);
  const before = previous.filter((id) => chosen.has(id));
  const prior = new Set(before);
  const kept = order.filter((id) => prior.has(id));
  if (kept.length > 1 && kept.every((id, i) => id === before[i])) {
    const first = order.indexOf(kept[0]);
    const second = order.indexOf(kept[crypto.randomInt(1, kept.length)]);
    [order[first], order[second]] = [order[second], order[first]];
  } else if (order.every((id, i) => id === previous[i])) {
    [order[0], order[1]] = [order[1], order[0]];
  }
  return order;
}

const sessionOpen = (row) => !row.closed_at && (!row.expires_at || Date.parse(row.expires_at) > Date.now());
const parseIds = (text) => {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

function createPlay(db, { events, cards, mobile, live, media }) {
  const linkLimit = rateLimiter(60, 10 * 60 * 1000);
  const uploadLimit = rateLimiter(30, 10 * 60 * 1000);
  // 사진을 올린 사람 표시(media.js). 참여자 계정은 계정과 연결된 당사자 모두가 같은 사람이다.
  const mediaOwners = (v) => v.userId ? ["user:" + v.userId, ...v.clients.map((c) => "client:" + c.id)] : v.clients.map((c) => "client:" + c.id);

  // ── 세션·라운드 ───────────────────────────────────────────────────────────
  const getSession = (id) => db.get("SELECT * FROM ut_sessions WHERE id=?", [id]);

  function ownSession(workerId, sessionId) {
    const row = ID_RE.test(sessionId) ? getSession(sessionId) : null;
    if (!row || row.worker_id !== workerId)
      throw httpError(404, "투표를 찾을 수 없어요.");
    return row;
  }

  // 예전에 만든 투표에는 라운드가 없으니 처음 볼 때 1라운드를 만든다.
  function rounds(session) {
    let list = db.all("SELECT * FROM play_rounds WHERE session_id=? ORDER BY round_no", [session.id]);
    if (!list.length) {
      db.run(
        "INSERT OR IGNORE INTO play_rounds(id,session_id,round_no,event_ids,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
        [crypto.randomUUID(), session.id, 1, session.event_ids, "", session.worker_id, session.created_at],
      );
      list = db.all("SELECT * FROM play_rounds WHERE session_id=? ORDER BY round_no", [session.id]);
    }
    return list.map(withIds);
  }
  const latestRound = (session) => rounds(session).at(-1);
  // recipientIds가 null이면 투표에 초대된 모두가 받는 라운드다.
  function withIds(r) {
    return { ...r, eventIds: parseIds(r.event_ids), recipientIds: r.recipient_ids == null ? null : parseIds(r.recipient_ids) };
  }
  const receives = (round, clientId) => !round.recipientIds || round.recipientIds.includes(clientId);
  // 이 당사자가 받은 라운드 중 가장 최근 것
  const latestRoundFor = (session, clientId) => rounds(session).filter((r) => receives(r, clientId)).at(-1);

  // 투표를 새로 열 때(ut-routes) 트랜잭션 안에서 부른다.
  function createFirstRound(sessionId, eventIds, workerId, createdAt) {
    db.run(
      "INSERT INTO play_rounds(id,session_id,round_no,event_ids,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
      [crypto.randomUUID(), sessionId, 1, JSON.stringify(eventIds), "", workerId, createdAt],
    );
  }

  // ── 당사자(clients) ───────────────────────────────────────────────────────
  // clients 테이블은 A 라인(당사자 프로필) 소유다. 여기서는 별칭만 쓰는 최소 형태로 만든다.
  function createClient(workerId, alias, userId = null) {
    const id = crypto.randomUUID();
    db.run("INSERT INTO clients(id,worker_id,alias,user_id,created_at) VALUES(?,?,?,?,?)", [
      id,
      workerId,
      alias,
      userId,
      nowIso(),
    ]);
    return db.get("SELECT * FROM clients WHERE id=?", [id]);
  }
  // 참여자 계정으로 참여 코드를 입력한 사람도 같은 응답 흐름을 쓰도록 당사자로 연결한다.
  function clientForUser(workerId, user) {
    return (
      db.get("SELECT * FROM clients WHERE worker_id=? AND user_id=?", [workerId, user.id]) ||
      createClient(workerId, user.nickname, user.id)
    );
  }
  function invite(sessionId, clientId) {
    return db.run(`INSERT INTO play_invites(session_id,client_id,created_at) VALUES(?,?,?)
      ON CONFLICT(session_id,client_id) DO UPDATE SET revoked_at=NULL WHERE play_invites.revoked_at IS NOT NULL`, [
      sessionId,
      clientId,
      nowIso(),
    ]).changes > 0;
  }
  const activeInvite = (sessionId, clientId) => db.get(
    "SELECT 1 FROM play_invites WHERE session_id=? AND client_id=? AND revoked_at IS NULL", [sessionId, clientId],
  );
  const guestHistoryAllowed = (client, sessionId) => client.user_id || !db.get(
    "SELECT 1 FROM play_invites WHERE session_id=? AND client_id=? AND revoked_at IS NOT NULL", [sessionId, client.id],
  );
  function revokeGroupGuest(groupId, clientId, at) {
    const sessions = "SELECT id FROM ut_sessions WHERE group_id=?";
    db.run(`UPDATE play_invites SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL AND session_id IN (${sessions})`, [at, clientId, groupId]);
    db.run(`UPDATE client_links SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL
      AND (session_id IS NULL OR session_id IN (${sessions}))`, [at, clientId, groupId]);
    // Legacy device cookies identify the guest, without recording which invitation minted them.
    db.run("DELETE FROM client_sessions WHERE client_id=?", [clientId]);
  }
  function ownClient(workerId, clientId) {
    const row = ID_RE.test(clientId) ? db.get("SELECT * FROM clients WHERE id=?", [clientId]) : null;
    if (!row || row.worker_id !== workerId) throw httpError(404, "참여자를 찾을 수 없어요.");
    return row;
  }

  // ── 링크·기기 세션 ────────────────────────────────────────────────────────
  function issueLink(client, workerId, sessionId, origin) {
    const code = newToken(24);
    const expiresAt = new Date(Date.now() + LINK_DAYS * 86400000).toISOString();
    db.run(
      "INSERT INTO client_links(token_hash,client_id,session_id,created_by,created_at,expires_at) VALUES(?,?,?,?,?,?)",
      [sha256(code), client.id, sessionId || null, workerId, nowIso(), expiresAt],
    );
    return { url: `${origin}/j/${code}`, expiresAt };
  }

  // 링크 → 기기 세션 토큰. 링크는 만료 전까지 여러 번 쓸 수 있다.
  function enterLink(code) {
    if (!LINK_RE.test(code)) return null;
    const link = db.get("SELECT * FROM client_links WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?", [
      sha256(code),
      nowIso(),
    ]);
    if (!link || (link.session_id && !activeInvite(link.session_id, link.client_id))) return null;
    const token = newToken();
    const expiresAt = new Date(Date.now() + DEVICE_SESSION_DAYS * 86400000).toISOString();
    db.run("INSERT INTO client_sessions(token_hash,client_id,created_at,expires_at) VALUES(?,?,?,?)", [
      sha256(token),
      link.client_id,
      nowIso(),
      expiresAt,
    ]);
    return { token, expiresAt, sessionId: link.session_id };
  }

  // 요청한 사람이 누구인지: 링크로 들어온 기기(쿠키) 또는 참여자 계정(Bearer)
  function viewer(req) {
    const user = mobile.user(req);
    const t = cookies(req)[PLAY_COOKIE];
    if (t && /^[A-Za-z0-9_-]{30,64}$/.test(t)) {
      const c = db.get(
        "SELECT c.* FROM clients c JOIN client_sessions s ON s.client_id=c.id WHERE s.token_hash=? AND s.expires_at>?",
        [sha256(t), nowIso()],
      );
      if (c) {
        const shared = db.get("SELECT round_id,choice_mode FROM shared_play_sessions WHERE token_hash=?", [sha256(t)]);
        if (!shared || user?.role !== "participant")
          return { kind: shared ? "shared" : "link", alias: c.alias, clients: [c], shared };
      }
    }
    if (user?.role === "participant") {
      const list = db.all("SELECT * FROM clients WHERE user_id=?", [user.id]);
      return { kind: "account", alias: user.nickname, userId: user.id, clients: list };
    }
    return null;
  }
  function requireViewer(req) {
    const v = viewer(req);
    if (!v) throw httpError(401, "링크가 필요해요. 지원자 선생님께 받은 링크로 들어와 주세요.");
    return v;
  }

  // ── 응답 ──────────────────────────────────────────────────────────────────
  const lastSubmission = (roundId, clientId) =>
    db.get("SELECT MAX(submission) AS n FROM play_responses WHERE round_id=? AND client_id=?", [roundId, clientId])
      ?.n || 0;
  // 가장 최근 제출의 응답
  const answersOf = (roundId, clientId) =>
    db.all(
      "SELECT event_id,value,confirmed_at,submission FROM play_responses WHERE round_id=? AND client_id=? AND submission=? ORDER BY id",
      [roundId, clientId, lastSubmission(roundId, clientId)],
    );
  const confirmedJson = (answers) =>
    answers.length
      ? {
          at: answers[0].confirmed_at,
          edits: answers[0].submission - 1,
          answers: Object.fromEntries(answers.map((a) => [a.event_id, a.value])),
        }
      : null;

  // 개인 링크 초대는 해당 투표에서만 유효하다. 계정 참여자는 그룹 구성원이어야 한다.
  function canVoteInGroup(session, client) {
    if (!session.group_id) return true;
    if (!client.user_id) {
      return !!db.get(`SELECT 1 FROM ut_groups g WHERE g.id=? AND g.deleted_at IS NULL AND (
        EXISTS(SELECT 1 FROM ut_group_guests m WHERE m.group_id=g.id AND m.client_id=?) OR
        EXISTS(SELECT 1 FROM client_links l WHERE l.session_id=? AND l.client_id=? AND l.revoked_at IS NULL)
      )`, [session.group_id, client.id, session.id, client.id]);
    }
    return !!db.get(`SELECT 1 FROM ut_group_members WHERE group_id=? AND client_id=?`, [session.group_id, client.id]);
  }

  // 이 라운드에서 viewer가 응답할 당사자(초대받은 당사자 중 하나)
  function roundAccess(v, roundId) {
    if (v.shared && v.shared.round_id !== roundId) throw httpError(404, "고를 내용을 찾지 못했어요.");
    const round = ID_RE.test(roundId) ? db.get("SELECT * FROM play_rounds WHERE id=?", [roundId]) : null;
    if (!round) throw httpError(404, "고를 내용을 찾지 못했어요.");
    const session = getSession(round.session_id);
    const full = withIds(round);
    const client = v.clients.find((c) =>
      receives(full, c.id) &&
      (v.kind === "account" || canVoteInGroup(session, c)) &&
      activeInvite(session.id, c.id),
    );
    if (!client) throw httpError(404, "고를 내용을 찾지 못했어요.");
    return { round: full, session, client };
  }

  function roundView(v, roundId) {
    const { round, session, client } = roundAccess(v, roundId);
    const latest = latestRound(session);
    const answers = answersOf(round.id, client.id);
    return {
      roundId: round.id,
      sessionId: session.id,
      sessionTitle: session.title || "", // 내 기록 > 더보기 '투표 결과' 화면 제목(지원자가 적은 일정 이름)
      roundNo: round.round_no,
      isLatest: latest.id === round.id,
      open: sessionOpen(session) && latest.id === round.id && canVoteInGroup(session, client),
      question: "어떤 전시에 가고 싶어요?",
      cards: round.eventIds.map((id) => cards.card(session.id, id)),
      confirmed: confirmedJson(answers),
    };
  }

  function sharedResults(v, roundId) {
    const { round, session } = roundAccess(v, roundId);
    if (sessionOpen(session) && latestRound(session).id === round.id)
      throw httpError(409, "투표가 끝나면 함께 결과를 볼 수 있어요.");
    const totals = new Map(round.eventIds.map((id) => [id, { like: 0, unsure: 0, dislike: 0 }]));
    const rows = db.all(`SELECT p.event_id, p.value, COUNT(*) AS count
      FROM play_responses p
      JOIN (SELECT client_id, MAX(submission) AS submission FROM play_responses
            WHERE round_id=? GROUP BY client_id) latest USING (client_id, submission)
      WHERE p.round_id=? GROUP BY p.event_id,p.value`, [round.id, round.id]);
    for (const row of rows) {
      const count = totals.get(row.event_id);
      if (count) count[row.value] = row.count;
    }
    return { events: round.eventIds.map((id) => ({ ...cards.thumb(session.id, id), counts: totals.get(id) })) };
  }

  function confirm(v, roundId, input, sharedToken) {
    const { round, session, client } = roundAccess(v, roundId);
    if (latestRound(session).id !== round.id)
      throw httpError(409, "새로 고를 내용이 있어요. 처음 화면에서 다시 열어 주세요.");
    if (!sessionOpen(session)) throw httpError(410, "고르는 시간이 끝났어요. 지원자 선생님께 알려 주세요.");
    if (!canVoteInGroup(session, client)) throw httpError(403, "그룹에서 나와서 더 고를 수 없어요.");
    const list = Array.isArray(input.answers) ? input.answers : null;
    if (!list || list.length !== round.eventIds.length) throw httpError(400, "모든 사진에 스티커를 붙여 주세요.");
    const seen = new Set();
    for (const a of list) {
      if (!a || !round.eventIds.includes(a.eventId) || seen.has(a.eventId))
        throw httpError(400, "모든 사진에 스티커를 한 번씩 붙여 주세요.");
      if (!VALUES.includes(a.value)) throw httpError(400, "스티커를 확인해 주세요.");
      seen.add(a.eventId);
    }
    const at = nowIso();
    let submission;
    try {
      db.tx(() => {
        if (sharedToken && !db.get("SELECT 1 FROM client_sessions WHERE token_hash=? AND expires_at>?",
          [sha256(sharedToken), at])) throw httpError(401, "함께 고르기가 끝났어요.");
        submission = lastSubmission(round.id, client.id) + 1;
        db.run("INSERT INTO play_submission_context(round_id,client_id,submission,device,choice_mode) VALUES(?,?,?,?,?)",[round.id,client.id,submission,v.shared ? "shared" : "personal",v.shared?.choice_mode || "direct"]);
        for (const a of list)
          db.run(
            "INSERT INTO play_responses(round_id,client_id,event_id,value,confirmed_at,submission) VALUES(?,?,?,?,?,?)",
            [round.id, client.id, a.eventId, a.value, at, submission],
          );
        if (sharedToken) db.run("DELETE FROM client_sessions WHERE token_hash=?", [sha256(sharedToken)]);
      });
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw httpError(409, "다른 기기에서 방금 보냈어요. 다시 열어 주세요.");
      throw e;
    }
    live?.publish(session.group_id, "vote", { sessionId: session.id, participantId: client.user_id });
    return { ok: true, confirmedAt: at, edits: submission - 1,
      ...(sharedToken ? { returnTo: "/main#result=" + session.id } : {}) };
  }

  // ── 당사자 홈 ─────────────────────────────────────────────────────────────
  function home(v) {
    const todo = [],
      done = [],
      visits = [], sharedRounds = [];
    const ids = v.clients.map((c) => c.id);
    const clients = new Map(v.clients.map((client) => [client.id, client]));
    if (ids.length) {
      const rows = db.all(
        `SELECT s.*, i.client_id, g.name AS group_name FROM ut_sessions s JOIN play_invites i ON i.session_id=s.id
         LEFT JOIN ut_groups g ON g.id=s.group_id
         WHERE i.revoked_at IS NULL AND i.client_id IN (${ids.map(() => "?").join(",")}) ORDER BY s.created_at DESC LIMIT 30`,
        ids,
      );
      for (const s of rows) {
        const r = latestRoundFor(s, s.client_id);
        if (!r) continue;
        const open = sessionOpen(s) && latestRound(s).id === r.id && canVoteInGroup(s, clients.get(s.client_id));
        const answers = answersOf(r.id, s.client_id);
        const titles = r.eventIds.map((id) => cards.thumb(s.id, id));
        const item = {
          sessionId: s.id,
          roundId: r.id,
          roundNo: r.round_no,
          groupId: s.group_id || null,
          groupName: s.group_name || "",
          sessionTitle: s.title || "",
          expiresAt: s.expires_at,
          count: r.eventIds.length,
          events: titles,
          createdAt: r.created_at,
        };
        for (const previous of rounds(s)) {
          if (!receives(previous, s.client_id)) continue;
          if (previous.id === latestRound(s).id && sessionOpen(s)) continue;
          if (!sharedRounds.some((entry) => entry.roundId === previous.id))
            sharedRounds.push({ roundId: previous.id, roundNo: previous.round_no, groupName: s.group_name || "",
              events: previous.eventIds.map((id) => cards.thumb(s.id, id)) });
        }
        if (answers.length)
          done.push({
            ...item,
            answers: Object.fromEntries(answers.map((a) => [a.event_id, a.value])),
            confirmedAt: answers[0].confirmed_at,
            editable: open,
          });
        else if (open) todo.push(item);
        const d = latestDecision(s.id);
        if (d?.decision === "visit" && d.event_id) {
          const review = db.get("SELECT mood FROM play_visit_reviews WHERE session_id=? AND client_id=? AND event_id=?", [s.id, s.client_id, d.event_id]);
          // card: 갈 곳에서 사진을 누르면 뒤집혀 보이는 설명 카드(고르기 카드와 같은 모양)
          const plan = visitPlan(s.id, d);
          const attendee = plan.visitParticipants?.find(({ id }) => id === s.client_id);
          const attended = (plan.actualAttendees ?? plan.visitParticipants?.map(({ id }) => id))?.includes(s.client_id);
          if (!review && (plan.status === "completed" ? attended === false : plan.visitParticipants && !attendee)) continue;
          visits.push({ groupName: s.group_name || "", schedule: visitSchedule(plan), actualDate: plan.status === "completed" ? plan.actualDate || "" : "", escort: attendee?.escort || "", sessionId: s.id, event: cards.thumb(s.id, d.event_id), card: cards.card(s.id, d.event_id), decidedAt: d.created_at, review });
        }
      }
    }
    const groups = ids.length
      ? db
          .all(
            `SELECT DISTINCT g.name FROM (
               SELECT group_id,client_id,joined_at FROM ut_group_members
               UNION ALL SELECT group_id,client_id,joined_at FROM ut_group_guests
             ) m JOIN ut_groups g ON g.id=m.group_id
             WHERE g.deleted_at IS NULL AND m.client_id IN (${ids.map(() => "?").join(",")}) ORDER BY m.joined_at`,
            ids,
          )
          .map((g) => g.name)
      : [];
    const messages = [], memories = [];
    for (const id of ids) {
      for (const row of db.all(`SELECT m.*,r.read_at,r.reply,g.name AS group_name FROM play_coordination_messages m
        LEFT JOIN play_coordination_receipts r ON r.message_id=m.id
        LEFT JOIN ut_sessions s ON s.id=m.session_id
        LEFT JOIN ut_groups g ON g.id=s.group_id
        WHERE m.client_id=? AND NOT EXISTS(SELECT 1 FROM play_invites i
          WHERE i.session_id=m.session_id AND i.client_id=m.client_id AND i.revoked_at IS NOT NULL)
        ORDER BY m.id DESC LIMIT 30`, [id])) {
        messages.push({ id: row.id, text: row.message, createdAt: row.created_at, readAt: row.read_at, reply: row.reply,
          sessionId: row.session_id, groupName: row.group_name || "",
          event: row.event_id ? cards.thumb(row.session_id, row.event_id) : null,
          card: row.event_id ? cards.card(row.session_id, row.event_id) : null });
      }
      for (const row of db.all(`SELECT r.session_id,r.event_id,r.mood,r.created_at FROM play_visit_reviews r WHERE r.client_id=?
        AND NOT EXISTS(SELECT 1 FROM play_invites i WHERE i.session_id=r.session_id AND i.client_id=r.client_id AND i.revoked_at IS NOT NULL)
        ORDER BY r.created_at DESC LIMIT 30`, [id])) {
        memories.push({ sessionId: row.session_id, event: cards.thumb(row.session_id, row.event_id), mood: row.mood, createdAt: row.created_at });
      }
    }
    messages.sort((a, b) => b.id - a.id);
    memories.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const prefs = v.userId && db.get("SELECT read_aloud,alerts FROM mobile_preferences WHERE user_id=?", [v.userId]);
    const preferences = { readAloud: prefs?.read_aloud !== 0, alerts: prefs?.alerts !== 0 };
    return { alias: v.alias, mode: v.kind, groups, preferences, canBrowseExhibitions: canBrowseExhibitions(db, v.userId), todo, done, visits, sharedRounds, messages: messages.slice(0, 30), memories };
  }

  function updateMessages(viewer, ids, reply = null) {
    if (!Array.isArray(ids) || ids.length > 30 || ids.some((id) => !Number.isSafeInteger(id) || id <= 0))
      throw httpError(400, "메시지를 확인해 주세요.");
    const clients = new Set(viewer.clients.map((client) => client.id));
    const at = nowIso();
    const updates = db.tx(() => {
      const changes = [];
      for (const id of new Set(ids)) {
        const row = db.get("SELECT client_id,session_id FROM play_coordination_messages WHERE id=?", [id]);
        if (!row || !clients.has(row.client_id) || !guestHistoryAllowed(viewer.clients.find((c) => c.id === row.client_id), row.session_id))
          throw httpError(404, "메시지를 찾을 수 없어요.");
        const changed = db.run(`INSERT INTO play_coordination_receipts(message_id,read_at,reply,replied_at) VALUES(?,?,?,?)
          ON CONFLICT(message_id) DO UPDATE SET reply=excluded.reply,replied_at=excluded.replied_at
          WHERE play_coordination_receipts.reply IS NULL AND excluded.reply IS NOT NULL`, [id, at, reply, reply ? at : null]);
        if (reply && !changed.changes) throw httpError(409, "이미 답장을 보냈어요.");
        if (changed.changes) changes.push(row);
      }
      return changes;
    });
    for (const row of updates) {
      const session = db.get("SELECT group_id FROM ut_sessions WHERE id=?", [row.session_id]);
      const client = viewer.clients.find((item) => item.id === row.client_id);
      live?.publish(session?.group_id, reply ? "reply" : "message", {
        sessionId: row.session_id, clientId: row.client_id, participantId: client?.user_id,
      });
    }
    return { readAt: at, reply };
  }

  async function saveVisitReview(viewer, sessionId, input) {
    const decision = latestDecision(sessionId);
    const client = viewer.clients.find((c) =>
      activeInvite(sessionId, c.id),
    );
    const plan = visitPlan(sessionId, decision);
    if (!client || decision?.decision !== "visit" || decision.event_id !== input.eventId ||
        (plan.visitParticipants && (!(plan.actualAttendees ?? plan.visitParticipants.map(({ id }) => id)).includes(client.id) || plan.status !== "completed")))
      throw httpError(404, "관람 기록을 찾을 수 없어요.");
    const invalid = () => httpError(400, "관람 느낌이나 사진을 다시 확인해 주세요.");
    if (!["good", "okay", "bad"].includes(input.mood) || !Array.isArray(input.photos) || input.photos.length > 3) throw invalid();
    // 새 앱은 먼저 올린 사진의 "media:<id>"를, 예전 앱은 data URL을 보낸다.
    const photos = await media.accept(input.photos, { owners: mediaOwners(viewer), kind: "visit",
      legacy: (photo) => photo.length <= 360000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo) })
      .catch(() => { throw invalid(); });
    const changed = db.run(`INSERT INTO play_visit_reviews(session_id,client_id,event_id,mood,photos,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(session_id,client_id,event_id) DO UPDATE SET mood=excluded.mood,photos=excluded.photos
      WHERE play_visit_reviews.mood IS NOT excluded.mood OR play_visit_reviews.photos IS NOT excluded.photos`,
      [sessionId, client.id, decision.event_id, input.mood, JSON.stringify(photos), nowIso()]);
    const session = db.get("SELECT group_id FROM ut_sessions WHERE id=?", [sessionId]);
    if (changed.changes) live?.publish(session?.group_id, "review", { sessionId, clientId: client.id, participantId: client.user_id });
    return { ok: true };
  }

  function visitPhotos(viewer, sessionId, eventId) {
    for (const client of viewer.clients) {
      if (!guestHistoryAllowed(client, sessionId)) continue;
      const row = db.get("SELECT photos FROM play_visit_reviews WHERE session_id=? AND client_id=? AND event_id=?", [sessionId, client.id, eventId]);
      if (row) return { photos: JSON.parse(row.photos).map(publicUrl) };
    }
    throw httpError(404, "관람 기록을 찾을 수 없어요.");
  }

  // ── 지원자: 결과 요약·참여자·결정·새 라운드 ───────────────────────────────
  const latestDecision = (sessionId) =>
    db.get(`SELECT * FROM play_decisions WHERE session_id=? AND
      NOT EXISTS (SELECT 1 FROM ut_sessions s JOIN ut_groups g ON g.id=s.group_id
        WHERE s.id=play_decisions.session_id AND g.deleted_at IS NOT NULL) AND
      (round_id=(SELECT id FROM play_rounds WHERE session_id=? ORDER BY round_no DESC LIMIT 1)
       OR (round_id IS NULL AND NOT EXISTS (SELECT 1 FROM play_rounds WHERE session_id=? AND round_no>1)))
      ORDER BY id DESC LIMIT 1`, [sessionId, sessionId, sessionId]);

  function visitPlan(sessionId, decision) {
    if (decision?.decision !== "visit") return {};
    const prep = JSON.parse(db.get("SELECT details FROM play_visit_prep WHERE session_id=?", [sessionId])?.details || "{}");
    return prep.eventId === decision.event_id ? prep : {};
  }

  function visitSchedule(plan) {
    if (!plan.date?.[0]) return null;
    const date = plan.date[0];
    const days = (Date.parse(date) - Date.parse(todayKST())) / 86400000;
    return { date, days, time: plan.time || "", meeting: plan.meeting || "", status: plan.status || "planned", updatedAt: plan.updatedAt || "" };
  }

  function saveVisitPlan(session, decision, input) {
    const plan = visitPlan(session.id, decision);
    const { date, time, meeting, internal, instructions, supplies, status, attendees, checklist } = input;
    const { actualDate, actualAttendees, cancellationReason = "" } = input;
    const text = [meeting, internal, instructions, supplies, cancellationReason];
    const allowed = new Set(db.all("SELECT client_id FROM play_invites WHERE session_id=?", [session.id]).map((row) => row.client_id));
    if (!validDate(date) || typeof time !== "string" || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) ||
        text.some((value) => typeof value !== "string" || value.length > 1000) ||
        !["planned", "completed", "cancelled"].includes(status) ||
        !Array.isArray(attendees) || attendees.length > allowed.size ||
        new Set(attendees.map((person) => person?.id)).size !== attendees.length ||
        attendees.some((person) => !allowed.has(person?.id) || !["0", "1", "2", "3", "4"].includes(person.escort) ||
          typeof person.note !== "string" || person.note.length > 100) ||
        !Array.isArray(checklist) || checklist.length > 120 ||
        checklist.some((item) => typeof item !== "string" || !/^[01]:.{1,100}$/.test(item)))
      throw httpError(400, "방문 날짜와 준비 내용을 확인해 주세요.");
    if (status === "completed" && (!validDate(actualDate) || actualDate > todayKST() ||
        !Array.isArray(actualAttendees) || new Set(actualAttendees).size !== actualAttendees.length ||
        actualAttendees.some((id) => !allowed.has(id))))
      throw httpError(400, "실제 방문 날짜와 참석자를 확인해 주세요.");
    const detail = { ...plan, actualDate: status === "completed" ? actualDate : null,
      actualAttendees: status === "completed" ? actualAttendees : null,
      cancellationReason: status === "cancelled" ? cancellationReason.trim() : "", eventId: decision.event_id, date: [date], time, meeting, internal, instructions, supplies, status,
      visitParticipants: attendees.map(({ id, escort, note }) => ({ id, escort, note })), checklist };
    if (JSON.stringify(detail) === JSON.stringify(plan)) return false;
    detail.updatedAt = nowIso();
    db.tx(() => {
      db.run("INSERT INTO play_visit_prep(session_id,details) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET details=excluded.details",
        [session.id, JSON.stringify(detail)]);
    db.run("UPDATE play_visit_shares SET expires_at=? WHERE session_id=? AND decision_id=? AND expires_at>?",
      [new Date(Math.max(Date.now(), Date.parse(date)) + 14 * 86400000).toISOString(), session.id, decision.id, nowIso()]);
    });
    return true;
  }

  function summary(workerId, sessionId) {
    const s = ownSession(workerId, sessionId);
    const list = rounds(s);
    const current = list.at(-1);
    const allEventIds = [...new Set(list.flatMap((r) => r.eventIds))];
    const decision = latestDecision(s.id);
    const groupDeleted = Boolean(s.group_id && db.get("SELECT 1 FROM ut_groups WHERE id=? AND deleted_at IS NOT NULL", [s.group_id]));
    const prep = JSON.parse(db.get("SELECT details FROM play_visit_prep WHERE session_id=?", [s.id])?.details || "{}");
    const people = db.all(
      "SELECT c.*, i.revoked_at AS revoked_at FROM clients c JOIN play_invites i ON i.client_id=c.id WHERE i.session_id=? ORDER BY i.created_at",
      [s.id],
    );
    const participants = people.map((c) => {
      const byRound = {};
      for (const r of list) {
        const a = confirmedJson(answersOf(r.id, c.id));
        if (a) byRound[r.id] = a;
      }
      const link = db.get(
        "SELECT expires_at FROM client_links WHERE client_id=? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",
        [c.id],
      );
      return {
        clientId: c.id,
        alias: c.alias,
        allowDetails: canReadGroupActivity(db,s.group_id,c.user_id),
        viaAccount: !!c.user_id,
        linkExpiresAt: link?.expires_at || null,
        rounds: byRound,
        current: byRound[current.id] || null,
      };
    });

    // 조율 안내에 쓰는 사실들(최신 라운드 기준). 순위·다수결은 계산하지 않는다.
    const revoked = new Set(people.filter((p) => p.revoked_at).map((p) => p.id));
    const receiving = participants.filter((p) => !revoked.has(p.clientId) && receives(current, p.clientId));
    const responded = receiving.filter((p) => p.current);
    const likesOf = (p) => current.eventIds.filter((id) => p.current.answers[id] === "like");
    const cases = {
      invited: receiving.length,
      responded: responded.length,
      waiting: receiving.filter((p) => !p.current).map((p) => p.alias),
      noLike: responded.filter((p) => p.allowDetails && likesOf(p).length === 0).map((p) => p.alias),
      multiLike: responded.filter((p) => p.allowDetails && likesOf(p).length > 1).map((p) => ({ alias: p.alias, eventIds: likesOf(p) })),
      likedByAll: responded.length
        ? current.eventIds.filter((id) => responded.every((p) => p.current.answers[id] === "like"))
        : [],
      dislikedBySomeone: current.eventIds.filter((id) => responded.some((p) => p.current.answers[id] === "dislike")),
    };

    return {
      session: {
        id: s.id,
        code: s.code,
        status: sessionOpen(s) ? "open" : "closed",
        groupName: s.group_id ? db.get("SELECT name FROM ut_groups WHERE id=?", [s.group_id])?.name || "" : "",
        expiresAt: s.expires_at,
        closedAt: s.closed_at,
        groupDeleted,
      },
      rounds: list.map((r) => ({
        id: r.id,
        no: r.round_no,
        eventIds: r.eventIds,
        reason: r.reason,
        recipientIds: r.recipientIds,
        createdAt: r.created_at,
      })),
      currentRoundId: current.id,
      events: Object.fromEntries(allEventIds.map((id) => [id, cards.thumb(s.id, id)])),
      participants: participants.map(({ allowDetails, ...person }) => allowDetails ? person : { ...person, rounds: {}, current: null }),
      cases,
      decision: decision || null,
      visitPrep: decision?.decision === "visit" && prep.eventId === decision.event_id ? prep : {},
      visitSchedule: visitSchedule(visitPlan(s.id, decision)),
      visitCard: decision?.event_id ? cards.card(s.id, decision.event_id) : null,
      decisions: groupDeleted ? [] : db.all(`SELECT * FROM play_decisions WHERE id IN (
        SELECT MAX(id) FROM play_decisions WHERE session_id=?
        GROUP BY round_id, decision, event_id, reason
      ) ORDER BY id DESC LIMIT 20`, [s.id]),
      messageReplies: db.all(`SELECT m.id,m.client_id,c.alias,m.event_id,m.message,m.created_at,r.reply,r.replied_at,v.read_at
        FROM play_coordination_messages m LEFT JOIN play_coordination_receipts r ON r.message_id=m.id
        JOIN clients c ON c.id=m.client_id LEFT JOIN play_coordination_reply_reads v ON v.message_id=m.id
        WHERE m.session_id=? ORDER BY m.id DESC`, [s.id]),
    };
  }

  function addParticipant(workerId, sessionId, input, origin) {
    const s = ownSession(workerId, sessionId);
    const alias = String(input.alias || "").trim();
    if (alias.length < 1 || alias.length > 24) throw httpError(400, "부를 이름(별칭)을 1~24자로 적어 주세요.");
    let client, link;
    const changed = db.tx(() => {
      client = input.clientId ? ownClient(workerId, String(input.clientId)) : createClient(workerId, alias);
      const invited = invite(s.id, client.id);
      link = issueLink(client, workerId, s.id, origin);
      return invited;
    });
    if (changed) live?.publish(s.group_id, "membership", { sessionId: s.id, clientId: client.id });
    return { client: { id: client.id, alias: client.alias }, link };
  }

  function inviteGroupGuest(workerId, groupId, input, origin) {
    const group = db.get("SELECT id FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, workerId]);
    if (!group) throw httpError(404, "그룹을 찾을 수 없어요.");
    const alias = String(input.alias || "").trim();
    const existingId = String(input.clientId || "");
    if (!existingId && (alias.length < 1 || alias.length > 24))
      throw httpError(400, "부를 이름을 1~24자로 입력해 주세요.");
    const result = db.tx(() => {
      let client;
      let changed = !existingId;
      if (existingId) {
        if (!db.get("SELECT 1 FROM ut_group_guests WHERE group_id=? AND client_id=?", [group.id, existingId]))
          throw httpError(404, "이 그룹의 참여자를 찾을 수 없어요.");
        client = ownClient(workerId, existingId);
      } else {
        client = createClient(workerId, alias);
        db.run("INSERT INTO ut_group_guests(group_id,client_id,joined_at) VALUES(?,?,?)", [group.id, client.id, nowIso()]);
      }
      for (const session of db.all("SELECT * FROM ut_sessions WHERE group_id=?", [group.id]))
        if (!session.selected_recipients && sessionOpen(session)) changed = invite(session.id, client.id) || changed;
      return {
        changed,
        client: { id: client.id, alias: client.alias },
        ...(input.sharedOnly === true ? {} : { link: issueLink(client, workerId, null, origin) }),
      };
    });
    const { changed, ...response } = result;
    if (changed) live?.publish(group.id, "membership");
    return response;
  }

  function newLink(workerId, clientId, input, origin) {
    const client = ownClient(workerId, clientId);
    const session = input.sessionId ? ownSession(workerId, String(input.sessionId)) : null;
    const { invited, link } = db.tx(() => ({
      invited: session && invite(session.id, client.id),
      link: issueLink(client, workerId, session?.id, origin),
    }));
    if (invited) live?.publish(session.group_id, "membership", { sessionId: session.id, clientId: client.id });
    return { client: { id: client.id, alias: client.alias }, link };
  }

  function decide(workerId, sessionId, input) {
    const s = ownSession(workerId, sessionId);
    if (s.group_id && db.get("SELECT 1 FROM ut_groups WHERE id=? AND deleted_at IS NOT NULL", [s.group_id]))
      throw httpError(409, "삭제된 그룹에는 방문할 전시를 정할 수 없어요.");
    const decision = String(input.decision || "");
    const reason = String(input.reason || "").trim();
    if (!DECISIONS.includes(decision)) throw httpError(400, "방문, 보류, 이번엔 안 가요 중에서 골라 주세요.");
    if (reason.length > 500) throw httpError(400, "이유는 500자 이내로 적어 주세요.");
    if (decision !== "visit" && !reason) throw httpError(400, "보류하거나 가지 않는 이유를 짧게 적어 주세요.");
    let eventId = null;
    const hasSchedule = input.date !== undefined || input.time !== undefined;
    if (decision === "visit") {
      eventId = String(input.eventId || "");
      if (!rounds(s).some((x) => x.eventIds.includes(eventId)))
        throw httpError(400, "방문할 전시를 후보 중에서 골라 주세요.");
      if (hasSchedule && (!validDate(input.date) || input.date < todayKST()))
        throw httpError(400, "오늘 이후의 방문 날짜를 골라 주세요.");
    }
    const previousDecision = latestDecision(s.id);
    const result = db.tx(() => {
      const r = latestRound(s);
      const saved = latestDecision(s.id);
      if (saved?.decision === "visit") {
        if (decision === "visit" && saved.event_id === eventId) return { ok: true, decision: saved };
        throw httpError(409, "이번 라운드의 방문할 곳은 이미 확정됐어요.");
      }
      if (decision === "visit" && events.isCancelled(eventId)) throw httpError(409,"취소된 전시는 방문할 곳으로 정할 수 없어요.");
      db.run(
        "INSERT INTO play_decisions(session_id,round_id,decision,event_id,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
        [s.id, r.id, decision, eventId, reason, workerId, nowIso()],
      );
      const recorded = latestDecision(s.id);
      if (decision === "visit" && hasSchedule) {
        const attendees = db.all("SELECT c.* FROM clients c JOIN play_invites i ON i.client_id=c.id WHERE i.session_id=?", [s.id])
          .filter((client) => canVoteInGroup(s, client))
          .map((client) => ({ id: client.id, escort: "0", note: "" }));
        saveVisitPlan(s, recorded, { date: input.date, time: input.time ?? "", status: "planned",
          meeting: "", internal: "", instructions: "", supplies: "", attendees, checklist: [] });
      }
      return { ok: true, decision: recorded };
    });
    if (result.decision?.id !== previousDecision?.id) live?.publish(s.group_id, "visit", { sessionId: s.id });
    return result;
  }

  // 조율·재선택: 기존 후보 일부 + 새 후보를 섞어 새 라운드를 연다. 이전 라운드 응답은 그대로 남는다.
  function newRound(workerId, sessionId, input) {
    const s = ownSession(workerId, sessionId);
    const last = latestRound(s);
    const shuffle = input.shuffleFrom !== undefined;
    if (shuffle && (input.shuffleFrom !== last.id || latestDecision(s.id)?.decision === "visit" ||
        (s.group_id && db.get("SELECT 1 FROM ut_groups WHERE id=? AND deleted_at IS NOT NULL", [s.group_id]))))
      throw httpError(409, "투표가 바뀌었어요. 결과를 다시 확인해 주세요.");
    const ids = shuffle ? last.eventIds : input.eventIds;
    const reason = shuffle ? "" : String(input.reason || "").trim();
    if (
      !Array.isArray(ids) ||
      ids.length < (shuffle ? 2 : 1) ||
      ids.length > MAX_EVENTS ||
      new Set(ids).size !== ids.length ||
      ids.some((x) => typeof x !== "string" || x.length > 200)
    )
      throw httpError(400, `전시는 1~${MAX_EVENTS}개 골라 주세요.`);
    for (const id of ids) if (!events.exists(id)) throw httpError(400, "목록에 없는 전시가 포함되어 있어요.");
    if (reason.length > 500) throw httpError(400, "이유는 500자 이내로 적어 주세요.");
    // 받는 사람: 이 투표에 초대된 참여자 중에서 고른다. 보내지 않으면 모두에게 간다.
    let recipients = null;
    if (input.recipientIds !== undefined) {
      const invited = new Set(db.all("SELECT client_id FROM play_invites WHERE session_id=?", [s.id]).map((row) => row.client_id));
      recipients = input.recipientIds;
      if (!Array.isArray(recipients) || !recipients.length || new Set(recipients).size !== recipients.length ||
          recipients.some((id) => !invited.has(id)))
        throw httpError(400, "다시 고르기를 받을 사람을 골라 주세요.");
      if (recipients.length === invited.size) recipients = null;
    }
    const order = reorderFrom(last.eventIds, ids);
    let round;
    db.tx(() => {
      if (ids.some(events.isCancelled)) throw httpError(409,"취소된 전시는 새로운 투표에 넣을 수 없어요.");
      // 이미 이 투표에 있던 전시는 보낸 카드를 그대로 쓰고, 새 전시만 지원자 설명을 복사한다.
      if (!shuffle) cards.snapshot(workerId, s.id, ids);
      round = { id: crypto.randomUUID(), no: last.round_no + 1 };
      db.run(
        "INSERT INTO play_rounds(id,session_id,round_no,event_ids,reason,created_by,created_at,recipient_ids) VALUES(?,?,?,?,?,?,?,?)",
        [round.id, s.id, round.no, JSON.stringify(order), reason, workerId, nowIso(), recipients && JSON.stringify(recipients)],
      );
      if (!sessionOpen(s)) {
        const until = new Date(Date.now() + REOPEN_DAYS * 86400000).toISOString();
        db.run("UPDATE ut_sessions SET closed_at=NULL, expires_at=? WHERE id=?", [until, s.id]);
      }
    });
    live?.publish(s.group_id, "round", { sessionId: s.id });
    return { ok: true, roundId: round.id, roundNo: round.no };
  }

  // 예전 결과 화면(/api/ut/results)에 최신 라운드 응답을 합쳐 보여주기 위한 행
  function latestVotesForResults(session) {
    const r = latestRound(session);
    return db.all(
      `SELECT p.event_id, p.value AS vote, p.confirmed_at AS updated_at, c.alias AS nickname,c.user_id
       FROM play_responses p JOIN clients c ON c.id=p.client_id
       WHERE p.round_id=? AND p.submission=(SELECT MAX(q.submission) FROM play_responses q WHERE q.round_id=p.round_id AND q.client_id=p.client_id)
       ORDER BY p.id`,
      [r.id],
    ).map(({ user_id, ...vote }) => canReadGroupActivity(db,session.group_id,user_id) ? vote : { ...vote, nickname: "익명", updated_at: null });
  }

  // ── 라우트 ────────────────────────────────────────────────────────────────
  // ctx: { req, u, send, redirect, origin, secure, sameOrigin, ip }
  async function route(ctx) {
    const { req, u, send, redirect, origin, secure, sameOrigin, ip } = ctx;
    const p = u.pathname;
    const playCookie = (value, maxAge) => cookie(PLAY_COOKIE, value, maxAge, secure);

    // 링크 진입: 쿠키를 주고 /play로 보낸다(주소창에 코드가 남지 않음)
    if (p.startsWith("/j/") && req.method === "GET") {
      if (!linkLimit(ip)) return (redirect("/play?link=busy"), true);
      const entered = enterLink(p.slice(3));
      if (!entered) return (redirect("/play?link=expired"), true);
      return (redirect("/play", playCookie(entered.token, secondsUntil(entered.expiresAt))), true);
    }
    if (!p.startsWith("/api/play/")) return false;
    const parts = p.slice("/api/play/".length).split("/");
    if (parts[0] !== "visit-info") {
      const user = mobile.user(req);
      if (user?.role === "participant" && mobile.publicUser(user).needsNickname) {
        send({ error: "고루다에서 사용할 이름을 먼저 정해 주세요.", code: "NICKNAME_REQUIRED" }, 403);
        return true;
      }
    }
    const method = req.method;
    const body = async (limit = 4096) => readJson(req, limit);

    if (parts[0] === "visit-info" && parts.length === 2 && method === "GET") {
      if (!linkLimit(ip)) throw httpError(429, "잠시 후 다시 시도해 주세요.");
      const share = LINK_RE.test(parts[1]) && db.get("SELECT * FROM play_visit_shares WHERE token=? AND expires_at>?", [parts[1], nowIso()]);
      const decision = share && latestDecision(share.session_id);
      if (!decision || decision.id !== share.decision_id) throw httpError(410, "이 방문 안내 링크는 만료되었어요.");
      const plan = visitPlan(share.session_id, decision);
      const schedule = visitSchedule(plan);
      if (!schedule) throw httpError(410, "이 방문 안내 링크는 만료되었어요.");
      if (schedule.status !== "planned") return (send({ status: schedule.status }), true);
      const { title, venue, easyExplanation, photos } = cards.card(share.session_id, decision.event_id);
      const source = db.get("SELECT source_url FROM gw_verified_sources WHERE event_id=? AND verification IN ('human_verified','auto_matched_official_url')", [decision.event_id]);
      const institution = db.get("SELECT i.official_url FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=? AND i.status='verified'", [decision.event_id]);
      return (send({ schedule, title, venue, easyExplanation, officialDetail: publicExhibitionDetailUrl(source?.source_url),
        officialVenue: publicExhibitionUrl(institution?.official_url), image: photos[0] || "", supplies: plan.supplies || "", instructions: plan.instructions || "" }), true);
    }

    // 당사자 쪽
    const ownRoundRequest = parts[0] === "rounds" && (parts.length === 2 || parts[2] === "confirm");
    if (["me", "messages", "reviews", "rounds"].includes(parts[0]) && !ownRoundRequest) {
      const shared = viewer(req)?.shared;
      if (shared && parts[0] === "me" && method === "GET")
        return (send({ error: "함께 고르기 화면으로 돌아가 주세요.", sharedRoundId: shared.round_id }, 403), true);
      if (shared) throw httpError(403, "함께 고르기에서는 현재 투표 후보에만 답할 수 있어요.");
    }
    if (parts[0] === "live" && parts.length === 1 && method === "GET" && live) {
      live.connect(ctx.res, (change) => {
        const v = viewer(req);
        if (!v) return false;
        if (!change) return true;
        if (change.workerOnly) return false;
        if (change.type === "membership" && v.userId && change.formerUserIds?.includes(v.userId)) return true;
        if (change.clientId && !v.clients.some((client) => client.id === change.clientId)) return false;
        if (!change.sessionId) {
          if (change.type === "proposal" || v.shared || (change.type === "catalog" && change.participantId && change.participantId !== v.userId))
            return false;
          return v.clients.some((client) => db.get(
            `SELECT 1 FROM ${v.userId ? "ut_group_members" : "ut_group_guests"} m
             JOIN ut_groups g ON g.id=m.group_id WHERE m.group_id=? AND m.client_id=? AND g.deleted_at IS NULL`,
            [change.groupId, client.id],
          ));
        }
        const session = db.get("SELECT id,group_id FROM ut_sessions WHERE id=?", [change.sessionId]);
        if (!session) return false;
        if (v.shared && !db.get("SELECT 1 FROM play_rounds WHERE id=? AND session_id=?", [v.shared.round_id, session.id])) return false;
        return v.clients.some((client) => canVoteInGroup(session, client) &&
          activeInvite(session.id, client.id));
      });
      return true;
    }
    if (parts[0] === "me" && method === "GET") return (send(home(requireViewer(req))), true);
    if (parts[0] === "messages" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const v = requireViewer(req);
      const input = await body();
      if (parts.length === 2 && parts[1] === "read") return (send(updateMessages(v, input.ids)), true);
      if (parts.length === 3 && parts[2] === "reply" && ["like", "dislike", "think"].includes(input.reply))
        return (send(updateMessages(v, [Number(parts[1])], input.reply)), true);
      throw httpError(400, "답장을 선택해 주세요.");
    }
    if (parts[0] === "reviews" && parts.length === 2 && method === "GET")
      return (send(visitPhotos(requireViewer(req), parts[1], u.searchParams.get("event"))), true);
    if (parts[0] === "reviews" && parts.length === 2 && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      return (send(await saveVisitReview(requireViewer(req), parts[1], await body(1100000))), true);
    }
    // 관람 사진 한 장 올리기 시작·완료(media.js)
    if (parts[0] === "uploads" && method === "POST" && (parts.length === 1 || (parts.length === 3 && parts[2] === "complete"))) {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const v = requireViewer(req);
      if (v.shared || !v.clients.length) throw httpError(403, "사진을 올릴 수 없어요.");
      const owners = mediaOwners(v);
      if (!uploadLimit(owners[0])) throw httpError(429, "사진을 너무 많이 올렸어요. 잠시 후 다시 시도해 주세요.");
      if (parts.length === 3) return (send(await media.complete({ id: parts[1], owners })), true);
      const input = await body(1024);
      if (input.kind !== "visit") throw httpError(400, "올릴 수 없는 사진 종류예요.");
      return (send(await media.begin({ owner: owners[0], kind: "visit", contentType: input.contentType, size: input.size })), true);
    }
    if (parts[0] === "logout" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const t = cookies(req)[PLAY_COOKIE];
      if (t) db.run("DELETE FROM client_sessions WHERE token_hash=?", [sha256(t)]);
      return (send({ ok: true }, 200, undefined, { "Set-Cookie": playCookie("", 0) }), true);
    }
    if (parts[0] === "rounds" && parts.length === 2 && method === "GET")
      return (send(roundView(requireViewer(req), parts[1])), true);
    if (parts[0] === "rounds" && parts.length === 3 && parts[2] === "results" && method === "GET")
      return (send(sharedResults(requireViewer(req), parts[1])), true);
    if (parts[0] === "rounds" && parts[2] === "confirm" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const v = requireViewer(req);
      const sharedToken = v.shared ? cookies(req)[PLAY_COOKIE] : "";
      const result = confirm(v, parts[1], await body(8192), sharedToken);
      send(result, 200, undefined, sharedToken ? { "Set-Cookie": playCookie("", 0) } : undefined);
      return true;
    }

    // 지원자 쪽 (Bearer)
    const worker = () => mobile.requireUser(req, "worker", "지원자만 할 수 있어요.");
    if (parts[0] === "groups" && parts.length === 3 && parts[2] === "shared-device" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const user = worker();
      const input = await body();
      const group = db.get("SELECT id FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [parts[1],user.id]);
      const session = ownSession(user.id, String(input.sessionId || ""));
      const client = db.get(`SELECT c.* FROM clients c JOIN ut_group_guests m ON m.client_id=c.id
        WHERE c.id=? AND c.worker_id=? AND c.user_id IS NULL AND m.group_id=?`,
      [String(input.clientId || ""), user.id, parts[1]]);
      if (!group || session.group_id !== group.id)
        throw httpError(404, "이 그룹의 투표를 찾을 수 없어요.");
      if (!sessionOpen(session)) throw httpError(409, "투표가 종료됐어요. 진행 중인 투표를 다시 선택해 주세요.");
      if (!client || !canVoteInGroup(session,client))
        throw httpError(404, "이 그룹에서 투표할 수 있는 참여자를 선택해 주세요.");
      if (!["direct","assisted","recorded"].includes(input.mode)) throw httpError(400,"선택 방식을 확인해 주세요.");
      const round = latestRound(session);
      if (!receives(round, client.id)) throw httpError(409, "이번 다시 고르기를 받는 사람이 아니에요.");
      const token = newToken();
      const at = nowIso();
      const expiresAt = new Date(Date.now() + 30 * 60000).toISOString();
      const invited = db.tx(() => {
        const changed = invite(session.id, client.id);
        const old = cookies(req)[PLAY_COOKIE];
        if (old && db.get("SELECT 1 FROM shared_play_sessions WHERE token_hash=?", [sha256(old)]))
          db.run("DELETE FROM client_sessions WHERE token_hash=?", [sha256(old)]);
        db.run("INSERT INTO client_sessions(token_hash,client_id,created_at,expires_at) VALUES(?,?,?,?)",[sha256(token),client.id,at,expiresAt]);
        db.run("INSERT INTO shared_play_sessions(token_hash,round_id,choice_mode) VALUES(?,?,?)",[sha256(token),round.id,input.mode]);
        return changed;
      });
      if (invited) live?.publish(group.id, "membership", { sessionId: session.id, workerOnly: true });
      return (send({url:"/play?shared=1#round="+round.id},200,undefined,{"Set-Cookie":playCookie(token,1800)}),true);
    }
    if (parts[0] === "groups" && parts.length === 3 && parts[2] === "participants" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      return (send(inviteGroupGuest(worker().id, parts[1], await body(), origin), 201), true);
    }
    if (parts[0] === "sessions" && parts.length === 3 && parts[2] === "visit-share" && ["POST", "DELETE"].includes(method)) {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const session = ownSession(worker().id, parts[1]);
      if (method === "DELETE") {
        db.run("DELETE FROM play_visit_shares WHERE session_id=?", [session.id]);
        return (send({ ok: true }), true);
      }
      const decision = latestDecision(session.id);
      const schedule = visitSchedule(visitPlan(session.id, decision));
      if (schedule?.status !== "planned") throw httpError(400, "예정된 방문 일정을 먼저 저장해 주세요.");
      const base = publicLinkBase();
      if (!base) throw httpError(503, "휴대폰에서 열 수 있는 주소를 PUBLIC_ORIGINS에 추가해 주세요. 주소가 여러 개라면 PUBLIC_BASE_URL도 설정해 주세요.");
      const token = db.tx(() => {
        const existing = db.get("SELECT token FROM play_visit_shares WHERE session_id=? AND decision_id=? AND expires_at>?",
          [session.id, decision.id, nowIso()]);
        if (existing) return existing.token;
        const value = newToken(32);
        db.run("INSERT OR REPLACE INTO play_visit_shares(session_id,decision_id,token,expires_at) VALUES(?,?,?,?)",
          [session.id, decision.id, value, new Date(Math.max(Date.now(), Date.parse(schedule.date)) + 14 * 86400000).toISOString()]);
        return value;
      });
      const url = new URL("/visit-info", base);
      url.hash = token;
      return (send({ url: url.href, image: await QRCode.toDataURL(url.href, { width: 512, margin: 4 }) }), true);
    }
    if (parts[0] === "sessions" && parts.length === 2 && method === "GET")
      return (send(summary(worker().id, parts[1])), true);
    if (parts[0] === "sessions" && parts.length === 5 && parts[2] === "replies" && parts[4] === "read" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const session = ownSession(worker().id, parts[1]);
      const id = Number(parts[3]);
      if (!Number.isSafeInteger(id) || id <= 0 || !db.get(`SELECT 1 FROM play_coordination_messages m
        JOIN play_coordination_receipts r ON r.message_id=m.id WHERE m.id=? AND m.session_id=? AND r.reply IS NOT NULL`, [id, session.id]))
        throw httpError(404, "답장을 찾을 수 없어요.");
      const read = db.run("INSERT OR IGNORE INTO play_coordination_reply_reads(message_id,read_at) VALUES(?,?)", [id, nowIso()]);
      if (read.changes) live?.publish(session.group_id, "reply", { sessionId: session.id, workerOnly: true });
      return (send({ ok: true }), true);
    }
    if (parts[0] === "sessions" && parts.length === 3 && method === "POST" && ["message", "visit-prep"].includes(parts[2])) {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const session = ownSession(worker().id, parts[1]);
      const input = await body(24000);
      if (parts[2] === "message") {
        const message = typeof input.message === "string" ? input.message.trim() : "";
        if (!db.get("SELECT 1 FROM play_invites WHERE session_id=? AND client_id=?", [session.id, String(input.clientId || "")]))
          throw httpError(404, "참여자를 찾을 수 없어요.");
        if (!message || message.length > 1000 || (input.eventId && !rounds(session).some((r) => r.eventIds.includes(input.eventId))))
          throw httpError(400, "전시와 메시지를 확인해 주세요.");
        db.run("INSERT INTO play_coordination_messages(session_id,client_id,event_id,message,created_at) VALUES(?,?,?,?,?)",
          [session.id, input.clientId, input.eventId || null, message, nowIso()]);
        live?.publish(session.group_id, "message", { sessionId: session.id, clientId: input.clientId });
      } else {
        const decision = latestDecision(session.id);
        if (decision?.decision !== "visit") throw httpError(400, "먼저 갈 전시를 정해 주세요.");
        if (input.section === "all") {
          if (saveVisitPlan(session, decision, input)) live?.publish(session.group_id, "visit", { sessionId: session.id });
          return (send({ ok: true }), true);
        }
        const previous = JSON.parse(db.get("SELECT details FROM play_visit_prep WHERE session_id=?", [session.id])?.details || "{}");
        const key = input.section;
        if (!["attendees", "contact", "checklist", "date"].includes(key) || !Array.isArray(input.values) ||
            input.values.length > 120 || input.values.some((v) => typeof v !== "string" || v.length > 1000))
          throw httpError(400, "방문 준비 내용을 확인해 주세요.");
        const detail = { ...(previous.eventId === decision.event_id ? previous : {}), eventId: decision.event_id, [key]: input.values };
        if (JSON.stringify(detail) === JSON.stringify(previous)) return (send({ ok: true }), true);
        db.run("INSERT INTO play_visit_prep(session_id,details) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET details=excluded.details",
          [session.id, JSON.stringify(detail)]);
        live?.publish(session.group_id, "visit", { sessionId: session.id });
      }
      return (send({ ok: true }), true);
    }
    if (parts[0] === "sessions" && parts[2] === "participants" && method === "POST")
      return (send(addParticipant(worker().id, parts[1], await body(), origin), 201), true);
    if (parts[0] === "sessions" && parts[2] === "decisions" && method === "POST")
      return (send(decide(worker().id, parts[1], await body())), true);
    if (parts[0] === "sessions" && parts[2] === "rounds" && method === "POST")
      return (send(newRound(worker().id, parts[1], await body()), 201), true);
    if (parts[0] === "clients" && parts[2] === "links" && method === "POST")
      return (send(newLink(worker().id, parts[1], await body(), origin), 201), true);
    throw httpError(404, "NOT_FOUND");
  }

  return {
    route,
    createFirstRound,
    latestRound,
    clientForUser,
    invite,
    revokeGroupGuest,
    latestVotesForResults,
    sessionOpen,
  };
}

module.exports = { createPlay, sessionOpen };
