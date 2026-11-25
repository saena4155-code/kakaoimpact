"use strict";
// ─────────────────────────────────────────────────────────────────────────────
// [B 라인] 당사자 화면 /play — 와이어프레임 배치(2026-11-20) 기준
//
//   탭 화면(아래 네비게이션 바): 홈 · 내 기록 · 갈 곳
//     머리: 프로필 사진(없으면 이름 첫 글자) + "○○와 함께 / 나만의 공간" + 알림 설정
//     홈: 고를 것이 있으면 목록, 없으면 빈 화면(캐릭터 그림 자리 + 안내 문구)
//   카드 화면: "어느 전시에 가고 싶어요?" + 카드 2열
//     아래 고정 바: 스티커 트레이(좋아요·모르겠어요·싫어요) + 선택 완료
//     스티커를 고르고 카드를 누르면 붙고, 스티커 없이 카드를 누르면 설명 카드가 뒤집혀 열린다.
//   완료 화면: "다 골랐어요" + 고른 결과. 스티커를 누르고 다른 전시를 누르면 서로 자리를 바꾼다(바로 저장).
//     홈으로 가기 / 다시 고르기
//
// 디자인이 나오기 전이라 색·모양은 지금 고루다 스타일을 쓰고, 그림 자리는 ART의 이모지로 채워 둔다.
// 문구는 COPY, 그림은 ART 한곳에 모았다(UX 라이팅·디자인 단계에서 이 두 객체만 바꾸면 된다).
// 세 스티커는 같은 크기·같은 모양으로 보여 주고, 평가하는 말("잘했어요", "축하")은 쓰지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

const COPY = {
  friend: "고루다", // 캐릭터 이름(캐릭터 선택·이름 짓기 기능이 생기면 바꾼다)
  withFriend: (name) => `${name}와 함께`,
  space: "나만의 공간",
  tabs: { home: "홈", records: "내 기록", visits: "갈 곳" },
  emptyTitle: "아직 함께 고를 전시가 없어요!",
  emptyBody: "조금만 기다려요!\n곧 재미있는 활동이 찾아올 거예요.",
  todoTitle: "함께 고를 전시가 왔어요",
  todoItem: (n) => `전시 ${n}개 중에서 골라요`,
  recordsTitle: "내가 고른 것",
  recordsEmpty: "아직 고른 것이 없어요.",
  visitsTitle: "가기로 한 곳",
  visitsEmpty: "아직 가기로 한 곳이 없어요.\n지원자와 함께 정하면 여기에 보여요.",
  question: "어느 전시에 가고 싶어요?",
  howTo: "사진을 누르고 스티커를 골라요. 스티커를 먼저 고르고 사진을 눌러도 돼요.",
  pickTitle: "이 전시는 어때요?",
  allPicked: "모든 사진에 스티커를 붙였어요. ‘선택 완료’를 눌러요.",
  sent: "선택을 보냈어요. ‘내가 고른 것’에 쌓여요.",
  backToMain: "고루다 홈으로",
  trayLabel: "붙일 스티커",
  finish: "선택 완료",
  progress: (done, total) => `${done}/${total}`,
  finishHint: "모든 카드에 스티커를 붙이면 누를 수 있어요.",
  detailRows: { period: "기간", hours: "시간", venue: "장소" },
  noInfo: "정보 없음",
  listen: "🔈 읽어 주기",
  stopListen: "■ 그만 읽기",
  close: "닫기",
  doneTop: "투표 결과",
  doneTitle: "다 골랐어요",
  doneBody: "지원자와 함께 확인해 볼게요",
  moveHint: "스티커는 누르면 옮길 수 있어요",
  movePicked: "어디로 옮길까요? 다른 전시를 눌러요.",
  moved: "스티커를 옮겼어요.",
  toHome: "홈으로 가기",
  again: "다시 고르기",
  closedNote: "고르는 시간이 끝나서 더 바꿀 수 없어요.",
  restored: "전에 붙이던 스티커를 다시 가져왔어요.",
  settingsTitle: "받은 메시지",
  leaveDevice: "이 기기에서 나가기",
  leaveConfirm: "이 기기에서 나갈까요? 다시 들어오려면 링크가 필요해요.",
  backToApp: "고루다 앱으로",
  noStory: "아직 설명이 없어요. 지원자에게 물어봐 주세요.",
  linkExpired: "링크를 쓸 수 있는 기간이 지났어요.",
  linkExpiredHelp: "지원자에게 새 링크를 받아 주세요.",
  needLink: "지원자에게 받은 링크로 들어와 주세요.",
  photoFail: "사진을 불러오지 못했어요",
  back: "뒤로",
};
// 디자인 에셋이 오면 이미지로 바꿀 자리
const ART = {
  empty: "✉️", // 캐릭터가 닫힌 봉투를 들고 있는 그림
  character: "🌼", // 완료 화면 캐릭터
};
const STICKERS = [
  { key: "like", emoji: "❤️", label: "좋아요" },
  { key: "unsure", emoji: "❓", label: "모르겠어요" },
  { key: "dislike", emoji: "❌", label: "싫어요" },
];
const stickerOf = (key) => STICKERS.find((s) => s.key === key);

