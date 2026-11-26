// B 라인: 링크 진입 → 스티커 일괄 확정 → 결과 요약·조율 → 방문 결정 → 새 라운드
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { handler } = require("../server");
const { config } = require("../config");

const ORIGIN = "http://localhost:" + config.port;

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-play-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  const ids = ["ev-a", "ev-b", "ev-c", "ev-d"];
  ids.forEach((id, i) =>
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [
      id,
      "seq-" + i,
      JSON.stringify({
        title: { value: "전시 " + id },
        genre: { value: "전시" },
        venue: { value: "미술관" },
        image: { value: "https://example.com/" + id + ".jpg" },
      }),
      new Date().toISOString(),
    ]),
  );
  const server = http.createServer(handler(createCore(db), { schedule() {} }, { diagnostics: () => ({}) }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = (method, p, { token, cookie, body, origin = ORIGIN } = {}) =>
    new Promise((resolve, reject) => {
      const headers = { Host: "localhost:" + config.port, Origin: origin };
      if (token) headers.Authorization = "Bearer " + token;
      if (cookie) headers.Cookie = cookie;
      if (body) headers["Content-Type"] = "application/json";
      const r = http.request({ port, method, path: p, headers }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let json = null;
          try {
            json = JSON.parse(data);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, json });
        });
      });
      r.on("error", reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  const done = async () => {
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { db, ids, call, done };
}

async function workerWithSession(t, eventIds = t.ids.slice(0, 3)) {
  const reg = await t.call("POST", "/api/mobile/register", {
    body: { username: "worker1", password: "River123!Stone", nickname: "지원자1", role: "worker" },
  });
  const token = reg.json.token;
  for (const id of t.ids)
    await t.call("POST", "/api/worker/explanations/" + id, { token, body: { text: id + " 쉬운 설명" } });
  const s = await t.call("POST", "/api/ut/sessions", { token, body: { eventIds, durationMinutes: 1440 } });
  assert.equal(s.status, 201);
  return { token, session: s.json };
}

const enter = async (t, url) => {
  const r = await t.call("GET", new URL(url).pathname);
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, "/play");
  const c = r.headers["set-cookie"][0];
  assert.match(c, /^gw_play=[A-Za-z0-9_-]+; HttpOnly; SameSite=Lax; Path=\//);
  return c.split(";")[0];
};

async function registerParticipant(t, username, nickname = username) {
  return t.call("POST", "/api/mobile/register", {
    body: { username, password: "River123!Stone", nickname, role: "participant" },
  });
}

test("링크 진입 → 스티커 일괄 확정(전체 필수, 한 번만) → 홈", async () => {
  const t = await setup();
  try {
    const { token, session } = await workerWithSession(t);
    const add = await t.call("POST", `/api/play/sessions/${session.id}/participants`, {
      token,
      body: { alias: "민지" },
    });
    assert.equal(add.status, 201);
    assert.match(add.json.link.url, /^http:\/\/localhost:\d+\/j\/[A-Za-z0-9_-]{30,}$/);
    // DB에는 코드 원문이 없다
    const code = add.json.link.url.split("/j/")[1];
    assert.equal(t.db.get("SELECT count(*) AS n FROM client_links WHERE token_hash=?", [code]).n, 0);

    // 링크는 여러 번 쓸 수 있다(카톡 인앱 → 기본 브라우저)
    const cookie = await enter(t, add.json.link.url);
    const cookie2 = await enter(t, add.json.link.url);
    assert.notEqual(cookie, cookie2);

    const me = await t.call("GET", "/api/play/me", { cookie });
    assert.equal(me.json.alias, "민지");
    assert.equal(me.json.todo.length, 1);
    const roundId = me.json.todo[0].roundId;

    const round = await t.call("GET", "/api/play/rounds/" + roundId, { cookie });
    assert.equal(round.json.cards.length, 3);
    assert.equal(round.json.cards[0].easyExplanation, "ev-a 쉬운 설명");
    assert.equal(round.json.open, true);
    assert.equal(round.json.confirmed, null);

    // 일부만 붙이면 거부
    const partial = await t.call("POST", `/api/play/rounds/${roundId}/confirm`, {
      cookie,
      body: { answers: [{ eventId: "ev-a", value: "like" }] },
    });
    assert.equal(partial.status, 400);
    // 같은 전시 두 번 → 거부
    const dup = await t.call("POST", `/api/play/rounds/${roundId}/confirm`, {
      cookie,
      body: {
        answers: [
          { eventId: "ev-a", value: "like" },
          { eventId: "ev-a", value: "like" },
          { eventId: "ev-b", value: "like" },
        ],
      },
    });
    assert.equal(dup.status, 400);
    // 다른 사이트에서 → 거부
    const evil = await t.call("POST", `/api/play/rounds/${roundId}/confirm`, {
      cookie,
      origin: "https://evil.example",
      body: { answers: [] },
    });
    assert.equal(evil.status, 403);

    // 좋아요 여러 개도 허용(사진 사이 제한 없음)
    const answers = [
      { eventId: "ev-a", value: "like" },
      { eventId: "ev-b", value: "like" },
      { eventId: "ev-c", value: "unsure" },
    ];
    const ok = await t.call("POST", `/api/play/rounds/${roundId}/confirm`, { cookie, body: { answers } });
    assert.equal(ok.status, 200);
    // 완료 화면에서 스티커를 옮기면 새 제출로 쌓이고, 최신 제출이 유효하다(다른 기기에서도 이어짐)
    const moved = [
      { eventId: "ev-a", value: "unsure" },
      { eventId: "ev-b", value: "like" },
      { eventId: "ev-c", value: "like" },
    ];
    const again = await t.call("POST", `/api/play/rounds/${roundId}/confirm`, {
      cookie: cookie2,
      body: { answers: moved },
    });
    assert.equal(again.status, 200);
    assert.equal(again.json.edits, 1);
    const view = await t.call("GET", "/api/play/rounds/" + roundId, { cookie });
    assert.equal(view.json.confirmed.answers["ev-a"], "unsure");
    assert.equal(view.json.confirmed.edits, 1);
    assert.equal(t.db.get("SELECT count(*) AS n FROM play_responses").n, 6); // 이전 제출도 기록으로 남는다

    // 응답은 추가만: UPDATE·DELETE 금지
    assert.throws(() => t.db.run("UPDATE play_responses SET value='dislike'"), /append-only/);
    assert.throws(() => t.db.run("DELETE FROM play_responses"), /append-only/);

    const after = await t.call("GET", "/api/play/me", { cookie });
    assert.equal(after.json.todo.length, 0);
    assert.equal(after.json.done[0].answers["ev-a"], "unsure");
    assert.equal(after.json.done[0].editable, true);

    // 기기 돌려주기
    const out = await t.call("POST", "/api/play/logout", { cookie });
    assert.match(out.headers["set-cookie"][0], /Max-Age=0/);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).status, 401);
  } finally {
    await t.done();
  }
});

