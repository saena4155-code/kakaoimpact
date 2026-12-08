// /ut 앱 서비스워커: 화면 파일만 캐시하고 API·링크 진입(/j/)·당사자 화면(/play)은 항상 네트워크로 보낸다.
const CACHE = "gwittum-ut-1.3.2"; // package.json 버전과 같게 둔다(tests/version.test.js)
const ASSETS = ["/design-system.css", "/PretendardVariable.woff2", "/main", "/ut.css", "/mobile-frame.css", "/text-size.js", "/goruda-runtime.js", "/ut.js", "/ut-play.js", "/ut-manifest.webmanifest", "/icons/icon-192.png", "/icons/exhibition-default.svg"];
const BYPASS = ["/api/", "/j/", "/play", "/media/"]; // /media/는 사진(S3로 넘겨 주는 주소)이라 브라우저에 맡긴다

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || BYPASS.some((p) => u.pathname.startsWith(p)))
    return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok && ASSETS.includes(u.pathname)) {
          const clone = r.clone();
          caches.open(CACHE).then((c) => c.put(e.request, clone));
        }
        return r;
      })
      .catch(() => caches.match(e.request)),
  );
});
