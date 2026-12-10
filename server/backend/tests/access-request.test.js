"use strict";
// 지원자의 편의시설 정보 수정 요청: 설명은 선택, 증빙 사진은 최대 3장, 관리자 목록에 사진 주소가 실린다.
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { openDatabase } = require("../database");
const { createMedia } = require("../media");
const { createAccessCommunity } = require("../access-community");
const { handleAdminRoute } = require("../../../admin/backend/routes");

const png = "data:image/png;base64," + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).toString("base64");

function setup() {
  const db = openDatabase(":memory:");
  db.run("INSERT INTO events(id,seq,fields,created) VALUES('ev','ev',?,'fixture')", [JSON.stringify({ title: { value: "테스트 전시" } })]);
  const worker = { id: "worker-1", role: "worker" };
  const mobile = { requireUser: () => worker };
  const community = createAccessCommunity(db, mobile, createMedia(db));
  const send = (body) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = "POST";
    req.url = "/api/ut/access-community/ev/request";
    req.headers = { "content-type": "application/json" };
    return community.route(req, "ev/request", true);
  };
  return { db, send };
}

test("정보 수정 요청은 설명 없이도 보내고 증빙 사진을 함께 저장한다", async () => {
  const { db, send } = setup();
  try {
    await send({ field: "wheelchairRental", status: "AVAILABLE", body: "", photos: [png, png] });
    const request = db.get("SELECT * FROM gw_access_requests");
    assert.equal(request.body, "");
    assert.equal(request.requester_id, "worker-1");
    const photos = db.all("SELECT position FROM gw_access_request_photos WHERE request_id=? ORDER BY position", [request.id]);
    assert.deepEqual(photos.map((row) => row.position), [0, 1]);

    await assert.rejects(send({ field: "wheelchairRental", status: "AVAILABLE", photos: [png, png, png, png] }), /최대 3장/);
    await assert.rejects(send({ field: "nope", status: "AVAILABLE" }), /시설과 상태/);
    await assert.rejects(send({ field: "wheelchairRental", status: "AVAILABLE", body: "가".repeat(501) }), /1~500자/);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_access_requests").n, 1);

    // 관리자 '접근성 수정 요청' 목록에 사진이 실린다(예전 data URL은 그대로, 새 사진은 /media/<id>).
    let sent;
    await handleAdminRoute({ req: { method: "GET", headers: {} }, u: new URL("http://localhost/api/super-admin/accessibility-requests"),
      send: (body) => { sent = body; } }, { valid: () => true }, db);
    assert.equal(sent.total, 1);
    assert.equal(sent.items[0].photos.length, 2);
    assert.equal(sent.items[0].title, "테스트 전시");

    // 요청이 지워지면 사진도 같이 지워진다.
    db.run("DELETE FROM gw_access_requests");
    assert.equal(db.get("SELECT count(*) AS n FROM gw_access_request_photos").n, 0);
  } finally {
    db.close?.();
  }
});