test("결과 요약(좋아요 0개·여러 개) → 방문 결정 → 조율 새 라운드", async () => {
  const t = await setup();
  try {
    const { token, session } = await workerWithSession(t);
    const people = {};
    for (const alias of ["가람", "나래", "다온"]) {
      const add = await t.call("POST", `/api/play/sessions/${session.id}/participants`, { token, body: { alias } });
      people[alias] = await enter(t, add.json.link.url);
    }
    const roundId = (await t.call("GET", "/api/play/me", { cookie: people["가람"] })).json.todo[0].roundId;
    const send = (alias, values) =>
      t.call("POST", `/api/play/rounds/${roundId}/confirm`, {
        cookie: people[alias],
        body: { answers: ["ev-a", "ev-b", "ev-c"].map((eventId, i) => ({ eventId, value: values[i] })) },
      });
    assert.equal((await send("가람", ["like", "like", "dislike"])).status, 200);
    assert.equal((await send("나래", ["unsure", "dislike", "dislike"])).status, 200);

    const sum = await t.call("GET", "/api/play/sessions/" + session.id, { token });
    assert.equal(sum.status, 200);
    assert.equal(sum.json.cases.invited, 3);
    assert.equal(sum.json.cases.responded, 2);
    assert.deepEqual(sum.json.cases.waiting, ["다온"]);
    assert.deepEqual(sum.json.cases.noLike, ["나래"]);
    assert.deepEqual(
      sum.json.cases.multiLike.map((x) => x.alias),
      ["가람"],
    );
    assert.deepEqual(sum.json.cases.likedByAll, []);

    // 예전 결과 화면에도 새 응답이 합쳐져 보인다
    const legacy = await t.call("GET", "/api/ut/results/" + session.id, { token });
    assert.equal(legacy.json.votes.filter((v) => v.nickname === "가람").length, 3);

    // 다른 지원자는 볼 수 없다
    const other = await t.call("POST", "/api/mobile/register", {
      body: { username: "worker2", password: "River123!Stone", nickname: "다른", role: "worker" },
    });
    assert.equal((await t.call("GET", "/api/play/sessions/" + session.id, { token: other.json.token })).status, 404);

    // 결정: 보류는 이유 필수, 방문은 후보 중 하나
    assert.equal(
      (await t.call("POST", `/api/play/sessions/${session.id}/decisions`, { token, body: { decision: "hold" } }))
        .status,
      400,
    );
    assert.equal(
      (
        await t.call("POST", `/api/play/sessions/${session.id}/decisions`, {
          token,
          body: { decision: "visit", eventId: "ev-d" },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await t.call("POST", `/api/play/sessions/${session.id}/decisions`, {
          token,
          body: { decision: "hold", reason: "나래님 의견을 더 들어요" },
        })
      ).status,
      200,
    );

    // 조율: 기존 후보 1개 + 새 후보 1개로 새 라운드
    const nr = await t.call("POST", `/api/play/sessions/${session.id}/rounds`, {
      token,
      body: { eventIds: ["ev-a", "ev-d"], reason: "다른 후보와 섞어서" },
    });
    assert.equal(nr.status, 201);
    assert.equal(nr.json.roundNo, 2);
    // 이전 라운드는 더 이상 보내거나 고칠 수 없고, 새 라운드가 할 일로 다시 뜬다
    assert.equal((await send("다온", ["like", "like", "like"])).status, 409);
    const home = (await t.call("GET", "/api/play/me", { cookie: people["가람"] })).json;
    assert.equal(home.todo[0].roundId, nr.json.roundId);
    assert.equal(home.done.length, 0);
    assert.equal(home.sharedRounds.length, 1);
    const sharedPath = "/api/play/rounds/" + home.sharedRounds[0].roundId + "/results";
    assert.equal((await t.call("GET", sharedPath)).status, 401);
    const shared = await t.call("GET", sharedPath, { cookie: people["가람"] });
    assert.equal(shared.status, 200);
    assert.equal(shared.json.events.length, 3);
    assert.ok(shared.json.events.every((event) => Number.isInteger(event.counts.like)));
    assert.ok(!JSON.stringify(shared.json).includes("가람"));
    const card = (
      await t.call("GET", "/api/play/rounds/" + nr.json.roundId, { cookie: people["가람"] })
    ).json.cards.find((c) => c.id === "ev-d");
    assert.equal(card.easyExplanation, "ev-d 쉬운 설명");

    // 방문 결정 → 당사자 홈 '가기로 한 곳'
    assert.equal(
      (
        await t.call("POST", `/api/play/sessions/${session.id}/decisions`, {
          token,
          body: { decision: "visit", eventId: "ev-d", reason: "" },
        })
      ).status,
      200,
    );
    const visits = (await t.call("GET", "/api/play/me", { cookie: people["나래"] })).json.visits;
    assert.equal(visits[0].event.id, "ev-d");
    const decide = (eventId) => t.call("POST", `/api/play/sessions/${session.id}/decisions`, {
      token, body: { decision: "visit", eventId },
    });
    const beforeRetry = t.db.get("SELECT COUNT(*) AS n FROM play_decisions WHERE session_id=?", [session.id]).n;
    assert.equal((await decide("ev-d")).status, 200);
    assert.equal((await decide("ev-a")).status, 409);
    assert.equal(t.db.get("SELECT COUNT(*) AS n FROM play_decisions WHERE session_id=?", [session.id]).n, beforeRetry);
    const one = await t.call("POST", `/api/play/sessions/${session.id}/rounds`, { token, body: { eventIds: ["ev-a"] } });
    assert.equal(one.status, 201);
    const refreshed = (await t.call("GET", "/api/play/me", { cookie: people["나래"] })).json;
    assert.deepEqual(refreshed.todo.map((item) => [item.roundId, item.count]), [[one.json.roundId, 1]]);
    assert.deepEqual(refreshed.visits, []);
    assert.throws(() => t.db.run("DELETE FROM play_decisions"), /append-only/);
  } finally {
    await t.done();
  }
});

test("조율 메시지와 관람 사진은 해당 참여자에게만 보이고 방문 준비를 저장한다", async () => {
  const t = await setup();
  try {
    const { token, session } = await workerWithSession(t);
    const base = "/api/play/sessions/" + session.id;
    const first = await t.call("POST", base + "/participants", { token, body: { alias: "가람" } });
    const second = await t.call("POST", base + "/participants", { token, body: { alias: "나래" } });
    const cookie = await enter(t, first.json.link.url);
    const otherCookie = await enter(t, second.json.link.url);
    const message = { clientId: first.json.client.id, eventId: "ev-a", message: "이 전시는 어떨까요?" };
    assert.equal((await t.call("POST", base + "/message", { token, body: message })).status, 200);
    assert.deepEqual((await t.call("GET", "/api/play/me", { cookie: otherCookie })).json.messages, []);
    const received = (await t.call("GET", "/api/play/me", { cookie })).json.messages[0];
    assert.equal(received.text, message.message);
    assert.equal(received.readAt, null);
    const read = "/api/play/messages/read";
    const reply = "/api/play/messages/" + received.id + "/reply";
    assert.equal((await t.call("POST", read, { cookie: otherCookie, body: { ids: [received.id] } })).status, 404);
    assert.equal((await t.call("POST", read, { cookie, body: { ids: [received.id] } })).status, 200);
    assert.ok((await t.call("GET", "/api/play/me", { cookie })).json.messages[0].readAt);
    assert.equal((await t.call("POST", reply, { cookie: otherCookie, body: { reply: "like" } })).status, 404);
    assert.equal((await t.call("POST", reply, { cookie, body: { reply: "think" } })).status, 200);
    assert.equal((await t.call("POST", reply, { cookie, body: { reply: "like" } })).status, 409);
    const replies = (await t.call("GET", base, { token })).json.messageReplies;
    assert.deepEqual(replies.map(({ alias, reply }) => [alias, reply]), [["가람", "think"]]);
    assert.equal(replies[0].read_at, null);
    const workerRead = base + "/replies/" + received.id + "/read";
    assert.equal((await t.call("POST", workerRead, { cookie, body: {} })).status, 401);
    assert.equal((await t.call("POST", workerRead, { token, body: {} })).status, 200);
    assert.ok((await t.call("GET", base, { token })).json.messageReplies[0].read_at);

    const review = "/api/play/reviews/" + session.id;
    const data = { eventId: "ev-a", mood: "good", photos: ["data:image/jpeg;base64,/9j/"] };
    assert.equal((await t.call("POST", review, { cookie, body: data })).status, 404);
    assert.equal((await t.call("POST", base + "/decisions", { token, body: { decision: "visit", eventId: "ev-a" } })).status, 200);
    assert.equal((await t.call("POST", review, { cookie, body: data })).status, 200);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).json.memories[0].mood, "good");
    assert.equal((await t.call("GET", review + "?event=ev-a", { cookie: otherCookie })).status, 404);
    assert.deepEqual((await t.call("GET", review + "?event=ev-a", { cookie })).json.photos, data.photos);

    assert.equal((await t.call("POST", base + "/visit-prep", { token, body: { section: "contact", values: ["단체 관람"] } })).status, 200);
    assert.deepEqual((await t.call("GET", base, { token })).json.visitPrep.contact, ["단체 관람"]);
  } finally {
    await t.done();
  }
});