const app = document.getElementById("play");
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const P = {
  view: "loading", // loading | tabs | round | done | message
  tab: "home", // home | records | visits
  home: null,
  round: null,
  draft: {}, // eventId → 스티커 (선택 완료 전, 이 기기에만 저장)
  active: null, // 트레이에서 고른 스티커
  detail: null, // 설명 카드가 열린 eventId
  photoIdx: {},
  picked: null, // 완료 화면에서 옮기려고 누른 eventId
  settings: false,
  sending: false,
  error: "",
  notice: "",
  flash: "", // 탭 화면 위에 잠깐 보이는 안내(선택을 보낸 뒤 등)
  message: null,
  speaking: null,
};

// ── 도우미 ──────────────────────────────────────────────────────────────────
const h = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const safeImg = (v) => (/^(https?:\/\/|data:image\/(?:jpeg|png|webp);base64,)/i.test(String(v || "")) ? v : "");
const lines = (text) => h(text).replace(/\n/g, "<br>");
const store = {
  key: (roundId) => "gw_play_draft:" + roundId,
  load(roundId) {
    try {
      const v = JSON.parse(localStorage.getItem(this.key(roundId)) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  },
  save(roundId, draft) {
    try {
      localStorage.setItem(this.key(roundId), JSON.stringify(draft));
    } catch {}
  },
  clear(roundId) {
    try {
      localStorage.removeItem(this.key(roundId));
    } catch {}
  },
};
function bearer() {
  try {
    const t = sessionStorage.getItem("gw_token");
    return t ? { Authorization: "Bearer " + t } : {};
  } catch {
    return {};
  }
}
async function api(path, opts = {}) {
  let r;
  try {
    r = await fetch(path, {
      ...opts,
      credentials: "same-origin",
      headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...bearer(), ...(opts.headers || {}) },
    });
  } catch {
    throw Object.assign(Error("인터넷 연결을 확인해 주세요."), { status: 0 });
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(d.error || `잠시 후 다시 해 주세요. (${r.status})`), { status: r.status });
  return d;
}
const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data) });
const photoOrEmpty = (src, alt = "") =>
  safeImg(src) ? `<img src="${h(src)}" alt="${h(alt)}">` : `<span class="pl-img-empty" aria-hidden="true">🖼️</span>`;
const stickerChip = (key, cls = "") => {
  const s = stickerOf(key);
  return s ? `<span class="pl-sticker ${cls}" data-sticker="${s.key}" aria-hidden="true">${s.emoji}</span>` : "";
};

// ── 탭 화면 ─────────────────────────────────────────────────────────────────
function headerView() {
  const alias = P.home?.alias || "";
  const groups = P.home?.groups || [];
  const messageCount = (P.home?.messages?.filter((message) => !message.readAt).length || 0) + unreadVisits().length;
  // 참여자 계정으로 들어왔으면 고루다 홈(/main)으로 돌아가는 버튼(링크로만 들어온 기기는 계정이 없어 숨긴다)
  const back =
    P.home?.mode === "account"
      ? `<a class="pl-back-btn pl-top-back" href="/main" aria-label="${h(COPY.backToMain)}">‹</a>`
      : "";
  return `<header class="pl-top">
    ${back}
    <span class="pl-avatar" aria-hidden="true">${h(alias.slice(0, 1))}</span>
    <div class="pl-top-text"><small>${h(groups.length ? "👥 " + groups.join(" · ") : COPY.withFriend(COPY.friend))}</small><strong>${h(COPY.space)}</strong></div>
    <button class="pl-icon-btn pl-inbox-trigger" data-act="settings" aria-label="${h(COPY.settingsTitle)}${messageCount ? ` ${messageCount}건` : ""}">🔔${messageCount ? `<span class="pl-inbox-count" aria-hidden="true">${messageCount}</span>` : ""}</button>
  </header>`;
}

function homeTab() {
  const d = P.home;
  if (!d.todo.length)
    return `<section class="pl-empty-state pl-character-home"><canvas width="320" height="320" role="img" aria-label="인사하는 고루다 캐릭터"></canvas><h1>${h(COPY.emptyTitle)}</h1><p>${lines(COPY.emptyBody)}</p></section>`;
  return `<section class="pl-section"><picture class="pl-ready-character">
    <source media="(prefers-reduced-motion: reduce)" srcset="/icons/goruda-lets-go.png">
    <source type="image/webp" srcset="/icons/goruda-lets-go.webp">
    <img src="/icons/goruda-lets-go.png" width="320" height="320" alt="가자고 손짓하는 고루다 캐릭터">
  </picture><h1 class="pl-h1" aria-live="polite">${h(COPY.todoTitle)}</h1>${d.todo
    .map(
      (t) => `<button class="pl-todo" data-act="open-round" data-id="${h(t.roundId)}">
        <span class="pl-todo-thumbs">${t.events
          .slice(0, 4)
          .map((e) => photoOrEmpty(e.image))
          .join("")}</span>
        <span class="pl-todo-text"><strong>전시 고르러 가기</strong><br><small>${h(COPY.todoItem(t.count))}</small></span><span class="pl-arrow" aria-hidden="true">›</span></button>`,
    )
    .join("")}</section>`;
}

