"use strict";
// 고루다 HTTP 서버: 라우트 연결과 정적 파일만 담당한다. 기능별 처리는 각 모듈에 있다.
//   http.js            응답·쿠키·JSON 도우미
//   events.js          전시 목록·상세·상태
//   mobile-auth.js     /api/mobile  지원자·참여자 계정(Bearer)
//   ut-routes.js       /api/ut, /api/worker  투표·지원자 편집
//   play.js            /j, /api/play  [B 라인] 링크 진입·스티커 응답·방문 결정
//   easy-description.js /api/easy-description  AI 쉬운 설명
//   auth.js, social-oauth.js  /api/auth, /api/oauth  이메일·소셜 로그인(/explore 화면)
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { config, redact } = require("./config");
const { openDatabase } = require("./database");
const { createCore } = require("./core");
const { createCultureAPI } = require("./culture-api");
const { createAccessibilityAPI, createAccessibilityStore } = require("./accessibility-api");
const { createAI } = require("./ai");
const { createWorker } = require("./worker");
const { createAuth } = require("./auth");
const { createSocial } = require("./social-oauth");
const { startAccessibilityRefresh } = require("./accessibility-refresh");
const { createEvents, publicExhibition } = require("./events");
const { createCards } = require("./cards");
const { retryKakaoUnlink } = require("./account-withdrawal");
const { createMobileAuth, ROLES } = require("./mobile-auth");
const { createUtRoutes } = require("./ut-routes");
const { createPlay } = require("./play");
const { createEasyDescription } = require("./easy-description");
const { mediaFromConfig } = require("./media");
const { posterMediaId, cachePosters } = require("./poster-cache");
const { HttpError, httpError, etagOf, secondsUntil, cookie, cookies, readJson, rateLimiter, responder, newToken } = require("./http");
const { createSuperAdmin } = require("../../admin/backend/super-admin");
const { handleAdminRoute } = require("../../admin/backend/routes");

// ── 로그인 후 이동할 화면(이메일·소셜 로그인, /explore 화면용)
function afterLogin(/* user */) {
  return "/explore#results";
}

const SESSION_COOKIE = "gw_session";
const STATE_COOKIE = "gw_oauth_state";
const MOBILE_OAUTH_PATH = "/api/oauth/mobile-session";
const MOBILE_OAUTH_TTL = 60;

function mobileOAuthReturn(flow, params) {
  const query = new URLSearchParams(params);
  if (flow.role) query.set("role", flow.role);
  if (flow.invite) query.set("join", flow.invite);
  if (flow.qr) query.set("qr", flow.qr);
  if (flow.withdraw) query.set("withdraw", "1");
  return "/main?" + query;
}
const ADMIN_FRONTEND = path.resolve(config.root, "..", "admin", "frontend");
const FRONTEND = path.join(config.root, "frontend");

