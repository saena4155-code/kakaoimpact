"use strict";
// 서비스워커 등록(홈 화면 설치·오프라인 안내용). 푸시 알림은 사용하지 않는다.
// localhost 또는 HTTPS에서만 동작한다.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