function recordsTab() {
  const done = P.home.done;
  return `${memorySection()}<section class="pl-section"><h1 class="pl-h1">${h(COPY.recordsTitle)}</h1>${done.length ? done
    .map(
      (r) =>
        `<button class="pl-record" data-act="open-round" data-id="${h(r.roundId)}">${r.events
          .map(
            (e) =>
              `<span class="pl-record-item">${stickerChip(r.answers[e.id], "pl-sticker-xs")}<span>${h(e.title)}<span class="pl-sr">: ${h(stickerOf(r.answers[e.id])?.label || "")}</span></span></span>`,
          )
          .join("")}</button>`,
    )
    .join("") : `<p class="pl-sub">${h(COPY.recordsEmpty)}</p>`}</section>`;
}

const MOODS = { good: "😊 좋았어요", okay: "😐 보통이었어요", bad: "🙁 별로였어요" };

function memorySection() {
  const memories = P.home.memories || [];
  return `<section class="pl-section"><h1 class="pl-h1">나의 공간</h1>
    ${memories.length ? `<h2>함께한 친구</h2><ul class="pl-list">${memories.map(({ sessionId, event, mood }) =>
      `<li class="pl-memory"><div class="pl-visit"><img src="/icons/goruda-character.png" alt="고루다 친구"><div><strong>${h(event.title)}</strong><p>${h(MOODS[mood])}</p>
      <button class="pl-secondary" data-act="memory-photos" data-id="${h(sessionId)}" data-event="${h(event.id)}">관람 사진 보기</button></div></div><div class="pl-memory-photos" aria-live="polite"></div></li>`).join("")}</ul>
      <h2>모은 배지</h2><p>⭐ 첫 전시 관람</p>
      <h2>모은 전시 포스터</h2><ul class="pl-list">${memories.map(({ event }) =>
        `<li class="pl-visit">${photoOrEmpty(event.image)}<strong>${h(event.title)}</strong></li>`).join("")}</ul>` : '<p class="pl-sub">전시를 보고 후기를 남기면 새로운 친구가 찾아와요.</p>'}</section>`;
}

function visitReviewView() {
  const v = P.reviewVisit;
  return `<div class="pl-page"><button class="pl-secondary pl-review-back" data-act="review-close">← 갈 곳</button>
    <section class="pl-section"><h1 class="pl-h1">관람 후기</h1><div class="pl-visit">${photoOrEmpty(v.event.image)}<strong>${h(v.event.title)}</strong></div>
    <form id="pl-review-form" class="pl-review-form">
      <fieldset><legend>전시는 어땠나요?</legend><div class="pl-review-moods">${Object.entries(MOODS).map(([key, label]) =>
        `<label><input type="radio" name="mood" value="${key}" required> ${h(label)}</label>`).join("")}</div></fieldset>
      <label>가장 좋았던 순간이 있나요? <small>(선택, 최대 3장)</small><input type="file" name="photos" accept="image/*" multiple></label>
      <button class="pl-primary pl-wide">저장하기</button>
    </form></section></div>`;
}

function visitRewardView() {
  const { event } = P.reviewVisit;
  return `<div class="pl-page"><section class="pl-section pl-reward"><h1 class="pl-h1">새 친구가 찾아왔어요!</h1>
    <div class="pl-character-home"><canvas width="320" height="320" role="img" aria-label="고루다 캐릭터"></canvas></div>
    <p>${h(event.title)}에서 보낸 시간을 나의 공간에 담았어요.</p>
    ${P.home.memories.length === 1 ? "<h2>새 배지</h2><p>⭐ 첫 전시 관람</p>" : ""}
    <h2>전시 포스터</h2><div class="pl-visit">${photoOrEmpty(event.image)}<strong>${h(event.title)}</strong></div>
    <button class="pl-primary pl-wide" data-act="review-space">내 공간 확인하기</button></section></div>`;
}

async function reviewPhoto(file) {
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 640 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d", { alpha: false });
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.68);
  } finally {
    image.close();
  }
}

function visitsTab() {
  const visits = P.home.visits;
  if (!visits.length) return `<section class="pl-empty-state small"><p>${lines(COPY.visitsEmpty)}</p></section>`;
  return `<section class="pl-section"><h1 class="pl-h1">${h(COPY.visitsTitle)}</h1><ul class="pl-list">${visits
    .map((v) => `<li class="pl-visit">${photoOrEmpty(v.event.image)}<div><strong>${h(v.event.title)}</strong><br>${v.review ? `<span>${h(MOODS[v.review.mood])}</span>` : `<button class="pl-secondary" data-act="review-open" data-id="${h(v.sessionId)}">관람 후기 쓰기</button>`}</div></li>`)
    .join("")}</ul></section>`;
}

function navView() {
  const icons = { home: "🏠", records: "🗂️", visits: "📍" };
  return `<nav class="pl-nav" aria-label="메뉴">${Object.entries(COPY.tabs)
    .map(
      ([k, t]) =>
        `<button data-act="tab" data-id="${k}" class="${P.tab === k ? "is-on" : ""}" ${P.tab === k ? 'aria-current="page"' : ""}><span aria-hidden="true">${icons[k]}</span>${h(t)}</button>`,
    )
    .join("")}</nav>`;
}

const REPLIES = { like: "좋아요", dislike: "싫어요", think: "생각해 볼게요" };

function unreadVisits() {
  return (P.home?.visits || []).filter((visit) => {
    try { return !visit.review && localStorage.getItem("goruda-visit:" + visit.sessionId) !== visit.decidedAt; }
    catch { return !visit.review; }
  });
}

