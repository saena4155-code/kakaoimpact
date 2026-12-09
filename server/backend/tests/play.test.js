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
        region: { value: "서울" },
        start: { value: "2020-01-01" },
        end: { value: "2099-12-31" },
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
  return { db, ids, call, done, port };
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

test("실시간 변경은 인증된 그룹에만 전송되고 투표 제출 후 Chrome에 즉시 반영된다", async (testContext) => {
  const t = await setup();
  const base = `http://127.0.0.1:${t.port}`;
  config.origins.push(base);
  const streams = [];
  let browser;
  try {
    const { token } = await workerWithSession(t);
    const group = (await t.call("POST", "/api/ut/groups", { token, body: { name: "실시간 그룹" } })).json;
    const other = (await t.call("POST", "/api/mobile/register", {
      body: { username: "worker2", password: "River123!Stone", nickname: "다른 지원자", role: "worker" },
    })).json.token;
    const { token: participant } = (await registerParticipant(t, "liveparty")).json;
    await t.call("POST", "/api/ut/join", { token: participant, body: { code: group.code } });
    const session = (await t.call("POST", "/api/ut/sessions", {
      token, body: { groupId: group.id, eventIds: t.ids.slice(0, 2), durationMinutes: 1440 },
    })).json;
    const guest = (await t.call("POST", `/api/play/sessions/${session.id}/participants`, { token, body: { alias: "링크 참여자" } })).json;
    const cookie = await enter(t, guest.link.url);
    assert.equal((await t.call("GET", "/api/live/main")).status, 401);
    assert.equal((await t.call("GET", "/api/live/main", { token: participant })).status, 401);
    assert.equal((await t.call("GET", "/api/play/live")).status, 401);
    for (const file of ["/ut.js", "/ut.css", "/play.js", "/play.css"]) {
      const plain = await fetch(base + file, { headers: { "Accept-Encoding": "gzip;q=0, identity" } });
      const compressed = await fetch(base + file, { headers: { "Accept-Encoding": "gzip" } });
      assert.equal(plain.headers.get("content-encoding"), null);
      assert.equal(compressed.headers.get("content-encoding"), "gzip");
      assert.notEqual(plain.headers.get("etag"), compressed.headers.get("etag"));
      assert.equal(await plain.text(), await compressed.text());
      testContext.diagnostic(`${file}: ${plain.headers.get("content-length")} → ${compressed.headers.get("content-length")} bytes`);
    }
    async function stream(url, headers) {
      const controller = new AbortController();
      streams.push(controller);
      const response = await fetch(base + url, { headers, signal: controller.signal });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("x-accel-buffering"), "no");
      assert.match(response.headers.get("content-type"), /^text\/event-stream/);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      assert.match((await reader.read()).value, /event: ready/);
      return reader;
    }
    const main = await stream("/api/live/main", { Authorization: "Bearer " + token });
    const unrelated = await stream("/api/live/main", { Authorization: "Bearer " + other });
    const play = await stream("/api/play/live", { Cookie: cookie });
    const roundId = (await t.call("GET", "/api/play/me", { token: participant })).json.todo[0].roundId;
    let page, context;
    if (process.env.GORUDA_TEST_BROWSER) {
      const { chromium } = require("playwright-core");
      browser = await chromium.launch({ executablePath: process.env.GORUDA_BROWSER_BINARY, channel: process.env.GORUDA_BROWSER_BINARY ? undefined : "msedge" });
      context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      await context.route("https://example.com/**", (route) => route.abort());
      page = await context.newPage();
      await page.goto(base + "/main");
      await page.evaluate((value) => sessionStorage.setItem("gw_token", value), token);
      let failActivity = true;
      await page.route("**/api/ut/sessions", (route) => failActivity && route.request().method() === "GET"
        ? route.fulfill({status:503, json:{error:"일시적인 오류"}}) : route.continue());
      await page.reload();
      const retryActivity = page.getByRole("button", {name:"다시 불러오기", exact:true});
      await retryActivity.waitFor();
      failActivity = false;
      await retryActivity.press("Enter");
      await page.locator(".gw-home-progress").waitFor();
      await page.locator(".gw-home-progress").evaluate((node) => { node.dataset.testMarker = "keep"; });
    }
    const answers = t.ids.slice(0, 2).map((eventId) => ({ eventId, value: "like" }));
    assert.equal((await t.call("POST", `/api/play/rounds/${roundId}/confirm`, { token: participant, body: { answers } })).status, 200);
    const deadline = new Promise((_, reject) => {
      const timer = setTimeout(() => reject(Error("실시간 변경 신호 없음")), 2500);
      timer.unref();
    });
    const nextChange = async (reader) => {
      while (true) {
        const item = await reader.read();
        if (item.done || /(^|\n)event: change\n/.test(item.value)) return item;
      }
    };
    const changed = await Promise.race([Promise.all([nextChange(main), nextChange(play)]), deadline]);
    for (const item of changed) {
      const payload = JSON.parse(/event: change\ndata: (.+)/.exec(item.value)[1]);
      assert.deepEqual(payload, { groupId: group.id, type: "vote" });
    }
    const leaked = await Promise.race([nextChange(unrelated).then((item) => !item.done), new Promise((resolve) => setTimeout(resolve, 200, false))]);
    assert.equal(leaked, false);
    if (page) {
      await page.locator('.gw-home-progress[value="1"][data-test-marker="keep"]').waitFor({ timeout: 2500 });
      await page.locator('[data-action="page"][data-value="groups"]').last().click();
      await page.locator('#app[data-goruda-page="groups"]').waitFor();
      await page.goBack();
      await page.locator('#app[data-goruda-page="home"]').waitFor();
      await page.goForward();
      await page.locator('#app[data-goruda-page="groups"]').waitFor();
      await page.reload();
      await page.locator('#app[data-goruda-page="groups"]').waitFor();
      assert.equal(await page.evaluate(() => Boolean(localStorage.getItem("gw_token")) && !sessionStorage.getItem("gw_token")), true);
      await page.close();
      page = await context.newPage();
      await page.goto(base + "/main");
      await page.locator('.gw-home-progress[value="1"]').waitFor();
      await context.setOffline(true);
      const lateGuest = await t.call("POST", `/api/play/groups/${group.id}/participants`, {
        token, body: { alias: "오프라인 중 합류" },
      });
      assert.equal(lateGuest.status, 201);

      const guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
      await guestContext.route("https://example.com/**", (route) => route.abort());
      const guestPage = await guestContext.newPage();
      await guestPage.goto(base + new URL(guest.link.url).pathname);
      await guestPage.locator('[data-act="open-round"]').first().click();
      for (const eventId of t.ids.slice(0, 2)) {
        await guestPage.locator('[data-act="tray"][data-id="like"]').click();
        await guestPage.locator(`[data-card="${eventId}"]`).click();
      }
      const confirmed = guestPage.waitForResponse((response) => response.url().endsWith("/confirm"));
      await guestPage.locator(".pl-done-btn").click();
      assert.equal((await confirmed).status(), 200);
      await context.setOffline(false);
      await page.locator('.gw-home-progress[value="2"]').waitFor({ timeout: 5000 });
      await page.locator('.gw-home-menu [data-value="groupMembers"] small').filter({ hasText: /^2명$/ }).waitFor();
      await page.locator('.gw-home-menu [data-value="groupMembers"]').click();
      await page.locator(".gw-group-members").getByText("오프라인 중 합류").waitFor();
      await page.locator('.gw-group-header [data-value="home"]').click();

      const concurrent = await Promise.all(["liveone", "livetwo"].map(async (username) => {
        const { token: next } = (await registerParticipant(t, username)).json;
        await t.call("POST", "/api/ut/join", { token: next, body: { code: group.code } });
        return next;
      }));
      const confirmedTogether = await Promise.all(concurrent.map((token) =>
        t.call("POST", `/api/play/rounds/${roundId}/confirm`, { token, body: { answers } })));
      assert.ok(confirmedTogether.every((response) => response.status === 200));
      await page.locator('.gw-home-progress[value="4"]').waitFor({ timeout: 5000 });

      let stall = true;
      const rejectStream = (route) => route.abort();
      await page.route("**/api/live/main", rejectStream);
      await context.setOffline(true);
      await context.setOffline(false);
      const fallback = page.waitForResponse((response) => response.url().endsWith("/api/ut/proposals/unread"), { timeout: 18000 });
      await page.route("**/api/events?*", (route) => stall ? undefined : route.continue());
      await page.locator('[data-action="page"][data-value="search"]').last().click();
      const retry = page.locator('[data-action="retry-search"]');
      const started = Date.now();
      await retry.waitFor({ timeout: 18000 });
      assert.ok(Date.now() - started >= 14000);
      assert.equal((await fallback).status(), 200);
      await page.unroute("**/api/live/main", rejectStream);
      stall = false;
      await retry.click();
      await page.locator('#gw-search-results [data-action="detail"]').first().waitFor();
      await page.locator('#gw-search-results [data-action="detail"]').first().click();
      await page.locator('#app[data-goruda-page="detail"]').waitFor();
      await page.goBack();
      await page.locator('#app[data-goruda-page="search"]').waitFor();
      await page.goForward();
      await page.locator('#app[data-goruda-page="detail"]').waitFor();
      await page.reload();
      await page.locator('#app[data-goruda-page="detail"]').waitFor();

      const heartbeat = async () => {
        while (true) {
          const frame = await main.read();
          assert.equal(frame.done, false);
          if (frame.value.includes("event: heartbeat")) return;
        }
      };
      await Promise.race([heartbeat(), new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error("heartbeat not received")), 28000);
        timer.unref();
      })]);
      const otherTab = await context.newPage();
      await otherTab.goto(base + "/main#groups");
      await otherTab.locator('#app[data-goruda-page="groups"]').waitFor();
      for (const tab of [page, otherTab]) {
        await tab.bringToFront();
        const dedup = await tab.evaluate(async () => {
          const nativeFetch = window.fetch;
          const seen = [];
          let feed;
          let requests = 0;
          const stream = new ReadableStream({ start(controller) { feed = controller; } });
          window.fetch = (path, options) => {
            if (path !== "/audit-sse") return nativeFetch(path, options);
            requests++;
            return Promise.resolve(new Response(stream, { headers: { "Content-Type": "text/event-stream" } }));
          };
          let enabled = true;
          const live = GorudaRuntime.live("/audit-sse", {
            enabled: () => enabled, bearer: () => "local-test-token",
            refresh: (types) => seen.push([...types]),
          });
          const send = (text) => feed.enqueue(new TextEncoder().encode(text));
          const wait = () => new Promise((resolve) => setTimeout(resolve, 160));
          try {
            live.start();
            live.start();
            send("event: ready\ndata: {}\n\n");
            await wait();
            send('id: 2\nevent: change\ndata: {"type":"vote"}\n\nid: 3\nevent: change\ndata: {"type":"round"}\n\n');
            await wait();
            send('id: 2\nevent: change\ndata: {"type":"vote"}\n\n');
            await wait();
            return { requests, seen };
          } finally {
            enabled = false;
            live.stop();
            feed.close();
            window.fetch = nativeFetch;
          }
        });
        assert.deepEqual(dedup, { requests: 1, seen: [["sync"], ["vote", "round"]] });
      }
      await page.goto(base + "/main#groups");
      await page.reload();
      await page.locator('[data-action="logout"]').click();
      await page.locator('#app[data-goruda-page="login"]').waitFor();
      await otherTab.locator('#app[data-goruda-page="login"]').waitFor();
      await page.locator('[data-action="page-login"]').click();
      await page.locator('#login-form input[name="username"]').fill("worker1");
      await page.locator('#login-form input[name="password"]').fill("River123!Stone");
      await page.locator('#login-form button').click();
      await page.locator('#app[data-goruda-page="home"]').waitFor();

      const { chromium } = require("playwright-core");
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gw-remember-login-"));
      const launch = () => chromium.launchPersistentContext(profile, {
        executablePath: process.env.GORUDA_BROWSER_BINARY,
        channel: process.env.GORUDA_BROWSER_BINARY ? undefined : "msedge",
        serviceWorkers: "block",
      });
      let persistent;
      try {
        const remembered = await page.evaluate(() => localStorage.getItem("gw_token"));
        persistent = await launch();
        let persistentPage = persistent.pages()[0];
        await persistentPage.goto(base + "/main");
        await persistentPage.evaluate((value) => localStorage.setItem("gw_token", value), remembered);
        await persistent.close();
        persistent = await launch();
        persistentPage = persistent.pages()[0];
        await persistentPage.goto(base + "/main");
        await persistentPage.locator('#app[data-goruda-page="home"]').waitFor();
      } finally {
        await persistent?.close();
        const resolvedProfile = path.resolve(profile);
        assert.equal(path.dirname(resolvedProfile), path.resolve(os.tmpdir()));
        fs.rmSync(resolvedProfile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
      }
      t.db.run("UPDATE mobile_sessions SET expires_at=?", [new Date(0).toISOString()]);
      await page.reload();
      await page.locator('#app[data-goruda-page="login"]').waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("gw_token")), null);
    } else testContext.diagnostic("Chrome 흐름은 GORUDA_TEST_BROWSER=1에서 함께 실행");
  } finally {
    streams.forEach((controller) => controller.abort());
    await browser?.close();
    config.origins.splice(config.origins.indexOf(base), 1);
    await t.done();
  }
});