test("만료·잘못된 링크, 참여자 계정 코드 입력도 같은 흐름", async () => {
  const t = await setup();
  try {
    const { token, session } = await workerWithSession(t);
    assert.equal((await t.call("GET", "/j/not-a-real-code-aaaaaaaaaaaa")).headers.location, "/play?link=expired");
    const add = await t.call("POST", `/api/play/sessions/${session.id}/participants`, {
      token,
      body: { alias: "라온" },
    });
    t.db.run("UPDATE client_links SET expires_at=?", [new Date(Date.now() - 1000).toISOString()]);
    assert.equal((await t.call("GET", new URL(add.json.link.url).pathname)).headers.location, "/play?link=expired");
    // 새 링크 다시 발급
    const again = await t.call("POST", `/api/play/clients/${add.json.client.id}/links`, {
      token,
      body: { sessionId: session.id },
    });
    assert.equal(again.status, 201);
    await enter(t, again.json.link.url);

    // 참여자 계정
    const p = await t.call("POST", "/api/mobile/register", {
      body: { username: "part1", password: "River123!Stone", nickname: "바다", role: "participant" },
    });
    const join = await t.call("POST", "/api/ut/join", { token: p.json.token, body: { code: session.code } });
    assert.equal(join.status, 200);
    assert.equal(join.json.events.length, 3); // 예전 응답 모양 유지
    assert.ok(join.json.play.roundId);
    const me = await t.call("GET", "/api/play/me", { token: p.json.token });
    assert.equal(me.json.alias, "바다");
    assert.equal(me.json.todo[0].roundId, join.json.play.roundId);
    // 지원자 토큰으로는 당사자 API를 쓸 수 없다
    assert.equal((await t.call("GET", "/api/play/me", { token })).status, 401);
  } finally {
    await t.done();
  }
});