// 정적 파일(화이트리스트)과 캐시 정책
//   HTML·JS·CSS·매니페스트·서비스워커: no-cache + ETag → 안 바뀌었으면 304
//   아이콘: 7일 캐시(바꿀 때는 파일 이름을 바꾼다) / API 응답: no-store(send 기본값)
const STATIC = {
  // 관리자
  "/admin": "admin-console.html",
  "/admin-console.html": "admin-console.html",
  "/admin-console.js": "admin-console.js",
  "/admin-console.css": "admin-console.css",
  // 지원자·참여자 앱(/main). 예전 주소 /ut, /ut.html은 /main으로 넘긴다(handler 참고).
  "/main": "ut.html",
  "/ut.css": "ut.css",
  "/ut.js": "ut.js",
  "/text-size.js": "text-size.js",
  "/ut-play.js": "ut-play.js", // [B] 지원자 화면의 참여자 링크·방문 결정 패널
  "/ut-manifest.webmanifest": "ut-manifest.webmanifest",
  "/ut-sw.js": "ut-sw.js",
  // [B] 당사자 화면(링크 진입 후)
  "/visit-info": "visit-info.html",
  "/visit-info.js": "visit-info.js",
  "/play": "play.html",
  "/play.html": "play.html",
  "/play.js": "play.js",
  "/goruda-runtime.js": "goruda-runtime.js",
  "/play.css": "play.css",
  "/mobile-frame.css": "mobile-frame.css",
  "/design-system.css": "design-system.css",
  "/icons/ds-home.svg": "icons/ds-home.svg",
  "/icons/ds-search.svg": "icons/ds-search.svg",
  "/icons/ds-vote.svg": "icons/ds-vote.svg",
  "/icons/ds-response-like.svg": "icons/ds-response-like.svg",
  "/icons/ds-response-unsure.svg": "icons/ds-response-unsure.svg",
  "/icons/ds-response-hate.svg": "icons/ds-response-hate.svg",
  "/icons/ds-settings.svg": "icons/ds-settings.svg",
  "/icons/ds-back.svg": "icons/ds-back.svg",
  "/icons/ds-right.svg": "icons/ds-right.svg",
  "/icons/ds-down.svg": "icons/ds-down.svg",
  "/icons/ds-close.svg": "icons/ds-close.svg",
  "/icons/ds-filter.svg": "icons/ds-filter.svg",
  "/icons/ds-check.svg": "icons/ds-check.svg",
  "/icons/ds-plus.svg": "icons/ds-plus.svg",
  "/icons/ds-bell.svg": "icons/ds-bell.svg",
  "/icons/ds-person.svg": "icons/ds-person.svg",
  "/icons/ds-sound.svg": "icons/ds-sound.svg",
  "/icons/ds-help.svg": "icons/ds-help.svg",
  "/icons/ds-record.svg": "icons/ds-record.svg",
  "/icons/exhibition-default.svg": "icons/exhibition-default.svg",
  "/icons/auth-logo-mark.svg": "icons/auth-logo-mark.svg",
  "/icons/auth-check-on.svg": "icons/auth-check-on.svg",
  "/icons/auth-check-off.svg": "icons/auth-check-off.svg",
  "/icons/ds-home-color.svg": "icons/ds-home-color.svg",
  "/icons/ds-settings-color.svg": "icons/ds-settings-color.svg",
  "/icons/ds-search-color.svg": "icons/ds-search-color.svg",
  "/icons/ds-go.svg": "icons/ds-go.svg",
  "/icons/ds-link.svg": "icons/ds-link.svg",
  "/icons/ds-dot.svg": "icons/ds-dot.svg",
  "/icons/ds-calendar.svg": "icons/ds-calendar.svg",
  "/icons/ds-pet.svg": "icons/ds-pet.svg",
  "/icons/ds-headphone.svg": "icons/ds-headphone.svg",
  "/icons/ds-door.svg": "icons/ds-door.svg",
  "/icons/ds-accessible.svg": "icons/ds-accessible.svg",
  "/icons/ds-wc.svg": "icons/ds-wc.svg",
  "/icons/ds-parking.svg": "icons/ds-parking.svg",
  "/icons/ds-hand.svg": "icons/ds-hand.svg",
  "/icons/ds-user.svg": "icons/ds-user.svg",
  "/icons/ds-share.svg": "icons/ds-share.svg",
  "/icons/ds-notification.svg": "icons/ds-notification.svg",
  "/icons/ds-info.svg": "icons/ds-info.svg",
  "/icons/ds-cancel.svg": "icons/ds-cancel.svg",
  "/icons/ds-vote-circle.svg": "icons/ds-vote-circle.svg",
  "/icons/ds-folder.svg": "icons/ds-folder.svg",
  "/icons/ds-trip.svg": "icons/ds-trip.svg",
  "/icons/ds-bell-badge.svg": "icons/ds-bell-badge.svg",
  "/icons/ds-visit.svg": "icons/ds-visit.svg",
  "/icons/ds-code.svg": "icons/ds-code.svg",
  "/icons/ds-calendar-color.svg": "icons/ds-calendar-color.svg",
  "/icons/ds-location.svg": "icons/ds-location.svg",
  "/icons/ds-message.svg": "icons/ds-message.svg",
  "/icons/ds-text-size.svg": "icons/ds-text-size.svg",
  "/icons/ds-handshake.svg": "icons/ds-handshake.svg",
  "/icons/ds-thumbs-up.svg": "icons/ds-thumbs-up.svg",
  "/icons/ds-heart.svg": "icons/ds-heart.svg",
  "/PretendardVariable.woff2": "PretendardVariable.woff2",
  // 일반 사용자 탐색 화면(이메일 로그인)
  "/auth": "auth.html",
  "/auth.html": "auth.html",
  "/explore": "index.html",
  "/index.html": "index.html",
  "/offline.html": "offline.html",
  "/app.js": "app.js",
  "/auth-client.js": "auth-client.js",
  "/signup-password.js": "signup-password.js",
  "/pwa.js": "pwa.js",
  "/sw.js": "sw.js",
  "/styles.css": "styles.css",
  "/auth.css": "auth.css",
  "/manifest.webmanifest": "manifest.webmanifest",
  "/favicon.ico": "icons/icon-192.png",
  "/icons/icon-192.png": "icons/icon-192.png",
  "/icons/icon-512.png": "icons/icon-512.png",
  "/icons/icon-maskable-512.png": "icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png": "icons/apple-touch-icon.png",
  "/icons/kakao-sign-in.svg": "icons/kakao-sign-in.svg",
  "/icons/group-profile-green.png": "icons/group-profile-green.png",
  "/icons/group-profile-pink.png": "icons/group-profile-pink.png",
  "/icons/group-profile-yellow.png": "icons/group-profile-yellow.png",
  "/icons/group-profile-green.webp": "icons/group-profile-green.webp",
  "/icons/group-profile-pink.webp": "icons/group-profile-pink.webp",
  "/icons/group-profile-yellow.webp": "icons/group-profile-yellow.webp",
  "/icons/group-profile-edit.svg": "icons/group-profile-edit.svg",
  "/icons/auth-kakao.svg": "icons/auth-kakao.svg",
  "/icons/auth-participant.svg": "icons/auth-participant.svg",
  "/icons/auth-participant-frame.svg": "icons/auth-participant-frame.svg",
  "/icons/auth-worker.svg": "icons/auth-worker.svg",
  "/icons/auth-worker-on.svg": "icons/auth-worker-on.svg",
  "/icons/group-catalog-on.svg": "icons/group-catalog-on.svg",
  "/icons/group-catalog-off.svg": "icons/group-catalog-off.svg",
  "/icons/auth-participant-off.svg": "icons/auth-participant-off.svg",
  "/icons/ds-time-color.svg": "icons/ds-time-color.svg",
  "/icons/vote-done-bell.svg": "icons/vote-done-bell.svg",
  "/icons/vote-done-pin.svg": "icons/vote-done-pin.svg",
  "/icons/vote-done-heart.svg": "icons/vote-done-heart.svg",
  "/icons/vote-done-glow.svg": "icons/vote-done-glow.svg",
  "/icons/sticker-like.svg": "icons/sticker-like.svg",
  "/icons/sticker-unsure.svg": "icons/sticker-unsure.svg",
  "/icons/sticker-hate.svg": "icons/sticker-hate.svg",
  "/icons/ds-sticker-on-like.svg": "icons/ds-sticker-on-like.svg",
  "/icons/ds-sticker-on-unsure.svg": "icons/ds-sticker-on-unsure.svg",
  "/icons/ds-sticker-on-hate.svg": "icons/ds-sticker-on-hate.svg",
  "/icons/goruda-vote-sent.webp": "icons/goruda-vote-sent.webp",
  "/icons/goruda-pray.webp": "icons/goruda-pray.webp",
  "/icons/help-step-1.webp": "icons/help-step-1.webp",
  "/icons/help-step-2.webp": "icons/help-step-2.webp",
  "/icons/help-step-3.webp": "icons/help-step-3.webp",
  "/icons/help-step-4.webp": "icons/help-step-4.webp",
  "/icons/help-step-5.webp": "icons/help-step-5.webp",
  "/icons/goruda-character.png": "icons/goruda-character.png",
  "/icons/goruda-wave.webp": "icons/goruda-wave.webp",
  "/icons/goruda-lets-go.webp": "icons/goruda-lets-go.webp",
  "/icons/goruda-lets-go.png": "icons/goruda-lets-go.png",
  "/icons/goruda-backpack.webp": "icons/goruda-backpack.webp",
  "/icons/goruda-letter.webp": "icons/goruda-letter.webp",
  "/icons/home-sea.webp": "icons/home-sea.webp",
  // 당사자 홈(Figma '당사자 - 홈') 배경·머리 버튼·아래 탭 아이콘
  "/icons/home-landscape.webp": "icons/home-landscape.webp",
  "/icons/goruda-hero-sea.jpg": "icons/goruda-hero-sea.jpg",
  "/icons/goruda-character-stand.png": "icons/goruda-character-stand.png",
  "/icons/goruda-hero-sea.webp": "icons/goruda-hero-sea.webp",
  "/icons/goruda-character-stand.webp": "icons/goruda-character-stand.webp",
  "/icons/vote-ground.svg": "icons/vote-ground.svg",
  "/icons/goruda-character-letter.png": "icons/goruda-character-letter.png",
  "/icons/goruda-character-letter.webp": "icons/goruda-character-letter.webp",
  "/icons/bubble-tail.svg": "icons/bubble-tail.svg",
  "/icons/nav-search.svg": "icons/nav-search.svg",
  "/icons/nav-bell.svg": "icons/nav-bell.svg",
  "/icons/nav-home.svg": "icons/nav-home.svg",
  "/icons/nav-home-off.svg": "icons/nav-home-off.svg",
  "/icons/nav-records.svg": "icons/nav-records.svg",
  "/icons/nav-records-on.svg": "icons/nav-records-on.svg",
  "/icons/nav-settings.svg": "icons/nav-settings.svg",
  "/icons/nav-settings-on.svg": "icons/nav-settings-on.svg",
  "/icons/icon-right.svg": "icons/icon-right.svg",
  "/icons/badge-dot.svg": "icons/badge-dot.svg",
};
const MIME = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
  webmanifest: "application/manifest+json; charset=utf-8",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  webm: "video/webm",
  svg: "image/svg+xml",
  mp4: "video/mp4",
};
// Expo 개발 서버(같은 와이파이)에서 오는 /api/mobile 요청만 CORS 허용
const EXPO_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1|(?:10|192\.168)\.\d+\.\d+):\d+$/;