test("그룹 설정 스위치와 멤버 로딩·빈 상태·재시도·화면 복원", async (context) => {
  if (!process.env.GORUDA_TEST_BROWSER) return context.skip("Chrome 또는 Edge 필요");
  const t = await setup();
  const base = `http://127.0.0.1:${t.port}`;
  config.origins.push(base);
  let browser;
  try {
    const { token } = await workerWithSession(t);
    const { id, code } = (await t.call("POST", "/api/ut/groups", { token, body: { name: "그룹 화면 검증" } })).json;
    const participant = (await registerParticipant(t, "memberview", "검증 멤버")).json.token;
    const { chromium } = require("playwright-core");
    browser = await chromium.launch({ executablePath: process.env.GORUDA_BROWSER_BINARY, channel: process.env.GORUDA_BROWSER_BINARY ? undefined : "msedge" });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    await page.addInitScript((value) => localStorage.setItem("gw_token", value), token);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", (dialog) => dialog.accept());
    const at = (name) => page.locator(`#app[data-goruda-page="${name}"]`).waitFor();
    const empty = page.getByText("아직 참여한 멤버가 없어요.", { exact: true });
    await page.goto(base + "/main");
    await page.locator('[data-value="groupSettings"]').click();
    const toggle = page.locator('[data-catalog-settings] [role="switch"]').first();
    const saved = page.waitForResponse((response) => response.url().endsWith("/catalog-access") && response.ok());
    await toggle.click();
    await saved;
    await page.reload();
    await at("groupSettings");
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    await page.goBack();
    await at("home");
    await page.locator('[data-value="groupMembers"]').click();
    await empty.waitFor();
    await page.getByRole("button", { name: "멤버 초대하기" }).click();
    await at("groupCode");
    await page.getByRole("button", { name: "닫기" }).click();
    await empty.waitFor();
    await page.reload();
    await at("groupMembers");
    await empty.waitFor();

    const joined = await t.call("POST", "/api/ut/join", { token: participant, body: { code } });
    assert.equal(joined.status, 200);
    const member = page.locator(".gw-group-member").getByText("검증 멤버");
    await member.waitFor();
    await page.getByRole("button", { name: "검증 멤버 제외" }).click();
    await empty.waitFor();

    let fail = true;
    let release;
    const delayed = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/ut/groups", async (route) => {
      if (!fail) return route.continue();
      await delayed;
      return route.fulfill({ status: 503, json: {} });
    });
    await page.reload();
    await page.getByText("참여 멤버를 불러오는 중이에요.", { exact: true }).waitFor();
    assert.equal(await empty.count(), 0);
    release();
    await page.getByText("그룹 정보를 불러오지 못했어요.", { exact: true }).waitFor();
    assert.equal(await empty.count(), 0);
    fail = false;
    await page.getByRole("button", { name: "다시 시도" }).click();
    await empty.waitFor();
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.querySelector("#app [role=alert]")?.textContent?.includes("querySelectorAll") || false), false);
  } finally {
    await browser?.close();
    config.origins.splice(config.origins.indexOf(base), 1);
    await t.done();
  }
});