test("그룹: 초대코드로 가입하면 이후 그룹 투표가 코드 없이 자동으로 보이고, 이전 결과는 남는다", async () => {
  const t = await setup();
  try {
    const reg = await t.call("POST", "/api/mobile/register", {
      body: { username: "worker1", password: "River123!Stone", nickname: "지원자1", role: "worker" },
    });
    const token = reg.json.token;
    for (const id of t.ids)
      await t.call("POST", "/api/worker/explanations/" + id, { token, body: { text: id + " 쉬운 설명" } });
    // 이름 없는 그룹은 만들 수 없다
    assert.equal((await t.call("POST", "/api/ut/groups", { token, body: { name: " " } })).status, 400);
    const g = await t.call("POST", "/api/ut/groups", { token, body: { name: "햇살반" } });
    assert.equal(g.status, 201);
    assert.match(g.json.code, /^[A-F0-9]{6}$/);

    const p = await t.call("POST", "/api/mobile/register", {
      body: { username: "part1", password: "River123!Stone", nickname: "바다", role: "participant" },
    });
    const pt = p.json.token;
    // 참여자는 그룹을 만들 수 없다
    assert.equal((await t.call("POST", "/api/ut/groups", { token: pt, body: { name: "x" } })).status, 403);
    const join = await t.call("POST", "/api/ut/join", { token: pt, body: { code: g.json.code.toLowerCase() } });
    assert.equal(join.status, 200);
    assert.equal(join.json.group.name, "햇살반");
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: pt })).json.items.map((x) => x.name), ["햇살반"]);
    assert.equal((await t.call("GET", "/api/ut/groups", { token })).json.items[0].memberCount, 1);

    // 그룹으로 연 투표 두 개: 참여코드 없이 자동으로 할 일에 뜬다
    const s1 = await t.call("POST", "/api/ut/sessions", {
      token,
      body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: g.json.id },
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.json.memberCount, 1);
    let me = await t.call("GET", "/api/play/me", { token: pt });
    assert.deepEqual(me.json.groups, ["햇살반"]);
    assert.equal(me.json.todo.length, 1);
    const r1 = me.json.todo[0].roundId;
    const answers = t.ids.slice(0, 2).map((eventId) => ({ eventId, value: "like" }));
    assert.equal((await t.call("POST", `/api/play/rounds/${r1}/confirm`, { token: pt, body: { answers } })).status, 200);

    const s2 = await t.call("POST", "/api/ut/sessions", {
      token,
      body: { eventIds: t.ids.slice(2, 4), durationMinutes: 1440, groupId: g.json.id },
    });
    me = await t.call("GET", "/api/play/me", { token: pt });
    assert.equal(me.json.todo.length, 1);
    assert.equal(me.json.todo[0].sessionId, s2.json.id);
    assert.equal(me.json.done[0].sessionId, s1.json.id); // 이전 응답은 그대로 남는다
    const res1 = await t.call("GET", "/api/ut/results/" + s1.json.id, { token });
    assert.equal(res1.json.groupName, "햇살반");
    assert.equal(res1.json.votes.length, 2);

    // 계정 없이 개인 링크로 초대된 참여자는 해당 그룹 투표만 고를 수 있다.
    const guest = await t.call("POST", `/api/play/sessions/${s1.json.id}/participants`, {
      token, body: { alias: "개인 링크 참여자" },
    });
    const guestCookie = await enter(t, guest.json.link.url);
    const guestHome = (await t.call("GET", "/api/play/me", { cookie: guestCookie })).json;
    assert.deepEqual(guestHome.todo.map((item) => item.roundId), [r1]);
    assert.equal((await t.call("GET", `/api/play/rounds/${r1}`, { cookie: guestCookie })).json.open, true);
    assert.equal((await t.call("GET", `/api/play/rounds/${me.json.todo[0].roundId}`, { cookie: guestCookie })).status, 404);
    assert.equal((await t.call("POST", `/api/play/rounds/${r1}/confirm`, { cookie: guestCookie, body: { answers } })).status, 200);

    // 나중에 들어온 참여자는 진행 중인 그룹 투표에 바로 초대된다
    const p2 = await registerParticipant(t, "part2", "하늘");
    await t.call("POST", "/api/ut/join", { token: p2.json.token, body: { code: g.json.code } });
    assert.equal((await t.call("GET", "/api/play/me", { token: p2.json.token })).json.todo.length, 2);

    const inviteGroupPath = `/api/play/groups/${g.json.id}/participants`;
    const groupGuest = await t.call("POST", inviteGroupPath, { token, body: { alias: "그룹 링크 참여자" } });
    assert.equal(groupGuest.status, 201);
    const groupCookie = await enter(t, groupGuest.json.link.url);
    const groupHome = () => t.call("GET", "/api/play/me", { cookie: groupCookie });
    assert.deepEqual((await groupHome()).json.groups, ["햇살반"]);
    assert.equal((await groupHome()).json.todo.length, 2);
    const next = await t.call("POST", "/api/ut/sessions", {
      token, body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: g.json.id },
    });
    assert.ok((await groupHome()).json.todo.some((item) => item.sessionId === next.json.id));
    const renewal = await t.call("POST", inviteGroupPath, { token, body: { clientId: groupGuest.json.client.id } });
    assert.equal(renewal.json.client.id, groupGuest.json.client.id);
    assert.notEqual(renewal.json.link.url, groupGuest.json.link.url);

    const group = (await t.call("GET", "/api/ut/groups", { token })).json.items[0];
    const recipient = group.members.find((member) => member.nickname === "바다");
    const restricted = await t.call("POST", "/api/ut/sessions", {
      token, body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: group.id, recipientIds: [recipient.clientId] },
    });
    assert.equal(restricted.status, 201);
    assert.equal(restricted.json.memberCount, 1);
    assert.ok((await t.call("GET", "/api/play/me", { token: pt })).json.todo.some((item) => item.sessionId === restricted.json.id));
    assert.ok(!(await t.call("GET", "/api/play/me", { token: p2.json.token })).json.todo.some((item) => item.sessionId === restricted.json.id));
    assert.equal((await t.call("POST", "/api/ut/join", { token: p2.json.token, body: { code: restricted.json.code } })).status, 403);

    // 다른 지원자의 그룹으로는 투표를 열 수 없다
    const other = await t.call("POST", "/api/mobile/register", {
      body: { username: "worker2", password: "River123!Stone", nickname: "다른", role: "worker" },
    });
    const bad = await t.call("POST", "/api/ut/sessions", {
      token: other.json.token,
      body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: g.json.id },
    });
    assert.equal(bad.status, 404);
    assert.equal((await t.call("POST", inviteGroupPath, { token: other.json.token, body: { alias: "다른 사람" } })).status, 404);
  } finally {
    await t.done();
  }
});

