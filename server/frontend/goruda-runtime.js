"use strict";

const GorudaRuntime = (() => {
  const key = "gw_token";
  const token = {
    get() {
      try {
        const legacy = sessionStorage.getItem(key);
        const saved = localStorage.getItem(key);
        if (!saved && legacy) localStorage.setItem(key, legacy);
        sessionStorage.removeItem(key);
        return saved || legacy || "";
      } catch { return ""; }
    },
    set(value) {
      try {
        sessionStorage.removeItem(key);
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
      } catch {}
    },
  };

  async function json(path, options) {
    const timeout = /^(GET|HEAD)$/i.test(options.method || "GET") ? 15000 : 60000;
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)])
      : AbortSignal.timeout(timeout);
    try {
      const response = await fetch(path, { ...options, signal });
      if (response.status >= 500) {
        console.warn("Goruda API", response.status);
        return [response, {}];
      }
      const data = await response.json();
      return [response, data];
    } catch (error) {
      if (options.signal?.aborted) throw error;
      console.warn("Goruda API", error.name);
      throw Error(signal.aborted || error instanceof SyntaxError
        ? "정보를 불러오지 못했어요. 다시 시도해 주세요."
        : "인터넷 연결을 확인해 주세요.", { cause: error });
    }
  }
  function errorMessage(data) {
    const message = data.error;
    if (typeof message === "string" && message.length <= 250 &&
        /[가-힣]/.test(message) && !/같은 (?:서비스 )?주소|서버 로그/.test(message)) return message;
    return "정보를 불러오지 못했어요. 다시 시도해 주세요.";
  }

  function live(path, { enabled, bearer, refresh, unauthorized }) {
    let connection, healthy = false, retry, watchdog, debounce, lastId = 0;
    const changes = new Set();
    let delay = 1000;
    const queue = (type = "sync") => {
      changes.add(type);
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        const pending = new Set(changes);
        changes.clear();
        void refresh(pending);
      }, 100);
    };
    function stop() {
      clearTimeout(retry);
      retry = undefined;
      clearTimeout(watchdog);
      clearTimeout(debounce);
      changes.clear();
      const current = connection;
      connection = null;
      healthy = false;
      current?.close();
    }
    function reconnect(current) {
      if (connection !== current) return;
      stop();
      if (!document.hidden && enabled()) {
        retry = setTimeout(() => { retry = undefined; start(); }, delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
    function received(current, event, id, data) {
      if (current !== connection) return;
      if (event === "revoked") {
        stop();
        unauthorized?.();
        return;
      }
      if (event === "ready") {
        if (healthy) return;
        healthy = true;
        lastId = 0;
        delay = 1000;
        queue("sync");
      }
      if (event === "change" && healthy) {
        const number = Number(id);
        if (!Number.isSafeInteger(number) || number <= lastId) return;
        let change;
        try { change = JSON.parse(data); } catch { return; }
        if (typeof change?.type !== "string") return;
        lastId = number;
        queue(change.type);
      }
    }
    async function read(current, auth, signal) {
      try {
        const response = await fetch(path, { headers: { Authorization: "Bearer " + auth }, signal });
        if (response.status === 401) { unauthorized?.(); return; }
        if (!response.ok || !response.body || !response.headers.get("Content-Type")?.startsWith("text/event-stream")) return;
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffered = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          clearTimeout(watchdog);
          watchdog = setTimeout(() => reconnect(current), 40000);
          buffered += value;
          let boundary;
          while ((boundary = buffered.indexOf("\n\n")) >= 0) {
            const frame = buffered.slice(0, boundary);
            buffered = buffered.slice(boundary + 2);
            received(current, /^event: (.+)$/m.exec(frame)?.[1], /^id: (.+)$/m.exec(frame)?.[1], /^data: (.+)$/m.exec(frame)?.[1]);
          }
        }
      } catch {} finally { reconnect(current); }
    }
    function start() {
      if (!enabled() || document.hidden || !navigator.onLine) { stop(); return; }
      if (connection || retry) return;
      const auth = bearer();
      if (auth) {
        const controller = new AbortController();
        const current = connection = { close: () => controller.abort() };
        watchdog = setTimeout(() => reconnect(current), 40000);
        void read(current, auth, controller.signal);
      } else {
        const source = new EventSource(path);
        connection = source;
        const arm = () => {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => reconnect(source), 40000);
        };
        arm();
        source.addEventListener("heartbeat", arm);
        source.addEventListener("revoked", () => received(source, "revoked"));
        source.addEventListener("ready", (event) => { arm(); received(source, "ready", event.lastEventId); });
        source.addEventListener("change", (event) => received(source, "change", event.lastEventId, event.data));
        source.onerror = () => reconnect(source);
      }
    }
    const resume = () => { stop(); start(); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    window.addEventListener("pagehide", stop);
    window.addEventListener("online", resume);
    window.addEventListener("offline", stop);
    setInterval(() => { if (!healthy && enabled() && !document.hidden) queue(); }, 15000);
    return { start, stop };
  }

  function reconcile(parent, nodes, key, patch, first = parent.firstElementChild) {
    const existing = new Map();
    for (let node = first; node; node = node.nextElementSibling) existing.set(key(node), node);
    let cursor = first;
    for (const next of nodes) {
      const id = key(next);
      const old = existing.get(id);
      existing.delete(id);
      const node = old && (old.isEqualNode(next) || patch?.(old, next)) ? old : next;
      if (old === cursor && old !== node) {
        old.replaceWith(node);
      } else {
        if (old && old !== node) old.remove();
        if (node !== cursor) {
          if (node.parentNode === parent && parent.moveBefore) parent.moveBefore(node, cursor);
          else parent.insertBefore(node, cursor);
        }
      }
      cursor = node.nextElementSibling;
    }
    for (const leftover of existing.values()) leftover.remove();
  }

  // ── 사진 올리기: 한 장씩 서버에 주소를 받아 그 주소(S3 또는 이 서버)로 직접 올리고, 완료를 확인한다.
  // items에는 data URL(새로 고른 사진), Blob, 이미 올린 "/media/<id>"·"media:<id>"가 섞여 올 수 있다.
  // 돌려주는 값은 저장 API에 그대로 보낼 "media:<id>" 목록이다.
  function dataUrlBlob(value) {
    const comma = value.indexOf(",");
    const type = /^data:([^;,]+)/.exec(value)?.[1] || "image/jpeg";
    const binary = atob(value.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type });
  }
  function put(upload, blob, progress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(upload.method || "PUT", upload.url);
      for (const [name, value] of Object.entries(upload.headers || {})) xhr.setRequestHeader(name, value);
      xhr.timeout = 120000;
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(event.loaded / event.total); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(Error("사진을 올리지 못했어요. 다시 시도해 주세요.")));
      xhr.onerror = xhr.ontimeout = () => reject(Error("인터넷 연결을 확인하고 다시 시도해 주세요."));
      xhr.send(blob);
    });
  }
  async function uploadPhotos(items, { path, kind, post, onProgress }) {
    const tokens = [];
    const fresh = items.filter((item) => item instanceof Blob || /^data:/.test(item)).length;
    let done = 0;
    for (const item of items) {
      if (!(item instanceof Blob) && !/^data:/.test(item)) {
        tokens.push(String(item).replace(/^\/media\//, "media:"));
        continue;
      }
      const blob = item instanceof Blob ? item : dataUrlBlob(item);
      const report = (ratio) => onProgress?.({ index: done, count: fresh, ratio, percent: Math.round(((done + ratio) / fresh) * 100) });
      report(0);
      const started = await post(path, { kind, contentType: blob.type, size: blob.size });
      await put(started.upload, blob, report);
      const saved = await post(path + "/" + encodeURIComponent(started.id) + "/complete", {});
      tokens.push(saved.token);
      done++;
      report(0);
    }
    return tokens;
  }

  // ── 전시 포스터 예비 사본: 평소에는 원래 사이트 주소로 띄우고, 실패하거나 화면에 보인 뒤
  // 3초 안에 안 뜨면 우리 S3 사본(/media/poster?u=원래 주소)으로 바꾼다. 사본도 없으면(404)
  // 각 화면의 기존 처리(기본 전시 이미지)가 이어받는다. 이 파일이 화면 스크립트보다 먼저 실린다.
  const POSTER_WAIT = 3000;
  const external = (img) => {
    const src = img.getAttribute("src") || "";
    return /^https?:\/\//i.test(src) && !src.startsWith(location.origin + "/");
  };
  function usePosterCopy(img, slow = false) {
    if (img.dataset.posterCopy || !external(img)) return false;
    const original = img.getAttribute("src");
    img.dataset.posterCopy = original;
    if (slow) img.dataset.posterSlow = "1";
    img.removeAttribute("srcset");
    img.src = "/media/poster?u=" + encodeURIComponent(original);
    return true;
  }
  document.addEventListener("error", (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    // 느려서 사본으로 바꿨는데 사본이 없으면, 깨진 게 아니니 원래 주소로 되돌려 마저 기다린다.
    if (img.dataset.posterSlow) {
      delete img.dataset.posterSlow;
      img.src = img.dataset.posterCopy;
      event.stopImmediatePropagation();
      return;
    }
    if (usePosterCopy(img)) event.stopImmediatePropagation();
  }, true);
  // 늦게 뜨는 포스터: 화면에 보이기 시작한 뒤부터 3초를 잰다(아래쪽 lazy 이미지는 아직 안 받으므로).
  const visible = typeof IntersectionObserver === "function" && new IntersectionObserver((entries) => {
    for (const { target: img, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      visible.unobserve(img);
      const src = img.getAttribute("src");
      setTimeout(() => {
        if (img.isConnected && !img.complete && img.getAttribute("src") === src) usePosterCopy(img, true);
      }, POSTER_WAIT);
    }
  });
  const watch = (node) => {
    if (!visible || node.nodeType !== 1) return;
    const imgs = node.tagName === "IMG" ? [node] : node.querySelectorAll("img");
    for (const img of imgs) if (!img.complete && external(img)) visible.observe(img);
  };
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes") watch(record.target);
      else for (const node of record.addedNodes) watch(node);
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });

  // ── 알림 배너: 지원자·참여자 공통. 새 알림이 오면 어느 화면이든 위에 10초 보이고 사라진다.
  // 누르면 바로 닫히고 onOpen(알림 화면 열기)을 부른다. 새 배너가 오면 앞의 것을 바꾼다.
  const BANNER_MS = 10000;
  let bannerTimer = 0;
  function closeBanner(banner, now = false) {
    clearTimeout(bannerTimer);
    if (!banner?.isConnected) return;
    if (now || matchMedia("(prefers-reduced-motion: reduce)").matches) { banner.remove(); return; }
    banner.classList.add("is-out");
    setTimeout(() => banner.remove(), 300);
  }
  function alertBanner({ title, sub = "눌러서 확인해요", onOpen } = {}) {
    if (!title) return null;
    closeBanner(document.querySelector(".ds-alert-banner"), true);
    const banner = document.createElement("button");
    banner.type = "button";
    banner.className = "ds-alert-banner";
    banner.setAttribute("role", "status");
    const text = (value) => String(value).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
    banner.innerHTML = `<span class="ds-alert-banner-icon" aria-hidden="true"><span class="ds-icon ds-icon-bell"></span></span><span class="ds-alert-banner-text"><strong>${text(title)}</strong><small>${text(sub)}</small></span>`;
    banner.addEventListener("click", () => {
      closeBanner(banner, true);
      onOpen?.();
    });
    document.body.append(banner);
    bannerTimer = setTimeout(() => closeBanner(banner), BANNER_MS);
    return banner;
  }

  return { token, json, live, errorMessage, reconcile, uploadPhotos, alertBanner, closeAlertBanner: () => closeBanner(document.querySelector(".ds-alert-banner"), true) };
})();
