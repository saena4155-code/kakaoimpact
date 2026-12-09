// 사진 저장소(media.js): 한 장씩 올리기 → 완료 확인 → 저장 API에는 번호만, 응답에는 /media 주소만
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
const { createMedia } = require("../media");
const { migrateMedia, pruneMissingMedia } = require("../media-migrate");
const { presign, signHeaders, createS3 } = require("../s3");
const { cachePosters } = require("../poster-cache");

const ORIGIN = "http://localhost:" + config.port;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 7)]);
const dataUrl = (bytes, type = "image/jpeg") => `data:${type};base64,${bytes.toString("base64")}`;

// 메모리 안의 가짜 S3
function fakeS3() {
  const objects = new Map();
  return {
    objects,
    endpointOrigin: "https://bucket.s3.ap-southeast-2.amazonaws.com",
    async presignPut(key) { return "https://bucket.s3.ap-southeast-2.amazonaws.com/" + key + "?X-Amz-Signature=put"; },
    async presignGet(key, { date = new Date(), expires = 600 } = {}) { return { url: "https://bucket.s3.ap-southeast-2.amazonaws.com/" + key + "?X-Amz-Signature=get", until: date.getTime() + expires * 1000 }; },
    async put(key, body) { objects.set(key, Buffer.from(body)); },
    async head(key) { const o = objects.get(key); return o ? { size: o.length } : null; },
    async firstBytes(key, n = 16) { return objects.get(key).subarray(0, n); },
    async remove(key) { objects.delete(key); },
  };
}

async function setup(media) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-media-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", ["ev-a", "seq-a", JSON.stringify({
    title: { value: "전시" }, start: { value: "2020-01-01" }, end: { value: "2099-12-31" },
    image: { value: "https://example.com/poster.jpg" },
  }), new Date().toISOString()]);
  const store = media ? media(db) : undefined;
  const server = http.createServer(handler(createCore(db), { schedule() {} }, { diagnostics: () => ({}) },
    undefined, undefined, undefined, undefined, store));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const call = (method, p, { token, body, raw, type } = {}) => new Promise((resolve, reject) => {
    const headers = { Host: "localhost:" + config.port, Origin: ORIGIN };
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    if (raw) headers["Content-Type"] = type;
    const r = http.request({ port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buffer = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buffer); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, json, buffer });
      });
    });
    r.on("error", reject);
    if (body) r.write(JSON.stringify(body));
    if (raw) r.write(raw);
    r.end();
  });
  const worker = async (username) => (await call("POST", "/api/mobile/register", {
    body: { username, password: "River123!Stone", nickname: "지원자 " + username, role: "worker" },
  })).json.token;
  const done = async () => {
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { db, call, worker, done, store };
}

