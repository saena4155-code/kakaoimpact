"use strict";
const { placeOf, placeKey, mapAccessibility } = require("./accessibility-api");
const { validDate } = require("./core");
const { httpError, readJson, nowIso, todayKST } = require("./http");

const statusValues = ["AVAILABLE", "UNAVAILABLE", "UNKNOWN"];
const scopeOf = (event) => {
  const { venue, address } = placeOf(event.fields);
  return venue && address ? placeKey(venue, address) : "event:" + event.id;
};

function createAccessCommunity(db, mobile) {
  function event(id) {
    const row = db.get("SELECT id,fields FROM events WHERE id=?", [id]);
    if (!row) throw httpError(404, "전시를 찾을 수 없어요.");
    return { id, fields: JSON.parse(row.fields) };
  }

  function visits(workerId) {
    return db.all(
      `SELECT e.id,e.fields,max(d.created_at) AS decided_at
       FROM play_decisions d JOIN events e ON e.id=d.event_id
       WHERE d.created_by=? AND d.decision='visit'
       AND d.id=(SELECT max(later.id) FROM play_decisions later WHERE later.session_id=d.session_id)
       GROUP BY e.id ORDER BY decided_at DESC`,
      [workerId],
    ).map((row) => ({ id: row.id, fields: JSON.parse(row.fields), decidedAt: row.decided_at }));
  }

  function canAnswer(user, scope) {
    return user.role === "worker" && visits(user.id).some((entry) => scopeOf(entry) === scope);
  }

  function threadData(scope, allowed) {
    const posts = db.all(
      "SELECT id,kind,body,visited_on,created_at FROM gw_access_posts WHERE place_key=? AND parent_id IS NULL ORDER BY id DESC LIMIT 50",
      [scope],
    );
    const answers = db.all(
      `SELECT a.id,a.parent_id,a.body,a.visited_on,a.created_at FROM gw_access_posts a
       WHERE a.parent_id IN (
         SELECT id FROM gw_access_posts WHERE place_key=? AND parent_id IS NULL ORDER BY id DESC LIMIT 50
       ) ORDER BY a.id`,
      [scope],
    );
    const byQuestion = new Map();
    for (const answer of answers) {
      if (!byQuestion.has(answer.parent_id)) byQuestion.set(answer.parent_id, []);
      byQuestion.get(answer.parent_id).push(answer);
    }
    return { posts: posts.map((post) => ({ ...post, answers: byQuestion.get(post.id) || [] })), canAnswer: allowed };
  }

  async function route(req, tail, sameOrigin) {
    const user = mobile.requireUser(req);
    if (req.method === "GET" && tail === "visits") {
      if (user.role !== "worker") throw httpError(403, "지원자만 이용할 수 있어요.");
      return { visits: visits(user.id).map((entry) => ({
        id: entry.id, title: entry.fields.title?.value || entry.id, venue: entry.fields.venue?.value || "",
        decidedAt: entry.decidedAt,
        questions: db.get(
          `SELECT count(*) AS n FROM gw_access_posts q WHERE q.place_key=? AND q.kind='question'
           AND NOT EXISTS (SELECT 1 FROM gw_access_posts a WHERE a.parent_id=q.id)`,
          [scopeOf(entry)],
        ).n,
      })) };
    }
    const [encodedId, action, extra] = tail.split("/");
    if (!encodedId || extra) throw httpError(404, "NOT_FOUND");
    const selected = event(decodeURIComponent(encodedId));
    const scope = scopeOf(selected);
    const allowed = canAnswer(user, scope);
    if (req.method === "GET" && !action) return threadData(scope, allowed);
    if (req.method !== "POST" || !["review", "question", "answer", "request"].includes(action))
      throw httpError(404, "NOT_FOUND");
    if (!sameOrigin || user.role !== "worker") throw httpError(403, "지원자 계정으로 등록해 주세요.");
    const input = await readJson(req, 8192, "내용이 너무 길어요.");
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body || body.length > 500) throw httpError(400, "내용을 1~500자로 입력해 주세요.");
    if (action === "request") {
      if (!Object.hasOwn(mapAccessibility(null), input.field) || !statusValues.includes(input.status))
        throw httpError(400, "수정할 시설과 상태를 선택해 주세요.");
      db.run("INSERT INTO gw_access_requests(event_id,field,requested_status,body,created_at) VALUES(?,?,?,?,?)",
        [selected.id, input.field, input.status, body, nowIso()]);
      return { ok: true };
    }
    let parent = null;
    let visitedOn = null;
    if (action === "review" || action === "answer") {
      if (!validDate(input.visitedOn) || input.visitedOn > todayKST()) throw httpError(400, "실제 방문일을 입력해 주세요.");
      visitedOn = input.visitedOn;
    }
    if (action === "answer") {
      if (!allowed) throw httpError(403, "방문을 결정한 장소의 질문에만 답변할 수 있어요.");
      const questionId = Number(input.questionId);
      if (!Number.isSafeInteger(questionId) || questionId <= 0) throw httpError(400, "질문이 올바르지 않아요.");
      parent = db.get("SELECT id FROM gw_access_posts WHERE id=? AND kind='question' AND place_key=?",
        [questionId, scope])?.id;
      if (!parent) throw httpError(404, "질문을 찾을 수 없어요.");
    }
    db.run("INSERT INTO gw_access_posts(place_key,kind,parent_id,body,visited_on,created_at) VALUES(?,?,?,?,?,?)",
      [scope, action, parent, body, visitedOn, nowIso()]);
    return threadData(scope, allowed);
  }

  return { route };
}

module.exports = { createAccessCommunity };