test("SSE 저장 알림은 변경된 행만 반영하고 게스트 제외는 즉시 기존 연결과 초대를 철회한다", async () => {
  const t = await setup();
  const base = `http://127.0.0.1:${t.port}`;
  config.origins.push(base);
  const controller = new AbortController();
  const changes = [];
  let observer;
  let browser;
  try {
    const { token, session: legacy } = await workerWithSession(t);
    const group = (await t.call("POST", "/api/ut/groups", { token, body: { name: "초대 검증 그룹" } })).json;
    const request = (method, url, body) => t.call(method, url, { token, body });
    async function open(url, headers) {
      const response = await fetch(base + url, { headers, signal: controller.signal });
      assert.equal(response.status, 200);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      assert.match((await reader.read()).value, /event: ready/);
      return reader;
    }
    const worker = await open("/api/live/main", { Authorization: "Bearer " + token });
    observer = (async () => {
      let buffer = "";
      while (!controller.signal.aborted) {
        const item = await worker.read();
        if (item.done) break;
        buffer += item.value;
        const frames = buffer.split("\n\n");
        buffer = frames.pop();
        for (const frame of frames) if (frame.includes("event: change"))
          changes.push(JSON.parse(/^data: (.+)$/m.exec(frame)[1]));
      }
    })().catch((error) => { if (!controller.signal.aborted) throw error; });
    async function expectChange(action, type, groupId) {
      const before = changes.length;
      const response = await action();
      assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.json));
      const deadline = Date.now() + 2000;
      while (changes.length === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(changes.slice(before), [{ groupId, type }]);
      return response.json;
    }
    const guestPath = `/api/play/groups/${group.id}/participants`;
    const guest = await expectChange(() => request("POST", guestPath, { alias: "제외할 게스트" }), "membership", group.id);
    const guestCookie = await enter(t, guest.link.url);
    const second = await expectChange(() => request("POST", guestPath, { alias: "남아 있는 게스트" }), "membership", group.id);
    const vote = await expectChange(() => request("POST", "/api/ut/sessions", {
      eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: group.id, recipientIds: [guest.client.id],
    }), "round", group.id);
    const sessionPath = `/api/play/sessions/${vote.id}`;
    await expectChange(() => request("POST", `/api/ut/sessions/${vote.id}/all-members`, {}), "round", group.id);
    const round = (await t.call("GET", "/api/play/me", { cookie: guestCookie })).json.todo[0];
    const link = (await request("POST", `/api/play/clients/${guest.client.id}/links`, { sessionId: vote.id })).json.link;
    await expectChange(() => t.call("POST", `/api/play/rounds/${round.roundId}/confirm`, {
      cookie: guestCookie, body: { answers: t.ids.slice(0, 2).map((eventId) => ({ eventId, value: "like" })) },
    }), "vote", group.id);
    await expectChange(() => request("POST", sessionPath + "/decisions", { decision: "visit", eventId: t.ids[0] }), "visit", group.id);
    const prep = { section: "contact", values: ["관람 문의"] };
    await expectChange(() => request("POST", sessionPath + "/visit-prep", prep), "visit", group.id);
    const review = () => t.call("POST", `/api/play/reviews/${vote.id}`, { cookie: guestCookie, body: { eventId: t.ids[0], mood: "good", photos: [] } });
    await expectChange(review, "review", group.id);
    const beforeNoChange = changes.length;
    assert.equal((await request("POST", sessionPath + "/visit-prep", prep)).status, 200);
    assert.equal((await review()).status, 200);
    assert.equal((await request("POST", guestPath, { alias: "" })).status, 400);
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(changes.length, beforeNoChange);

    const account = (await registerParticipant(t, "legacyjoin")).json.token;
    await expectChange(() => t.call("POST", "/api/ut/join", { token: account, body: { code: legacy.code } }), "membership", null);
    let page;
    if (process.env.GORUDA_TEST_BROWSER) {
      const { chromium } = require("playwright-core");
      browser = await chromium.launch({ executablePath: process.env.GORUDA_BROWSER_BINARY, channel: process.env.GORUDA_BROWSER_BINARY ? undefined : "msedge" });
      const workerContext = await browser.newContext({ viewport: { width: 390, height: 420 }, serviceWorkers: "block" });
      await workerContext.addInitScript((value) => localStorage.setItem("gw_token", value), token);
      await workerContext.route("https://example.com/**", (route) => route.abort());
      const detail = await workerContext.newPage();
      await detail.goto(base + "/main#result=" + vote.id);
      await detail.locator('[data-action="result-mode"][data-value="participant"]').click();
      await detail.locator(`.wire-result-person[data-id="${second.client.id}"]`).click();
      const identity = detail.locator(".wire-person-identity");
      await identity.evaluate((node) => { node.dataset.audit = "preserved"; });
      const secondCookie = await enter(t, second.link.url);
      await expectChange(() => t.call("POST", `/api/play/rounds/${round.roundId}/confirm`, {
        cookie: secondCookie, body: { answers: t.ids.slice(0, 2).map((eventId) => ({ eventId, value: "like" })) },
      }), "vote", group.id);
      await detail.locator("[data-live-person-answers] .gwp-chip").first().waitFor();
      assert.equal(await identity.getAttribute("data-audit"), "preserved");
      page = await browser.newPage({ serviceWorkers: "block" });
      await page.route("https://example.com/**", (route) => route.abort());
      const connected = page.waitForResponse((response) => response.url().endsWith("/api/play/live") && response.ok());
      await page.goto(base + new URL(guest.link.url).pathname);
      await connected;
    }
    const guestStream = await open("/api/play/live", { Cookie: guestCookie });
    await expectChange(() => request("DELETE", `/api/ut/groups/${group.id}/members/${guest.client.id}`), "membership", group.id);
    const revoked = await Promise.race([guestStream.read(), new Promise((resolve) => setTimeout(resolve, 1500, null))]);
    assert.match(revoked?.value || "", /event: revoked/);
    const closed = await Promise.race([guestStream.read(), new Promise((resolve) => setTimeout(resolve, 1500, null))]);
    assert.equal(closed?.done, true);
    if (page) await page.waitForFunction(() => P.view === "message" && !P.home, { timeout: 3000 });
    assert.equal((await t.call("GET", "/api/play/live", { cookie: guestCookie })).status, 401);
    assert.equal((await t.call("GET", `/api/play/rounds/${round.roundId}`, { cookie: guestCookie })).status, 401);
    for (const old of [guest.link, link]) {
      const response = await t.call("GET", new URL(old.url).pathname);
      assert.equal(response.headers.location, "/play?link=expired");
      assert.equal(response.headers["set-cookie"], undefined);
    }
    assert.ok(t.db.get("SELECT revoked_at FROM play_invites WHERE session_id=? AND client_id=?", [vote.id, guest.client.id]).revoked_at);
    assert.ok(t.db.get("SELECT 1 FROM play_responses WHERE round_id=? AND client_id=?", [round.roundId, guest.client.id]));
    assert.ok(t.db.get("SELECT 1 FROM play_visit_reviews WHERE session_id=? AND client_id=?", [vote.id, guest.client.id]));
    const secondCookie = await enter(t, second.link.url);
    assert.equal((await t.call("GET", "/api/play/me", { cookie: secondCookie })).status, 200);
    await expectChange(() => request("DELETE", `/api/ut/groups/${group.id}`), "membership", group.id);
    assert.ok(t.db.get("SELECT closed_at FROM ut_sessions WHERE id=?", [vote.id]).closed_at);
    assert.equal((await t.call("GET", "/api/play/me", { cookie: secondCookie })).status, 401);
  } finally {
    controller.abort();
    await observer;
    await browser?.close();
    config.origins.splice(config.origins.indexOf(base), 1);
    await t.done();
  }
});