function markVisitsRead() {
  for (const visit of unreadVisits()) {
    try { localStorage.setItem("goruda-visit:" + visit.sessionId, visit.decidedAt); } catch {}
  }
}

function settingsSheet() {
  const leave =
    P.home?.mode === "link"
      ? `<button class="pl-secondary pl-wide" data-act="leave">${h(COPY.leaveDevice)}</button>`
      : `<a class="pl-secondary pl-wide" href="/main">${h(COPY.backToApp)}</a>`;
  return `<div class="pl-sheet-backdrop" data-act="settings-close"><section class="pl-sheet" role="dialog" aria-modal="true" aria-labelledby="pl-settings-title">
    <h2 id="pl-settings-title">${h(COPY.settingsTitle)}</h2>
    ${unreadVisits().map((visit) => `<button class="pl-secondary pl-wide" data-act="visit-notice">📍 갈 곳이 정해졌어요 · ${h(visit.event.title)}</button>`).join("")}
    <ul class="pl-list">${(P.home?.messages || []).map((m) => `<li class="pl-inbox-message">
      ${m.event ? `<strong>${h(m.event.title)}</strong>` : ""}<p>${h(m.text)}</p>
      <small>${h(new Date(m.createdAt).toLocaleDateString("ko-KR"))}</small>
      ${m.reply ? `<p class="pl-sub">보낸 답장 · ${h(REPLIES[m.reply])}</p>` : `<details class="pl-reply"><summary>답장하기</summary>
        <form data-message-reply="${h(m.id)}"><fieldset><legend>답장을 골라요</legend>
          ${Object.entries(REPLIES).map(([key, text]) => `<label><input type="radio" name="reply" value="${key}" required> ${text}</label>`).join("")}
        </fieldset><button class="pl-secondary" type="submit">답장 보내기</button></form>
      </details>`}</li>`).join("") || "<li>아직 받은 메시지가 없어요.</li>"}</ul>
    ${leave}
    <button class="pl-primary pl-wide" data-act="settings-close">${h(COPY.close)}</button>
  </section></div>`;
}

function tabsView() {
  const body = { home: homeTab, records: recordsTab, visits: visitsTab }[P.tab]();
  const flash = P.flash ? `<p class="pl-note pl-flash" role="status">${h(P.flash)}</p>` : "";
  return `<div class="pl-page with-nav">${headerView()}${flash}${body}</div>${navView()}${P.settings ? settingsSheet() : ""}`;
}

// ── 카드 화면 ───────────────────────────────────────────────────────────────
function roundView() {
  const r = P.round;
  const total = r.cards.length;
  const done = r.cards.filter((c) => P.draft[c.id]).length;
  const ready = done === total && !P.sending;
  const cards = r.cards
    .map((c) => {
      const s = P.draft[c.id];
      const label = `${c.title}. ${s ? stickerOf(s).label + " 스티커가 붙어 있어요. " : ""}${P.active ? stickerOf(P.active).label + " 스티커 붙이기" : "설명 보기"}`;
      return `<button class="pl-card ${s ? "has-sticker" : ""} ${P.active ? "is-target" : ""}" data-act="card" data-id="${h(c.id)}" data-card="${h(c.id)}" aria-label="${h(label)}">
        <span class="pl-card-photo">${photoOrEmpty(c.photos[0])}${stickerChip(s, "pl-sticker-on")}</span>
        <span class="pl-card-title">${h(c.title)}</span></button>`;
    })
    .join("");
  const tray = STICKERS.map(
    (s) =>
      `<button class="pl-tray-btn ${P.active === s.key ? "is-on" : ""}" data-act="tray" data-id="${s.key}" aria-pressed="${P.active === s.key}" aria-label="${s.label}"><span class="pl-tray-emoji" aria-hidden="true">${s.emoji}</span><small>${s.label}</small></button>`,
  ).join("");
  return `<div class="pl-page with-bar">
    <button class="pl-back-btn" data-act="home" aria-label="${h(COPY.back)}">‹</button>
    <h1 class="pl-question">${h(r.question || COPY.question)}</h1>
    <p class="pl-howto">${h(COPY.howTo)}</p>
    ${P.notice ? `<p class="pl-note" role="status">${h(P.notice)}</p>` : ""}
    <div class="pl-grid">${cards}</div>
  </div>
  <div class="pl-bar" role="region" aria-label="스티커와 선택 완료">
    <div class="pl-tray" role="group" aria-label="${h(COPY.trayLabel)}">${tray}</div>
    <button class="pl-done-btn" data-act="finish" ${ready ? "" : "disabled"} aria-describedby="pl-finish-hint"><span aria-hidden="true">✓</span>${h(COPY.finish)}<small>${h(COPY.progress(done, total))}</small></button>
    ${ready ? "" : `<span id="pl-finish-hint" class="pl-sr">${h(COPY.finishHint)}</span>`}
  </div>
  ${P.detail ? detailView() : ""}`;
}