test("그룹: 참여자 직접 해제는 차단하고 지원자 삭제 뒤에도 이전 기록은 남는다", async () => {
  const t = await setup();
  try {
    const reg = await t.call("POST", "/api/mobile/register", {
      body: { username: "worker1", password: "River123!Stone", nickname: "지원자1", role: "worker" },
    });
    const token = reg.json.token;
    for (const id of t.ids)
      await t.call("POST", "/api/worker/explanations/" + id, { token, body: { text: id + " 쉬운 설명" } });
    const g = (await t.call("POST", "/api/ut/groups", { token, body: { name: "햇살반" } })).json;
    const join = async (username) => {
      const p = await t.call("POST", "/api/mobile/register", {
        body: { username, password: "River123!Stone", nickname: username, role: "participant" },
      });
      await t.call("POST", "/api/ut/join", { token: p.json.token, body: { code: g.code } });
      return p.json.token;
    };
    const a = await join("parta");
    const b = await join("partb");
    const open = (ids) =>
      t.call("POST", "/api/ut/sessions", { token, body: { eventIds: ids, durationMinutes: 1440, groupId: g.id } });
    const answer = async (pt) => {
      const r = (await t.call("GET", "/api/play/me", { token: pt })).json.todo[0];
      const answers = r.events.map((e) => ({ eventId: e.id, value: "like" }));
      return t.call("POST", `/api/play/rounds/${r.roundId}/confirm`, { token: pt, body: { answers } });
    };

    // 1) 투표를 끝내도 그룹과 구성원은 그대로
    const s1 = (await open(t.ids.slice(0, 2))).json;
    assert.equal((await answer(a)).status, 200);
    await t.call("POST", `/api/ut/sessions/${s1.id}/close`, { token });
    assert.equal((await t.call("GET", "/api/ut/groups", { token })).json.items[0].memberCount, 2);

    // 2) 참여자 그룹 해제: 기록은 남고, 그 그룹의 새 투표는 안 보이고 고를 수도 없다
    const s2 = (await open(t.ids.slice(2, 4))).json;
    const r2 = (await t.call("GET", "/api/play/me", { token: a })).json.todo[0].roundId;
    assert.equal((await t.call("POST", `/api/ut/groups/${g.id}/leave`, { token: token, body: {} })).status, 403);
    assert.equal((await t.call("POST", `/api/ut/groups/${g.id}/leave`, { token: a, body: {} })).status, 200);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: a })).json.items, []);
    let me = (await t.call("GET", "/api/play/me", { token: a })).json;
    assert.equal(me.todo.length, 0);
    assert.equal(me.done[0].sessionId, s1.id);
    const late = t.ids.slice(2, 4).map((eventId) => ({ eventId, value: "like" }));
    assert.equal((await t.call("POST", `/api/play/rounds/${r2}/confirm`, { token: a, body: { answers: late } })).status, 403);
    assert.equal((await t.call("GET", "/api/ut/groups", { token })).json.items[0].memberCount, 1);

    // 3) 지원자 그룹 삭제: 모든 참여자에게서 사라지고, 진행 중 투표는 끝나고, 결과는 남는다
    assert.equal((await answer(b)).status, 200);
    assert.equal((await t.call("DELETE", `/api/ut/groups/${g.id}`, { token: a })).status, 403);
    assert.equal((await t.call("DELETE", `/api/ut/groups/${g.id}`, { token })).status, 200);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token })).json.items, []);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: b })).json.items, []);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: a })).json.items, []);
    me = (await t.call("GET", "/api/play/me", { token: b })).json;
    assert.deepEqual(me.groups, []);
    assert.equal(me.done[0].sessionId, s2.id); // b가 고른 기록은 남는다
    const res = (await t.call("GET", "/api/ut/results/" + s2.id, { token })).json;
    assert.equal(res.status, "closed");
    assert.equal(res.groupName, "햇살반");
    assert.equal(res.groupDeleted, true);
    assert.equal(res.votes.length, 2); // b의 응답 2건(전시 2개)
    // 삭제된 그룹의 코드로는 들어갈 수 없고, 그 그룹으로 새 투표도 열 수 없다
    assert.equal((await t.call("POST", "/api/ut/join", { token: b, body: { code: g.code } })).status, 404);
    assert.equal((await open(t.ids.slice(0, 2))).status, 404);
  } finally {
    await t.done();
  }
});