test("공식 취소 전시는 새 활동 선택에서 제외하고 기존 투표·저장 설명은 유지한다", async () => {
  const t = await setup();
  try {
    const { token,session } = await workerWithSession(t);
    const before = t.db.all("SELECT * FROM gw_session_explanations WHERE session_id=? ORDER BY event_id",[session.id]);
    const { recordExternal } = require("../seoul-portal");
    const publicId = "ev-a";
    const fields = JSON.parse(t.db.get("SELECT fields FROM events WHERE id=?",[publicId]).fields);
    const input = Object.fromEntries(Object.entries(fields).map(([name,field])=>[name,field.value]));
    const linked = recordExternal(t.db,"seoul:cancel-fixture","https://culture.seoul.go.kr/?cultcode=99",
      {...input,exhibitionStatus:"cancelled"},"seoul_culture_portal");
    assert.equal(linked.id,publicId);
    assert.equal((await t.call("POST","/api/ut/sessions",{token,body:{eventIds:t.ids.slice(0,2),durationMinutes:30}})).status,409);
    const base = "/api/play/sessions/"+session.id;
    assert.equal((await t.call("POST",base+"/rounds",{token,body:{eventIds:t.ids.slice(0,2)}})).status,409);
    assert.equal((await t.call("POST",base+"/decisions",{token,body:{decision:"visit",eventId:publicId}})).status,409);
    assert.equal((await t.call("GET",base,{token})).status,200);
    assert.deepEqual(t.db.all("SELECT * FROM gw_session_explanations WHERE session_id=? ORDER BY event_id",[session.id]),before);
    assert.equal((await t.call("GET","/api/worker/explanations/"+publicId,{token})).json.text,publicId+" 쉬운 설명");
  } finally { await t.done(); }
});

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
    // 다시 고르기: 같은 후보를 다시 보내도 참여자가 보는 카드 순서는 이전 라운드와 달라진다
    const order = async (roundId) =>
      (await t.call("GET", "/api/play/rounds/" + roundId, { cookie: people["가람"] })).json.cards.map((c) => c.id);
    const before = await order(nr.json.roundId);
    const shufflePath = `/api/play/sessions/${session.id}/rounds`;
    const again = await t.call("POST", shufflePath, { token, body: { shuffleFrom: nr.json.roundId } });
    assert.equal(again.status, 201);
    assert.deepEqual(await order(again.json.roundId), [...before].reverse());
    assert.equal((await t.call("POST", shufflePath, { token, body: { shuffleFrom: nr.json.roundId } })).status, 409);

    // 다시 고르기를 고른 사람(가람)에게만 보내면 다른 참여자에게는 새 후보가 가지 않는다
    const people0 = (await t.call("GET", "/api/play/sessions/" + session.id, { token })).json.participants;
    const garam = people0.find((p) => p.alias === "가람").clientId;
    assert.equal((await t.call("POST", `/api/play/sessions/${session.id}/rounds`, {
      token, body: { eventIds: ["ev-a", "ev-d"], recipientIds: [] } })).status, 400);
    assert.equal((await t.call("POST", `/api/play/sessions/${session.id}/rounds`, {
      token, body: { eventIds: ["ev-a", "ev-d"], recipientIds: ["not-invited"] } })).status, 400);
    const only = await t.call("POST", `/api/play/sessions/${session.id}/rounds`, {
      token, body: { eventIds: ["ev-a", "ev-d"], recipientIds: [garam] },
    });
    assert.equal(only.status, 201);
    const garamHome = (await t.call("GET", "/api/play/me", { cookie: people["가람"] })).json;
    assert.equal(garamHome.todo[0].roundId, only.json.roundId);
    const naraeHome = (await t.call("GET", "/api/play/me", { cookie: people["나래"] })).json;
    assert.ok(!naraeHome.todo.some((item) => item.roundId === only.json.roundId));
    assert.equal((await t.call("GET", "/api/play/rounds/" + only.json.roundId, { cookie: people["나래"] })).status, 404);
    const narrowed = (await t.call("GET", "/api/play/sessions/" + session.id, { token })).json;
    assert.equal(narrowed.cases.invited, 1);
    assert.deepEqual(narrowed.rounds.at(-1).recipientIds, [garam]);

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
      body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: g.json.id, title: "  12월   미술관 나들이 " },
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.json.memberCount, 1);
    assert.equal(s1.json.title, "12월 미술관 나들이"); // 지원자가 붙인 일정 이름(앞뒤·겹친 공백 정리)
    const listed = (await t.call("GET", "/api/ut/sessions", { token })).json.items.find((x) => x.id === s1.json.id);
    assert.equal(listed.title, "12월 미술관 나들이");
    const tooLong = await t.call("POST", "/api/ut/sessions", {
      token, body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: g.json.id, title: "가".repeat(41) },
    });
    assert.equal(tooLong.status, 400);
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
    assert.equal(me.json.done[0].sessionTitle, "12월 미술관 나들이"); // 내 기록 묶음 이름은 지원자가 적은 일정 이름
    assert.equal(me.json.todo[0].sessionTitle, "");
    // 내 기록 > 더보기 '투표 결과' 화면도 같은 일정 이름을 받는다
    assert.equal((await t.call("GET", "/api/play/rounds/" + me.json.done[0].roundId, { token: pt })).json.sessionTitle, "12월 미술관 나들이");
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

    const allMembers = await t.call("POST", "/api/ut/sessions", {
      token, body: { eventIds: t.ids.slice(0, 2), durationMinutes: 1440, groupId: group.id,
        recipientIds: group.members.map((member) => member.clientId) },
    });
    assert.equal(allMembers.status, 201);
    const newcomer = (await registerParticipant(t, "part3", "새 멤버")).json.token;
    assert.equal((await t.call("POST", "/api/ut/join", { token: newcomer, body: { code: group.code } })).status, 200);
    const newcomerHome = (await t.call("GET", "/api/play/me", { token: newcomer })).json;
    const newcomerRound = newcomerHome.todo.find((item) => item.sessionId === allMembers.json.id);
    assert.ok(newcomerRound);
    assert.ok(!newcomerHome.todo.some((item) => item.sessionId === restricted.json.id));
    assert.equal((await t.call("POST", `/api/play/rounds/${newcomerRound.roundId}/confirm`, { token: newcomer, body: { answers } })).status, 200);
    const expandPath = `/api/ut/sessions/${restricted.json.id}/all-members`;
    assert.equal((await t.call("POST", expandPath, { token: newcomer, body: {} })).status, 403);
    assert.equal((await t.call("POST", expandPath, { token, body: {} })).status, 200);
    assert.ok((await t.call("GET", "/api/play/me", { token: newcomer })).json.todo.some((item) => item.sessionId === restricted.json.id));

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
    t.db.run("UPDATE events SET fields=json_set(fields,'$.end.value','2020-01-01') WHERE id='ev-a'");
    assert.ok(!(await t.call("GET", "/api/events?includeAccessibility=0", { token })).json.items.some(({ id }) => id === "ev-a"));
    assert.equal((await t.call("GET", "/api/ut/results/" + s1.id, { token })).json.votes.length, 2);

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
    const visitSession = "/api/play/sessions/" + s2.id;
    const decideVisit = () => t.call("POST", visitSession + "/decisions", { token, body: { decision: "visit", eventId: "ev-c" } });
    const workerVisits = () => t.call("GET", "/api/ut/access-community/visits?groupId=" + g.id, { token });
    assert.equal((await decideVisit()).status, 200);
    assert.equal((await t.call("GET", "/api/play/me", { token: b })).json.visits[0].event.id, "ev-c");
    assert.deepEqual((await workerVisits()).json.visits, []);
    assert.equal((await t.call("DELETE", `/api/ut/groups/${g.id}`, { token: a })).status, 403);
    assert.equal((await t.call("DELETE", `/api/ut/groups/${g.id}`, { token })).status, 200);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token })).json.items, []);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: b })).json.items, []);
    assert.deepEqual((await t.call("GET", "/api/ut/groups", { token: a })).json.items, []);
    me = (await t.call("GET", "/api/play/me", { token: b })).json;
    assert.deepEqual(me.groups, []);
    assert.deepEqual(me.visits, []);
    assert.equal((await workerVisits()).status, 404);
    assert.equal((await t.call("GET", visitSession, { token })).json.decision, null);
    assert.equal((await decideVisit()).status, 409);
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
    const firstDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const decide = (date, time) => t.call("POST", base + "/decisions", { token, body: { decision: "visit", eventId: "ev-a", date, time } });
    assert.equal((await decide(firstDate, "25:00")).status, 400);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).json.visits.length, 0);
    assert.equal((await decide(firstDate, "14:00")).status, 200);
    const scheduled = (await t.call("GET", "/api/play/me", { cookie })).json.visits[0].schedule;
    assert.equal(scheduled.date, firstDate);
    assert.equal(scheduled.time, "14:00");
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
    assert.equal((await t.call("GET", "/api/ut/access-community/visits", { token })).status, 404);
    assert.equal((await save({ ...prep, status: "completed" })).status, 400);
    assert.equal((await save({ ...prep, status: "completed", actualDate: "2020-01-01", actualAttendees: [second.client.id] })).status, 200);
    assert.equal((await t.call("GET", "/api/play/me", { cookie })).json.visits.length, 0);
    assert.equal((await t.call("GET", "/api/play/me", { cookie: other })).json.visits[0].actualDate, "2020-01-01");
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

