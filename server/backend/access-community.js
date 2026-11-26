"use strict";
const { placeOf, placeKey, mapAccessibility } = require("./accessibility-api");
const { validDate } = require("./core");
const { httpError, readJson, nowIso, todayKST } = require("./http");

const statusValues = ["AVAILABLE", "UNAVAILABLE", "UNKNOWN"];
const photoPattern = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const photoLimit = 350000;
const scopeOf = (event) => {
  const { venue, address } = placeOf(event.fields);
  return venue && address ? placeKey(venue, address) : "event:" + event.id;
};

const presence = ["있음", "없음", "확인하지 못함"];
const usability = ["이용 가능", "이용 어려움", "이용 불가", "확인하지 못함"];
const intensity = ["낮음", "보통", "높음", "확인하지 못함"];
const methods = ["현장 방문", "전화 문의", "공식 홈페이지", "공공데이터"];
const fields = [
  ["장애인 출입구", presence],
  ["휠체어 접근", usability], ["경사로", presence], ["경사로 이용", usability],
  ["출입구 단차", presence], ["엘리베이터", usability], ["장애인 주차장", usability],
  ["장애인 화장실", presence], ["방문 당일 화장실 이용", usability, true],
  ["화장실 접근", usability], ["소음", intensity, true], ["혼잡도", intensity, true],
  ["조명 밝기", intensity, true], ["휴식 공간", presence], ["쉬운 안내문", presence, true],
  ["음성 안내", presence, true], ["단체 관람", usability, true], ["지원자 동행", usability, true],
  ["기타 현장 특이사항", ["기록함", "확인하지 못함"], true],
];