test("그룹 QR 재발급 후 기존 QR만 만료되고 기존 가입은 유지된다", async () => {
  const t = await setup();
  const previous = config.publicBaseUrl;
  const previousOrigins = config.origins;
  config.origins = [ORIGIN, "https://goruda.example"];
  const register = async (username, role) => (await t.call("POST", "/api/mobile/register", {
    body: { username, password: "River123!Stone", nickname: username, role },
  })).json.token;
  try {
    const worker = await register("qrworker", "worker");
    const other = await register("qrother", "worker");
    const participant = await register("qrmember", "participant");
    const group = (await t.call("POST", "/api/ut/groups", { token: worker, body: { name: "QR 그룹" } })).json;
    const endpoint = "/api/ut/groups/" + group.id + "/qr";
    config.publicBaseUrl = "http://127.0.0.1:3001";
    assert.equal((await t.call("GET", endpoint, { token: worker })).status, 503);
    config.publicBaseUrl = "";
    assert.equal((await t.call("GET", endpoint, { token: other })).status, 404);
    assert.equal((await t.call("GET", endpoint, { token: participant })).status, 403);
    const qr = (await t.call("GET", endpoint, { token: worker })).json;
    assert.match(qr.image, /^data:image\/png;base64,/);
    assert.equal(qr.url, (await t.call("GET", endpoint, { token: worker })).json.url);
    const tokenOf = (code) => new URL(code.url).searchParams.get("qr");
    const join = (qr) => t.call("POST", "/api/ut/join", { token: participant, body: { qr: tokenOf(qr) } });
    assert.equal((await join(qr)).json.group.id, group.id);
    const replacement = (await t.call("POST", endpoint, { token: worker, body: {} })).json;
    assert.notEqual(replacement.url, qr.url);
    assert.equal((await join(qr)).status, 410);
    assert.equal((await join(replacement)).status, 200);
    assert.equal((await t.call("GET", "/api/ut/groups", { token: worker })).json.items[0].memberCount, 1);
    assert.equal((await t.call("DELETE", "/api/ut/groups/" + group.id, { token: worker })).status, 200);
    assert.equal((await join(replacement)).status, 410);
  } finally {
    config.publicBaseUrl = previous;
    config.origins = previousOrigins;
    await t.done();
  }
});