test("S3 서명이 AWS 공식 예제 값과 같다", () => {
  const credentials = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const date = new Date("2013-05-24T00:00:00Z");
  const url = presign({ method: "GET", bucket: "examplebucket", region: "us-east-1", key: "test.txt", credentials,
    expires: 86400, date, host: "https://examplebucket.s3.amazonaws.com" });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
  const headers = signHeaders({ method: "GET", url: "https://examplebucket.s3.amazonaws.com/test.txt", region: "us-east-1",
    credentials, headers: { range: "bytes=0-9" }, date });
  assert.match(headers.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test("사진을 한 장씩 올리고 저장 API와 응답에는 번호·주소만 오간다", async () => {
  const t = await setup();
  try {
    const token = await t.worker("mediaw1");
    const other = await t.worker("mediaw2");
    const start = await t.call("POST", "/api/ut/uploads", { token, body: { kind: "gallery", contentType: "image/jpeg", size: JPEG.length } });
    assert.equal(start.status, 200);
    assert.match(start.json.token, /^media:[A-Za-z0-9_-]{22}$/);
    // 완료 전에는 저장할 수 없다
    assert.equal((await t.call("POST", "/api/worker/photo-gallery/ev-a", { token, body: { images: [start.json.token] } })).status, 400);
    const put = await t.call("PUT", start.json.upload.url, { raw: JPEG, type: "image/jpeg" });
    assert.equal(put.status, 200);
    assert.equal((await t.call("POST", `/api/ut/uploads/${start.json.id}/complete`, { token: other, body: {} })).status, 404);
    const complete = await t.call("POST", `/api/ut/uploads/${start.json.id}/complete`, { token, body: {} });
    assert.equal(complete.status, 200);
    // 다른 지원자는 남의 사진 번호로 저장할 수 없다
    assert.equal((await t.call("POST", "/api/worker/photo-gallery/ev-a", { token: other, body: { images: [start.json.token] } })).status, 400);
    assert.equal((await t.call("POST", "/api/worker/photo-gallery/ev-a", { token, body: { images: [start.json.token] } })).status, 200);
    const gallery = (await t.call("GET", "/api/worker/photo-gallery/ev-a", { token })).json;
    assert.deepEqual(gallery.images, ["/media/" + start.json.id]);
    const image = await t.call("GET", gallery.images[0]);
    assert.equal(image.status, 200);
    assert.equal(image.headers["content-type"], "image/jpeg");
    assert.ok(image.buffer.equals(JPEG));
    assert.equal(t.db.get("SELECT image_data FROM gw_worker_photo_gallery").image_data, start.json.token);
    // 예전 앱의 data URL도 계속 받는다(DB 저장 모드에서는 그대로 저장)
    assert.equal((await t.call("POST", "/api/worker/photo-gallery/ev-a", { token, body: { images: [dataUrl(JPEG)] } })).status, 200);
    assert.equal((await t.call("GET", "/api/worker/photo-gallery/ev-a", { token })).json.images[1], dataUrl(JPEG));
  } finally {
    await t.done();
  }
});

test("사진이 아닌 파일, 크기가 다른 파일, 만료·위조된 주소는 거절한다", async () => {
  const t = await setup();
  try {
    const token = await t.worker("mediaw3");
    const begin = (size = JPEG.length) => t.call("POST", "/api/ut/uploads", { token, body: { kind: "gallery", contentType: "image/jpeg", size } });
    assert.equal((await begin(5000000)).status, 413);
    assert.equal((await t.call("POST", "/api/ut/uploads", { token, body: { kind: "gallery", contentType: "text/html", size: 100 } })).status, 400);
    assert.equal((await t.call("POST", "/api/ut/uploads", { token, body: { kind: "poster", contentType: "image/jpeg", size: 100 } })).status, 400);
    const html = (await begin()).json;
    assert.equal((await t.call("PUT", html.upload.url, { raw: Buffer.alloc(JPEG.length, 0x3c), type: "image/jpeg" })).status, 200);
    assert.equal((await t.call("POST", `/api/ut/uploads/${html.id}/complete`, { token, body: {} })).status, 400);
    assert.equal(t.db.get("SELECT count(*) AS n FROM gw_media WHERE id=?", [html.id]).n, 0);
    const short = (await begin()).json;
    assert.equal((await t.call("PUT", short.upload.url, { raw: JPEG.subarray(0, 20), type: "image/jpeg" })).status, 400);
    const forged = (await begin()).json;
    assert.equal((await t.call("PUT", forged.upload.url.replace(/sig=[^&]+/, "sig=AAAA"), { raw: JPEG, type: "image/jpeg" })).status, 403);
    assert.equal((await t.call("PUT", forged.upload.url, { raw: JPEG, type: "image/png" })).status, 400);
    assert.equal((await t.call("GET", "/media/" + forged.id)).status, 404);
  } finally {
    await t.done();
  }
});

test("S3 모드: /media는 S3 주소로 넘기고, 예전 data URL은 받은 즉시 S3로 옮긴다", async () => {
  const s3 = fakeS3();
  const t = await setup((db) => createMedia(db, { storage: "s3", s3 }));
  try {
    const token = await t.worker("mediaw4");
    const start = (await t.call("POST", "/api/ut/uploads", { token, body: { kind: "gallery", contentType: "image/jpeg", size: JPEG.length } })).json;
    assert.match(start.upload.url, /^https:\/\/bucket\.s3\.ap-southeast-2\.amazonaws\.com\/media\//);
    s3.objects.set(new URL(start.upload.url).pathname.slice(1), JPEG);
    assert.equal((await t.call("POST", `/api/ut/uploads/${start.id}/complete`, { token, body: {} })).status, 200);
    const redirect = await t.call("GET", "/media/" + start.id);
    assert.equal(redirect.status, 302);
    assert.match(redirect.headers.location, /X-Amz-Signature=get$/);
    const maxAge = Number(/max-age=(\d+)/.exec(redirect.headers["cache-control"])[1]);
    assert.ok(maxAge > 0 && maxAge <= 3600, "302는 그 시간 안에서만 저장된다");
    assert.equal((await t.call("POST", "/api/worker/photo-gallery/ev-a", { token, body: { images: [dataUrl(JPEG)] } })).status, 200);
    const stored = t.db.get("SELECT image_data FROM gw_worker_photo_gallery").image_data;
    assert.match(stored, /^media:/);
    assert.equal(s3.objects.size, 2);
  } finally {
    await t.done();
  }
});

test("기존 base64 사진 이전: 같은 사진은 한 번만 올리고 다시 실행해도 안전하며, 쓰지 않는 사진은 정리된다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-media-migrate-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  try {
    const s3 = fakeS3();
    const media = createMedia(db, { storage: "s3", s3 });
    const photo = dataUrl(JPEG);
    db.run("INSERT INTO ut_sessions(id,worker_id,event_ids,code,created_at) VALUES('s1','w1','[]','ABC123',?)", [new Date().toISOString()]);
    db.run("INSERT INTO gw_worker_photos(worker_id,event_id,image_data,updated_at) VALUES('w1','ev-a',?,?)", [photo, new Date().toISOString()]);
    db.run("INSERT INTO gw_worker_photo_gallery(worker_id,event_id,position,image_data) VALUES('w1','ev-a',0,?)", [photo]);
    db.run("INSERT INTO gw_session_photos(session_id,event_id,image_data) VALUES('s1','ev-a',?)", [photo]);
    db.run("INSERT INTO play_visit_reviews(session_id,client_id,event_id,mood,photos,created_at) VALUES('s1','c1','ev-a','good',?,?)",
      [JSON.stringify([photo, photo]), new Date().toISOString()]);
    const dry = await migrateMedia(db, media, { dryRun: true });
    assert.equal(dry.find((r) => r.table === "gw_worker_photos").rows, 1);
    assert.equal(s3.objects.size, 0);
    const report = await migrateMedia(db, media, { dryRun: false });
    assert.equal(report.reduce((sum, r) => sum + r.moved, 0), 4);
    // w1의 같은 사진 3곳은 한 장, 관람 후기(c1)는 따로 한 장
    assert.equal(s3.objects.size, 2);
    const token = db.get("SELECT image_data FROM gw_session_photos").image_data;
    assert.equal(db.get("SELECT image_data FROM gw_worker_photos").image_data, token);
    const visit = JSON.parse(db.get("SELECT photos FROM play_visit_reviews").photos);
    assert.equal(visit[0], visit[1]);
    assert.notEqual(visit[0], token);
    assert.equal((await migrateMedia(db, media, { dryRun: false })).reduce((sum, r) => sum + r.moved, 0), 0);

    // 하루 지난, 어디서도 쓰지 않는 사진만 지운다
    db.run("UPDATE gw_media SET created_at='2000-01-01T00:00:00.000Z'");
    assert.equal(await media.sweep(), 0);
    db.run("DELETE FROM play_visit_reviews");
    assert.equal(await media.sweep(), 1);
    assert.equal(s3.objects.size, 1);
    await assert.rejects(migrateMedia(db, createMedia(db), { dryRun: false }), /MEDIA_STORAGE=s3/);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("포스터 보관: 받은 포스터는 S3에 두고, 실패하면 나중에 다시 시도한다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-poster-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  try {
    const s3 = fakeS3();
    const media = createMedia(db, { storage: "s3", s3 });
    const add = (id, image) => db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [id, "seq-" + id,
      JSON.stringify({ title: { value: id }, end: { value: "2099-12-31" }, image: { value: image } }), new Date().toISOString()]);
    add("ok", "https://museum.example/ok.jpg");
    add("bad", "https://museum.example/bad.jpg");
    // 다녀온 곳에도 보여야 하므로 끝난 전시 포스터도 보관한다
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", ["old", "seq-old",
      JSON.stringify({ title: { value: "old" }, end: { value: "2001-01-01" }, image: { value: "https://museum.example/old.jpg" } }), new Date().toISOString()]);
    const request = async (url) => {
      if (url.endsWith("bad.jpg")) throw Error("HTTP_404");
      return { raw: JPEG, type: "image/jpeg" };
    };
    assert.equal(await cachePosters(db, media, { request }), 2);
    assert.equal(db.get("SELECT status FROM gw_poster_cache WHERE source_url='https://museum.example/old.jpg'").status, "ready");
    const ok = db.get("SELECT * FROM gw_poster_cache WHERE source_url='https://museum.example/ok.jpg'");
    assert.equal(ok.status, "ready");
    assert.ok(s3.objects.has(db.get("SELECT object_key FROM gw_media WHERE id=?", [ok.media_id]).object_key));
    const bad = db.get("SELECT * FROM gw_poster_cache WHERE source_url='https://museum.example/bad.jpg'");
    assert.equal(bad.status, "failed");
    assert.ok(bad.next_at > new Date().toISOString());
    // 다시 돌려도 이미 보관했거나 기다리는 중인 포스터는 받지 않는다
    assert.equal(await cachePosters(db, media, { request: async () => assert.fail("다시 받으면 안 돼요") }), 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("한 시간 안에서는 같은 사진 주소가 나오고, 브라우저가 오래 저장하도록 알려 준다", async () => {
  const s3 = createS3({ bucket: "bucket", region: "ap-southeast-2", credentials: async () => ({ accessKeyId: "AKID", secretAccessKey: "secret", sessionToken: "tok", expires: Date.now() + 6 * 3600e3 }) });
  const hour = new Date(Math.floor(Date.now() / 3600e3) * 3600e3);
  const opts = { expires: 7200, date: hour, cacheControl: "private, max-age=31536000, immutable" };
  const a = await s3.presignGet("media/x.jpg", opts);
  const b = await s3.presignGet("media/x.jpg", opts);
  assert.equal(a.url, b.url);
  assert.match(a.url, /response-cache-control=private%2C%20max-age%3D31536000%2C%20immutable/);
  assert.equal(a.until, hour.getTime() + 7200e3);
  const short = await createS3({ bucket: "bucket", region: "ap-southeast-2", credentials: async () => ({ accessKeyId: "A", secretAccessKey: "s", expires: hour.getTime() + 60e3 }) }).presignGet("media/x.jpg", opts);
  assert.equal(short.until, hour.getTime() + 60e3, "임시 자격 증명이 먼저 끝나면 그때까지만 유효");
});

test("S3에서 직접 지운 사진은 media-check로 찾고, --fix면 지원자 사진·투표 카드·후기에서 뺀다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-media-check-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  try {
    const s3 = fakeS3();
    const media = createMedia(db, { storage: "s3", s3 });
    const gone = "media:" + await media.storeBuffer(JPEG, { owner: "user:w1", kind: "gallery" });
    const kept = "media:" + await media.storeBuffer(Buffer.concat([JPEG, Buffer.from([1])]), { owner: "user:w1", kind: "gallery" });
    const only = "media:" + await media.storeBuffer(Buffer.concat([JPEG, Buffer.from([2])]), { owner: "user:w1", kind: "gallery" });
    const now = new Date().toISOString();
    db.run("INSERT INTO gw_worker_photos(worker_id,event_id,image_data,updated_at) VALUES('w1','ev-a',?,?)", [gone, now]);
    db.run("INSERT INTO gw_worker_photo_gallery(worker_id,event_id,position,image_data) VALUES('w1','ev-a',0,?),('w1','ev-a',1,?)", [gone, kept]);
    db.run("INSERT INTO gw_session_photos(session_id,event_id,image_data) VALUES('s1','ev-b',?)", [only]);
    db.run("INSERT INTO gw_session_photo_gallery(session_id,event_id,position,image_data) VALUES('s1','ev-b',0,?)", [only]);
    db.run("INSERT INTO gw_session_photo_settings(session_id,event_id,include_original) VALUES('s1','ev-b',0)");
    db.run("INSERT INTO play_visit_reviews(session_id,client_id,event_id,mood,photos,created_at) VALUES('s1','c1','ev-a','good',?,?)", [JSON.stringify([gone, kept]), now]);
    for (const token of [gone, only]) s3.objects.delete(db.get("SELECT object_key FROM gw_media WHERE id=?", [token.slice(6)]).object_key);

    const check = await pruneMissingMedia(db, media);
    assert.equal(check.checked, 3);
    assert.deepEqual(check.missing.map((m) => "media:" + m.id).sort(), [gone, only].sort());
    assert.equal(db.get("SELECT count(*) AS n FROM gw_worker_photo_gallery").n, 2, "확인만 할 때는 바꾸지 않는다");

    await pruneMissingMedia(db, media, { fix: true });
    assert.deepEqual(db.all("SELECT image_data FROM gw_worker_photo_gallery").map((r) => r.image_data), [kept]);
    assert.equal(db.get("SELECT image_data FROM gw_worker_photos").image_data, kept, "대표 사진은 남은 첫 사진으로");
    assert.equal(db.get("SELECT count(*) AS n FROM gw_session_photos").n, 0);
    assert.equal(db.get("SELECT include_original FROM gw_session_photo_settings").include_original, 1, "추가 사진이 없으면 원래 전시 사진을 보인다");
    assert.deepEqual(JSON.parse(db.get("SELECT photos FROM play_visit_reviews").photos), [kept]);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_media").n, 1);
    assert.equal((await pruneMissingMedia(db, media)).missing.length, 0);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("포스터는 원래 주소 그대로 보내고, 깨졌을 때 /media/poster?u=로 S3 사본을 찾는다", async () => {
  const s3 = fakeS3();
  const previous = config.media.posterCache;
  config.media.posterCache = true;
  const t = await setup((db) => createMedia(db, { storage: "s3", s3 }));
  try {
    const id = await t.store.storeBuffer(JPEG, { owner: "system", kind: "poster" });
    t.db.run("INSERT INTO gw_poster_cache(source_url,media_id,status,attempts,updated_at) VALUES(?,?,'ready',0,?)",
      ["https://example.com/poster.jpg", id, new Date().toISOString()]);
    const event = (await t.call("GET", "/api/events/ev-a")).json;
    assert.equal(event.fields.image.value, "https://example.com/poster.jpg", "평소에는 원래 주소");
    const copy = await t.call("GET", "/media/poster?u=" + encodeURIComponent("https://example.com/poster.jpg"));
    assert.equal(copy.status, 302);
    assert.match(copy.headers.location, /^https:\/\/bucket\.s3\.ap-southeast-2\.amazonaws\.com\/posters\//);
    assert.equal((await t.call("GET", "/media/poster?u=" + encodeURIComponent("https://example.com/none.jpg"))).status, 404);
    config.media.posterCache = false;
    assert.equal((await t.call("GET", "/media/poster?u=" + encodeURIComponent("https://example.com/poster.jpg"))).status, 404, "기능을 끄면 사본도 안 준다");
  } finally {
    config.media.posterCache = previous;
    await t.done();
  }
});

test("서버가 S3에 올릴 때 content-length를 직접 넣지 않는다(Node 22 fetch가 거절함)", async () => {
  let sent;
  const s3 = createS3({ bucket: "bucket", region: "ap-southeast-2",
    credentials: async () => ({ accessKeyId: "A", secretAccessKey: "s", sessionToken: "t" }),
    fetchImpl: async (url, init) => { sent = init; return { ok: true, status: 200 }; } });
  await s3.put("posters/x.jpg", new Uint8Array(JPEG), "image/jpeg", "public, max-age=31536000, immutable");
  assert.equal(Object.keys(sent.headers).some((name) => name.toLowerCase() === "content-length"), false);
  assert.doesNotMatch(sent.headers.authorization, /content-length/);
  assert.ok(Buffer.isBuffer(sent.body) && sent.body.length === JPEG.length);
});