test("그룹과 개인 전시 권한, 제안 중복, 알림, 후보 처리와 소유권을 확인한다", async () => {
  const t = await setup();
  try {
    const register = async (username, role) => (await t.call("POST", "/api/mobile/register", {
      body: {username, password:"River123!Stone",nickname:username,role},
    })).json;
    const worker = await register("orgworker", "worker");
    const outsider = await register("orgoutside", "worker");
    const participant = await register("orgmember", "participant");
    const g = (await t.call("POST", "/api/ut/groups", {token:worker.token,body:{name:"소속 그룹"}})).json;
    const other = await register("othermember", "participant");
    assert.equal((await t.call("POST","/api/ut/join",{token:participant.token,body:{code:g.code}})).status,200);
    assert.equal((await t.call("POST","/api/ut/join",{token:other.token,body:{code:g.code}})).status,200);
    const catalog = "/api/ut/catalog/events";
    const get = (path, user = participant) => t.call("GET", path, {token:user.token});
    const groupPath = "/api/ut/groups/"+g.id;
    const setProfileColor = (user, color) => t.call("POST", groupPath + "/profile-color", { token:user.token, body:{ color } });
    assert.equal(g.profileColor, "green");
    assert.equal((await setProfileColor(participant, "pink")).status, 403);
    assert.equal((await setProfileColor(outsider, "pink")).status, 404);
    assert.equal((await setProfileColor(worker, "blue")).status, 400);
    assert.deepEqual((await setProfileColor(worker, "pink")).json, { profileColor:"pink" });
    assert.equal((await get("/api/ut/groups", worker)).json.items.find(({id}) => id === g.id).profileColor, "pink");
    const set = (actor, enabled, participantId) => t.call("POST", groupPath+"/catalog-access", {
      token:actor.token, body:{enabled,participantId},
    });
    const propose = (actor, eventId = "ev-d") => t.call("POST", groupPath+"/proposals", {token:actor.token,body:{eventId}});
    const workerAction = (actor,path,body) => t.call("POST","/api/ut/proposals/"+path,{token:actor.token,body});
    assert.equal((await get(catalog)).status,403);
    assert.equal((await get(catalog+"/ev-d")).status,403);
    assert.equal((await propose(participant)).status,403);
    assert.equal((await set(outsider,true)).status,404);
    assert.equal((await set(participant,true)).status,403);
    assert.equal((await set(worker,true)).status,200);
    assert.equal((await get("/api/ut/groups",worker)).json.items[0].canBrowseExhibitions,true);
    const query = "?q=" + encodeURIComponent("전시");
    assert.deepEqual((await get(catalog+query)).json.items.map(({id})=>id),(await get("/api/events"+query,worker)).json.items.map(({id})=>id));
    const later = JSON.parse(t.db.get("SELECT fields FROM events WHERE id='ev-d'").fields);
    later.start.value = "2099-01-01";
    t.db.run("INSERT INTO events(id,seq,fields,created) VALUES('ev-later','later',?,?)", [JSON.stringify(later), new Date().toISOString()]);
    assert.deepEqual((await get(catalog+"?status=upcoming")).json.items.map(({id})=>id),["ev-later"]);
    assert.equal((await get(catalog+"/ev-later")).status,200);
    later.start.value = "1999-01-01";
    later.end.value = "1999-12-31";
    t.db.run("UPDATE events SET fields=? WHERE id='ev-later'", [JSON.stringify(later)]);
    assert.equal((await get(catalog+"?status=ended")).status,400);
    assert.equal((await get(catalog+"/ev-later")).status,404);
    assert.equal((await propose(participant,"ev-later")).status,404);
    assert.equal((await t.call("POST","/api/worker/explanations/ev-d",{token:worker.token,body:{text:"쉽게 읽는 작품 이야기입니다."}})).status,200);
    const exhibition = (await get(catalog+"/ev-d")).json;
    assert.equal(exhibition.id,"ev-d");
    assert.equal(exhibition.easyExplanation,"쉽게 읽는 작품 이야기입니다.");
    assert.equal(exhibition.accessibility,undefined);
    // 쉬운 소개가 있는 전시가 참여자 전시 찾기 목록 맨 앞에 온다. 목록에 든 전시는 그대로다.
    const easyFirst = (await get(catalog+query)).json.items;
    assert.equal(easyFirst[0].id,"ev-d");
    assert.ok(easyFirst.slice(1).every((item)=>!item.easyExplanation));
    assert.deepEqual(easyFirst.map(({id})=>id).sort(),(await get("/api/events"+query,worker)).json.items.map(({id})=>id).sort());
    assert.equal((await propose(participant)).status,201);
    assert.equal((await propose(participant)).status,200);
    assert.equal((await propose(other)).status,201);
    assert.equal((await get("/api/ut/sessions",worker)).json.items.length,0);
    assert.equal((await get(catalog+"/ev-d")).json.proposed,true);
    const inbox = (await get("/api/ut/proposals",worker)).json;
    assert.equal(inbox.unread,2);
    assert.equal(inbox.items.length,1);
    assert.equal(inbox.items[0].proposals.length,2);
    assert.deepEqual((await get("/api/ut/proposals",outsider)).json,{items:[],unread:0});
    assert.equal((await get("/api/ut/proposals",participant)).status,403);
    assert.equal((await workerAction(outsider,"candidate",{eventId:"ev-d"})).status,404);
    assert.equal((await workerAction(worker,"read",{throughId:inbox.items[0].proposals[0].id})).status,200);
    assert.equal((await get("/api/ut/proposals/unread",worker)).json.unread,0);
    assert.equal((await workerAction(worker,"candidate",{eventId:"ev-d"})).status,200);
    assert.ok((await get("/api/ut/proposals",worker)).json.items[0].proposals.every((item)=>item.status==="candidate"));
    assert.equal((await get("/api/play/me")).json.canBrowseExhibitions,true);
    assert.equal((await set(worker,false,participant.user.id)).status,200);
    assert.equal((await get(catalog)).status,403);
    assert.equal((await get(catalog,other)).status,200);
    assert.equal((await set(worker,false)).status,200);
    assert.equal((await get(catalog+"/ev-d")).status,403);
    assert.equal((await propose(other,"ev-a")).status,403);
    assert.equal((await get("/api/ut/proposals",worker)).json.items[0].proposals.length,2);
    assert.equal((await get("/api/play/me")).json.canBrowseExhibitions,false);
    assert.equal((await set(worker,true)).status,200);
    assert.equal((await get(catalog+"/ev-d")).json.proposed,true);
    assert.equal((await t.call("POST","/api/ut/groups/"+g.id+"/leave",{token:participant.token})).status,200);
    assert.equal((await get(catalog)).status,403);
    const otherGroup = (await t.call("POST","/api/ut/groups",{token:outsider.token,body:{name:"별도 그룹"}})).json;
    assert.equal((await t.call("POST","/api/ut/join",{token:other.token,body:{code:otherGroup.code}})).status,200);
    assert.equal((await t.call("POST","/api/ut/groups/"+otherGroup.id+"/catalog-access",
      {token:outsider.token,body:{enabled:true}})).status,200);
    assert.equal((await t.call("POST","/api/ut/groups/"+otherGroup.id+"/proposals",
      {token:participant.token,body:{eventId:"ev-a"}})).status,403);
    assert.equal((await t.call("POST","/api/ut/groups/"+otherGroup.id+"/proposals",
      {token:other.token,body:{eventId:"ev-a"}})).status,201);
    assert.deepEqual((await get("/api/ut/proposals",worker)).json.items.map((item)=>item.event.id),["ev-d"]);
    assert.deepEqual((await get("/api/ut/proposals",outsider)).json.items.map((item)=>item.event.id),["ev-a"]);
    t.db.run("UPDATE events SET fields=json_set(fields,'$.end.value','2020-01-01') WHERE id='ev-d'");
    assert.ok(!(await get("/api/events",worker)).json.items.some(({id})=>id==="ev-d"));
    assert.equal((await get("/api/ut/proposals",worker)).json.items[0].proposals.length,2);
    assert.equal((await get("/api/organizations/overview")).status,404);
  } finally { await t.done(); }
});

