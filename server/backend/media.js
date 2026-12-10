"use strict";
// 사진 저장소. DB에는 사진 대신 "media:<id>"만 남기고, 응답에는 "/media/<id>" 주소만 담는다.
//   MEDIA_STORAGE=s3  사진은 S3에. 브라우저가 presigned PUT 주소로 S3에 직접 한 장씩 올린다.
//                     /media/<id>는 10분짜리 presigned GET 주소로 보낸다(302).
//   그 밖(기본, PC 개발·테스트)  같은 흐름을 이 서버의 gw_media_blobs 테이블로 흉내 낸다.
// 예전 앱이 보내는 data URL(base64)도 받는다. S3 모드에서는 받은 즉시 S3로 옮긴다.
// 주소의 <id>는 128비트 무작위 값이라 추측할 수 없다. 지금까지 data URL을 권한 있는 응답에만 넣던 것과 같은 보호 수준이다.
const crypto = require("node:crypto");
const { httpError, nowIso } = require("./http");

const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
// 브라우저가 1000px 안팎으로 줄여 올리므로 넉넉하게 잡는다.
const KINDS = { gallery: 1500000, access: 1000000, visit: 1000000, poster: 2500000 };
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const TOKEN_RE = /^media:([A-Za-z0-9_-]{22})$/;
const URL_RE = /^\/media\/([A-Za-z0-9_-]{22})$/;
const DATA_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function sniff(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return "";
}

const tokenId = (value) => TOKEN_RE.exec(value)?.[1] || URL_RE.exec(value)?.[1] || null;
const publicUrl = (value) => {
  const id = TOKEN_RE.exec(String(value || ""))?.[1];
  return id ? "/media/" + id : value;
};

// 이 사진 값을 참조하는 곳들. 정리(sweep) 때 참조가 하나도 없는 사진만 지운다.
const REFERENCES = [
  "SELECT 1 FROM gw_worker_photos WHERE image_data=?",
  "SELECT 1 FROM gw_worker_photo_gallery WHERE image_data=?",
  "SELECT 1 FROM gw_session_photos WHERE image_data=?",
  "SELECT 1 FROM gw_session_photo_gallery WHERE image_data=?",
  "SELECT 1 FROM gw_access_review_photos WHERE data=?",
  "SELECT 1 FROM gw_access_request_photos WHERE data=?",
];

