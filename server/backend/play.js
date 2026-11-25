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

const PLAY_COOKIE = "gw_play";
const LINK_DAYS = 14; // 링크 유효 기간
const DEVICE_SESSION_DAYS = 30; // 링크로 들어온 기기의 로그인 유지 기간
const VALUES = ["like", "unsure", "dislike"];
const DECISIONS = ["visit", "hold", "skip"];
const MAX_EVENTS = 10;
const REOPEN_DAYS = 3; // 새 라운드를 만들면 마감된 투표를 이만큼 다시 연다
const LINK_RE = /^[A-Za-z0-9_-]{20,64}$/;
const ID_RE = /^[0-9a-f-]{36}$/;

const sessionOpen = (row) => !row.closed_at && (!row.expires_at || Date.parse(row.expires_at) > Date.now());
const parseIds = (text) => {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

function createPlay(db, { events, cards, mobile }) {
  const linkLimit = rateLimiter(60, 10 * 60 * 1000);

  // ── 세션·라운드 ───────────────────────────────────────────────────────────
  const getSession = (id) => db.get("SELECT * FROM ut_sessions WHERE id=?", [id]);

  function ownSession(workerId, sessionId) {
    const row = ID_RE.test(sessionId) ? getSession(sessionId) : null;
    if (!row || row.worker_id !== workerId) throw httpError(404, "투표를 찾을 수 없어요.");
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
    return list.map((r) => ({ ...r, eventIds: parseIds(r.event_ids) }));
  }
  const latestRound = (session) => rounds(session).at(-1);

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
    db.run("INSERT OR IGNORE INTO play_invites(session_id,client_id,created_at) VALUES(?,?,?)", [
      sessionId,
      clientId,
      nowIso(),
    ]);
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
    if (!link) return null;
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
    const t = cookies(req)[PLAY_COOKIE];
    if (t && /^[A-Za-z0-9_-]{30,64}$/.test(t)) {
      const c = db.get(
        "SELECT c.* FROM clients c JOIN client_sessions s ON s.client_id=c.id WHERE s.token_hash=? AND s.expires_at>?",
        [sha256(t), nowIso()],
      );
      if (c) return { kind: "link", alias: c.alias, clients: [c] };
    }
    const user = mobile.user(req);
    if (user?.role === "participant") {
      const list = db.all("SELECT * FROM clients WHERE user_id=?", [user.id]);
      return { kind: "account", alias: user.nickname, clients: list };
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
      return !!db.get("SELECT 1 FROM ut_groups WHERE id=? AND deleted_at IS NULL", [session.group_id]);
    }
    return !!db.get("SELECT 1 FROM ut_group_members WHERE group_id=? AND client_id=?", [session.group_id, client.id]);
  }

  // 이 라운드에서 viewer가 응답할 당사자(초대받은 당사자 중 하나)
  function roundAccess(v, roundId) {
    const round = ID_RE.test(roundId) ? db.get("SELECT * FROM play_rounds WHERE id=?", [roundId]) : null;
    if (!round) throw httpError(404, "고를 내용을 찾지 못했어요.");
    const session = getSession(round.session_id);
    const client = v.clients.find((c) =>
      db.get("SELECT 1 AS x FROM play_invites WHERE session_id=? AND client_id=?", [session.id, c.id]),
    );
    if (!client) throw httpError(404, "고를 내용을 찾지 못했어요.");
    return { round: { ...round, eventIds: parseIds(round.event_ids) }, session, client };
  }

  function roundView(v, roundId) {
    const { round, session, client } = roundAccess(v, roundId);
    const latest = latestRound(session);
    const answers = answersOf(round.id, client.id);
    return {
      roundId: round.id,
      sessionId: session.id,
      roundNo: round.round_no,
      isLatest: latest.id === round.id,
      open: sessionOpen(session) && latest.id === round.id && canVoteInGroup(session, client),
      question: "어느 전시에 가고 싶어요?",
      cards: round.eventIds.map((id) => cards.card(session.id, id)),
      confirmed: confirmedJson(answers),
    };
  }

  function confirm(v, roundId, input) {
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
        submission = lastSubmission(round.id, client.id) + 1;
        for (const a of list)
          db.run(
            "INSERT INTO play_responses(round_id,client_id,event_id,value,confirmed_at,submission) VALUES(?,?,?,?,?,?)",
            [round.id, client.id, a.eventId, a.value, at, submission],
          );
      });
    } catch (e) {
      if (/UNIQUE/i.test(e.message)) throw httpError(409, "다른 기기에서 방금 보냈어요. 다시 열어 주세요.");
      throw e;
    }
    return { ok: true, confirmedAt: at, edits: submission - 1 };
  }

  // ── 당사자 홈 ─────────────────────────────────────────────────────────────
  function home(v) {
    const todo = [],
      done = [],
      visits = [];
    const ids = v.clients.map((c) => c.id);
    const clients = new Map(v.clients.map((client) => [client.id, client]));
    if (ids.length) {
      const rows = db.all(
        `SELECT s.*, i.client_id, g.name AS group_name FROM ut_sessions s JOIN play_invites i ON i.session_id=s.id
         LEFT JOIN ut_groups g ON g.id=s.group_id
         WHERE i.client_id IN (${ids.map(() => "?").join(",")}) ORDER BY s.created_at DESC LIMIT 30`,
        ids,
      );
      for (const s of rows) {
        const r = latestRound(s);
        const open = sessionOpen(s) && canVoteInGroup(s, clients.get(s.client_id));
        const answers = answersOf(r.id, s.client_id);
        const titles = r.eventIds.map((id) => cards.thumb(s.id, id));
        const item = {
          sessionId: s.id,
          roundId: r.id,
          roundNo: r.round_no,
          groupName: s.group_name || "",
          expiresAt: s.expires_at,
          count: r.eventIds.length,
          events: titles,
          createdAt: r.created_at,
        };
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
          visits.push({ sessionId: s.id, event: cards.thumb(s.id, d.event_id), card: cards.card(s.id, d.event_id), decidedAt: d.created_at, review });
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
      for (const row of db.all(`SELECT m.*,r.read_at,r.reply FROM play_coordination_messages m
        LEFT JOIN play_coordination_receipts r ON r.message_id=m.id WHERE m.client_id=? ORDER BY m.id DESC LIMIT 30`, [id])) {
        messages.push({ id: row.id, text: row.message, createdAt: row.created_at, readAt: row.read_at, reply: row.reply,
          event: row.event_id ? cards.thumb(row.session_id, row.event_id) : null,
          card: row.event_id ? cards.card(row.session_id, row.event_id) : null });
      }
      for (const row of db.all("SELECT session_id,event_id,mood,created_at FROM play_visit_reviews WHERE client_id=? ORDER BY created_at DESC LIMIT 30", [id])) {
        memories.push({ sessionId: row.session_id, event: cards.thumb(row.session_id, row.event_id), mood: row.mood, createdAt: row.created_at });
      }
    }
    messages.sort((a, b) => b.id - a.id);
    memories.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { alias: v.alias, mode: v.kind, groups, todo, done, visits, messages: messages.slice(0, 30), memories };
  }

  function updateMessages(viewer, ids, reply = null) {
    if (!Array.isArray(ids) || ids.length > 30 || ids.some((id) => !Number.isSafeInteger(id) || id <= 0))
      throw httpError(400, "메시지를 확인해 주세요.");
    const clients = new Set(viewer.clients.map((client) => client.id));
    const at = nowIso();
    db.tx(() => {
      for (const id of new Set(ids)) {
        const row = db.get("SELECT client_id FROM play_coordination_messages WHERE id=?", [id]);
        if (!row || !clients.has(row.client_id)) throw httpError(404, "메시지를 찾을 수 없어요.");
        const changed = db.run(`INSERT INTO play_coordination_receipts(message_id,read_at,reply,replied_at) VALUES(?,?,?,?)
          ON CONFLICT(message_id) DO UPDATE SET reply=excluded.reply,replied_at=excluded.replied_at
          WHERE play_coordination_receipts.reply IS NULL AND excluded.reply IS NOT NULL`, [id, at, reply, reply ? at : null]);
        if (reply && !changed.changes) throw httpError(409, "이미 답장을 보냈어요.");
      }
    });
    return { readAt: at, reply };
  }

  function saveVisitReview(viewer, sessionId, input) {
    const decision = latestDecision(sessionId);
    const client = viewer.clients.find((c) =>
      db.get("SELECT 1 FROM play_invites WHERE session_id=? AND client_id=?", [sessionId, c.id]),
    );
    if (!client || decision?.decision !== "visit" || decision.event_id !== input.eventId)
      throw httpError(404, "관람 기록을 찾을 수 없어요.");
    const photos = input.photos;
    if (!["good", "okay", "bad"].includes(input.mood) || !Array.isArray(photos) || photos.length > 3 ||
        photos.some((photo) => typeof photo !== "string" || photo.length > 360000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(photo)))
      throw httpError(400, "관람 느낌이나 사진을 다시 확인해 주세요.");
    db.run(`INSERT INTO play_visit_reviews(session_id,client_id,event_id,mood,photos,created_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(session_id,client_id,event_id) DO UPDATE SET mood=excluded.mood,photos=excluded.photos`,
      [sessionId, client.id, decision.event_id, input.mood, JSON.stringify(photos), nowIso()]);
    return { ok: true };
  }

  function visitPhotos(viewer, sessionId, eventId) {
    for (const client of viewer.clients) {
      const row = db.get("SELECT photos FROM play_visit_reviews WHERE session_id=? AND client_id=? AND event_id=?", [sessionId, client.id, eventId]);
      if (row) return { photos: JSON.parse(row.photos) };
    }
    throw httpError(404, "관람 기록을 찾을 수 없어요.");
  }

  // ── 지원자: 결과 요약·참여자·결정·새 라운드 ───────────────────────────────
  const latestDecision = (sessionId) =>
    db.get(`SELECT * FROM play_decisions WHERE session_id=? AND
      (round_id=(SELECT id FROM play_rounds WHERE session_id=? ORDER BY round_no DESC LIMIT 1)
       OR (round_id IS NULL AND NOT EXISTS (SELECT 1 FROM play_rounds WHERE session_id=? AND round_no>1)))
      ORDER BY id DESC LIMIT 1`, [sessionId, sessionId, sessionId]);

  function summary(workerId, sessionId) {
    const s = ownSession(workerId, sessionId);
    const list = rounds(s);
    const current = list.at(-1);
    const allEventIds = [...new Set(list.flatMap((r) => r.eventIds))];
    const decision = latestDecision(s.id);
    const prep = JSON.parse(db.get("SELECT details FROM play_visit_prep WHERE session_id=?", [s.id])?.details || "{}");
    const people = db.all(
      "SELECT c.*, i.created_at AS invited_at FROM clients c JOIN play_invites i ON i.client_id=c.id WHERE i.session_id=? ORDER BY i.created_at",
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
        viaAccount: !!c.user_id,
        linkExpiresAt: link?.expires_at || null,
        rounds: byRound,
        current: byRound[current.id] || null,
      };
    });

    // 조율 안내에 쓰는 사실들(최신 라운드 기준). 순위·다수결은 계산하지 않는다.
    const responded = participants.filter((p) => p.current);
    const likesOf = (p) => current.eventIds.filter((id) => p.current.answers[id] === "like");
    const cases = {
      invited: participants.length,
      responded: responded.length,
      waiting: participants.filter((p) => !p.current).map((p) => p.alias),
      noLike: responded.filter((p) => likesOf(p).length === 0).map((p) => p.alias),
      multiLike: responded.filter((p) => likesOf(p).length > 1).map((p) => ({ alias: p.alias, eventIds: likesOf(p) })),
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
        expiresAt: s.expires_at,
        closedAt: s.closed_at,
      },
      rounds: list.map((r) => ({
        id: r.id,
        no: r.round_no,
        eventIds: r.eventIds,
        reason: r.reason,
        createdAt: r.created_at,
      })),
      currentRoundId: current.id,
      events: Object.fromEntries(allEventIds.map((id) => [id, cards.thumb(s.id, id)])),
      participants,
      cases,
      decision: decision || null,
      visitPrep: decision?.decision === "visit" && prep.eventId === decision.event_id ? prep : {},
      decisions: db.all(`SELECT * FROM play_decisions WHERE id IN (
        SELECT MAX(id) FROM play_decisions WHERE session_id=?
        GROUP BY round_id, decision, event_id, reason
      ) ORDER BY id DESC LIMIT 20`, [s.id]),
      messageReplies: db.all(`SELECT m.id,c.alias,m.event_id,m.message,r.reply,r.replied_at,v.read_at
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
    db.tx(() => {
      client = input.clientId ? ownClient(workerId, String(input.clientId)) : createClient(workerId, alias);
      invite(s.id, client.id);
      link = issueLink(client, workerId, s.id, origin);
    });
    return { client: { id: client.id, alias: client.alias }, link };
  }

  function inviteGroupGuest(workerId, groupId, input, origin) {
    const group = db.get("SELECT id FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, workerId]);
    if (!group) throw httpError(404, "그룹을 찾을 수 없어요.");
    const alias = String(input.alias || "").trim();
    const existingId = String(input.clientId || "");
    if (!existingId && (alias.length < 1 || alias.length > 24))
      throw httpError(400, "부를 이름을 1~24자로 입력해 주세요.");
    return db.tx(() => {
      let client;
      if (existingId) {
        if (!db.get("SELECT 1 FROM ut_group_guests WHERE group_id=? AND client_id=?", [group.id, existingId]))
          throw httpError(404, "이 그룹의 참여자를 찾을 수 없어요.");
        client = ownClient(workerId, existingId);
      } else {
        client = createClient(workerId, alias);
        db.run("INSERT INTO ut_group_guests(group_id,client_id,joined_at) VALUES(?,?,?)", [group.id, client.id, nowIso()]);
      }
      for (const session of db.all("SELECT * FROM ut_sessions WHERE group_id=?", [group.id]))
        if (!session.selected_recipients && sessionOpen(session)) invite(session.id, client.id);
      return { client: { id: client.id, alias: client.alias }, link: issueLink(client, workerId, null, origin) };
    });
  }

  function newLink(workerId, clientId, input, origin) {
    const client = ownClient(workerId, clientId);
    const sessionId = input.sessionId ? ownSession(workerId, String(input.sessionId)).id : null;
    if (sessionId) invite(sessionId, client.id);
    return { client: { id: client.id, alias: client.alias }, link: issueLink(client, workerId, sessionId, origin) };
  }

  function decide(workerId, sessionId, input) {
    const s = ownSession(workerId, sessionId);
    const decision = String(input.decision || "");
    const reason = String(input.reason || "").trim();
    if (!DECISIONS.includes(decision)) throw httpError(400, "방문, 보류, 이번엔 안 가요 중에서 골라 주세요.");
    if (reason.length > 500) throw httpError(400, "이유는 500자 이내로 적어 주세요.");
    if (decision !== "visit" && !reason) throw httpError(400, "보류하거나 가지 않는 이유를 짧게 적어 주세요.");
    let eventId = null;
    if (decision === "visit") {
      eventId = String(input.eventId || "");
      if (!rounds(s).some((x) => x.eventIds.includes(eventId)))
        throw httpError(400, "방문할 전시를 후보 중에서 골라 주세요.");
    }
    return db.tx(() => {
      const r = latestRound(s);
      const saved = latestDecision(s.id);
      if (saved?.decision === "visit") {
        if (decision === "visit" && saved.event_id === eventId) return { ok: true, decision: saved };
        throw httpError(409, "이번 라운드의 방문할 곳은 이미 확정됐어요.");
      }
      db.run(
        "INSERT INTO play_decisions(session_id,round_id,decision,event_id,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
        [s.id, r.id, decision, eventId, reason, workerId, nowIso()],
      );
      return { ok: true, decision: latestDecision(s.id) };
    });
  }

  // 조율·재선택: 기존 후보 일부 + 새 후보를 섞어 새 라운드를 연다. 이전 라운드 응답은 그대로 남는다.
  function newRound(workerId, sessionId, input) {
    const s = ownSession(workerId, sessionId);
    const ids = input.eventIds;
    const reason = String(input.reason || "").trim();
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > MAX_EVENTS ||
      new Set(ids).size !== ids.length ||
      ids.some((x) => typeof x !== "string" || x.length > 200)
    )
      throw httpError(400, `전시는 1~${MAX_EVENTS}개 골라 주세요.`);
    for (const id of ids) if (!events.exists(id)) throw httpError(400, "목록에 없는 전시가 포함되어 있어요.");
    if (reason.length > 500) throw httpError(400, "이유는 500자 이내로 적어 주세요.");
    const last = latestRound(s);
    let round;
    db.tx(() => {
      // 이미 이 투표에 있던 전시는 보낸 카드를 그대로 쓰고, 새 전시만 지원자 설명을 복사한다.
      cards.snapshot(workerId, s.id, ids);
      round = { id: crypto.randomUUID(), no: last.round_no + 1 };
      db.run(
        "INSERT INTO play_rounds(id,session_id,round_no,event_ids,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
        [round.id, s.id, round.no, JSON.stringify(ids), reason, workerId, nowIso()],
      );
      if (!sessionOpen(s)) {
        const until = new Date(Date.now() + REOPEN_DAYS * 86400000).toISOString();
        db.run("UPDATE ut_sessions SET closed_at=NULL, expires_at=? WHERE id=?", [until, s.id]);
      }
    });
    return { ok: true, roundId: round.id, roundNo: round.no };
  }

  // 예전 결과 화면(/api/ut/results)에 최신 라운드 응답을 합쳐 보여주기 위한 행
  function latestVotesForResults(session) {
    const r = latestRound(session);
    return db.all(
      `SELECT p.event_id, p.value AS vote, p.confirmed_at AS updated_at, c.alias AS nickname
       FROM play_responses p JOIN clients c ON c.id=p.client_id
       WHERE p.round_id=? AND p.submission=(SELECT MAX(q.submission) FROM play_responses q WHERE q.round_id=p.round_id AND q.client_id=p.client_id)
       ORDER BY p.id`,
      [r.id],
    );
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
    const method = req.method;
    const body = async (limit = 4096) => readJson(req, limit);

    // 당사자 쪽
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
      return (send(saveVisitReview(requireViewer(req), parts[1], await body(1100000))), true);
    }
    if (parts[0] === "logout" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const t = cookies(req)[PLAY_COOKIE];
      if (t) db.run("DELETE FROM client_sessions WHERE token_hash=?", [sha256(t)]);
      return (send({ ok: true }, 200, undefined, { "Set-Cookie": playCookie("", 0) }), true);
    }
    if (parts[0] === "rounds" && parts.length === 2 && method === "GET")
      return (send(roundView(requireViewer(req), parts[1])), true);
    if (parts[0] === "rounds" && parts[2] === "confirm" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      const v = requireViewer(req);
      return (send(confirm(v, parts[1], await body(8192))), true);
    }

    // 지원자 쪽 (Bearer)
    const worker = () => mobile.requireUser(req, "worker", "지원자만 할 수 있어요.");
    if (parts[0] === "groups" && parts.length === 3 && parts[2] === "participants" && method === "POST") {
      if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
      return (send(inviteGroupGuest(worker().id, parts[1], await body(), origin), 201), true);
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
      db.run("INSERT OR IGNORE INTO play_coordination_reply_reads(message_id,read_at) VALUES(?,?)", [id, nowIso()]);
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
      } else {
        const decision = latestDecision(session.id);
        if (decision?.decision !== "visit") throw httpError(400, "먼저 갈 전시를 정해 주세요.");
        const previous = JSON.parse(db.get("SELECT details FROM play_visit_prep WHERE session_id=?", [session.id])?.details || "{}");
        const key = input.section;
        if (!["attendees", "contact", "checklist", "date"].includes(key) || !Array.isArray(input.values) ||
            input.values.length > 120 || input.values.some((v) => typeof v !== "string" || v.length > 1000))
          throw httpError(400, "방문 준비 내용을 확인해 주세요.");
        const detail = { ...(previous.eventId === decision.event_id ? previous : {}), eventId: decision.event_id, [key]: input.values };
        db.run("INSERT INTO play_visit_prep(session_id,details) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET details=excluded.details",
          [session.id, JSON.stringify(detail)]);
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
    latestVotesForResults,
    sessionOpen,
  };
}

module.exports = { createPlay, sessionOpen };