function handler(
  core,
  worker,
  accessibilityAPI,
  auth = createAuth(core.db),
  accessibility = createAccessibilityStore(core.db),
  naverAuto,
  superAdmin = createSuperAdmin(),
  media = mediaFromConfig(core.db),
) {
  const db = core.db;
  const oauthStartLimit = rateLimiter(30, 5 * 60 * 1000);
  const authLimit = rateLimiter(10, 15 * 60 * 1000); // 가입·로그인: 15분 10회
  const collectionLimit = rateLimiter(5, 15 * 60 * 1000);
  const adminSearchLimit = rateLimiter(10,60*1000);
  const adminSearches = new Set();
  async function runAdminSearch(id,task) {
    if (adminSearches.has(id)) throw httpError(409,"이미 이 전시를 검색하고 있어요.");
    if (!adminSearchLimit("super-admin")) throw httpError(429,"검색 요청이 많아요. 잠시 후 다시 시도해 주세요.");
    adminSearches.add(id);
    try {
      return await task();
    } finally {
      adminSearches.delete(id);
    }
  }

  const events = createEvents(db, accessibility);
  const cards = createCards(db, events);
  const mobile = createMobileAuth(db, { authLimit });
  const social = createSocial(db, auth, mobile);
  const mobileGrants = new Map();
  const live = require("./live").createLive();
  const play = createPlay(db, { events, cards, mobile, live, media });
  const easy = createEasyDescription(core, events, mobile);
  const ut = createUtRoutes({ db, events, cards, mobile, play, accessibility, accessibilityAPI, easy, live, media,
    requestBasicRefresh:worker.requestBasicRefresh });

  const sessionToken = (req) => {
    const t = cookies(req)[SESSION_COOKIE];
    return t && /^[A-Za-z0-9_-]{20,256}$/.test(t) ? t : null;
  };

  const gzip = require("node:util").promisify(require("node:zlib").gzip);
  const compressed = new Map();

  async function serveStatic(req, u, send, res) {
    const file = STATIC[u.pathname];
    if (!file) throw httpError(404, "NOT_FOUND");
    const root = file.startsWith("admin-console.") ? ADMIN_FRONTEND : FRONTEND;
    let content = await fs.readFile(path.join(root, file));
    const ext = path.extname(file).slice(1);
    const etag = etagOf(content);
    const compressible = ext === "js" || ext === "css";
    const accepted = String(req.headers["accept-encoding"] || "").split(",").map((value) => value.trim().toLowerCase());
    const gzipPreference = accepted.find((value) => /^gzip(?:\s*;|$)/.test(value)) ||
      accepted.find((value) => /^\*(?:\s*;|$)/.test(value));
    const useGzip = compressible && !!gzipPreference && !/;\s*q=0(?:\.0*)?(?:\s*;|\s*$)/.test(gzipPreference);
    const representationTag = useGzip ? etagOf(Buffer.from(etag + "-gzip")) : etag;
    const extra = {
      "Cache-Control": /^(png|webp|jpe?g|svg|avif)$/.test(ext) ? "public, max-age=604800" : "no-cache",
      ETag: representationTag,
      ...(compressible ? { Vary: [res.getHeader("Vary"), "Accept-Encoding"].filter(Boolean).join(", ") } : {}),
      ...(useGzip ? { "Content-Encoding": "gzip" } : {}),
      ...(file === "sw.js" || file === "ut-sw.js" ? { "Service-Worker-Allowed": "/" } : {}),
    };
    if (req.headers["if-none-match"] === representationTag) {
      res.writeHead(304, extra);
      return res.end();
    }
    if (useGzip) {
      if (compressed.get(file)?.etag !== etag) compressed.set(file, { etag, body: gzip(content) });
      try { content = await compressed.get(file).body; }
      catch (error) { compressed.delete(file); throw error; }
    }
    if (ext === "mp4") {
      extra["Accept-Ranges"] = "bytes";
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, content.length - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), content.length - 1) : content.length - 1;
        if (start > end) return send("", 416, MIME[ext], { ...extra, "Content-Range": `bytes */${content.length}` });
        return send(content.subarray(start, end + 1), 206, MIME[ext], { ...extra, "Content-Range": `bytes ${start}-${end}/${content.length}` });
      }
    }
    send(content, 200, MIME[ext], extra);
  }

  return async (req, res) => {
    const { send, redirect } = responder(res);
    try {
      const u = new URL(req.url, "http://localhost");
      const reqOrigin = req.headers.origin || "";
      if (EXPO_ORIGIN.test(reqOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      }
      if (req.method === "OPTIONS" && u.pathname.startsWith("/api/mobile/")) {
        res.writeHead(204);
        return res.end();
      }

      // 서비스 주소(PUBLIC_ORIGINS 중 Host가 같은 것). Bearer API는 휴대폰의 LAN 주소 접속도 허용한다.
      const origin = config.origins.find((x) => new URL(x).host === req.headers.host);
      const sameOrigin = !!origin && reqOrigin === origin;
      const secure = !!origin?.startsWith("https:");
      // 같은 컴퓨터의 리버스 프록시(Caddy)에서 온 요청이면 실제 사용자 IP는 X-Forwarded-For 마지막 값이다.
      const peer = req.socket.remoteAddress || "unknown";
      const fromProxy = /^(127\.|::1$|::ffff:127\.)/.test(peer);
      const ip = (fromProxy && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim()) || peer;
      const ctx = { req, res, u, send, redirect, origin, sameOrigin, secure, ip };

      // ── 사진: /media/<id>(보기)와 DB 저장 모드의 업로드 주소. 주소 자체가 권한이다(media.js).
      const mediaPath = /^\/media\/([A-Za-z0-9_-]{22})$/.exec(u.pathname);
      if (mediaPath) {
        if (req.method !== "GET" && req.method !== "HEAD") throw httpError(405, "METHOD_NOT_ALLOWED");
        return await media.serve(mediaPath[1], ctx);
      }
      // 원래 포스터 주소가 깨졌을 때 화면이 찾는 사본. 사본이 없으면 404(화면은 기본 이미지로 바꾼다).
      if (u.pathname === "/media/poster") {
        if (req.method !== "GET" && req.method !== "HEAD") throw httpError(405, "METHOD_NOT_ALLOWED");
        const id = config.media.posterCache ? posterMediaId(db, u.searchParams.get("u")) : null;
        if (!id) throw httpError(404, "NOT_FOUND");
        return await media.serve(id, ctx);
      }
      const uploadPath = /^\/api\/media-upload\/([A-Za-z0-9_-]{22})$/.exec(u.pathname);
      if (uploadPath) {
        if (req.method !== "PUT") throw httpError(405, "METHOD_NOT_ALLOWED");
        await media.localPut(req, uploadPath[1], u.searchParams);
        return send("", 200, "text/plain; charset=utf-8");
      }

      // ── Bearer 토큰 API(/ut 화면, Expo 앱)
      if (req.method === "GET" && u.pathname === "/api/live/main") {
        return live.connect(res, (change) => {
          const user = mobile.user(req);
          if (user?.role !== "worker") return false;
          if (!change) return true;
          if (["vote", "reply", "message"].includes(change.type) && change.participantId &&
              !require("./catalog-access").canReadGroupActivity(db, change.groupId, change.participantId)) return false;
          return change.groupId
            ? !!db.get("SELECT 1 FROM ut_groups WHERE id=? AND worker_id=? AND (deleted_at IS NULL OR ?=1)",
              [change.groupId, user.id, Number(change.groupDeleted === true)])
            : !!db.get("SELECT 1 FROM ut_sessions WHERE id=? AND worker_id=?", [change.sessionId, user.id]);
        });
      }
      if (await mobile.route(ctx)) return;
      if (await ut.route(ctx)) return;
      if (await easy.route(ctx)) return;

      // ── 여기부터는 쿠키를 쓰므로 Host가 PUBLIC_ORIGINS에 있어야 한다
      if (!origin) throw httpError(403,"허용되지 않은 서비스 주소입니다.");
      const sessionCookie = (token, expiresAt) => cookie(SESSION_COOKIE, token, secondsUntil(expiresAt), secure);
      const clearSession = cookie(SESSION_COOKIE, "", 0, secure);
      const stateCookie = (value, maxAge) => cookie(STATE_COOKIE, value, maxAge, secure, "/api/oauth");
      const grantCookie = (value, maxAge) => cookie("gw_mobile_oauth", value, maxAge, secure, MOBILE_OAUTH_PATH);

      // [B] 당사자 링크 진입·응답·방문 결정
      if (await play.route(ctx)) return;

      // 관리자 API는 별도 관리자 백엔드에서 처리
      if (u.pathname.startsWith("/api/super-admin/")) return await handleAdminRoute({
        ...ctx, scheduleCollection: worker.schedule, allowCollection: () => collectionLimit("super-admin"),
        collectionStatus: () => events.status(accessibilityAPI), eventDiagnostics: events.diagnostics, easy, events, runAdminSearch,
      }, superAdmin, db, accessibility, naverAuto);

      // ── 소셜 로그인 (OAuth): 시작 → 제공자 로그인 → 콜백에서 쿠키 발급 후 afterLogin()으로 이동
      if (u.pathname === MOBILE_OAUTH_PATH) {
        if (req.method !== "POST") throw httpError(405, "METHOD_NOT_ALLOWED");
        if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
        const receipt = cookies(req).gw_mobile_oauth;
        const grant = mobileGrants.get(receipt);
        const headers = { "Set-Cookie": grantCookie("", 0) };
        if (!grant || grant.expires <= Date.now()) {
          mobileGrants.delete(receipt);
          return send({ error: "소셜 로그인 요청이 만료되었습니다. 다시 시도해 주세요." }, 401, undefined, headers);
        }
        if (grant.pendingSignup) {
          const { role, nickname: inputName } = await readJson(req, 1024);
          if (role === undefined) return send({ needsRole: true });
          if (!ROLES.includes(role)) throw httpError(400, "이용 방법을 선택하세요.");
          const nickname = typeof inputName === "string" ? inputName.trim() : "";
          if (nickname.length < 2 || nickname.length > 24) throw httpError(400, "이름은 2~24자로 적어 주세요.");
          if (mobileGrants.get(receipt) !== grant || grant.expires <= Date.now())
            return send({ error: "소셜 로그인 요청이 만료되었습니다. 다시 시도해 주세요." }, 401, undefined, headers);
          const { provider, providerId } = grant.pendingSignup;
          const user = mobile.socialUser(provider, providerId, nickname, role, true);
          mobileGrants.delete(receipt);
          return send(mobile.startSession(user), 200, undefined, headers);
        }
        mobileGrants.delete(receipt);
        return send(mobile.startSession(grant.user), 200, undefined, headers);
      }
      const oauth = /^\/api\/oauth\/(kakao)(\/callback)?$/.exec(u.pathname);
      if (oauth) {
        if (req.method !== "GET") throw httpError(405, "METHOD_NOT_ALLOWED");
        const [, provider, callback] = oauth;
        if (!callback) {
          const role = u.searchParams.get("role");
          const invite = u.searchParams.get("join") || "";
          const qr = u.searchParams.get("qr") || "";
          const flow = u.searchParams.get("app") === "ut" ? { role, invite: /^[A-F0-9]{6}$/.test(invite) ? invite : "", qr: /^[A-Za-z0-9_-]{43}$/.test(qr) ? qr : "", withdraw: role === null && u.searchParams.get("withdraw") === "1" } : null;
          if (flow) flow.chooseRole = !flow.withdraw && role === null && u.searchParams.get("start") === "1";
          if (flow && role !== null && !ROLES.includes(role)) throw httpError(400, "이용 방법을 선택하세요.");
          if (!oauthStartLimit(ip)) {
            if (flow) return redirect(mobileOAuthReturn(flow, { oauth_error: "rate_limited" }));
            throw httpError(429, "카카오 로그인 요청이 많아요. 5분 뒤 다시 시도해 주세요.");
          }
          const started = social.begin(provider, origin, flow);
          if (started.error) {
            if (flow) return redirect(mobileOAuthReturn(flow, { oauth_error: "unconfigured" }));
            throw httpError(503, started.error);
          }
          return redirect(started.url, stateCookie(started.state, 300));
        }
        const state = u.searchParams.get("state");
        const expected = cookies(req)[STATE_COOKIE];
        const flow = social.mobileFlow(expected);
        const failTo = (reason) => redirect(
          flow ? mobileOAuthReturn(flow, { oauth_error: reason }) : "/auth?oauth_error=" + reason,
          stateCookie("", 0),
        );
        if (!expected || !/^[A-Za-z0-9_-]+$/.test(expected) || expected !== state || u.searchParams.has("error"))
          return failTo("cancelled");
        try {
          const result = await social.complete(provider, u.searchParams.get("code"), state);
          if (flow) {
            if (!result.mobileUser && !result.pendingSignup) return failTo("signup_required");
            const now = Date.now();
            for (const [receipt, grant] of mobileGrants) if (grant.expires <= now) mobileGrants.delete(receipt);
            const receipt = newToken();
            const ttl = result.pendingSignup ? 300 : MOBILE_OAUTH_TTL;
            mobileGrants.set(receipt, { user: result.mobileUser, pendingSignup: result.pendingSignup, expires: now + ttl * 1000 });
            return redirect(mobileOAuthReturn(flow, { oauth: "complete" }), [
              stateCookie("", 0), grantCookie(receipt, ttl),
            ]);
          }
          return redirect(afterLogin(result.user), [stateCookie("", 0), sessionCookie(result.token, result.expiresAt)]);
        } catch (e) {
          console.error("OAuth:", redact(e.message));
          return failTo("failed");
        }
      }

      // ── 이메일 인증 API. 세션은 HttpOnly 쿠키로만 주고받는다(응답 본문·URL에 토큰 없음).
      if (u.pathname.startsWith("/api/auth/")) {
        const action = u.pathname.slice("/api/auth/".length);
        if (!["register", "login", "logout", "me"].includes(action)) throw httpError(404, "NOT_FOUND");
        if (req.method !== (action === "me" ? "GET" : "POST")) throw httpError(405, "METHOD_NOT_ALLOWED");
        const token = sessionToken(req);
        if (action === "me") {
          const s = auth.touch(token);
          if (!s)
            return send({ error: "로그인이 필요합니다." }, 401, undefined, token ? { "Set-Cookie": clearSession } : {});
          return send(
            { user: s.user },
            200,
            undefined,
            s.renewedUntil ? { "Set-Cookie": sessionCookie(token, s.renewedUntil) } : {},
          );
        }
        if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
        if (action === "logout") {
          auth.logout(token);
          return send({ ok: true }, 200, undefined, { "Set-Cookie": clearSession });
        }
        const input = await readJson(req, 4096);
        if (!authLimit(`${ip}:${action}`)) throw httpError(429, "요청이 너무 많습니다. 잠시 후 다시 시도하세요.");
        const result = action === "register" ? await auth.register(input) : await auth.login(input);
        return send(
          { user: result.user, next: afterLogin(result.user) },
          action === "register" ? 201 : 200,
          undefined,
          {
            "Set-Cookie": sessionCookie(result.token, result.expiresAt),
          },
        );
      }

      if (req.method === "POST") throw httpError(404, "NOT_FOUND");
      // HEAD는 공개 정적 파일에만 허용한다(GET과 같은 헤더, 본문은 Node가 생략). API·세션 경로는 그대로 405.
      if (req.method === "HEAD" && STATIC[u.pathname]) return await serveStatic(req, u, send, res);
      if (req.method !== "GET") throw httpError(405, "METHOD_NOT_ALLOWED");

      // ── 조회 API (DB만 읽음)
      if (u.pathname === "/api/status") return send({ ok: true });
      if (u.pathname === "/api/events") {
        const list = events.list(u.searchParams);
        return send({...list,items:list.items.map(publicExhibition)});
      }
      if (u.pathname.startsWith("/api/events/"))
        return send(publicExhibition(events.detail(decodeURIComponent(u.pathname.slice("/api/events/".length)))));

      // 예전 앱 주소(이미 보낸 초대 링크 ?join= 포함)는 쿼리를 그대로 붙여 /main으로 보낸다.
      if (u.pathname === "/ut" || u.pathname === "/ut.html") return redirect("/main" + u.search);
      // ── 시작 주소: 이메일 로그인 상태면 탐색 화면, 아니면 지원자·참여자 앱(/main)
      if (u.pathname === "/") {
        const token = sessionToken(req);
        const s = auth.touch(token);
        if (s) return redirect(afterLogin(s.user), s.renewedUntil && sessionCookie(token, s.renewedUntil));
        return redirect("/main");
      }
      return await serveStatic(req, u, send, res);
    } catch (e) {
      if (res.headersSent) return res.end();
      if (e instanceof HttpError) return send({error:e.message},e.status);
      console.error("HTTP 요청 처리 중 예상하지 못한 오류");
      send({error:"요청을 처리하지 못했어요."},500);
    }
  };
}

