"use strict";
const { placeOf, placeKey, mapAccessibility } = require("./accessibility-api");
const { validDate } = require("./core");
const { httpError, readJson, nowIso, todayKST } = require("./http");
const { publicUrl } = require("./media");

const statusValues = ["AVAILABLE", "UNAVAILABLE", "UNKNOWN"];
const photoPattern = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const photoLimit = 350000;
const scopeOf = (event) => {
  const { venue, address } = placeOf(event.fields);
  return venue && address ? placeKey(venue, address) : "event:" + event.id;
};

function createAccessCommunity(db, mobile, media) {
  function event(id) {
    const row = db.get("SELECT id,fields FROM events WHERE id=?", [id]);
    if (!row) throw httpError(404, "전시를 찾을 수 없어요.");
    return { id, fields: JSON.parse(row.fields) };
  }

  function visits(workerId, groupId = null) {
    const rows = db.all(
      `SELECT e.id,e.fields,d.session_id,s.title AS session_title,d.created_at AS decided_at,p.details
       FROM play_decisions d JOIN events e ON e.id=d.event_id
       JOIN ut_sessions s ON s.id=d.session_id
       LEFT JOIN ut_groups g ON g.id=s.group_id
       LEFT JOIN play_visit_prep p ON p.session_id=d.session_id
       WHERE d.created_by=? AND d.decision='visit' AND g.deleted_at IS NULL
       AND (? IS NULL OR s.group_id=?)
       AND d.id=(SELECT max(later.id) FROM play_decisions later WHERE later.session_id=d.session_id)
       ORDER BY decided_at DESC, d.id DESC`,
      [workerId, groupId, groupId],
    );
    const entries = new Map();
    for (const row of rows) {
      const plan = JSON.parse(row.details || "{}");
      const status = plan.eventId === row.id ? plan.status || "planned" : "planned";
      const key = groupId ? row.session_id : row.id + ":" + status;
      const visitDate = plan.eventId === row.id ? plan.actualDate || plan.date?.[0] || "" : "";
      if (groupId && (status === "cancelled" || (status !== "completed" && (!visitDate || visitDate >= todayKST())))) continue;
      if (!entries.has(key)) entries.set(key, { id: row.id, fields: JSON.parse(row.fields), sessionId: row.session_id, sessionTitle: row.session_title || "", decidedAt: row.decided_at, visitDate, status });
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
    return { posts: posts.map((post) => ({ ...post, answers: byQuestion.get(post.id) || [] })), canAnswer: allowed, requests };
  }

  // 새 앱은 "media:<id>"(또는 다시 보내는 "/media/<id>")를, 예전 앱은 data URL을 보낸다.
  async function reviewPhotos(input, user, name = "후기 사진") {
    const photos = input.photos ?? [];
    const invalid = () => httpError(400, `${name}은 JPG, PNG, WebP로 최대 3장까지 등록할 수 있어요.`);
    if (!Array.isArray(photos) || photos.length > 3) throw invalid();
    return media.accept(photos, { owners: ["user:" + user.id], kind: "access",
      legacy: (photo) => photo.length <= photoLimit && photoPattern.test(photo) }).catch(() => { throw invalid(); });
  }

  function replacePhotos(id, photos) {
    db.run("DELETE FROM gw_access_review_photos WHERE post_id=?", [id]);
    photos.forEach((data, position) =>
      db.run("INSERT INTO gw_access_review_photos(post_id,position,data) VALUES(?,?,?)", [id, position, data]));
  }

  async function route(req, tail, sameOrigin) {
    const user = mobile.requireUser(req);
    if (req.method === "GET" && tail === "visits") {
      if (user.role !== "worker") throw httpError(403, "지원자만 이용할 수 있어요.");
      const groupId = new URL(req.url, "http://localhost").searchParams.get("groupId");
      if (!groupId || !db.get("SELECT id FROM ut_groups WHERE id=? AND worker_id=? AND deleted_at IS NULL", [groupId, user.id]))
        throw httpError(404, "그룹을 찾을 수 없어요.");
      return { visits: visits(user.id, groupId).map((entry) => ({
        id: entry.id, title: entry.fields.title?.value || entry.id, venue: entry.fields.venue?.value || "",
        sessionId: entry.sessionId, sessionTitle: entry.sessionTitle, // 지난 방문 기록에서 지원자가 적은 일정 이름으로 묶어요
        decidedAt: entry.decidedAt,
        visitDate: entry.visitDate,
        image: entry.fields.image?.value || "",
        status: entry.status,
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
        return { photos: db.all("SELECT data FROM gw_access_review_photos WHERE post_id=? ORDER BY position", [id]).map((row) => publicUrl(row.data)) };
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
    const withPhotos = action === "review" || action === "request";
    const input = await readJson(req, withPhotos ? photoLimit * 3 + 8192 : 8192, "내용이나 사진 용량이 너무 커요.");
    const body = typeof input.body === "string" ? input.body.trim() : "";
    // 정보 수정 요청의 설명은 선택이다(시설·상태·증빙 사진만으로도 보낼 수 있다).
    if ((!body && action !== "request") || body.length > 500) throw httpError(400, "내용을 1~500자로 입력해 주세요.");
    if (action === "request") {
      if (!Object.hasOwn(mapAccessibility(null), input.field) || !statusValues.includes(input.status))
        throw httpError(400, "수정할 시설과 상태를 선택해 주세요.");
      const photos = await reviewPhotos(input, user, "증빙 사진");
      db.tx(() => {
        const { lastInsertRowid } = db.run(
          "INSERT INTO gw_access_requests(event_id,field,requested_status,body,created_at,requester_id) VALUES(?,?,?,?,?,?)",
          [selected.id, input.field, input.status, body, nowIso(), user.id]);
        photos.forEach((photo, position) =>
          db.run("INSERT INTO gw_access_request_photos(request_id,position,data) VALUES(?,?,?)", [lastInsertRowid, position, photo]));
      });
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
    const photos = action === "review" && (!post || Object.hasOwn(input, "photos")) ? await reviewPhotos(input, user) : null;
    db.tx(() => {
      if (post) {
        const changed = db.run("UPDATE gw_access_posts SET body=?,visited_on=? WHERE id=? AND author_id=?",
          [body, visitedOn, post.id, user.id]);
        if (!changed.changes) throw httpError(404, `${postName}을 찾을 수 없어요.`);
        if (photos) replacePhotos(post.id, photos);
      } else {
        const { lastInsertRowid } = db.run(
          "INSERT INTO gw_access_posts(place_key,kind,parent_id,body,visited_on,created_at,author_id) VALUES(?,?,?,?,?,?,?)",
          [scope, action, parent, body, visitedOn, nowIso(), user.id],
        );
        if (photos) replacePhotos(lastInsertRowid, photos);
      }
    });
    return data();
  }

  return { route };
}

module.exports = { createAccessCommunity };