test("공유 기기는 지정한 라운드만 열고 선택 방식을 제출과 함께 기록한다", async () => {
  const t = await setup();
  try {
    const {token,session: unrelated} = await workerWithSession(t);
    const group = (await t.call("POST", "/api/ut/groups", {token,body:{name:"공유 기기"}})).json;
    const guest = (await t.call("POST", "/api/play/groups/"+group.id+"/participants", {token,body:{alias:"가람"}})).json;
    const account = (await t.call("POST", "/api/mobile/register", {
      body: { username:"sharedaccount", password:"River123!Stone", nickname:"참여 계정", role:"participant" },
    })).json;
    assert.equal((await t.call("POST", "/api/ut/join", {token:account.token,body:{code:group.code}})).status,200);
    const personal = (await t.call("GET","/api/ut/groups",{token})).json.items[0].members.find((member) => member.userId === account.user.id);
    const session = (await t.call("POST", "/api/ut/sessions", {token,body:{eventIds:t.ids.slice(0,2),groupId:group.id,durationMinutes:1440,recipientIds:[guest.client.id,personal.clientId]}})).json;
    const lateGuest = (await t.call("POST", "/api/play/groups/"+group.id+"/participants", {token,body:{alias:"나래",sharedOnly:true}})).json;
    assert.equal(lateGuest.link,undefined);
    const url = "/api/play/groups/"+group.id+"/shared-device";
    const payload = {sessionId:session.id,clientId:guest.client.id,mode:"assisted"};
    const groups = (await t.call("GET", "/api/ut/groups", {token})).json.items;
    assert.equal(groups[0].openVotes[0].id, session.id);
    assert.deepEqual(groups[0].members.filter((member) => member.guestClientId).map((member) => member.nickname), ["가람","나래"]);
    assert.equal(groups[0].members.filter((member) => member.userId).length,1);
    assert.ok(groups[0].members.filter((member) => member.guestClientId).every((member) => member.canBrowseExhibitions === undefined));
    assert.equal((await t.call("POST", "/api/ut/groups/"+group.id+"/catalog-access", {token,body:{enabled:true,participantId:lateGuest.client.id}})).status,404);
    const accountClient = groups[0].members.find((member) => member.userId === account.user.id);
    assert.equal((await t.call("POST",url,{token,body:{...payload,clientId:accountClient.clientId}})).status,404);
    const result = await t.call("POST",url,{token,body:payload});
    assert.equal(result.status,200);
    const initialCookie = result.headers["set-cookie"][0].split(";")[0];
    const round = result.json.url.split("#round=")[1];
    assert.equal(result.json.url, "/play?shared=1#round=" + round);
    const answers = t.ids.slice(0,2).map(eventId=>({eventId,value:"like"}));
    const submitPath = "/api/play/rounds/"+round+"/confirm";
    const personalSubmit = await t.call("POST",submitPath,{token:account.token,body:{answers}});
    assert.equal(personalSubmit.status,200);
    assert.equal(personalSubmit.json.returnTo,undefined);
    const sharedSubmit = await t.call("POST",submitPath,{cookie:initialCookie,body:{answers}});
    assert.equal(sharedSubmit.status,200);
    assert.equal(sharedSubmit.json.returnTo,"/main#result="+session.id);
    assert.match(sharedSubmit.headers["set-cookie"][0],/Max-Age=0/i);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie:initialCookie})).status,401);
    assert.equal((await t.call("POST",url,{cookie:initialCookie,body:payload})).status,401);
    const replacement = await t.call("POST",url,{token,cookie:initialCookie,body:{...payload,clientId:lateGuest.client.id}});
    assert.equal(replacement.status,200);
    const cookie = replacement.headers["set-cookie"][0].split(";")[0];
    assert.notEqual(cookie, initialCookie);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie:initialCookie})).status,401);
    const sharedHome = await t.call("GET","/api/play/me",{cookie});
    assert.equal(sharedHome.status,403);
    assert.equal(sharedHome.json.sharedRoundId,round);
    assert.equal((await t.call("GET","/api/play/me",{cookie,token:account.token})).json.mode,"account");
    assert.equal((await t.call("GET","/api/play/sessions/"+session.id,{cookie,token})).status,200);
    assert.equal((await t.call("POST","/api/ut/groups/"+group.id+"/proposals",{cookie,body:{eventId:"ev-a"}})).status,401);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie})).status,200);
    const unrelatedRound = (await t.call("GET","/api/play/sessions/"+unrelated.id,{token})).json.currentRoundId;
    assert.equal((await t.call("GET","/api/play/rounds/"+unrelatedRound,{cookie})).status,404);
    assert.equal((await t.call("POST",submitPath,{cookie,body:{answers}})).status,200);
    assert.equal((await t.call("POST",submitPath,{cookie,body:{answers}})).status,401);
    assert.equal(t.db.get("SELECT choice_mode FROM play_submission_context WHERE round_id=? AND client_id=?",[round,lateGuest.client.id]).choice_mode,"assisted");
    const summary = (await t.call("GET","/api/play/sessions/"+session.id,{token})).json;
    assert.deepEqual(new Set(summary.participants.filter((person)=>person.current).map((person)=>person.alias)),
      new Set(["가람","나래","참여 계정"]));
    const removeGuest = "/api/ut/groups/"+group.id+"/members/"+lateGuest.client.id;
    assert.equal((await t.call("DELETE",removeGuest,{token:account.token})).status,403);
    assert.equal((await t.call("DELETE",removeGuest,{token})).status,200);
    assert.equal((await t.call("DELETE",removeGuest,{token})).status,404);
    assert.equal(t.db.get("SELECT choice_mode FROM play_submission_context WHERE round_id=? AND client_id=?",[round,lateGuest.client.id]).choice_mode,"assisted");
    assert.equal((await t.call("POST","/api/play/logout",{cookie,body:{}})).status,200);
    assert.equal((await t.call("GET","/api/play/rounds/"+round,{cookie})).status,401);
  } finally { await t.done(); }
});
