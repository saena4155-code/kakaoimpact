"use strict";
// 고루다 서비스워커 — 캐시 전략
//  1) /api/*  : 서비스워커가 관여하지 않음 → 항상 네트워크, 저장 안 함(개인정보·최신 데이터)
//  2) 페이지(HTML) : 네트워크 우선 → 실패(오프라인)하면 저장본 → 그것도 없으면 offline.html
//  3) JS·CSS·매니페스트 : 네트워크 우선 → 실패하면 저장본
//     개발 중에는 고친 코드가 바로 보이도록 네트워크 우선으로 둔다. 서버가 ETag로 304를 주므로
//     "바뀌었나?" 확인 비용은 작다. 정식 출시 후 속도가 더 필요하면 stale-while-revalidate로 바꿀 수 있다.
//  4) 아이콘(png) : 저장본 우선(거의 바뀌지 않음)
// 캐시 이름은 package.json 버전과 같게 둔다(tests/version.test.js가 확인). 버전이 바뀌면 이전 저장본이 정리된다.
const VERSION = "gwittum-1.3.2";
const SHELL = [
  "/design-system.css",
  "/PretendardVariable.woff2",
  "/explore",
  "/auth",
  "/offline.html",
  "/styles.css",
  "/auth.css",
  "/app.js",
  "/auth-client.js",
  "/pwa.js",
  "/manifest.webmanifest",
  "/icons/exhibition-default.svg?v=2",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// 정상 응답(같은 출처, 200)만 저장한다. 리다이렉트·오류 응답은 저장하지 않는다.
async function remember(key, response) {
  if (response.ok && response.type === "basic") {
    const c = await caches.open(VERSION);
    await c.put(key, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 전시 포스터 등 외부 이미지는 브라우저 기본 동작
  if (url.pathname.startsWith("/api/")) return; // API·소셜 로그인 콜백은 관여하지 않음
  if (url.pathname.startsWith("/media/")) return; // 사진은 S3로 넘겨 주는 주소라 브라우저 기본 동작

  if (req.mode === "navigate") {
    // "/"는 로그인 여부에 따라 리다이렉트가 달라지므로 저장하지 않는다.
    const key = url.pathname;
    event.respondWith(
      fetch(req)
        .then((res) => (key === "/" ? res : remember(key, res)))
        .catch(async () => (await caches.match(key)) || caches.match("/offline.html")),
    );
    return;
  }

  if (url.pathname.startsWith("/icons/")) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => remember(req, res))));
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => remember(req, res))
      .catch(() => caches.match(req)),
  );
});
