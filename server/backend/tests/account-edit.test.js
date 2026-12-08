"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { randomInt } = require("node:crypto");
const { openDatabase } = require("../database");
const { createMobileAuth } = require("../mobile-auth");
const { passwordHash } = require("../auth");

const timestamp = "2026-01-01T00:00:00.000Z";
const makePassword = () => `abcd${randomInt(100, 999)}!`;

test("worker edits name and password after checking the current password", async () => {
  const db = openDatabase(":memory:");
  try {
    const current = makePassword();
    const id = "11111111-1111-4111-8111-111111111111";
    db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", [id, "boss", "원래이름", await passwordHash(current), "worker", timestamp]);
    const mobile = createMobileAuth(db, { authLimit: () => true });
    const me = () => db.get("SELECT * FROM mobile_users WHERE id=?", [id]);
    const token = mobile.startSession(me()).token;
    const other = mobile.startSession(me()).token;
    const call = (action, method, body, sameOrigin = true) => {
      const req = Readable.from([Buffer.from(JSON.stringify(body))]);
      req.method = method;
      req.headers = { authorization: "Bearer " + token, "content-type": "application/json" };
      let sent;
      return mobile.route({ req, u: new URL("http://localhost/api/mobile/" + action), sameOrigin, send: (body) => { sent = body; } }).then(() => sent);
    };

    await assert.rejects(call("password-check", "POST", { password: current }, false), /같은 서비스/);
    await assert.rejects(call("password-check", "POST", { password: current + "x" }), /올바르지/);
    assert.deepEqual(await call("password-check", "POST", { password: current }), { ok: true });

    const next = current + "a";
    await assert.rejects(call("account", "PUT", {
      currentPassword: current + "x", nickname: "새이름", newPassword: next, newPasswordAgain: next,
    }), { message: "현재 비밀번호가 일치하지 않습니다." });
    await assert.rejects(call("account", "PUT", {
      currentPassword: current, nickname: "새이름", newPassword: next, newPasswordAgain: next + "x",
    }), { message: "새 비밀번호가 일치하지 않습니다." });
    assert.deepEqual(await call("password-check", "POST", { password: current }), { ok: true });
    await assert.rejects(call("account", "PUT", { currentPassword: current, nickname: "새" }), /2~24자/);
    assert.equal(me().nickname, "원래이름");

    const nameOnly = await call("account", "PUT", { currentPassword: current, nickname: "  새 이름  ", newPassword: "" });
    assert.equal(nameOnly.user.nickname, "새 이름");
    assert.equal(nameOnly.passwordChanged, false);
    assert.equal(db.get("SELECT COUNT(*) AS n FROM mobile_sessions").n, 2);

    const both = await call("account", "PUT", {
      currentPassword: current, nickname: "바뀐 이름", newPassword: next, newPasswordAgain: next,
    });
    assert.equal(both.user.nickname, "바뀐 이름");
    assert.equal(both.passwordChanged, true);
    assert.equal(db.get("SELECT COUNT(*) AS n FROM mobile_sessions").n, 1, "다른 기기 로그인은 끝난다");
    assert.ok(other);
    await assert.rejects(call("password-check", "POST", { password: current }), /올바르지/);
    assert.deepEqual(await call("password-check", "POST", { password: next }), { ok: true });
  } finally {
    db.close();
  }
});

test("participants cannot use the worker account edit", async () => {
  const db = openDatabase(":memory:");
  try {
    const id = "33333333-3333-4333-8333-333333333333";
    db.run("INSERT INTO mobile_users(id,username,nickname,password_hash,role,created_at) VALUES(?,?,?,?,?,?)", [id, "person", "참여자", "oauth-only", "participant", timestamp]);
    const mobile = createMobileAuth(db, { authLimit: () => true });
    const token = mobile.startSession(db.get("SELECT * FROM mobile_users WHERE id=?", [id])).token;
    const req = Readable.from([Buffer.from(JSON.stringify({ nickname: "바꾼이름" }))]);
    req.method = "PUT";
    req.headers = { authorization: "Bearer " + token, "content-type": "application/json" };
    await assert.rejects(mobile.route({ req, u: new URL("http://localhost/api/mobile/account"), sameOrigin: true, send: () => {} }), /권한/);
  } finally {
    db.close();
  }
});