// 카드를 누르면 열리는 설명 카드(뒤집히는 연출)
function detailView() {
  const c = P.round.cards.find((x) => x.id === P.detail);
  const photos = c.photos.map(safeImg).filter(Boolean);
  const idx = Math.min(P.photoIdx[c.id] || 0, Math.max(0, photos.length - 1));
  const rows = Object.entries(COPY.detailRows)
    .map(([k, label]) => `<div class="pl-info-row"><span>${h(label)}</span><b>${h(c[k] || COPY.noInfo)}</b></div>`)
    .join("");
  const speaking = P.speaking === c.id;
  return `<div class="pl-sheet-backdrop is-center" data-act="detail-close"><section class="pl-detail" role="dialog" aria-modal="true" aria-labelledby="pl-detail-title">
    <h2 id="pl-detail-title">${h(c.title)}</h2>
    <div class="pl-detail-photo">${photos.length ? `<img src="${h(photos[idx])}" alt="">` : `<span class="pl-img-empty" aria-hidden="true">🖼️</span>`}${stickerChip(P.draft[c.id], "pl-sticker-on")}</div>
    ${photos.length > 1 ? `<div class="pl-photo-nav"><button data-act="photo-prev" data-id="${h(c.id)}" aria-label="이전 사진">‹</button><span>${idx + 1} / ${photos.length}</span><button data-act="photo-next" data-id="${h(c.id)}" aria-label="다음 사진">›</button></div>` : ""}
    <p class="pl-story">${lines(c.easyExplanation || COPY.noStory)}</p>
    <div class="pl-detail-pick" role="group" aria-labelledby="pl-pick-title">
      <p id="pl-pick-title">${h(COPY.pickTitle)}</p>
      <div class="pl-tray">${STICKERS.map(
        (s) =>
          `<button class="pl-tray-btn ${P.draft[c.id] === s.key ? "is-on" : ""}" data-act="pick" data-id="${h(c.id)}" data-sticker="${s.key}" aria-pressed="${P.draft[c.id] === s.key}"><span class="pl-tray-emoji" aria-hidden="true">${s.emoji}</span><small>${s.label}</small></button>`,
      ).join("")}</div>
    </div>
    <div class="pl-info">${rows}</div>
    <div class="pl-detail-actions">
      ${"speechSynthesis" in window && c.easyExplanation ? `<button class="pl-secondary" data-act="listen" data-id="${h(c.id)}">${h(speaking ? COPY.stopListen : COPY.listen)}</button>` : ""}
      <button class="pl-primary" data-act="detail-close">${h(COPY.close)}</button>
    </div>
  </section></div>`;
}

// ── 완료 화면 ───────────────────────────────────────────────────────────────
function doneView() {
  const r = P.round;
  const answers = r.confirmed?.answers || {};
  const editable = r.open;
  const tiles = r.cards
    .map((c) => {
      const s = stickerOf(answers[c.id]);
      return `<div class="pl-result ${P.picked === c.id ? "is-picked" : ""} ${P.picked && P.picked !== c.id ? "is-target" : ""}" data-card="${h(c.id)}">
        ${
          editable
            ? `<button class="pl-result-hit" data-act="move" data-id="${h(c.id)}" aria-pressed="${P.picked === c.id}" aria-label="${h(`${c.title}: ${s?.label || ""} 스티커. ${P.picked && P.picked !== c.id ? "여기로 옮기기" : "눌러서 옮기기"}`)}"></button>`
            : ""
        }
        <span class="pl-result-photo">${photoOrEmpty(c.photos[0])}${stickerChip(answers[c.id], "pl-sticker-sm")}</span>
        <strong>${h(c.title)}</strong>${editable ? "" : `<span class="pl-sr">: ${h(s?.label || "")}</span>`}
      </div>`;
    })
    .join("");
  return `<div class="pl-page">
    <div class="pl-done-top"><button class="pl-back-btn" data-act="home" aria-label="${h(COPY.back)}">‹</button><strong>${h(COPY.doneTop)}</strong><button class="pl-icon-btn" data-act="home" aria-label="${h(COPY.close)}">✕</button></div>
    <div class="pl-character" aria-hidden="true"><span>${ART.character}</span></div>
    <h1 class="pl-done-title">${h(COPY.doneTitle)}</h1>
    <p class="pl-done-sub">${h(COPY.doneBody)}</p>
    <div class="pl-results cols-${r.cards.length === 4 || r.cards.length === 2 ? 2 : 3}">${tiles}</div>
    <p class="pl-hint" role="status">${h(editable ? (P.picked ? COPY.movePicked : P.notice || COPY.moveHint) : COPY.closedNote)}</p>
    <div class="pl-done-actions">
      <button class="pl-secondary pl-wide" data-act="home">${h(COPY.toHome)}</button>
      ${editable ? `<button class="pl-primary pl-wide" data-act="again">${h(COPY.again)}</button>` : ""}
    </div>
  </div>`;
}

function messageView() {
  const m = P.message;
  return `<div class="pl-page"><section class="pl-empty-state"><div class="pl-art" aria-hidden="true">${ART.empty}</div><h1>${h(m.title)}</h1>${m.body ? `<p>${h(m.body)}</p>` : ""}</section></div>`;
}

function render() {
  const view = { tabs: tabsView, round: roundView, done: doneView, message: messageView, review: visitReviewView, reward: visitRewardView }[P.view];
  app.innerHTML =
    (P.error ? `<p class="pl-error" role="alert">${h(P.error)}</p>` : "") +
    (view ? view() : `<p class="pl-loading">불러오는 중이에요…</p>`);
  const character = app.querySelector(".pl-character-home canvas");
  if (character) showHomeCharacter(character);
}