function createAccessCommunity(db, mobile) {
  function event(id) {
    const row = db.get("SELECT id,fields FROM events WHERE id=?", [id]);
    if (!row) throw httpError(404, "전시를 찾을 수 없어요.");
    return { id, fields: JSON.parse(row.fields) };
  }

  function visits(workerId) {
    const rows = db.all(
      `SELECT e.id,e.fields,d.created_at AS decided_at,p.details
       FROM play_decisions d JOIN events e ON e.id=d.event_id
       LEFT JOIN play_visit_prep p ON p.session_id=d.session_id
       WHERE d.created_by=? AND d.decision='visit'
       AND d.id=(SELECT max(later.id) FROM play_decisions later WHERE later.session_id=d.session_id)
       ORDER BY decided_at DESC, d.id DESC`,
      [workerId],
    );
    const entries = new Map();
    for (const row of rows) {
      const plan = JSON.parse(row.details || "{}");
      const status = plan.eventId === row.id ? plan.status || "planned" : "planned";
      const key = row.id + ":" + status;
      if (!entries.has(key)) entries.set(key, { id: row.id, fields: JSON.parse(row.fields), decidedAt: row.decided_at, status });
    }
    return [...entries.values()];
  }

  function canAnswer(user, scope) {
    return user.role === "worker" && visits(user.id).some((entry) => scopeOf(entry) === scope);
  }

  function threadData(scope, allowed, user, eventId) {
    const posts = db.all(
      `SELECT p.id,p.kind,p.body,p.visited_on,p.created_at,
        (p.author_id=?) AS own,
        (SELECT count(*) FROM gw_access_review_photos WHERE post_id=p.id) AS photo_count
       FROM gw_access_posts p WHERE p.place_key=? AND p.parent_id IS NULL ORDER BY p.id DESC LIMIT 50`,
      [user.id, scope],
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
    const requests = user.role === "worker" ? db.all(
      `SELECT id,field,requested_status,body,created_at,resolved_at,rejected_at FROM gw_access_requests
       WHERE event_id=? AND requester_id=? ORDER BY id DESC`, [eventId, user.id],
    ) : [];
    const observations = user.role === "worker" ? {
      fields, methods,
      activities: db.all(`SELECT d.session_id,d.created_at FROM play_decisions d
        WHERE d.created_by=? AND d.event_id=? AND d.decision='visit'
        AND d.id=(SELECT max(id) FROM play_decisions WHERE session_id=d.session_id) ORDER BY d.id DESC`, [user.id,eventId]),
      items: db.all("SELECT field,result,method,notes,observed_at,institution_id,visit_session_id FROM gw_access_observations WHERE worker_id=? AND place_key IN (?,?) ORDER BY id DESC LIMIT 50",
        [user.id, scope, "event:" + eventId]),
    } : null;
    return { observations, posts: posts.map((post) => ({ ...post, answers: byQuestion.get(post.id) || [] })), canAnswer: allowed, requests };
  }

  function reviewPhotos(input) {
    const photos = input.photos ?? [];
    if (!Array.isArray(photos) || photos.length > 3 ||
        photos.some((photo) => typeof photo !== "string" || photo.length > photoLimit || !photoPattern.test(photo)))
      throw httpError(400, "후기 사진은 JPG, PNG, WebP로 최대 3장까지 등록할 수 있어요.");
    return photos;
  }

  function replacePhotos(id, photos) {
    db.run("DELETE FROM gw_access_review_photos WHERE post_id=?", [id]);
    photos.forEach((data, position) =>
      db.run("INSERT INTO gw_access_review_photos(post_id,position,data) VALUES(?,?,?)", [id, position, data]));
  }

  async function route(req, tail, sameOrigin) {
    const user = mobile.requireUser(req);
    if (req.method === "POST" && tail.endsWith("/observation")) {
      if (!sameOrigin || user.role !== "worker") throw httpError(403, "지원자만 현장 확인을 기록할 수 있어요.");
      const exhibition = event(decodeURIComponent(tail.slice(0, -"/observation".length)));
      const input = await readJson(req, 4096);
      const field = fields.find(([name]) => name === input.field);
      const notes = typeof input.notes === "string" ? input.notes.trim() : "";
      if (!field?.[1].includes(input.result) || !methods.includes(input.method) || notes.length > 500)
        throw httpError(400, "항목, 확인 결과와 확인 방법을 확인해 주세요.");
      const observedAt = nowIso();
      const scope = field[2] ? "event:" + exhibition.id : scopeOf(exhibition);
      const activity = typeof input.activity === "string" ? input.activity : "";
      if (activity && !db.get(`SELECT 1 FROM play_decisions WHERE session_id=? AND created_by=? AND event_id=? AND decision='visit'
        AND id=(SELECT max(id) FROM play_decisions WHERE session_id=?)`, [activity,user.id,exhibition.id,activity]))
        throw httpError(404, "담당 방문 활동을 찾을 수 없어요.");
      const institution = db.get("SELECT institution_id FROM links WHERE event_id=?", [exhibition.id]);
      db.run("INSERT INTO gw_access_observations(worker_id,place_key,event_id,field,result,method,notes,observed_at,updated_at,institution_id,visit_session_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        [user.id, scope, exhibition.id, field[0], input.result, input.method, notes, observedAt, observedAt, institution?.institution_id || null, activity || null]);
      return threadData(scopeOf(exhibition), canAnswer(user, scopeOf(exhibition)), user, exhibition.id);
    }
    if (req.method === "GET" && tail === "visits") {
      if (user.role !== "worker") throw httpError(403, "지원자만 이용할 수 있어요.");
      return { visits: visits(user.id).map((entry) => ({
        id: entry.id, title: entry.fields.title?.value || entry.id, venue: entry.fields.venue?.value || "",
        decidedAt: entry.decidedAt,
        status: entry.status,
        questions: db.get(
          `SELECT count(*) AS n FROM gw_access_posts q WHERE q.place_key=? AND q.kind='question'
           AND NOT EXISTS (SELECT 1 FROM gw_access_posts a WHERE a.parent_id=q.id)`,
          [scopeOf(entry)],
        ).n,
      })) };
    }
    const [encodedId, action, postId, ...extra] = tail.split("/");
    if (!encodedId || extra.length || (postId && !["review", "question"].includes(action))) throw httpError(404, "NOT_FOUND");
    const selected = event(decodeURIComponent(encodedId));
    const scope = scopeOf(selected);
    const allowed = canAnswer(user, scope);
    const data = () => threadData(scope, allowed, user, selected.id);
    if (req.method === "GET" && !action) return data();
    let post = null;
    const postName = action === "question" ? "질문" : "후기";
    if (postId) {
      const id = Number(postId);
      if (!Number.isSafeInteger(id) || id <= 0) throw httpError(404, `${postName}을 찾을 수 없어요.`);
      post = db.get("SELECT id,author_id FROM gw_access_posts WHERE id=? AND kind=? AND place_key=?", [id, action, scope]);
      if (!post) throw httpError(404, `${postName}을 찾을 수 없어요.`);
      if (req.method === "GET" && action === "review")
        return { photos: db.all("SELECT data FROM gw_access_review_photos WHERE post_id=? ORDER BY position", [id]).map((row) => row.data) };
    }
    if (!(post ? ["PUT", "DELETE"].includes(req.method) : req.method === "POST") ||
        !["review", "question", "answer", "request"].includes(action))
      throw httpError(404, "NOT_FOUND");
    if (!sameOrigin || user.role !== "worker") throw httpError(403, "지원자 계정으로 등록해 주세요.");
    if (post && post.author_id !== user.id) throw httpError(403, `내 ${postName}만 수정하거나 삭제할 수 있어요.`);
    if (req.method === "DELETE") {
      db.tx(() => {
        if (action === "question") db.run("DELETE FROM gw_access_posts WHERE parent_id=?", [post.id]);
        db.run("DELETE FROM gw_access_posts WHERE id=? AND author_id=?", [post.id, user.id]);
      });
      return data();
    }
    const input = await readJson(req, action === "review" ? photoLimit * 3 + 8192 : 8192, "내용이나 사진 용량이 너무 커요.");
    const body = typeof input.body === "string" ? input.body.trim() : "";
    if (!body || body.length > 500) throw httpError(400, "내용을 1~500자로 입력해 주세요.");
    if (action === "request") {
      if (!Object.hasOwn(mapAccessibility(null), input.field) || !statusValues.includes(input.status))
        throw httpError(400, "수정할 시설과 상태를 선택해 주세요.");
      db.run("INSERT INTO gw_access_requests(event_id,field,requested_status,body,created_at,requester_id) VALUES(?,?,?,?,?,?)",
        [selected.id, input.field, input.status, body, nowIso(), user.id]);
      return data();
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
    db.tx(() => {
      if (post) {
        const changed = db.run("UPDATE gw_access_posts SET body=?,visited_on=? WHERE id=? AND author_id=?",
          [body, visitedOn, post.id, user.id]);
        if (!changed.changes) throw httpError(404, `${postName}을 찾을 수 없어요.`);
        if (action === "review" && Object.hasOwn(input, "photos")) replacePhotos(post.id, reviewPhotos(input));
      } else {
        const { lastInsertRowid } = db.run(
          "INSERT INTO gw_access_posts(place_key,kind,parent_id,body,visited_on,created_at,author_id) VALUES(?,?,?,?,?,?,?)",
          [scope, action, parent, body, visitedOn, nowIso(), user.id],
        );
        if (action === "review") replacePhotos(lastInsertRowid, reviewPhotos(input));
      }
    });
    return data();
  }

  return { route };
}

module.exports = { createAccessCommunity };
