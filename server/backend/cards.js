"use strict";
// 쉬운 카드 데이터.
// - snapshot(): 투표(세션)를 열 때 지원자의 쉬운 설명·사진을 세션 전용 테이블로 복사한다.
//   이후 지원자가 설명을 고쳐도 이미 보낸 카드는 바뀌지 않는다.
// - card(): 세션 안의 전시 하나를 참여자 화면용 카드 JSON으로 만든다(/api/ut/join, /api/play 공용).
const { httpError } = require("./http");
const { publicUrl } = require("./media");

const imageOf = (fields) => fields.image?.value || fields.poster?.value || fields.thumbnail?.value || "";

function createCards(db, events) {
  // 사진 칸의 "media:<id>"는 응답에서 "/media/<id>" 주소가 된다. 복사(snapshot)는 저장된 값 그대로 한다.
  const workerExplanation = (workerId, eventId) =>
    db
      .get("SELECT explanation FROM gw_worker_explanations WHERE event_id=? AND worker_id=?", [eventId, workerId])
      ?.explanation?.trim() || "";

  // 모든 전시에 쉬운 설명이 있어야 카드를 보낼 수 있다.
  function requireExplanations(workerId, eventIds) {
    const texts = eventIds.map((eventId) => ({ eventId, text: workerExplanation(workerId, eventId) }));
    if (texts.some((x) => !x.text))
      throw httpError(400, "선택한 모든 전시에 쉬운 설명을 작성하고 저장한 뒤 참여 코드를 만들어 주세요.");
    return texts;
  }

  // 트랜잭션 안에서 호출한다. 이미 복사된 전시는 건너뛴다(새 라운드에서 기존 후보를 다시 쓸 때).
  function snapshot(workerId, sessionId, eventIds) {
    for (const { eventId, text } of requireExplanations(workerId, eventIds)) {
      if (db.get("SELECT 1 AS x FROM gw_session_explanations WHERE session_id=? AND event_id=?", [sessionId, eventId]))
        continue;
      db.run("INSERT INTO gw_session_explanations(session_id,event_id,explanation) VALUES(?,?,?)", [
        sessionId,
        eventId,
        text,
      ]);
      const photo = db.get("SELECT image_data FROM gw_worker_photos WHERE worker_id=? AND event_id=?", [
        workerId,
        eventId,
      ]);
      if (photo)
        db.run("INSERT INTO gw_session_photos(session_id,event_id,image_data) VALUES(?,?,?)", [
          sessionId,
          eventId,
          photo.image_data,
        ]);
      const gallery = db.all(
        "SELECT position,image_data FROM gw_worker_photo_gallery WHERE worker_id=? AND event_id=? ORDER BY position",
        [workerId, eventId],
      );
      const setting = db.get("SELECT include_original FROM gw_worker_photo_settings WHERE worker_id=? AND event_id=?", [
        workerId,
        eventId,
      ]);
      const includeOriginal = (!gallery.length && !photo) || setting?.include_original !== 0;
      db.run("INSERT INTO gw_session_photo_settings(session_id,event_id,include_original) VALUES(?,?,?)", [
        sessionId,
        eventId,
        includeOriginal ? 1 : 0,
      ]);
      for (const g of gallery)
        db.run("INSERT INTO gw_session_photo_gallery(session_id,event_id,position,image_data) VALUES(?,?,?,?)", [
          sessionId,
          eventId,
          g.position,
          g.image_data,
        ]);
    }
  }

  function photos(sessionId, eventId, fields) {
    const gallery = db
      .all("SELECT image_data FROM gw_session_photo_gallery WHERE session_id=? AND event_id=? ORDER BY position", [
        sessionId,
        eventId,
      ])
      .map((x) => x.image_data);
    const single = db.get("SELECT image_data FROM gw_session_photos WHERE session_id=? AND event_id=?", [
      sessionId,
      eventId,
    ])?.image_data;
    const extra = (gallery.length ? gallery : [single].filter(Boolean)).map(publicUrl);
    const original = imageOf(fields);
    if (!extra.length) return [original].filter(Boolean);
    const setting = db.get("SELECT include_original FROM gw_session_photo_settings WHERE session_id=? AND event_id=?", [
      sessionId,
      eventId,
    ]);
    return setting?.include_original === 0 ? extra : [original, ...extra].filter(Boolean);
  }

  // 카드 세트 JSON 한 장. (A 라인의 승인된 카드 데이터가 생기면 이 함수만 바꾸면 된다.)
  function card(sessionId, eventId) {
    const e = events.brief(eventId);
    const f = (k) => e.fields[k]?.value || "";
    const list = photos(sessionId, eventId, e.fields);
    return {
      id: eventId,
      title: f("title") || eventId,
      venue: f("venue"),
      period: f("start") && f("end") ? `${f("start")} ~ ${f("end")}` : "",
      hours: f("hours"),
      address: f("address"),
      photos: list,
      easyExplanation:
        db.get("SELECT explanation FROM gw_session_explanations WHERE session_id=? AND event_id=?", [
          sessionId,
          eventId,
        ])?.explanation || "",
    };
  }

  // 예전 /api/ut/join 응답 모양(Expo 앱·기존 화면 호환)
  function legacyCard(sessionId, eventId) {
    const c = card(sessionId, eventId);
    return {
      id: c.id,
      photos: c.photos,
      fields: {
        title: { value: c.title },
        image: { value: c.photos[0] || "" },
        poster: { value: "" },
        thumbnail: { value: "" },
        imageUrl: { value: "" },
        img: { value: "" },
        photo: { value: "" },
      },
      easyExplanation: c.easyExplanation,
    };
  }

  // 결과 화면용 썸네일
  function thumb(sessionId, eventId) {
    const e = events.brief(eventId);
    const single = db.get("SELECT image_data FROM gw_session_photos WHERE session_id=? AND event_id=?", [
      sessionId,
      eventId,
    ])?.image_data;
    return {
      id: eventId, title: e.fields.title?.value || eventId, image: publicUrl(single) || imageOf(e.fields),
      venue: e.fields.venue?.value || "", period: [e.fields.start?.value, e.fields.end?.value].filter(Boolean).join(" ~ "),
    };
  }

  return { workerExplanation, requireExplanations, snapshot, card, legacyCard, thumb };
}

module.exports = { createCards };