function showHomeCharacter(canvas) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return;
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = "auto";
  const animated = !reduceMotion();
  const draw = () => {
    if (!canvas.isConnected) {
      video.pause();
      return;
    }
    const { width, height } = canvas;
    context.drawImage(video, 0, 0, width, height);
    const frame = context.getImageData(0, 0, width, height);
    const pixels = frame.data;
    for (let i = 0; i < pixels.length; i += 4) {
      const excess = pixels[i + 1] - Math.max(pixels[i], pixels[i + 2]);
      if (excess > 9) pixels[i + 3] = Math.max(0, 255 - (excess - 9) * 13);
    }
    context.putImageData(frame, 0, 0);
    canvas.classList.add("has-video-frame");
    if (animated && !video.paused) {
      if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(draw);
      else setTimeout(draw, 42);
    }
  };
  video.addEventListener("loadeddata", () => {
    draw();
    if (animated && canvas.isConnected) video.play().then(draw).catch(() => {});
  }, { once: true });
  video.src = "/icons/goruda-character.mp4";
}

// ── 연출 ────────────────────────────────────────────────────────────────────
const stickerEl = (eventId) => app.querySelector(`[data-card="${CSS.escape(eventId)}"] .pl-sticker`);
// 트레이(또는 다른 자리)에서 카드 위로 날아가 붙는다
function flyFrom(eventId, fromRect, duration = 420) {
  const target = stickerEl(eventId);
  if (!target || !fromRect || reduceMotion() || !target.animate) return;
  const to = target.getBoundingClientRect();
  const dx = fromRect.left + fromRect.width / 2 - (to.left + to.width / 2);
  const dy = fromRect.top + fromRect.height / 2 - (to.top + to.height / 2);
  target.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(0.7)`, opacity: 0.7 },
      { transform: "translate(0, 0) scale(1.2) rotate(-12deg)", opacity: 1, offset: 0.75 },
      { transform: "translate(0, 0) scale(1) rotate(-8deg)", opacity: 1 },
    ],
    { duration, easing: "cubic-bezier(.2,.8,.3,1.2)" },
  );
}

// ── 데이터 ──────────────────────────────────────────────────────────────────
async function loadHome() {
  P.home = await api("/api/play/me");
  P.view = "tabs";
  P.round = null;
}

async function markInboxRead() {
  const unread = (P.home.messages || []).filter((message) => !message.readAt);
  if (!unread.length) return;
  try {
    const { readAt } = await post("/api/play/messages/read", { ids: unread.map((message) => message.id) });
    unread.forEach((message) => { message.readAt = readAt; });
  } catch (error) {
    P.error = error.message;
  }
}

let refreshingHome = false;
async function refreshHomeNotifications() {
  const canRefresh = () => !document.hidden && P.view === "tabs" && P.tab === "home" && !P.settings && P.home;
  const round = ["round", "done"].includes(P.view) && !P.sending ? P.round : null;
  if (document.hidden || (!canRefresh() && !round) || refreshingHome) return;
  refreshingHome = true;
  try {
    const home = await api("/api/play/me");
    if (round && P.round === round && !P.sending && ["round", "done"].includes(P.view)) {
      const next = home.todo.find((item) => item.sessionId === round.sessionId && item.roundNo > round.roundNo);
      if (next) {
        P.home = home;
        location.hash = "round=" + next.roundId;
      }
      return;
    }
    const visitKey = (data) => (data.visits || []).map((visit) => [visit.sessionId, visit.event.id, visit.decidedAt]).join("|");
    if (canRefresh() && (home.messages?.[0]?.id !== P.home.messages?.[0]?.id || visitKey(home) !== visitKey(P.home) ||
        home.todo.map((item) => item.roundId).join(",") !== P.home.todo.map((item) => item.roundId).join(","))) {
      P.home = home;
      render();
    }
  } catch {
    // 화면은 유지하고 다음 확인에서 다시 시도한다.
  } finally {
    refreshingHome = false;
  }
}

async function openRound(roundId, { edit = false } = {}) {
  const r = await api("/api/play/rounds/" + encodeURIComponent(roundId));
  if (!P.home || r.isLatest === false) P.home = await api("/api/play/me").catch(() => null);
  if (r.isLatest === false) {
    const next = P.home?.todo.find((item) => item.sessionId === r.sessionId && item.roundNo > r.roundNo);
    if (next) {
      location.hash = "round=" + next.roundId;
      return;
    }
  }
  Object.assign(P, { round: r, active: null, detail: null, picked: null, notice: "" });
  if (r.confirmed && !edit) {
    P.view = "done";
    store.clear(r.roundId);
    return;
  }
  const ids = new Set(r.cards.map((c) => c.id));
  const saved = store.load(r.roundId);
  const base = Object.keys(saved).length ? saved : r.confirmed?.answers || {};
  P.draft = Object.fromEntries(Object.entries(base).filter(([id, v]) => ids.has(id) && stickerOf(v)));
  if (Object.keys(saved).length) P.notice = COPY.restored;
  P.view = "round";
}

async function submit(answersMap) {
  const answers = P.round.cards.map((c) => ({ eventId: c.id, value: answersMap[c.id] }));
  const res = await post(`/api/play/rounds/${encodeURIComponent(P.round.roundId)}/confirm`, { answers });
  P.round.confirmed = { at: res.confirmedAt, edits: res.edits, answers: { ...answersMap } };
  store.clear(P.round.roundId);
  P.home = null; // 홈 목록은 다음에 다시 받는다
}

function showError(e) {
  if (e.status === 401) {
    P.message = { title: COPY.needLink, body: "" };
    P.view = "message";
    P.error = "";
  } else P.error = e.message || String(e);
  render();
}

function stopSpeaking() {
  try {
    speechSynthesis.cancel();
  } catch {}
  P.speaking = null;
}

// ── 동작 ────────────────────────────────────────────────────────────────────
async function act(name, el, event) {
  const id = el.dataset.id;
  P.error = "";
  try {
    switch (name) {
      case "memory-photos": {
        const gallery = el.closest(".pl-memory").querySelector(".pl-memory-photos");
        const { photos } = await api("/api/play/reviews/" + encodeURIComponent(id) + "?event=" + encodeURIComponent(el.dataset.event));
        gallery.innerHTML = photos.length ? photos.map((photo, index) => `<img src="${h(photo)}" alt="관람 사진 ${index + 1}">`).join("") : "<p>저장한 관람 사진이 없어요.</p>";
        break;
      }
      case "review-open":
        P.reviewVisit = P.home.visits.find((v) => v.sessionId === id);
        if (P.reviewVisit) P.view = "review";
        render();
        break;
      case "review-close":
      case "review-space":
        P.view = "tabs";
        P.tab = name === "review-space" ? "records" : "visits";
        render();
        break;
      case "visit-notice":
        P.settings = false;
        P.tab = "visits";
        markVisitsRead();
        render();
        break;
      case "tab":
        P.tab = id;
        if (id === "visits") markVisitsRead();
        P.flash = "";
        render();
        break;
      case "settings":
        P.home = await api("/api/play/me");
        P.settings = true;
        await markInboxRead();
        render();
        app.querySelector(".pl-sheet .pl-primary")?.focus();
        break;
      case "settings-close":
        if (event && el.classList.contains("pl-sheet-backdrop") && event.target !== el) break; // 시트 안쪽 클릭은 무시
        P.settings = false;
        render();
        break;
      case "open-round":
        P.flash = "";
        location.hash = "round=" + id;
        break;
      case "home":
        stopSpeaking();
        if (location.hash.length > 1)
          location.hash = ""; // hashchange → route()
        else {
          await loadHome();
          render();
        }
        break;
      case "tray":
        P.active = P.active === id ? null : id;
        P.notice = "";
        render();
        break;
      case "card": {
        if (!P.active) {
          P.detail = id;
          render();
          app.querySelector(".pl-detail .pl-primary")?.focus();
          break;
        }
        const from = app.querySelector(`.pl-tray-btn[data-id="${P.active}"]`)?.getBoundingClientRect();
        P.draft[id] = P.active;
        P.active = null; // 한 번 붙이면 트레이는 비운다(다음에 카드를 누르면 설명이 열린다)
        P.notice = P.round.cards.every((c) => P.draft[c.id]) ? COPY.allPicked : "";
        store.save(P.round.roundId, P.draft);
        render();
        flyFrom(id, from);
        break;
      }
      case "pick": {
        // 설명 카드 안에서 스티커를 고른다 → 아직 안 고른 다음 전시 설명으로 넘어간다
        const sticker = el.dataset.sticker;
        if (!stickerOf(sticker)) break;
        P.draft[id] = sticker;
        store.save(P.round.roundId, P.draft);
        stopSpeaking();
        const next = P.round.cards.find((c) => !P.draft[c.id]);
        P.detail = next ? next.id : null;
        P.notice = next ? "" : COPY.allPicked;
        render();
        if (next) app.querySelector(".pl-detail")?.scrollTo?.(0, 0);
        else app.querySelector(".pl-done-btn")?.focus();
        break;
      }
      case "detail-close":
        if (event && el.classList.contains("pl-sheet-backdrop") && event.target !== el) break;
        stopSpeaking();
        P.detail = null;
        render();
        break;
      case "photo-prev":
      case "photo-next": {
        const c = P.round.cards.find((x) => x.id === id);
        const n = Math.max(1, c.photos.length);
        P.photoIdx[id] = ((P.photoIdx[id] || 0) + (name === "photo-next" ? 1 : -1) + n) % n;
        render();
        break;
      }
      case "listen": {
        const speaking = P.speaking === id;
        stopSpeaking();
        if (!speaking) {
          const c = P.round.cards.find((x) => x.id === id);
          const u = new SpeechSynthesisUtterance(c.title + ". " + c.easyExplanation);
          u.lang = "ko-KR";
          u.rate = 0.9;
          u.onend = () => {
            P.speaking = null;
            render();
          };
          P.speaking = id;
          speechSynthesis.speak(u);
        }
        render();
        break;
      }
      case "finish": {
        if (P.sending || !P.round.cards.every((c) => P.draft[c.id])) break;
        P.sending = true;
        render();
        try {
          await submit(P.draft);
        } catch (e) {
          if (e.status === 409 || e.status === 410) await openRound(P.round.roundId).catch(() => {});
          throw e;
        } finally {
          P.sending = false;
        }
        // 보낸 뒤에는 고른 것들이 쌓이는 '내 기록' 목록으로 돌아간다(고친 내용은 목록에서 다시 열어 바꿀 수 있다)
        P.tab = "records";
        P.flash = COPY.sent;
        P.notice = "";
        if (location.hash.length > 1) location.hash = ""; // hashchange → route() → 목록
        else {
          await loadHome();
          render();
          window.scrollTo(0, 0);
        }
        break;
      }
      case "move": {
        // 완료 화면: 스티커를 누르고 → 다른 전시를 누르면 두 스티커가 자리를 바꾼다
        if (!P.picked || P.picked === id) {
          P.picked = P.picked === id ? null : id;
          P.notice = "";
          render();
          break;
        }
        const a = P.picked;
        const before = { [a]: stickerEl(a)?.getBoundingClientRect(), [id]: stickerEl(id)?.getBoundingClientRect() };
        const next = {
          ...P.round.confirmed.answers,
          [a]: P.round.confirmed.answers[id],
          [id]: P.round.confirmed.answers[a],
        };
        P.picked = null;
        try {
          await submit(next);
          P.notice = COPY.moved;
        } catch (e) {
          if (e.status === 409 || e.status === 410) await openRound(P.round.roundId).catch(() => {});
          throw e;
        }
        render();
        flyFrom(a, before[id], 380);
        flyFrom(id, before[a], 380);
        break;
      }
      case "again":
        await openRound(P.round.roundId, { edit: true });
        render();
        window.scrollTo(0, 0);
        break;
      case "leave":
        if (!confirm(COPY.leaveConfirm)) break;
        await post("/api/play/logout", {});
        location.replace("/main");
        break;
    }
  } catch (e) {
    showError(e);
  }
}

app.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.dataset.messageReply) {
    event.preventDefault();
    const button = form.querySelector("button[type='submit']");
    if (button.disabled) return;
    button.disabled = true;
    try {
      const message = P.home.messages.find((entry) => String(entry.id) === form.dataset.messageReply);
      const { reply, readAt } = await post("/api/play/messages/" + encodeURIComponent(form.dataset.messageReply) + "/reply",
        { reply: new FormData(form).get("reply") });
      if (message) Object.assign(message, { reply, readAt });
      P.error = "";
      render();
      app.querySelector(".pl-sheet .pl-primary")?.focus();
    } catch (error) {
      P.error = error.message;
      render();
    }
    return;
  }
  if (form.id !== "pl-review-form") return;
  event.preventDefault();
  const button = form.querySelector("button");
  if (button.disabled) return;
  button.disabled = true;
  const data = new FormData(form);
  const files = data.getAll("photos").filter((file) => file.size);
  try {
    if (files.length > 3 || files.some((file) => !file.type.startsWith("image/") || file.size > 15 * 1024 * 1024))
      throw Error("15MB 이하의 사진을 최대 3장 골라 주세요.");
    const photos = await Promise.all(files.map(reviewPhoto)).catch(() => { throw Error("사진을 열 수 없어요. 다른 사진을 골라 주세요."); });
    const visit = P.reviewVisit;
    await post("/api/play/reviews/" + encodeURIComponent(visit.sessionId), { eventId: visit.event.id, mood: data.get("mood"), photos });
    await loadHome();
    P.error = "";
    P.view = "reward";
    render();
  } catch (error) {
    app.querySelector(".pl-error")?.remove();
    const alert = document.createElement("p");
    alert.className = "pl-error";
    alert.setAttribute("role", "alert");
    alert.textContent = error.message;
    form.prepend(alert);
    button.disabled = false;
  }
});

app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (b && !b.disabled) act(b.dataset.act, b, e);
});
app.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (P.detail) act("detail-close", app);
  else if (P.settings) act("settings-close", app);
  else if (P.picked) {
    P.picked = null;
    render();
  } else if (P.active) {
    P.active = null;
    render();
  }
});
app.addEventListener(
  "error",
  (e) => {
    const el = e.target;
    if (el?.tagName === "IMG" && !el.dataset.fallback) {
      el.dataset.fallback = "1";
      el.removeAttribute("src");
      el.alt = COPY.photoFail;
      el.classList.add("pl-img-failed");
    }
  },
  true,
);

async function route() {
  const params = new URLSearchParams(location.search);
  if (params.get("link") === "expired" || params.get("link") === "busy") {
    P.message = { title: COPY.linkExpired, body: COPY.linkExpiredHelp };
    P.view = "message";
    history.replaceState(null, "", location.pathname);
    return render();
  }
  const m = /^#round=([0-9a-f-]{36})$/.exec(location.hash);
  try {
    stopSpeaking();
    P.settings = false;
    if (m) await openRound(m[1]);
    else {
      await loadHome();
      if (location.hash === "#visits") {
        P.tab = "visits";
        markVisitsRead();
        history.replaceState(history.state, "", location.pathname + location.search);
      } else if (location.hash === "#messages") {
        P.settings = true;
        history.replaceState(history.state, "", location.pathname + location.search);
        await markInboxRead();
      }
    }
    render();
    if (P.settings) app.querySelector(".pl-sheet .pl-primary")?.focus();
    window.scrollTo(0, 0);
  } catch (e) {
    showError(e);
  }
}
window.addEventListener("hashchange", route);
document.addEventListener("visibilitychange", refreshHomeNotifications);
setInterval(refreshHomeNotifications, 30000);
route();