function createMedia(db, { storage = "db", s3 = null, secret = crypto.randomBytes(32) } = {}) {
  const useS3 = storage === "s3" && !!s3;
  const sign = (id, expires) => crypto.createHmac("sha256", secret).update(id + ":" + expires).digest("base64url");
  const row = (id) => (ID_RE.test(id || "") ? db.get("SELECT * FROM gw_media WHERE id=?", [id]) : null);
  const objectKey = (kind, id, type) => (kind === "poster" ? "posters/" : "media/") + id + "." + TYPES[type];

  // ── 1) 업로드 시작: 주소를 받아 브라우저가 직접 올린다
  async function begin({ owner, kind, contentType, size }) {
    const max = KINDS[kind];
    if (!max || kind === "poster") throw httpError(400, "올릴 수 없는 사진 종류예요.");
    if (!TYPES[contentType]) throw httpError(400, "JPG, PNG, WEBP 사진만 올릴 수 있어요.");
    if (!Number.isSafeInteger(size) || size < 16) throw httpError(400, "사진 파일이 올바르지 않아요.");
    if (size > max) throw httpError(413, "사진 용량이 너무 커요.");
    const pending = db.get("SELECT count(*) AS n FROM gw_media WHERE owner=? AND status='pending' AND created_at>?",
      [owner, new Date(Date.now() - DAY).toISOString()]).n;
    if (pending >= 40) throw httpError(429, "올리는 중인 사진이 많아요. 잠시 후 다시 시도해 주세요.");
    const id = crypto.randomBytes(16).toString("base64url");
    const key = objectKey(kind, id, contentType);
    db.run(`INSERT INTO gw_media(id,kind,owner,storage,object_key,content_type,bytes,status,created_at)
      VALUES(?,?,?,?,?,?,?,'pending',?)`, [id, kind, owner, useS3 ? "s3" : "db", key, contentType, size, nowIso()]);
    let url;
    if (useS3) url = await s3.presignPut(key, { contentType, contentLength: size, expires: 600 });
    else {
      const expires = Date.now() + 10 * 60 * 1000;
      url = `/api/media-upload/${id}?expires=${expires}&sig=${sign(id, expires)}`;
    }
    return { id, token: "media:" + id, upload: { method: "PUT", url, headers: { "Content-Type": contentType } } };
  }

  // DB 저장 모드에서 S3 PUT을 흉내 내는 주소
  async function localPut(req, id, query) {
    const media = row(id);
    const expires = Number(query.get("expires"));
    const given = Buffer.from(String(query.get("sig") || ""));
    const expected = Buffer.from(sign(id, expires));
    if (!media || media.storage !== "db" || media.status !== "pending" || !(expires > Date.now()) ||
        given.length !== expected.length || !crypto.timingSafeEqual(given, expected))
      throw httpError(403, "업로드 주소가 만료되었어요. 다시 시도해 주세요.");
    if ((req.headers["content-type"] || "") !== media.content_type) throw httpError(400, "사진 형식이 맞지 않아요.");
    const chunks = [];
    let length = 0;
    for await (const chunk of req) {
      length += chunk.length;
      if (length > media.bytes) throw httpError(413, "사진 용량이 너무 커요.");
      chunks.push(chunk);
    }
    if (length !== media.bytes) throw httpError(400, "사진이 끝까지 올라가지 않았어요.");
    db.run("INSERT INTO gw_media_blobs(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", [id, Buffer.concat(chunks)]);
  }

  // ── 2) 업로드 완료 확인: 실제 크기와 파일 내용(첫 바이트)을 확인한다
  async function complete({ id, owners }) {
    const media = row(id);
    if (!media || !owners.includes(media.owner)) throw httpError(404, "사진을 찾을 수 없어요.");
    if (media.status === "ready") return { token: "media:" + id, url: "/media/" + id };
    let size, head;
    try {
      if (media.storage === "s3") {
        const info = await s3.head(media.object_key);
        size = info?.size;
        head = info ? await s3.firstBytes(media.object_key) : null;
      } else {
        const blob = db.get("SELECT data FROM gw_media_blobs WHERE id=?", [id])?.data;
        size = blob?.length;
        head = blob ? Buffer.from(blob).subarray(0, 16) : null;
      }
    } catch {
      throw httpError(502, "사진 저장을 확인하지 못했어요. 다시 시도해 주세요.");
    }
    if (!head) throw httpError(409, "사진이 아직 올라가지 않았어요. 다시 시도해 주세요.");
    if (size !== media.bytes || sniff(head) !== media.content_type) {
      await discard(media);
      throw httpError(400, "사진 파일이 올바르지 않아요. 다른 사진을 골라 주세요.");
    }
    db.run("UPDATE gw_media SET status='ready' WHERE id=? AND status='pending'", [id]);
    return { token: "media:" + id, url: "/media/" + id };
  }

  // 저장소에 실제 파일이 남아 있는지(콘솔에서 직접 지운 경우 등) 확인한다.
  async function exists(media) {
    if (media.storage === "s3") return !!(await s3.head(media.object_key));
    return !!db.get("SELECT 1 FROM gw_media_blobs WHERE id=?", [media.id]);
  }

  async function discard(media) {
    if (media.storage === "s3") await s3.remove(media.object_key).catch(() => {});
    db.run("DELETE FROM gw_media_blobs WHERE id=?", [media.id]);
    db.run("DELETE FROM gw_media WHERE id=?", [media.id]);
  }

  // 서버가 직접 받은 바이트를 저장한다(예전 앱의 data URL, 기존 데이터 이전, 포스터).
  async function storeBuffer(bytes, { owner, kind, sha = null }) {
    const contentType = sniff(bytes);
    if (!contentType) throw httpError(400, "JPG, PNG, WEBP 사진만 올릴 수 있어요.");
    if (bytes.length > KINDS[kind]) throw httpError(413, "사진 용량이 너무 커요.");
    const digest = sha || crypto.createHash("sha256").update(bytes).digest("hex");
    const same = db.get("SELECT id FROM gw_media WHERE sha256=? AND owner=? AND kind=? AND status='ready' AND storage=?",
      [digest, owner, kind, useS3 ? "s3" : "db"]);
    if (same) return same.id;
    const id = crypto.randomBytes(16).toString("base64url");
    const key = objectKey(kind, id, contentType);
    if (useS3) {
      await s3.put(key, bytes, contentType, kind === "poster" ? "public, max-age=31536000, immutable" : undefined);
      const info = await s3.head(key);
      if (info?.size !== bytes.length) throw Error("S3_VERIFY_FAILED");
    }
    db.tx(() => {
      db.run(`INSERT INTO gw_media(id,kind,owner,storage,object_key,content_type,bytes,sha256,status,created_at)
        VALUES(?,?,?,?,?,?,?,?,'ready',?)`, [id, kind, owner, useS3 ? "s3" : "db", key, contentType, bytes.length, digest, nowIso()]);
      if (!useS3) db.run("INSERT INTO gw_media_blobs(id,data) VALUES(?,?)", [id, bytes]);
    });
    return id;
  }

  // ── 3) 저장 API가 받은 사진 값 정리
  //   "media:<id>"·"/media/<id>" → 이 사용자가 올린 완료된 사진인지 확인
  //   data URL(예전 앱) → legacy 규칙(패턴·길이)을 지키는지 확인. S3 모드면 S3로 옮긴다.
  async function accept(values, { owners, kind, legacy }) {
    const out = [];
    for (const value of values) {
      if (typeof value !== "string") throw httpError(400, "사진 값이 올바르지 않아요.");
      const id = tokenId(value);
      if (id) {
        const media = row(id);
        if (!media || media.status !== "ready" || !owners.includes(media.owner) || media.kind !== kind)
          throw httpError(400, "사진을 다시 올려 주세요.");
        out.push("media:" + id);
        continue;
      }
      if (!legacy(value)) throw httpError(400, "JPG, PNG, WEBP 사진만 등록할 수 있어요.");
      if (!useS3) { out.push(value); continue; }
      out.push("media:" + await storeBuffer(Buffer.from(DATA_RE.exec(value)[2], "base64"), { owner: owners[0], kind }));
    }
    return out;
  }

  // ── 4) /media/<id> 보여 주기
  async function serve(id, { send, res }) {
    const media = row(id);
    if (!media || media.status !== "ready") throw httpError(404, "NOT_FOUND");
    if (media.storage === "s3") {
      // 서명 시각을 정각으로 맞춰 한 시간 동안 같은 주소를 준다. 그래야 새로고침해도 브라우저가
      // 저장해 둔 사진을 그대로 쓰고 S3에서 다시 받지 않는다. 주소는 정각부터 2시간 유효하고,
      // 이 안내(302)는 그 시간 안에서만 브라우저에 저장되게 한다(만료 10분 전까지).
      const now = Date.now();
      const start = Math.floor(now / HOUR) * HOUR;
      const { url, until } = await s3.presignGet(media.object_key, {
        expires: 2 * HOUR / 1000, date: new Date(start), cacheControl: "private, max-age=31536000, immutable" });
      const maxAge = Math.max(0, Math.floor((Math.min(start + HOUR, until - 10 * 60 * 1000) - now) / 1000));
      res.writeHead(302, { Location: url, "Cache-Control": `private, max-age=${maxAge}`, "Referrer-Policy": "no-referrer" });
      return res.end();
    }
    const blob = db.get("SELECT data FROM gw_media_blobs WHERE id=?", [id])?.data;
    if (!blob) throw httpError(404, "NOT_FOUND");
    send(Buffer.from(blob), 200, media.content_type, { "Cache-Control": "private, max-age=31536000, immutable" });
  }

  // ── 5) 정리: 하루가 지나도 저장되지 않은 사진, 어디에서도 쓰지 않는 사진을 지운다(탈퇴·삭제 포함)
  async function sweep(limit = 200) {
    const before = new Date(Date.now() - DAY).toISOString();
    const rows = db.all("SELECT * FROM gw_media WHERE created_at<? AND kind<>'poster' ORDER BY created_at LIMIT ?", [before, limit * 5]);
    let removed = 0;
    for (const media of rows) {
      if (removed >= limit) break;
      const token = "media:" + media.id;
      if (media.status === "ready" && (REFERENCES.some((sql) => db.get(sql, [token])) ||
          db.get("SELECT 1 FROM play_visit_reviews WHERE instr(photos,?)>0", ['"' + token + '"']))) continue;
      try {
        await discard(media);
        removed++;
      } catch {}
    }
    return removed;
  }

  return {
    enabled: useS3, begin, localPut, complete, accept, serve, sweep, storeBuffer, publicUrl, exists,
    connectOrigin: useS3 ? s3.endpointOrigin : null,
  };
}

// 환경변수(config.media)대로 만든다. S3 모드면 EC2 인스턴스 역할 자격 증명을 쓴다.
function mediaFromConfig(db, media = require("./config").config.media) {
  if (media.storage !== "s3") return createMedia(db);
  const { createS3 } = require("./s3");
  return createMedia(db, { storage: "s3", s3: createS3({ bucket: media.bucket, region: media.region }) });
}

module.exports = { createMedia, mediaFromConfig, publicUrl, sniff, tokenId, DATA_RE, TYPES, KINDS };