async function main() {
  const db = openDatabase(config.db);
  const catalog = require("./venue-catalog").importVenueCatalog(db, undefined, { linkExisting: false });
  if (catalog) console.log("전시장 CSV:", catalog);
  const core = createCore(db);
  const auth = createAuth(db);
  const accessibility = createAccessibilityStore(db);
  const accessibilityAPI = createAccessibilityAPI(config.accessibilityKey);
  // 새 전시가 저장되면 그 장소의 배리어프리를 바로 판정해 둔다(24시간 갱신을 기다리지 않음).
  const refresh = require("./exhibition-refresh").createExhibitionRefresh(core, accessibility);
  let koreanBrowser;
  const koreanOriginals = require("./korean-originals").createKoreanOriginals(core,createEvents(db,accessibility),{
    browser:input => {
      koreanBrowser ||= require("../../admin/backend/browser-collection").createBrowserCollector();
      return koreanBrowser.collect(input);
    },
  });
  const worker = createWorker(core, createCultureAPI(core), createAI(core), {
    onEventSaved: accessibility.forEvent, refreshExhibition:refresh.run, generateEasy:refresh.generateEasy,
    scanAutomaticEasy:refresh.scanAutomatic,
    queueAutomaticEasy:refresh.queueAutomatic,
    naverCandidates:refresh.naverCandidates, detailVerification:refresh.detailVerification, koreanOriginals,
  });
  const naverAuto = require("../../admin/backend/naver-auto").createRunner(db,{queue:worker.scheduleNaver});
  const media = mediaFromConfig(db);
  const server = http.createServer(handler(core, worker, accessibilityAPI, auth, accessibility, naverAuto, undefined, media));
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;

  // 만료된 로그인 세션 정리: 시작할 때 한 번, 이후 6시간마다
  const cleanSessions = () => {
    try {
      auth.cleanup();
      db.run("DELETE FROM mobile_sessions WHERE expires_at<=?", [new Date().toISOString()]);
      db.run("DELETE FROM client_sessions WHERE expires_at<=?", [new Date().toISOString()]);
    } catch (e) {
      console.error("세션 정리 실패:", redact(e.message));
    }
  };
  cleanSessions();
  const sessionTimer = setInterval(cleanSessions, 6 * 60 * 60 * 1000).unref();

  let unlinkRun;
  const retryUnlinks = () => {
    if (unlinkRun || !process.env.KAKAO_UNLINK_ADMIN_KEY?.trim()) return;
    unlinkRun = (async () => {
      for (const { provider_id } of db.all("SELECT provider_id FROM kakao_unlink_jobs ORDER BY rowid"))
        await retryKakaoUnlink(db, provider_id);
    })().catch(() => console.error("카카오 연결 해제 재시도 작업을 완료하지 못했습니다.")).finally(() => { unlinkRun = null; });
  };
  const unlinkTimer = setInterval(retryUnlinks, 60000).unref();
  retryUnlinks();

  // 저장되지 않았거나 더 이상 쓰지 않는 사진 정리(탈퇴·삭제한 사진 포함), 포스터 보관
  let mediaRun;
  const tidyMedia = () => {
    if (mediaRun) return;
    mediaRun = (async () => {
      await media.sweep();
      if (config.media.posterCache && media.enabled) await cachePosters(db, media);
    })().catch((e) => console.error("사진 정리 실패:", redact(e.message))).finally(() => { mediaRun = null; });
  };
  const mediaTimer = setInterval(tidyMedia, 60 * 60 * 1000).unref();
  setTimeout(tidyMedia, 60000).unref();

  let stopAccessibility = null;
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    clearInterval(sessionTimer);
    clearInterval(unlinkTimer);
    clearInterval(mediaTimer);
    await unlinkRun;
    await mediaRun;
    naverAuto.stop();
    await stopAccessibility?.();
    await worker.stop();
    await refresh.close();
    await koreanBrowser?.close();
    db.close();
  }
  server.on("error", async (e) => {
    console.error(
      e.code === "EADDRINUSE" ? `${config.port}번 포트가 사용 중입니다. 기존 서버를 종료하세요.` : redact(e.message),
    );
    await shutdown();
    process.exitCode = 1;
  });
  const stop = () => {
    console.log("종료 중");
    server.close();
    shutdown();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.listen(config.port, config.host, () => {
    console.log(`고루다 http://localhost:${config.port}`);
    worker.start();
    if (config.accessibilityKey)
      stopAccessibility = startAccessibilityRefresh(db, accessibilityAPI, accessibility);
  });
}

if (require.main === module)
  main().catch((e) => {
    console.error(redact(e.message));
    process.exitCode = 1;
  });

module.exports = { handler, afterLogin };