test("통합 방문 준비와 보호자 공유는 일정만 연동하고 내부 메모를 숨긴다", async () => {
  const t = await setup();
  const previous = config.publicBaseUrl;
  const previousOrigins = config.origins;
  config.origins = [ORIGIN, "https://goruda.example"];
  try {
    const { token, session } = await workerWithSession(t);
    const base = "/api/play/sessions/" + session.id;
    const first = (await t.call("POST", base + "/participants", { token, body: { alias: "가람" } })).json;
    const second = (await t.call("POST", base + "/participants", { token, body: { alias: "나래" } })).json;
    const cookie = await enter(t, first.link.url);
    const other = await enter(t, second.link.url);
    assert.equal((await t.call("POST", base + "/decisions", { token, body: { decision: "visit", eventId: "ev-a" } })).status, 200);
    const prep = { section: "all", date: "2027-01-29", time: "10:00", meeting: "정문", status: "planned",
      internal: "내부 메모", instructions: "안내", supplies: "물", checklist: ["1:이동 방법"],
      attendees: [{ id: first.client.id, escort: "1", note: "비공개" }] };
    const save = (body) => t.call("POST", base + "/visit-prep", { token, body });
    assert.equal((await save({ ...prep, date: "2027-02-30" })).status, 400);
    assert.equal((await save(prep)).status, 200);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).json.visits[0].schedule.date, prep.date);
    assert.equal((await t.call("GET", "/api/play/me", { cookie: other })).json.visits.length, 0);
    config.publicBaseUrl = "https://goruda.example";
    const share = await t.call("POST", base + "/visit-share", { token, body: {} });
    assert.equal(share.status, 200);
    const publicPath = "/api/play/visit-info/" + new URL(share.json.url).hash.slice(1);
    const publicInfo = () => t.call("GET", publicPath);
    const info = (await publicInfo()).json;
    assert.equal(info.schedule.date, prep.date);
    assert.equal(info.supplies, "물");
    assert.doesNotMatch(JSON.stringify(info), /내부 메모|비공개|가람|나래/);
    assert.equal((await save({ ...prep, date: "2027-01-30" })).status, 200);
    assert.equal((await publicInfo()).json.schedule.date, "2027-01-30");
    const workerVisits = () => t.call("GET", "/api/ut/access-community/visits", { token });
    assert.equal((await workerVisits()).json.visits[0].status, "planned");
    assert.equal((await save({ ...prep, status: "completed" })).status, 400);
    assert.equal((await save({ ...prep, status: "completed", actualDate: "2020-01-01", actualAttendees: [second.client.id] })).status, 200);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).json.visits.length, 0);
    assert.equal((await t.call("GET", "/api/play/me", { cookie: other })).json.visits[0].actualDate, "2020-01-01");
    assert.equal((await workerVisits()).json.visits[0].status, "completed");
    assert.equal((await save({ ...prep, status: "cancelled" })).status, 200);
    assert.deepEqual((await publicInfo()).json, { status: "cancelled" });
    assert.equal((await t.call("DELETE", base + "/visit-share", { token })).status, 200);
    assert.equal((await publicInfo()).status, 410);
  } finally {
    config.publicBaseUrl = previous;
    config.origins = previousOrigins;
    await t.done();
  }
});

