"use strict";
// HTTP 공용 도우미: server.js와 라우트 모듈들이 함께 쓴다.
const crypto = require("node:crypto");
const { config } = require("./config");

// 사진을 S3에 직접 올릴 때만 S3 주소로의 연결(connect-src)을 연다.
const s3Origin = config.media.storage === "s3" ? ` https://${config.media.bucket}.s3.${config.media.region}.amazonaws.com` : "";
const CSP =
  `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: http: data: blob:; connect-src 'self'${s3Origin}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`;

class HttpError extends Error {
  constructor(status,message) {
    super(message);
    this.status = status;
  }
}
const httpError = (status, message) => new HttpError(status,message);
const etagOf = (buf) => '"' + crypto.createHash("sha1").update(buf).digest("base64url") + '"';
const secondsUntil = (iso) => Math.max(0, Math.floor((Date.parse(iso) - Date.now()) / 1000));
const nowIso = () => new Date().toISOString();
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const newToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

// HttpOnly(스크립트로 못 읽음) + SameSite=Lax(다른 사이트의 POST에는 안 붙음) 쿠키
const cookie = (name, value, maxAge, secure, cookiePath = "/") =>
  `${name}=${value}; HttpOnly; SameSite=Lax; Path=${cookiePath}; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// JSON 본문 읽기: Content-Type·크기·형식(객체) 검사
async function readJson(req, limit, tooLarge = "요청이 너무 큽니다.") {
  if (!(req.headers["content-type"] || "").startsWith("application/json"))
    throw httpError(415, "JSON 요청이 필요합니다.");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > limit) throw httpError(413, tooLarge);
  }
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw httpError(400, "JSON 형식 오류");
}

// 키(IP 등)별로 windowMs 안에 max번까지 허용
function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key) => {
    const t = Date.now();
    const recent = (hits.get(key) || []).filter((x) => t - x < windowMs);
    const allowed = recent.length < max;
    if (allowed) recent.push(t);
    hits.set(key, recent);
    if (hits.size > 10000) for (const [k, v] of hits) if (!v.length || t - v.at(-1) >= windowMs) hits.delete(k);
    return allowed;
  };
}

const todayKST = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

// 응답 도우미. 모든 응답에 보안 헤더를 붙인다.
function responder(res) {
  const send = (data, statusCode = 200, mime = "application/json; charset=utf-8", extra = {}) => {
    const body = Buffer.isBuffer(data) ? data : Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
    res.writeHead(statusCode, {
      "Content-Type": mime,
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      ...extra,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": CSP,
    });
    res.end(body);
  };
  const redirect = (location, setCookie) => {
    res.writeHead(302, {
      Location: location,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      ...(setCookie && { "Set-Cookie": setCookie }),
    });
    res.end();
  };
  return { send, redirect };
}

// 경로 끝부분을 안전하게 꺼낸다: "/api/worker/photos/<id>" → "<id>"
const pathTail = (pathname, prefix) => decodeURIComponent(pathname.slice(prefix.length));

module.exports = {
  HttpError,
  httpError,
  etagOf,
  secondsUntil,
  nowIso,
  sha256,
  newToken,
  cookie,
  cookies,
  readJson,
  rateLimiter,
  todayKST,
  responder,
  pathTail,
};