test("기관 제안 설정과 활동 기록 동의는 서버에서 소속과 담당 그룹을 확인한다", async () => {
  const t = await setup();
  try {
    const register = async (username, role) => (await t.call("POST", "/api/mobile/register", {
      body: {username, password:"River123!Stone",nickname:username,role},
    })).json;
    const worker = await register("orgworker", "worker");
    const outsider = await register("orgoutside", "worker");
    const participant = await register("orgmember", "participant");
    const g = (await t.call("POST", "/api/ut/groups", {token:worker.token,body:{name:"소속 그룹"}})).json;
    for (const id of ["first","other"]) t.db.run("INSERT INTO organizations(id,name) VALUES(?,?)",[id,id]);
    for (const [id,user,role] of [["first",worker.user,"admin"],["first",participant.user,"participant"],["other",outsider.user,"admin"]])
      t.db.run("INSERT INTO organization_members(organization_id,user_id,role) VALUES(?,?,?)",[id,user.id,role]);
    t.db.run("INSERT INTO organization_groups(group_id,organization_id) VALUES(?,?)",[g.id,"first"]);
    assert.equal((await t.call("POST","/api/ut/join",{token:participant.token,body:{code:g.code}})).status,200);
    const api = (method,path,token,body) => t.call(method,"/api/organizations/"+path,{token,body});
    const proposal = {groupId:g.id,eventId:"ev-a"};
    assert.equal((await api("POST","proposals",participant.token,proposal)).status,403);
    assert.equal((await api("POST","settings",outsider.token,{organizationId:"first",enabled:true})).status,403);
    assert.equal((await api("POST","settings",worker.token,{organizationId:"first",enabled:true})).status,200);
    assert.equal((await api("POST","proposals",participant.token,proposal)).status,200);
    assert.equal((await api("GET","proposals?group="+g.id,outsider.token)).status,404);
    const records = "records?group="+g.id+"&participant="+participant.user.id;
    assert.equal((await api("GET",records,worker.token)).status,403);
    assert.equal((await api("POST","consents",participant.token,{organizationId:"first",version:"activity-v1",scope:"activity"})).status,200);
    assert.equal((await api("GET",records,worker.token)).status,200);
    const consent = (await api("GET","consents",participant.token)).json.items[0];
    assert.equal((await api("POST","consents",participant.token,{revoke:consent.id})).status,200);
    assert.equal((await api("GET",records,worker.token)).status,403);
    assert.deepEqual((await api("GET","audit",participant.token)).json.items.map((item)=>item.operation),["revoke","read"]);
  } finally { await t.done(); }
});

test("공유 기기는 지정한 라운드만 열고 선택 방식을 제출과 함께 기록한다", async () => {
  const t = await setup();
  try {
    const {token,session: unrelated} = await workerWithSession(t);
    const group = (await t.call("POST", "/api/ut/groups", {token,body:{name:"공유 기기"}})).json;
    const guest = (await t.call("POST", "/api/play/groups/"+group.id+"/participants", {token,body:{alias:"가람"}})).json;
    const session = (await t.call("POST", "/api/ut/sessions", {token,body:{eventIds:t.ids.slice(0,2),groupId:group.id,durationMinutes:1440}})).json;
    const url = "/api/play/groups/"+group.id+"/shared-device";
    const payload = {sessionId:session.id,clientId:guest.client.id,mode:"assisted"};
    const result = await t.call("POST",url,{token,body:payload});
    assert.equal(result.status,200);
    const cookie = result.headers["set-cookie"][0].split(";")[0];
    const round = result.json.url.split("#round=")[1];
    assert.equal((await t.call("GET","/api/play/me",{cookie})).status,403);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie})).status,200);
    const unrelatedRound = (await t.call("GET","/api/play/sessions/"+unrelated.id,{token})).json.currentRoundId;
    assert.equal((await t.call("GET","/api/play/rounds/"+unrelatedRound,{cookie})).status,404);
    assert.equal((await t.call("POST","/api/play/rounds/"+round+"/confirm",{cookie,body:{answers:t.ids.slice(0,2).map(eventId=>({eventId,value:"like"}))}})).status,200);
    assert.equal(t.db.get("SELECT choice_mode FROM play_submission_context WHERE round_id=?",[round]).choice_mode,"assisted");
    assert.equal((await t.call("POST","/api/play/logout",{cookie,body:{}})).status,200);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie})).status,401);
  } finally { await t.done(); }
});
