"use strict";
// ─────────────────────────────────────────────────────────────────────────────
// [B 라인] 당사자 화면 /play — 와이어프레임 배치(2026-11-20) 기준
//
//   탭 화면(아래 네비게이션 바): 홈 · 내 기록 · 갈 곳
//     머리: 프로필 사진(없으면 이름 첫 글자) + "○○와 함께 / 나만의 공간" + 알림 설정
//     홈: 고를 것이 있으면 목록, 없으면 빈 화면(캐릭터 그림 자리 + 안내 문구)
//   카드 화면: "어떤 전시에 가고 싶어요?" + 카드 2열
//     아래 고정 바: 스티커 트레이(좋아요·모르겠어요·싫어요) + 선택 완료
//     스티커를 고르고 카드를 누르면 붙고, 스티커 없이 카드를 누르면 설명 카드가 뒤집혀 열린다.
//   완료 화면: "다 골랐어요" + 고른 결과. 선택을 마친 뒤에는 스티커를 옮기거나 다시 고를 수 없다.
//     홈으로 가기
//
// 디자인이 나오기 전이라 색·모양은 지금 고루다 스타일을 쓰고, 그림 자리는 ART의 이모지로 채워 둔다.
// 문구는 COPY, 그림은 ART 한곳에 모았다(UX 라이팅·디자인 단계에서 이 두 객체만 바꾸면 된다).
// 세 스티커는 같은 크기·같은 모양으로 보여 주고, 평가하는 말("잘했어요", "축하")은 쓰지 않는다.
// ─────────────────────────────────────────────────────────────────────────────

const COPY = {
  friend: "고루다", // 캐릭터 이름(캐릭터 선택·이름 짓기 기능이 생기면 바꾼다)
  withFriend: (name) => `${name}와 함께`,
  space: "나만의 공간",
  tabs: { home: "홈", records: "내 기록", messages: "받은 메시지", visits: "갈 곳" },
  joinGroup: "그룹 참여하기",
  addGroup: "그룹 추가하기",
  logout: "로그아웃",
  logoutConfirm: "로그아웃할까요?",
  leaveShort: "나가기",
  toastMessage: "새 메시지가 왔어요",
  toastRound: "다시 고를 전시가 왔어요",
  toastVisit: "갈 곳이 정해졌어요",
  toastTap: "눌러서 확인해요",
  messagesTitle: "받은 메시지",
  messagesEmpty: "아직 받은 메시지가 없어요.\n지원자 선생님이 보내면 여기에 보여요.",
  replyTitle: "어떻게 생각해요?",
  replySent: "답장을 보냈어요. 지원자 선생님께 전해졌어요.",
  seeEvent: "전시 자세히 보기",
  roundAgain: "다시 고르기",
  roundAgainItem: (n) => `지원자 선생님이 전시 ${n}개를 다시 보냈어요`,
  visitDetailHint: "사진을 누르면 전시를 자세히 볼 수 있어요.",
  greeting: "안녕하세요! 저는 달쏭이에요.",
  joinFirst: "그룹에 참여해주세요.",
  emptyTitle: "아직 함께 고를 전시가 없어요!",
  emptyBody: "조금만 기다려요!\n곧 재미있는 활동이 찾아올 거예요.",
  todoTitle: "함께 고를 전시가 왔어요!",
  todoItem: (n) => `${n}가지를 준비했어요`,
  recordsTitle: "내가 고른 것",
  recordsEmpty: "아직 고른 것이 없어요.",
  visitsTitle: "가기로 한 곳",
  visitsEmpty: "아직 가기로 한 곳이 없어요.\n지원자와 함께 정하면 여기에 보여요.",
  question: "어떤 전시에 가고 싶어요?",
  // Figma 619-2650 'choose_01-1' 제목 아래 안내(초록 글씨 한 줄)
  howTo: "모든 사진에 스티커를 붙였어요. ‘선택 완료’를 눌러요.",
  pickTitle: "이 전시는 어때요?",
  allPicked: "모든 사진에 스티커를 붙였어요. ‘선택 완료’를 눌러요.",
  sent: "선택을 보냈어요. ‘내가 고른 것’에 쌓여요.",
  trayLabel: "붙일 스티커",
  finish: "선택 완료",
  progress: (done, total) => `${done}/${total}`,
  detailRows: { period: ["calendar-color", "기간"], hours: ["time-color", "시간"], venue: ["location", "위치"] },
  sectionPhoto: "전시 포스터",
  sectionStory: "전시 설명",
  pagePrev: "이전",
  pageNext: "다음",
  noInfo: "정보 없음",
  listen: "읽어 주기",
  stopListen: "그만 읽기",
  close: "닫기",
  doneTitle: "고른 것을 보냈어요!",
  doneBody: "갈 곳이 정해지면 알려 줄게요.",
  toHome: "홈으로 가기",
  restored: "전에 붙이던 스티커를 다시 가져왔어요.",
  leaveDevice: "이 기기에서 나가기",
  leaveConfirm: "이 기기에서 나갈까요? 다시 들어오려면 링크가 필요해요.",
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
const ICONS = {
  // Figma 612-2645 'choose_01-1' 스티커(흰 테두리 · 그림자)
  like: `<img class="pl-icon" src="/icons/sticker-like.svg" width="57" height="57.5" alt="">`,
  unsure: `<img class="pl-icon" src="/icons/sticker-unsure.svg" width="56" height="59" alt="">`,
  dislike: `<img class="pl-icon" src="/icons/sticker-hate.svg" width="56" height="57" alt="">`,
};
const STICKERS = [
  { key: "like", emoji: ICONS.like, label: "좋아요" },
  { key: "unsure", emoji: ICONS.unsure, label: "모르겠어요" },
  { key: "dislike", emoji: ICONS.dislike, label: "싫어요" },
];
const stickerOf = (key) => STICKERS.find((s) => s.key === key);

const app = document.getElementById("play");
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const P = {
  view: "loading", // loading | tabs | round | done | message
  tab: "home", // home | records | messages | visits
  recordsView: "picks", // 내 기록 위 두 칸: picks(고른 전시) | visits(다녀온 곳)
  detailCard: null, // 갈 곳·받은 메시지에서 연 전시 카드(고르기 카드가 아닐 때)
  home: null,
  round: null,
  draft: {}, // eventId → 스티커 (선택 완료 전, 이 기기에만 저장)
  active: null, // 트레이에서 고른 스티커
  detail: null, // 설명 카드가 열린 eventId
  photoIdx: {},
  detailPage: { id: null, index: 0 }, // 페이지 나눠서 보기에서 지금 보는 쪽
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
// /media/<id>는 우리 저장소(S3)에 올린 사진·포스터 주소다.
const safeImg = (v) => (/^(https?:\/\/|data:image\/(?:jpeg|png|webp);base64,|\/media\/[A-Za-z0-9_-]{22}$)/i.test(String(v || "")) ? v : "");
const lines = (text) => h(text).replace(/\n/g, "<br>");
const sharedDevice = new URLSearchParams(location.search).get("shared") === "1";
const store = {
  key: (roundId) => "gw_play_draft:" + roundId,
  load(roundId) {
    if (sharedDevice) return {};
    try {
      const v = JSON.parse(localStorage.getItem(this.key(roundId)) || "{}");
      return v && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  },
  save(roundId, draft) {
    if (sharedDevice) return;
    try {
      localStorage.setItem(this.key(roundId), JSON.stringify(draft));
    } catch {}
  },
  clear(roundId) {
    if (sharedDevice) return;
    try {
      localStorage.removeItem(this.key(roundId));
    } catch {}
  },
};
function bearer() {
  try {
    if (sharedDevice) return {};
    const t = GorudaRuntime.token.get();
    return t ? { Authorization: "Bearer " + t } : {};
  } catch {
    return {};
  }
}
async function api(path, opts = {}) {
  const [r, d] = await GorudaRuntime.json(path, {
    ...opts,
    credentials: "same-origin",
    headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...bearer(), ...(opts.headers || {}) },
  });
  if (!r.ok) throw Object.assign(Error(GorudaRuntime.errorMessage(d)),
    { status: r.status, sharedRoundId: d.sharedRoundId, code: d.code });
  return d;
}
const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data) });
// 전시 사진: 사진이 없거나 못 불러오면 Figma 714-3244 기본 이미지로 바꾼다(지원자 화면과 같은 이미지).
const DEFAULT_POSTER = "/icons/exhibition-default.svg?v=2"; // 이미지를 바꾸면 v를 올려 휴대폰 저장본을 새로 받게 한다
const photoOrEmpty = (src, alt = "", lazy = false) =>
  safeImg(src)
    ? `<img src="${h(src)}" alt="${h(alt)}" data-poster-fallback="${DEFAULT_POSTER}"${lazy ? ' loading="lazy"' : ""}>`
    : `<img class="pl-poster-default" src="${DEFAULT_POSTER}" alt="기본 전시 이미지">`;
// Figma 619-2650: 사진에 붙은 스티커는 연두 원 배지(46px)로, 사진 오른쪽 위 모서리에 살짝 걸쳐 붙어요
const STICKER_ON = { like: "/icons/ds-sticker-on-like.svg", unsure: "/icons/ds-sticker-on-unsure.svg", dislike: "/icons/ds-sticker-on-hate.svg" };
const stickerChip = (key, cls = "") => {
  const s = stickerOf(key);
  if (!s) return "";
  const inner = cls.includes("pl-sticker-on") ? `<img src="${STICKER_ON[s.key]}" width="46" height="46" alt="">` : s.emoji;
  return `<span class="pl-sticker ${cls}" data-sticker="${s.key}" aria-hidden="true">${inner}</span>`;
};

// ── 탭 화면 ─────────────────────────────────────────────────────────────────
function headerView() {
  const alias = P.home?.alias || "";
  const groups = P.home?.groups || [];
  const shared = sharedDevice;
  const unread = unreadMessages().length || newRounds().length || unreadVisits().length;
  if (P.tab === "messages") return `<header class="pl-inbox-header"><button type="button" data-act="nav" data-id="home" aria-label="홈으로 돌아가기"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><h1>알림</h1></header>`;
  // 홈: Figma '당사자 - 홈' 머리 — 왼쪽 '전시 찾기', 오른쪽 '알림' 알약 버튼
  if (P.tab === "home")
    return `<header class="pl-home-head">
    ${shared ? `<button class="pl-back" data-act="shared-device-return">지원자 화면</button>` : ""}${
      P.home?.canBrowseExhibitions
        ? `<a class="pl-home-pill" href="/main#exhibitions"><span class="pl-home-pill-icon" aria-hidden="true"><span class="ds-icon ds-icon-search-color" aria-hidden="true"></span></span>전시 찾기</a>`
        : `<span></span>`
    }<button type="button" class="pl-home-pill pl-home-alert" data-act="nav" data-id="messages"><span class="ds-icon ds-icon-bell${unread ? "-badge" : ""}" aria-hidden="true"></span>알림${unread ? `<span class="pl-sr">새 알림 있음</span>` : ""}</button>
  </header>`;
  // 로그아웃(나가기)은 홈 탭에서만 보인다
  const out =
    P.tab !== "settings"
      ? ""
      : P.home?.mode === "account"
      ? ""
      : `<button class="pl-logout" data-act="leave">${h(COPY.leaveShort)}</button>`;
  return `<header class="pl-top">
    <span class="pl-avatar" aria-hidden="true">${h(alias.slice(0, 1))}</span>
    ${shared ? `<button class="pl-back" data-act="shared-device-return">지원자 화면</button>` : ""}<div class="pl-top-text"><small>${h(groups.length ? groups.join(" · ") : "고루다")}</small><strong>${h(COPY.space)}</strong></div>
    <div class="pl-top-user"><span class="pl-nick">${h(alias)}님</span><button type="button" class="pl-home-bell" data-act="nav" data-id="messages" aria-label="받은 알림"><span aria-hidden="true">🔔</span>${unread ? `<i aria-hidden="true"></i>` : ""}</button>${out}</div>
  </header>`;
}

// 캐릭터는 가벼운 멈춘 그림을 먼저 보여 주고, 움직이는 WebP를 다 받으면 바꿔 끼운다(아래 "load" 처리).
// '동작 줄이기'를 켠 기기는 멈춘 그림 그대로 둔다. 움직이는 그림을 바꾸면 ?v= 숫자를 올린다(서비스워커가 아이콘을 오래 저장).
const MOVING_VERSION = "?v=3";
const waveCharacter = (label) => `<picture class="pl-wave-character">
  <img src="/icons/goruda-character.png" data-moving="/icons/goruda-wave.webp${MOVING_VERSION}" width="320" height="320" alt="${h(label)}">
</picture>`;
// Figma 565-2425 홈 캐릭터: 움직이는 WebP, '동작 줄이기'를 켠 기기에는 멈춘 그림
const HOME_ART = {
  backpack: ["goruda-backpack.webp", "goruda-character-stand.webp?v=3", 352],
  letter: ["goruda-letter.webp", "goruda-character-letter.webp?v=3", 287],
};
const homeCharacter = (key, label) => {
  const [moving, still, size] = HOME_ART[key];
  return `<picture class="pl-home-character is-${key}">
  <img src="/icons/${still}" data-moving="/icons/${moving}${MOVING_VERSION}" width="${size}" height="${size}" alt="${h(label)}">
</picture>`;
};
const homeBubble = (text) => `<div class="goruda-bubble pl-home-bubble" aria-live="polite"><h1>${h(text)}</h1></div>`;
function homeTab() {
  const d = P.home;
  // 그룹이 없는 계정 참여자만 '그룹 참여하기' 버튼을 본다(그룹 추가는 설정 › 새 그룹 참여하기)
  const joinPrompt =
    d.mode === "account" && !d.groups?.length ? `<a class="pl-primary pl-wide pl-join-prompt" href="/main#join">${h(COPY.joinGroup)}</a>` : "";
  const groupId = new URLSearchParams(location.search).get("group");
  const activities = groupId ? d.todo.filter((item) => item.groupId === groupId) : d.todo;
  const messageHero = unreadMessages().length ? `<button type="button" class="pl-message-hero" data-act="nav" data-id="messages">
    <span>메시지가 도착했어요!</span>${homeCharacter("letter", "")}
  </button>` : "";
  if (!activities.length && messageHero) return `<section class="pl-character-home pl-empty-state">${messageHero}${joinPrompt}</section>`;
  if (!activities.length && upcomingHomeVisit()) return `<section class="pl-visit-character">${homeCharacter("backpack", "함께 갈 전시가 정해져서 가방을 멘 고루다 캐릭터")}</section>`;
  if (!activities.length)
    return `<section class="pl-empty-state pl-character-home">${homeBubble(d.groups?.length ? COPY.greeting : COPY.joinFirst)}${waveCharacter("인사하는 고루다 캐릭터")}${joinPrompt}</section>`;
  // Figma '당사자 - 홈'(전시 선택): 말풍선 → 손짓하는 캐릭터(좌우 반전, 카드 뒤) → 반투명 알약 카드. 그룹 추가 버튼은 없다
  return `<section class="pl-section goruda-ready pl-ready-home">${messageHero || `<div class="goruda-bubble pl-home-bubble" aria-live="polite"><h1>${h(COPY.todoTitle)}</h1></div><picture class="pl-ready-character">
    <img src="/icons/goruda-lets-go.png" data-moving="/icons/goruda-lets-go.webp${MOVING_VERSION}" width="375" height="375" alt="가자고 손짓하는 고루다 캐릭터">
  </picture>`}<div class="pl-ready-cards">${activities
    .map(
      (t) => `<button class="pl-ready-card" data-act="open-round" data-id="${h(t.roundId)}">
        <span class="pl-ready-thumb"><span class="pl-ready-photo">${photoOrEmpty(t.events[0]?.image)}</span><span class="pl-ready-badge" aria-hidden="true">${h(String(t.count))}</span></span>
        <span class="pl-ready-text"><strong>전시 고르러 가기</strong><small>${h(COPY.todoItem(t.count))}</small></span>
        <span class="pl-ready-arrow" aria-hidden="true"><img src="/icons/icon-right.svg" alt="" width="24" height="24"></span></button>`,
    )
    .join("")}</div></section>`;
}

function recordsTab() {
  const done = P.home.done;
  const groups = new Map();
  for (const round of done) {
    // 지원자가 투표를 만들 때 적은 일정 이름으로 묶는다(예전 투표는 일정 이름이 없어 그룹 이름을 쓴다).
    const key = round.sessionTitle ? "session:" + round.sessionId : round.groupId || round.groupName || "";
    if (!groups.has(key)) groups.set(key, { name: round.sessionTitle || round.groupName || "함께 고르기", rounds: [] });
    groups.get(key).rounds.push(round);
  }
  const picks = P.recordsView !== "visits";
  // 시안 3-B: 내 기록 위에 '고른 전시 | 다녀온 곳' 두 칸. 지금 보는 칸만 흰 바탕
  const seg = `<div class="pl-records-seg" role="group" aria-label="기록 종류">${[["picks", "고른 전시"], ["visits", "다녀온 곳"]].map(([key, label]) =>
    `<button type="button" data-act="records-view" data-id="${key}" aria-pressed="${picks === (key === "picks")}">${label}</button>`).join("")}</div>`;
  if (!picks) return `<section class="pl-section pl-records"><h1 class="pl-h1">${h(COPY.tabs.records)}</h1>${seg}${visitedList()}</section>`;
  return `<section class="pl-section pl-records"><h1 class="pl-h1">${h(COPY.tabs.records)}</h1>${seg}${done.length ? [...groups.values()]
    .map(({ name, rounds }) => `<section class="pl-record-group"><h2>${h(name)}</h2>${rounds.map((round) => `
      <article class="pl-record"><button class="pl-record-more" data-act="open-round" data-id="${h(round.roundId)}" aria-label="${h(name)} 선택 기록 더보기">더보기</button>
      <ul>${round.events.map((event) => {
        const sticker = stickerOf(round.answers[event.id]);
        return `<li class="pl-record-item">${photoOrEmpty(event.image, "", true)}
          <span class="pl-record-sticker" aria-hidden="true">${sticker?.emoji || ""}</span>
          <strong>${h(event.title)}${sticker ? `<span class="pl-sr">: ${h(sticker.label)}</span>` : ""}</strong></li>`;
      }).join("")}</ul></article>`).join("")}</section>`).join("") : `<p class="pl-sub">${h(COPY.recordsEmpty)}</p>`}</section>`;
}

const MOODS = { good: "😊 좋았어요", okay: "😐 보통이었어요", bad: "🙁 별로였어요" };
// 관람 기분은 투표 스티커와 같은 그림으로 보여 준다(좋았어요 · 보통이었어요 · 별로였어요)
const MOOD_STICKERS = [["good", "like", "좋았어요"], ["okay", "unsure", "보통이었어요"], ["bad", "dislike", "별로였어요"]];
// "2026-12-17" → "12월 17일(목)"
const visitDay = (date) => {
  const d = new Date(String(date).slice(0, 10) + "T00:00:00+09:00");
  return Number.isNaN(d.getTime()) ? "" : `${d.getMonth() + 1}월 ${d.getDate()}일(${"일월화수목금토"[d.getDay()]})`;
};

// 다녀온 곳: 지원자가 '다녀왔어요'로 바꾼 일정과 이미 기록을 남긴 곳만. 최근에 다녀온 곳이 위로
const visitedPlaces = () => (P.home.visits || [])
  .filter((v) => v.review || v.schedule?.status === "completed")
  .map((v) => ({ v, date: v.actualDate || v.schedule?.date || v.decidedAt.slice(0, 10) }))
  .sort((a, b) => b.date.localeCompare(a.date));
// 어디서 고른 전시인지: "그룹 이름, 투표 이름"(그룹 이름이 비면 하나뿐인 내 그룹, 투표 이름은 지원자가 적은 일정 이름)
const visitFrom = (v) => [v.groupName || (P.home.groups?.length === 1 ? P.home.groups[0] : ""),
  (P.home.done || []).find((round) => round.sessionId === v.sessionId)?.sessionTitle || ""].filter(Boolean).join(", ");

// Figma 501-2864 '지난 방문 기록'처럼 "2026년 11월"로 나눠 보여 준다. 카드를 누르면 홈의 방문 카드와 같은 창(포스터 · 쉬운 소개)
function visitedList() {
  const visited = visitedPlaces();
  // 다녀온 곳이 없으면 지원자 '지난 방문 기록'과 같은 두 손 모은 캐릭터 + 안내. 하나라도 생기면 아래 목록만
  if (!visited.length) return `<div class="pl-went-empty"><img src="/icons/goruda-pray.webp" width="125" height="205" alt=""><h2>아직 다녀온 곳이 없어요.</h2></div>`;
  const months = new Map();
  for (const item of visited) {
    const key = item.date.slice(0, 7);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(item);
  }
  const card = ({ v, date }) => {
    const mood = MOOD_STICKERS.find(([key]) => key === v.review?.mood);
    return `<li class="pl-went"><button type="button" class="pl-went-open" data-act="visited-open" data-id="${h(v.sessionId)}">
      <span class="pl-went-photo">${photoOrEmpty(v.event.image, "", true)}</span>
      <span class="pl-went-text"><span class="pl-went-name"><strong>${h(v.event.title)}</strong>${v.card?.venue ? `<span>${h(v.card.venue)}</span>` : ""}</span><small>${h(visitDay(date))}</small></span>
      ${mood ? `<span class="pl-went-mood">${ICONS[mood[1]]}<span class="pl-sr">${h(mood[2])}</span></span>` : ""}</button>
      ${v.review ? "" : `<button type="button" class="pl-went-write" data-act="review-open" data-id="${h(v.sessionId)}">기록 남기기</button>`}</li>`;
  };
  return [...months].map(([month, items]) => `<section class="pl-went-month"><h2>${Number(month.slice(0, 4))}년 ${Number(month.slice(5))}월</h2>
    <ul class="pl-went-list">${items.map(card).join("")}</ul></section>`).join("");
}

// 시안 2-B '기록 남기기': 기분 하나만 고르면 저장돼요. 사진은 안 골라도 돼요(최대 3장)
function visitReviewView() {
  const v = P.reviewVisit;
  const date = v.actualDate || v.schedule?.date || "";
  return `<div class="pl-page pl-review-page"><header class="pl-inbox-header"><button type="button" data-act="review-close" aria-label="내 기록으로 돌아가기"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><h1>기록 남기기</h1></header>
    <div class="pl-review-event">${photoOrEmpty(v.event.image)}<div><strong>${h(v.event.title)}</strong>${date ? `<small>${h(visitDay(date))}에 다녀왔어요</small>` : ""}</div></div>
    <form id="pl-review-form" class="pl-review-form">
      <fieldset><legend>전시는 어땠나요?</legend><div class="pl-review-moods">${MOOD_STICKERS.map(([key, sticker, label]) =>
        `<label><input type="radio" name="mood" value="${key}" required>${ICONS[sticker]}<span>${h(label)}</span></label>`).join("")}</div></fieldset>
      <fieldset><legend>사진 남기기 <small>(안 해도 돼요 · 최대 3장)</small></legend>
        <label class="pl-review-photo-pick"><input type="file" name="photos" accept="image/*" multiple><span class="ds-icon ds-icon-plus" aria-hidden="true"></span>사진 고르기</label>
        <div class="pl-review-previews" aria-live="polite"></div></fieldset>
      <button class="pl-primary pl-wide">기록 남기기</button>
    </form></div>`;
}

// 기록을 남긴 뒤: 화면 가운데에 캐릭터 → '기록을 남겼어요!' → '내 기록 보기' 버튼만
function visitRewardView() {
  return `<div class="pl-page"><section class="pl-section pl-reward">
    <div class="pl-character-home">${waveCharacter("고루다 캐릭터")}</div>
    <h1 class="pl-h1">기록을 남겼어요!</h1>
    <button class="pl-primary pl-wide" data-act="review-space">내 기록 보기</button></section></div>`;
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

function scheduleText(visit) {
  const schedule = visit.schedule;
  if (!schedule) return "";
  if (schedule.status === "cancelled") return "<p>전시를 보러 가는 일정이 취소됐어요.</p>";
  if (schedule.status === "completed") return "<p>" + (visit.actualDate ? h(visit.actualDate) + "에 다녀왔어요" : "다녀온 곳을 기록해 볼까요?") + "</p>";
  const days = schedule.days;
  const timing = days === 0 ? "D-day · 떠나는 날이에요!"
    : days === 1 ? "D-1 · 내일 전시를 보러 가요!"
    : days > 1 ? "D-" + days + " · " + days + "일 남았어요!" : "";
  const escort = ["미정", "보호자와 함께 가요", "혼자 가요", "복지사와 함께 가요", "다른 동행자와 가요"][visit.escort];
  return [visit.card?.venue, schedule.date, timing,
    schedule.time && "만나는 시간 " + schedule.time, schedule.meeting && "만나는 장소 " + schedule.meeting, escort]
    .filter(Boolean).map((line) => "<p>" + h(line) + "</p>").join("");
}

function visitsTab() {
  const visits = [...P.home.visits].sort((a, b) => (a.schedule?.date || "9999").localeCompare(b.schedule?.date || "9999") || b.decidedAt.localeCompare(a.decidedAt));
  if (!visits.length)
    return `<section class="pl-section"><h1 class="pl-h1">${h(COPY.visitsTitle)}</h1><p class="pl-sub">${lines(COPY.visitsEmpty)}</p></section>${memorySection()}`;
  return `<section class="pl-section"><h1 class="pl-h1">${h(COPY.visitsTitle)}</h1><p class="pl-sub">${h(COPY.visitDetailHint)}</p><ul class="pl-list">${visits
    .map((v, index) => {
      const current = v.schedule ? v.schedule.status === "planned" : index === 0 && !v.review;
      const status = v.schedule?.status === "cancelled" ? "방문 취소" : v.review || v.schedule?.status === "completed" ? "관람 완료" : current ? "방문 예정" : "이전 방문 결정";
      return `<li class="pl-visit${current ? "" : " pl-visit-past"}"><button class="pl-visit-photo" data-act="visit-detail" data-id="${h(v.sessionId)}" aria-label="${h(v.event.title)} ${h(COPY.seeEvent)}">${photoOrEmpty(v.event.image)}<span class="pl-visit-flip" aria-hidden="true">↻</span></button><div>
        <small class="pl-visit-status">${status}</small><strong>${h(v.event.title)}</strong><br>
        ${scheduleText(v)}
        ${v.schedule?.status === "cancelled" || v.schedule?.status === "planned" ? "" : v.review ? `<span>${h(MOODS[v.review.mood])}</span>` : `<button class="pl-secondary" data-act="review-open" data-id="${h(v.sessionId)}">관람 후기 쓰기</button>`}
      </div></li>`;
    })
    .join("")}</ul></section>${memorySection()}`;
}

// 아래 바(Figma 565-2425 네비게이션바): 홈 · 내 기록 · 설정. 지금 보는 탭만 초록 아이콘과 글자
function navView() {
  const icons = { home: ["nav-home", "nav-home-off"], records: ["nav-records-on", "nav-records"], settings: ["nav-settings-on", "nav-settings"] };
  const tabs = { home: COPY.tabs.home, records: COPY.tabs.records, settings: "설정" };
  return `<nav class="pl-nav" aria-label="메뉴">${Object.entries(tabs)
    .map(([k, t]) => {
      const on = P.tab === k || (k === "settings" && ["visits", "help"].includes(P.tab));
      const icon = icons[k][on ? 0 : 1];
      return `<button data-act="nav" data-id="${k}" class="${on ? "is-on" : ""}" ${on ? 'aria-current="page"' : ""}><span class="pl-nav-icon" aria-hidden="true"><img src="/icons/${icon}.svg" alt=""></span>${h(t)}</button>`;
    })
    .join("")}</nav>`;
}

const REPLIES = { like: "좋아요", think: "생각해 볼게요", dislike: "싫어요" };

const visitNoticeKey = (visit) => [visit.decidedAt, visit.schedule?.updatedAt, [7, 3, 1, 0].includes(visit.schedule?.days) ? visit.schedule.days : ""].join("|");
function unreadVisits() {
  return (P.home?.visits || []).filter((visit) => {
    try { return !visit.review && localStorage.getItem("goruda-visit:" + visit.sessionId) !== visitNoticeKey(visit); }
    catch { return !visit.review; }
  });
}

const unreadMessages = () => (P.home?.messages || []).filter((message) => !message.readAt);
// 조율로 다시 열린 고르기(2번째 이후)
const newRounds = () => (P.home?.todo || []).filter((item) => item.roundNo > 1);

function markVisitsRead() {
  for (const visit of unreadVisits()) {
    try { localStorage.setItem("goruda-visit:" + visit.sessionId, visitNoticeKey(visit)); } catch {}
  }
}

function messagesTab() {
  const rounds = newRounds()
    .map(
      (t) => `<button class="pl-todo pl-todo-again" data-act="open-round" data-id="${h(t.roundId)}">
        <span class="pl-todo-thumbs">${t.events.slice(0, 4).map((e) => photoOrEmpty(e.image)).join("")}</span>
        <span class="pl-todo-text"><strong>${h(COPY.roundAgain)}</strong><br><small>${h(COPY.roundAgainItem(t.count))}</small></span><span class="pl-arrow" aria-hidden="true">›</span></button>`,
    )
    .join("");
  // 방문 일정은 홈 화면에 계속 보이므로 알림에 '방문 일정을 확인해 주세요' 카드는 두지 않는다.
  // Figma 633-2723 '알림' 답장 알약: 테두리 없는 응답 아이콘(ResLike · ResIdk · ResHate) 24px
  const replyIcon = Object.fromEntries([["like", "like"], ["think", "unsure"], ["dislike", "dislike"]].map(([reply, key]) => [reply, `<img class="pl-icon" src="${RESULT_ICONS[key]}" width="24" height="24" alt="">`]));
  const dotDate = (value) => {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
  };
  const list = (P.home?.messages || [])
    .map(
      (m) => `<li class="pl-inbox-message${m.readAt ? "" : " is-new"}" data-message-id="${h(m.id)}">
      <time class="pl-inbox-date" datetime="${h(m.createdAt)}">${h(dotDate(m.createdAt))}</time>
      <div class="pl-message-bubble${m.event && m.card ? " has-event" : ""}"><div class="pl-message-copy"><small><span class="ds-icon ds-icon-message" aria-hidden="true"></span>지원자님이 메시지를 보냈어요</small><p>${h(m.text)}</p></div>
      ${m.event && m.card ? `<button class="pl-message-event" data-act="message-detail" data-id="${h(m.id)}"><span class="pl-message-thumb">${photoOrEmpty(m.event.image)}</span><strong>${h(m.event.title)}</strong><img class="pl-message-arrow" src="/icons/icon-right.svg" width="24" height="24" alt=""></button>` : ""}</div>
      ${
        m.reply
          ? `<div class="pl-message-bubble is-sent"><small>보낸 답장</small><p class="pl-reply-sent">${replyIcon[m.reply]}${h(REPLIES[m.reply])}</p></div>`
          : `<div class="pl-reply" role="group" aria-label="${h(COPY.replyTitle)}"><div class="pl-reply-btns">${Object.entries(REPLIES)
              .map(([key, text]) => `<button class="pl-reply-btn" data-act="reply" data-id="${h(m.id)}" data-reply="${key}">${replyIcon[key]}<small>${h(text)}</small></button>`)
              .join("")}</div></div>`
      }</li>`,
    )
    .join("");
  return `<section class="pl-section pl-inbox">${rounds}
    ${list ? `<ul class="pl-list">${list}</ul>` : `<p class="pl-sub">${lines(COPY.messagesEmpty)}</p>`}</section>`;
}

function upcomingHomeVisit() {
  const eligible = (P.home?.visits || []).filter((item) => !item.review && (!item.schedule || (item.schedule.status === "planned" && item.schedule.days >= 0)));
  return eligible.find((item) => item.schedule?.status === "planned") || eligible[0];
}
// 방문 날짜: "12월 4일 14:00 (내일)"
function visitDateText(schedule) {
  if (!schedule?.date) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(schedule.date);
  const day = m ? `${Number(m[2])}월 ${Number(m[3])}일` : schedule.date;
  const near = schedule.days === 0 ? "오늘" : schedule.days === 1 ? "내일" : "";
  return [day, schedule.time].filter(Boolean).join(" ") + (near ? ` (${near})` : "");
}
// Figma '홈'(방문 일정, 687-3397): 머리 바로 아래 반투명 카드 — 첫 줄 가는 날짜 또는 남은 날(분홍) · 둘째 줄 전시 제목을 줄이지 않고 다 보여 준다.
// 닫기(×)·더보기는 두지 않고, 누르면 '전시 간략 소개'가 열린다. 지원자가 바꾼 내용은 15초마다 다시 받아 반영한다.
function visitBanner(visit) {
  if (!visit) return "";
  // 사흘 이상 남으면 "12월 8일 14:00에 방문 예정이에요!", 이틀 · 하루 · 당일에는 남은 날을 말로 알려 준다.
  const days = visit.schedule?.days;
  const date = visitDateText({ ...visit.schedule, days: null });
  const left = { 2: "이틀 남았어요!", 1: "하루 남았어요!", 0: "가는 날이에요!" }[days];
  const when = left || (date ? `${date}에 방문 예정이에요!` : "방문 날짜를 정하고 있어요");
  const card = visit.card || visit.event;
  return `<div class="pl-visit-slot"><button type="button" class="pl-visit-banner" data-act="visit-banner-open" data-id="${h(visit.sessionId)}"><span class="pl-visit-flag" aria-hidden="true"><span class="ds-icon ds-icon-visit"></span></span><span class="pl-visit-body"><span class="pl-visit-when">${h(when)}</span><strong>${h(card.title || visit.event.title)}</strong></span></button></div>`;
}
function openVisitBanner(visit) {
  if (!visit) return;
  const card = visit.card || visit.event;
  const info = [["calendar-color", "날짜", visitDateText(visit.schedule) || "날짜를 정하고 있어요"], ["location", "위치", card.venue], ["person", "그룹", visit.groupName || (P.home.groups?.length === 1 ? P.home.groups[0] : "")]];
  openExhibitionNotice(card, visit.event.image, info);
}
// Figma '전시 간략 소개' 팝업: 포스터 · 제목 · 쉬운 설명 · 날짜/위치/그룹 알약
function openExhibitionNotice(card, image, info) {
  const dialog = document.createElement("dialog");
  dialog.className = "pl-visit-card";
  dialog.setAttribute("aria-labelledby", "pl-visit-card-title");
  dialog.innerHTML = `<form method="dialog"><button class="pl-visit-card-close" aria-label="닫기" autofocus><span class="ds-icon ds-icon-mask ds-icon-close" aria-hidden="true"></span></button></form><div class="pl-visit-card-photo">${photoOrEmpty(card.photos?.[0] || card.image || image)}</div><h2 id="pl-visit-card-title">${h(card.title)}</h2><p>${lines(card.easyExplanation || COPY.noStory)}</p><ul>${info.filter(([, , value]) => value).map(([icon, label, value]) => `<li><span class="pl-visit-card-label"><span class="ds-icon ds-icon-${icon}" aria-hidden="true"></span>${h(label)}</span><span class="pl-visit-card-value">${h(value)}</span></li>`).join("")}</ul>`;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

function settingsTab() {
  const account = P.home?.mode === "account";
  const prefs = P.home?.preferences || { readAloud: true, alerts: true };
  const toggle = (key, label, icon) => `<button class="pl-setting-row" type="button" role="switch" aria-checked="${prefs[key]}" data-act="preference" data-id="${key}"><span class="pl-setting-label"><i class="ds-icon ds-icon-${icon}" aria-hidden="true"></i>${label}</span><span class="pl-setting-switch" aria-hidden="true"></span></button>`;
  return `<section class="pl-settings"><h1 class="pl-h1">설정</h1>
    <h2>화면</h2><div class="pl-settings-card">${window.GWTextSize?.control() || ""}</div>
    ${account ? `<h2>소리와 알림</h2><div class="pl-settings-card">${toggle("readAloud", "읽어 주기", "sound")}${toggle("alerts", "알림 받기", "bell")}</div>` : ""}
    <h2>그룹</h2><div class="pl-settings-card pl-settings-group-card"><div class="pl-setting-row"><span class="pl-setting-label"><i class="ds-icon ds-icon-person" aria-hidden="true"></i>내 그룹</span><span class="pl-settings-group">${h(P.home?.groups?.join(" · ") || "가입한 그룹이 없어요")}</span></div>
    ${account ? `<a class="pl-primary pl-wide" href="/main#join">새 그룹 참여하기</a>` : ""}</div>
    <h2>도움</h2><div class="pl-settings-card"><button class="pl-setting-row" data-act="nav" data-id="help"><span class="pl-setting-label"><i class="ds-icon ds-icon-help" aria-hidden="true"></i>사용 방법</span></button></div>
    ${account ? `<div class="pl-account-actions"><button class="pl-logout" data-act="logout">로그아웃</button><a class="pl-logout pl-withdraw" href="/main#withdraw">회원탈퇴</a></div>` : ""}</section>`;
}

// Figma 602-2527 '사용 방법' — 단계마다 실제 화면을 잘라 둔 그림(icons/help-step-N.webp)
const helpSteps = [
  ["그룹에 참여해요", "지원자가 보낸 참여 코드를 넣어요."],
  ["함께 고를 전시를 봐요", "지원자가 준비한 전시를 봐요."],
  ["마음에 드는 전시를 골라요", "가고 싶은 전시에 스티커를 붙여요."],
  ["갈 곳이 정해져요", "달쏭이가 가는 날을 알려 줘요."],
  ["내 기록을 봐요", "내가 고른 것이 기록에 남아요."],
];

function helpTab() {
  return `<section class="pl-help-guide"><header class="pl-inbox-header"><button type="button" data-act="nav" data-id="settings" aria-label="설정으로 돌아가기"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><h1>사용 방법</h1></header>
    <div class="pl-help-title"><h2>이렇게 하면 돼요</h2>${"speechSynthesis" in window ? `<button class="pl-help-listen" data-act="listen-help"><i class="ds-icon ds-icon-sound" aria-hidden="true"></i>${P.speaking === "help" ? "그만 읽기" : "읽어 주기"}</button>` : ""}</div>
    <ol>${helpSteps.map(([title, description], index) => `<li><h3><span aria-hidden="true">${index + 1}</span>${h(title)}</h3><img class="pl-help-shot" src="/icons/help-step-${index + 1}.webp" width="144" height="192" alt="" loading="lazy"><p>${h(description)}</p></li>`).join("")}</ol>
    </section>`;
}

function tabsView() {
  const body = { home: homeTab, records: recordsTab, messages: messagesTab, visits: visitsTab, settings: settingsTab, help: helpTab }[P.tab]();
  const schedule = P.tab === "home" ? visitBanner(upcomingHomeVisit()) : "";
  // 홈에서는 '그룹에 들어왔어요' 안내가 잠깐 떠 있다 사라져도 캐릭터가 밀리지 않도록 높이 0인 자리에 띄운다.
  const flashNote = P.flash ? `<p class="pl-note pl-flash" role="status" data-act="flash-hide" title="누르면 닫혀요">${h(P.flash)}</p>` : "";
  const flash = flashNote && P.tab === "home" ? `<div class="pl-flash-slot">${flashNote}</div>` : flashNote;
  const showHeader = P.tab !== "help" && (!["settings", "records"].includes(P.tab) || sharedDevice || P.home?.mode !== "account");
  const inbox = P.tab === "messages";
  return `<div class="pl-page ${inbox ? "pl-inbox-page" : "with-nav"} ${P.tab === "home" ? "goruda-landscape" : ""}">${showHeader ? headerView() : ""}${flash}${schedule}${body}</div>${inbox ? "" : navView()}${P.detail && P.detailCard ? detailView() : ""}`;
}

// ── 카드 화면 ───────────────────────────────────────────────────────────────
function openStickerNotice(empty) {
  const dialog = document.createElement("dialog");
  dialog.className = "pl-sticker-notice";
  dialog.setAttribute("aria-labelledby", "pl-sticker-notice-title");
  dialog.innerHTML = `<h2 id="pl-sticker-notice-title">${empty ? "전시를 선택하지 않았습니다." : "스티커를 모두 붙여주세요."}</h2>${empty ? "<p>아래 스티커를 클릭해서<br>가고 싶은 전시를 선택해주세요.</p>" : ""}<form method="dialog"><button class="pl-primary pl-wide" autofocus>확인</button></form>`;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

function openStickerHelp() {
  const steps = [
    { target: ".pl-bar .pl-tray", text: "스티커를 누른 후 전시 사진을 눌러 스티커를 붙여요." },
    { target: ".pl-grid .pl-card-photo", text: "스티커를 고르기 전에 전시 사진을 누르면 전시 설명을 볼 수 있어요." },
    { target: ".pl-done-btn", text: "모든 전시에 스티커를 붙였으면 선택 완료를 눌러요." },
  ];
  const dialog = document.createElement("dialog");
  dialog.className = "pl-sticker-help";
  dialog.setAttribute("aria-label", "스티커 사용법");
  dialog.innerHTML = `<div class="pl-help-spotlight" aria-hidden="true"></div><form method="dialog"><button class="pl-help-close" aria-label="사용법 닫기" autofocus>×</button></form><section class="pl-help-copy"><p aria-live="polite"></p><div><button type="button" data-step="-1">‹ 이전</button><span></span><button type="button" data-step="1">다음 ›</button></div></section>`;
  const copy = dialog.querySelector(".pl-help-copy");
  const spotlight = dialog.querySelector(".pl-help-spotlight");
  const previous = dialog.querySelector("[data-step=\"-1\"]");
  const next = dialog.querySelector("[data-step=\"1\"]");
  let step = 0;
  function position() {
    const rect = app.querySelector(steps[step].target)?.getBoundingClientRect();
    spotlight.hidden = !rect;
    if (!rect) return;
    Object.assign(spotlight.style, { left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px" });
    copy.classList.toggle("is-at-bottom", rect.top < window.innerHeight / 2);
  }
  function showStep() {
    const target = app.querySelector(steps[step].target);
    if (target && target.getBoundingClientRect().bottom > window.innerHeight) target.scrollIntoView({ block: "center" });
    if (target && target.getBoundingClientRect().top < 0) target.scrollIntoView({ block: "center" });
    copy.querySelector("p").textContent = steps[step].text;
    copy.querySelector("span").textContent = (step + 1) + " / " + steps.length;
    previous.disabled = step === 0;
    next.textContent = step === steps.length - 1 ? "확인" : "다음 ›";
    position();
  }
  previous.addEventListener("click", () => { step--; showStep(); });
  next.addEventListener("click", () => { if (step === steps.length - 1) dialog.close(); else { step++; showStep(); } });
  window.addEventListener("resize", position);
  window.addEventListener("scroll", position, {passive:true});
  dialog.addEventListener("close", () => {
    window.removeEventListener("resize", position);
    window.removeEventListener("scroll", position);
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  showStep();
}

function roundView() {
  const r = P.round;
  const total = r.cards.length;
  const done = r.cards.filter((c) => P.draft[c.id]).length;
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
  return `<div class="pl-round-layout"><div class="pl-page pl-round-content">
    <div class="pl-round-header"><button class="pl-back-btn" data-act="home" aria-label="${h(COPY.back)}"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><button type="button" class="pl-round-help" data-act="sticker-help" aria-label="스티커 사용법">ⓘ</button></div>
    <h1 class="pl-question">${h(r.question || COPY.question)}</h1>
    <p class="pl-howto">${h(COPY.howTo)}</p>
    ${P.notice ? `<p class="pl-note" role="status">${h(P.notice)}</p>` : ""}
    <div class="pl-grid">${cards}</div>
  </div>
  <div class="pl-bar" role="region" aria-label="스티커와 선택 완료">
    ${P.error ? `<p class="pl-error pl-vote-error" role="alert">${h(P.error)}</p>` : ""}
    <div class="pl-tray" role="group" aria-label="${h(COPY.trayLabel)}">${tray}</div>
    <button class="pl-done-btn" data-act="finish" ${P.sending ? "disabled" : ""}><span aria-hidden="true">✓</span>${P.sending ? "저장 중…" : h(COPY.finish)}<small>${h(COPY.progress(done, total))}</small></button>
  </div></div>
  ${P.detail ? detailView() : ""}`;
}

const cardOf = (id) => (P.detailCard?.id === id ? P.detailCard : P.round?.cards.find((x) => x.id === id));
function detailView() {
  const c = cardOf(P.detail);
  const pickable = !P.detailCard; // 갈 곳·메시지에서 연 카드는 보기만 한다
  const photos = c.photos.map(safeImg).filter(Boolean);
  const idx = Math.min(P.photoIdx[c.id] || 0, Math.max(0, photos.length - 1));
  const rows = Object.entries(COPY.detailRows)
    .map(([k, [icon, label]]) => `<div class="pl-info-row"><span><i class="ds-icon ds-icon-${icon}" aria-hidden="true"></i>${h(label)}</span><b>${h(c[k] || COPY.noInfo)}</b></div>`)
    .join("");
  const speaking = P.speaking === c.id;
  const photo = `<div class="pl-detail-photo">${photoOrEmpty(photos[idx])}${pickable ? stickerChip(P.draft[c.id], "pl-sticker-on") : ""}</div>
    ${photos.length > 1 ? `<div class="pl-photo-nav"><button data-act="photo-prev" data-id="${h(c.id)}" aria-label="이전 사진"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><span>${idx + 1} / ${photos.length}</span><button data-act="photo-next" data-id="${h(c.id)}" aria-label="다음 사진">›</button></div>` : ""}`;
  const section = (title, body) => `<section class="pl-detail-section"><h3 class="pl-section-title">${h(title)}</h3>${body}</section>`;
  const story = `<p class="pl-story">${lines(c.easyExplanation || COPY.noStory)}</p>`;
  const info = `<div class="pl-info">${rows}</div>`;
  const pages = [section(COPY.sectionPhoto, photo), section(COPY.sectionStory, story), section("기본 정보", info)];
  // Figma 732-3248: 설명은 늘 한 쪽씩(포스터 → 설명 → 기본 정보) 넘겨 본다.
  const page = P.detailPage.id === c.id ? Math.min(P.detailPage.index, pages.length - 1) : 0;
  const pagerButton = (direction, label) => `<button class="pl-secondary" data-act="detail-page" data-id="${direction}">${h(label)}</button>`;
  const content = `<div class="pl-detail-page ${page === 0 ? "is-poster" : ""}">${pages[page]}</div><div class="pl-pager">${page > 0 ? pagerButton(-1, COPY.pagePrev) : ""}${page < pages.length - 1 ? pagerButton(1, COPY.pageNext) : ""}</div>`;
  const canListen = P.home?.preferences?.readAloud !== false && "speechSynthesis" in window && c.easyExplanation;
  return `<div class="pl-sheet-backdrop is-center" data-act="detail-close"><div class="pl-detail-shell" role="dialog" aria-modal="true" aria-labelledby="pl-detail-title">
    ${canListen ? `<div class="pl-detail-listen"><button type="button" class="pl-listen-btn ${speaking ? "is-on" : ""}" data-act="listen" data-id="${h(c.id)}" aria-pressed="${speaking}"><span class="ds-icon ds-icon-sound" aria-hidden="true"></span>${h(speaking ? COPY.stopListen : COPY.listen)}</button></div>` : ""}
    <section class="pl-detail is-paged">
    <header class="pl-detail-heading"><h2 id="pl-detail-title">${h(c.title)}</h2></header>
    ${content}
    ${pickable ? `<div class="pl-detail-pick" role="group" aria-labelledby="pl-pick-title">
      <p id="pl-pick-title">${h(COPY.pickTitle)}</p>
      <div class="pl-tray">${STICKERS.map(
        (s) =>
          `<button class="pl-tray-btn ${P.draft[c.id] === s.key ? "is-on" : ""}" data-act="pick" data-id="${h(c.id)}" data-sticker="${s.key}" aria-pressed="${P.draft[c.id] === s.key}"><span class="pl-tray-emoji" aria-hidden="true">${s.emoji}</span><small>${s.label}</small></button>`,
      ).join("")}</div>
    </div>` : ""}
    <div class="pl-detail-actions">
      <button class="pl-primary" data-act="detail-close">${h(COPY.close)}</button>
    </div>
  </section></div></div>`;
}

// ── 완료 화면 ───────────────────────────────────────────────────────────────
const RESULT_ICONS = { like: "/icons/ds-response-like.svg", unsure: "/icons/ds-response-unsure.svg", dislike: "/icons/ds-response-hate.svg" };
const resultDate = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const part = Object.fromEntries(new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Seoul" }).formatToParts(date).map(({ type, value: v }) => [type, v]));
  return `${part.year}. ${part.month}. ${part.day}`;
};
function doneView() {
  // Figma 585:2592 '투표 결과'(내 기록 > 더보기): 일정 이름 · 보낸 날짜 · 고른 전시와 스티커 · 전해졌다는 안내 · 아래 '뒤로 가기'
  // 위의 ‹ 버튼은 아래 '뒤로 가기'와 겹쳐서 빼요.
  const r = P.round;
  const answers = r?.confirmed?.answers || {};
  const cards = (r?.cards || []).map((c) => {
    const s = stickerOf(answers[c.id]);
    return `<li class="pl-result-card">${s ? `<span class="pl-result-badge" data-sticker="${s.key}"><img src="${RESULT_ICONS[s.key]}" width="24" height="24" alt=""><span class="pl-sr">${h(s.label)}</span></span>` : ""}
      <span class="pl-result-photo">${photoOrEmpty(c.photos?.[0])}</span><strong>${h(c.title)}</strong></li>`;
  }).join("");
  const date = resultDate(r?.confirmed?.at);
  return `<div class="pl-page pl-result-page">
    <header class="pl-result-top"><h1>투표 결과</h1><button class="pl-icon-btn" data-act="home" aria-label="${h(COPY.close)}"><span class="ds-icon ds-icon-mask ds-icon-close" aria-hidden="true"></span></button></header>
    <section class="pl-result-body">
      <div class="pl-result-head">${r?.sessionTitle ? `<p class="pl-result-title">${h(r.sessionTitle)}</p>` : ""}${date ? `<p class="pl-result-date">${h(date)}</p>` : ""}</div>
      <ul class="pl-result-grid">${cards}</ul>
      <p class="pl-result-sent" role="status"><img src="/icons/ds-sound.svg" width="20" height="18" alt="">고른 결과가 사회복지사님께 전해졌어요.</p>
    </section>
    <div class="pl-result-cta"><button class="pl-primary" data-act="home">${sharedDevice ? "지원자 화면으로 돌아가기" : "뒤로 가기"}</button></div>
  </div>`;
}

function sentView() {
  // Figma 638-2724 '투표 완료'(542:4708): 알림·하트·위치 그림, 보낸 안내, 아래 '홈으로 가기'. ‹ · ✕ · 홈으로 가기 모두 홈 탭으로 가요
  return `<div class="pl-page pl-vote-done">
    <img class="pl-vote-done-glow" src="/icons/vote-done-glow.svg" width="826" height="826" alt="" aria-hidden="true">
    <div class="pl-done-top"><button class="pl-back-btn" data-act="home" aria-label="${h(COPY.back)}"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><button class="pl-icon-btn" data-act="home" aria-label="${h(COPY.close)}"><span class="ds-icon ds-icon-mask ds-icon-close" aria-hidden="true"></span></button></div>
    <div class="pl-vote-done-body">
      <div class="pl-vote-done-art" aria-hidden="true"><img class="is-bell" src="/icons/vote-done-bell.svg" width="40" height="46" alt=""><img class="is-pin" src="/icons/vote-done-pin.svg" width="56" height="64" alt=""><img class="is-heart" src="/icons/vote-done-heart.svg" width="68" height="60" alt=""></div>
      <h1 class="pl-done-title">${h(COPY.doneTitle)}</h1>
      <p class="pl-done-sub" role="status">${h(COPY.doneBody)}</p>
    </div>
    <div class="pl-vote-done-cta"><button class="pl-primary" data-act="home">${h(COPY.toHome)}</button></div>
  </div>`;
}

function messageView() {
  const m = P.message;
  return `<div class="pl-page"><section class="pl-empty-state"><div class="pl-art" aria-hidden="true">${ART.empty}</div><h1>${h(m.title)}</h1>${m.body ? `<p>${h(m.body)}</p>` : ""}${m.account ? '<a class="pl-primary" href="/main">로그인</a>' : ""}</section></div>`;
}

// 멈춘 캐릭터 그림이 뜨면 움직이는 그림을 미리 받아 두었다가 다 받은 뒤에 바꾼다.
// 어떤 화면 갱신 경로로 그려져도 동작하도록 문서 전체의 load를 캡처 단계에서 듣는다.
document.addEventListener("load", (event) => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.moving) return;
  const moving = img.dataset.moving;
  delete img.dataset.moving;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const next = new Image();
  next.onload = () => { if (img.isConnected) img.src = moving; };
  next.src = moving;
}, true);

function render() {
  playLive.start();
  window.GWTextSize?.apply(true);
  const view = { tabs: tabsView, round: roundView, done: doneView, sent: sentView, message: messageView, review: visitReviewView, reward: visitRewardView }[P.view];
  app.innerHTML =
    (P.error && P.view !== "round" ? `<p class="pl-error" role="alert">${h(P.error)}</p>` : "") +
    (view ? view() : P.error ? '<button type="button" class="pl-primary" data-act="retry-route">다시 불러오기</button>' : '<p class="pl-loading">불러오는 중이에요…</p>');
  // 같은 설명 카드 안에서 페이지·보기 방식·사진을 바꿀 때는 뒤집히는 연출을 다시 하지 않는다.
  const detail = app.querySelector(".pl-detail");
  if (detail && flippedDetail === P.detail) detail.classList.add("is-still");
  flippedDetail = detail ? P.detail : null;
  armFlash();
}
let flippedDetail = null;
// 참여자 화면의 알림 배너(위 토스트 · 탭 위 안내)는 모두 10초 동안 보여요. 먼저 누르면 바로 사라져요.
const NOTICE_MS = 10000;
let flashTimer = 0;
let flashShown = "";
function hideFlash() {
  clearTimeout(flashTimer);
  P.flash = "";
  flashShown = "";
  document.querySelectorAll(".pl-flash").forEach((note) => {
    note.classList.add("is-out");
    setTimeout(() => note.remove(), 300);
  });
}
function armFlash() {
  if (!P.flash) { clearTimeout(flashTimer); flashShown = ""; return; }
  if (P.flash === flashShown) return;
  flashShown = P.flash;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(hideFlash, NOTICE_MS);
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
      { transform: "translate(0, 0) scale(1.15)", opacity: 1, offset: 0.75 },
      { transform: "translate(0, 0) scale(1)", opacity: 1 },
    ],
    { duration, easing: "cubic-bezier(.2,.8,.3,1.2)" },
  );
}

// ── 데이터 ──────────────────────────────────────────────────────────────────
let homeRequest = 0;
async function loadHome() {
  const request = ++homeRequest;
  const home = await api("/api/play/me");
  if (request !== homeRequest) return;
  P.home = home;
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
let pendingHome = false;
async function refreshHomeNotifications() {
  const canRefresh = () => !document.hidden && P.view === "tabs" && !P.detail && P.home;
  const round = ["round", "done"].includes(P.view) && !P.sending ? P.round : null;
  if (document.hidden || (!P.home && !round)) return; // 새 알림 확인은 어느 화면에서든, 화면 다시 그리기는 아래 canRefresh()일 때만
  if (refreshingHome) { pendingHome = true; return; }
  refreshingHome = true;
  const request = ++homeRequest;
  const previousHome = P.home;
  try {
    const home = await api("/api/play/me");
    if (request !== homeRequest || P.home !== previousHome || document.hidden) return;
    checkToast(home);
    if (round && P.round === round && !P.sending && ["round", "done"].includes(P.view)) {
      const next = home.todo.find((item) => item.sessionId === round.sessionId && item.roundNo > round.roundNo);
      if (next) {
        P.home = home;
        location.hash = "round=" + next.roundId;
      }
      return;
    }
    const visitKey = (data) => JSON.stringify((data.visits || []).map((visit) => [visit.sessionId, visit.event.id, visit.decidedAt, visit.schedule, visit.groupName, visit.card?.title, visit.card?.venue, visit.card?.easyExplanation, visit.event.title, visit.event.image]));
    if (canRefresh() && (home.canBrowseExhibitions !== P.home.canBrowseExhibitions ||
        home.messages?.[0]?.id !== P.home.messages?.[0]?.id ||
        home.messages?.some((message, index) => message.readAt !== P.home.messages?.[index]?.readAt) ||
        home.messages?.length !== P.home.messages?.length || visitKey(home) !== visitKey(P.home) ||
        JSON.stringify(home.groups) !== JSON.stringify(P.home.groups) ||
        JSON.stringify(home.memories) !== JSON.stringify(P.home.memories) ||
        home.todo.map((item) => item.roundId).join(",") !== P.home.todo.map((item) => item.roundId).join(","))) {
      P.home = home;
      if (P.tab === "messages") await markInboxRead();
      if (request !== homeRequest || P.home !== home || !canRefresh()) return;
      const template = document.createElement("template");
      template.innerHTML = tabsView();
      const updated = template.content.querySelector(".pl-page");
      const current = app.querySelector(".pl-page");
      if (current && updated && P.tab !== "settings" && P.tab !== "help") {
        const content = P.tab === "home" && current.querySelector(".pl-ready-home") && updated.querySelector(".pl-ready-home")
          ? [".pl-ready-cards", ".pl-home-bubble"]
          : [":scope > section"];
        for (const selector of [...content, ":scope > header", ".pl-visit-banner"]) {
          const child = current.querySelector(selector);
          const replacement = updated.querySelector(selector);
          if (child?.contains(document.activeElement) && !child.matches(".pl-inbox")) continue;
          if (selector === ".pl-ready-cards" && child && replacement) {
            GorudaRuntime.reconcile(child, replacement.children, (node) => node.dataset.id || node.className);
          } else if (child?.matches(".pl-inbox") && replacement?.matches(".pl-inbox")) {
            GorudaRuntime.reconcile(child, replacement.children, (node) => node.dataset.id || node.className,
              (previous, next) => {
                if (!previous.matches(".pl-list")) return false;
                GorudaRuntime.reconcile(previous, next.children, (node) => node.dataset.messageId);
                return true;
              });
          } else if (child && replacement && !child.isEqualNode(replacement)) child.replaceWith(replacement);
          else if (child && !replacement) child.remove();
          else if (!child && replacement) current.insertBefore(replacement, current.querySelector(":scope > section"));
        }
      }
      const beforeNav = app.querySelector(".pl-nav");
      const afterNav = template.content.querySelector(".pl-nav");
      if (beforeNav && afterNav && !beforeNav.isEqualNode(afterNav)) beforeNav.replaceWith(afterNav);
    }
  } catch (error) {
    if (error.status === 401 && !P.sending) showError(error);
    // 화면은 유지하고 다음 확인에서 다시 시도한다.
  } finally {
    refreshingHome = false;
    if (pendingHome) { pendingHome = false; void refreshHomeNotifications(); }
  }
}

async function openTab(tab) {
  stopSpeaking();
  P.tab = tab;
  P.flash = "";
  P.detail = null;
  P.detailCard = null;
  if (location.hash.length > 1) {
    // 고르기 화면(#round=…)에서 왔으면 주소를 바꿔 route()가 탭 화면을 다시 그리게 한다
    location.hash = tab === "home" ? "" : tab;
    return;
  }
  if (P.view !== "tabs") await loadHome(); // 후기 쓰기 화면 등
  if (tab === "messages") {
    P.home = await api("/api/play/me");
    noteSeen(P.home);
    markVisitsRead(); // 방문 알림은 알림 화면을 열면 읽은 것으로 본다(종의 빨간 점이 남지 않게)
    await markInboxRead();
  }
  if (tab === "visits") markVisitsRead();
  render();
  window.scrollTo(0, 0);
}

// ── 조율 알림: 지원자가 메시지를 보내거나 다시 고르기를 열면 어느 화면에 있든 위에 10초 동안 배너가 떴다 사라진다 ──
const SEEN_KEY = "gw_play_seen";
function seenSet() {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"));
  } catch {
    return new Set();
  }
}
const freshKeys = (home) => [
  ...(home?.messages || []).filter((m) => !m.readAt).map((m) => "m:" + m.id),
  ...(home?.todo || []).filter((t) => t.roundNo > 1).map((t) => "r:" + t.roundId),
  ...(home?.visits || []).filter((v) => !v.review).map((v) => "v:" + v.sessionId + ":" + v.decidedAt),
];
function noteSeen(home) {
  const seen = seenSet();
  freshKeys(home).forEach((k) => seen.add(k));
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-200)));
  } catch {}
}
function checkToast(home) {
  const seen = seenSet();
  const fresh = freshKeys(home).filter((k) => !seen.has(k));
  noteSeen(home);
  if (home?.preferences?.alerts === false || !fresh.length || (P.view === "tabs" && P.tab === "messages")) return;
  const has = (prefix) => fresh.some((k) => k.startsWith(prefix));
  const text = has("m:") ? COPY.toastMessage : has("v:") ? COPY.toastVisit : COPY.toastRound;
  // '갈 곳이 정해졌어요'는 홈 화면의 방문 일정 카드로, 메시지·다시 고르기는 알림 화면으로 보낸다.
  showToast(text, text === COPY.toastVisit ? "home" : "messages");
}
// 알림 배너는 지원자 화면과 같은 공통 배너(GorudaRuntime.alertBanner): 10초 보이고, 누르면 닫히며 tab 화면을 연다.
function showToast(text, tab = "messages") {
  GorudaRuntime.alertBanner({ title: text, sub: COPY.toastTap, onOpen: () => {
    if (tab === "home") markVisitsRead(); // 홈에서 방문 일정을 봤으니 종의 빨간 점도 지운다
    openTab(tab).catch(showError);
  } });
}

async function openRound(roundId, { edit = false } = {}) {
  const r = await api("/api/play/rounds/" + encodeURIComponent(roundId));
  if (!sharedDevice && (!P.home || r.isLatest === false)) P.home = await api("/api/play/me").catch(() => null);
  if (r.isLatest === false) {
    const next = P.home?.todo.find((item) => item.sessionId === r.sessionId && item.roundNo > r.roundNo);
    if (next) {
      location.hash = "round=" + next.roundId;
      return;
    }
  }
  Object.assign(P, { round: r, active: null, detail: null, notice: "" });
  if (r.confirmed && (!edit || !r.open)) {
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
  return res;
}

function showError(e) {
  if (e.status === 401) {
    const account = !sharedDevice && P.home?.mode === "account";
    if (account) GorudaRuntime.token.set("");
    P.home = null;
    P.round = null;
    P.message = { title: account ? "로그인이 필요해요. 다시 로그인해 주세요." : COPY.needLink, body: "", account };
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
      case "retry-route":
        P.error = "";
        P.view = "";
        render();
        await route();
        break;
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
        P.tab = "records";
        P.recordsView = "visits";
        render();
        break;
      case "visited-open": {
        const item = visitedPlaces().find(({ v }) => v.sessionId === id);
        if (!item) break;
        const { v, date } = item;
        const from = visitFrom(v);
        openExhibitionNotice(v.card || { title: v.event.title }, v.event.image, [["calendar-color", "날짜", visitDay(date)], ["location", "위치", v.card?.venue], ["person", "고른 곳", from && from + "에서 골랐어요"]]);
        break;
      }
      case "records-view":
        P.recordsView = id === "visits" ? "visits" : "picks";
        render();
        break;
      case "flash-hide":
        hideFlash();
        break;
      case "visit-banner-open":
        openVisitBanner(P.home?.visits.find((visit) => visit.sessionId === id));
        break;
      case "preference": {
        if (P.preferenceSaving) break;
        P.preferenceSaving = true;
        const preferences = { readAloud:true, alerts:true, ...P.home.preferences };
        preferences[id] = !preferences[id];
        el.disabled = true;
        try {
          const result = await api("/api/mobile/preferences", { method:"PUT", body:JSON.stringify(preferences) });
          P.home.preferences = result.preferences;
          if (!preferences.readAloud) stopSpeaking();
          if (!preferences.alerts) GorudaRuntime.closeAlertBanner();
          render();
        } finally { P.preferenceSaving = false; el.disabled = false; }
        break;
      }
      case "nav":
        await openTab(id);
        break;
      case "listen-help": {
        const speaking = P.speaking === "help";
        stopSpeaking();
        if (!speaking) {
          const utterance = new SpeechSynthesisUtterance(helpSteps.map(([title, description]) => `${title}. ${description}`).join(" "));
          utterance.lang = "ko-KR";
          utterance.rate = 0.9;
          utterance.onend = utterance.onerror = () => {
            if (P.speaking !== "help") return;
            P.speaking = null;
            render();
          };
          P.speaking = "help";
          speechSynthesis.speak(utterance);
        }
        render();
        break;
      }
      case "shared-device-return":
        await api("/api/play/logout", { method: "POST" });
        location.replace("/main#groups");
        break;
      case "logout":
        if (!confirm(COPY.logoutConfirm)) break;
        await api("/api/mobile/logout", { method: "POST" }).catch(() => {});
        try {
          GorudaRuntime.token.set("");
        } catch {}
        location.replace("/main");
        break;
      case "visit-detail": {
        const visit = P.home.visits.find((v) => v.sessionId === id);
        if (!visit?.card) break;
        P.detailCard = visit.card;
        P.detail = visit.card.id;
        render();
        app.querySelector(".pl-detail .pl-primary")?.focus({ preventScroll: true });
        break;
      }
      case "message-detail": {
        const message = P.home.messages.find((m) => String(m.id) === id);
        if (!message?.card) break;
        const visit = P.home.visits?.find((v) => v.sessionId === message.sessionId && v.event.id === message.card.id);
        const when = visitDateText(visit?.schedule) || message.card.period;
        openExhibitionNotice(message.card, message.event?.image, [["calendar-color", "날짜", when], ["location", "위치", message.card.venue], ["person", "그룹", message.groupName]]);
        break;
      }
      case "reply": {
        el.closest(".pl-reply-btns")?.querySelectorAll("button").forEach((b) => (b.disabled = true));
        const message = P.home.messages.find((m) => String(m.id) === id);
        const { reply, readAt } = await post("/api/play/messages/" + encodeURIComponent(id) + "/reply", { reply: el.dataset.reply });
        if (message) Object.assign(message, { reply, readAt });
        P.flash = COPY.replySent;
        render();
        break;
      }
      case "open-round":
        P.flash = "";
        location.hash = "round=" + id;
        break;
      case "home":
        if (sharedDevice) {
          await post("/api/play/logout", {});
          location.replace("/main#groups");
          break;
        }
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
          app.querySelector(".pl-detail .pl-primary")?.focus({ preventScroll: true });
          break;
        }
        const from = app.querySelector(`.pl-tray-btn[data-id="${P.active}"]`)?.getBoundingClientRect();
        P.draft[id] = P.active;
        P.active = null; // 한 번 붙이면 트레이는 비운다(다음에 카드를 누르면 설명이 열린다)
        P.notice = ""; // 안내는 제목 아래 한 줄로만 보여요(Figma 619-2650)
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
        P.notice = "";
        render();
        if (next) app.querySelector(".pl-detail")?.scrollTo?.(0, 0);
        else app.querySelector(".pl-done-btn")?.focus();
        break;
      }
      case "detail-close":
        if (event && el.classList.contains("pl-sheet-backdrop") && event.target !== el) break;
        stopSpeaking();
        P.detail = null;
        P.detailCard = null;
        render();
        break;
      case "detail-page": {
        const index = (P.detailPage.id === P.detail ? P.detailPage.index : 0) + Number(id);
        P.detailPage = { id: P.detail, index: Math.max(0, index) };
        render();
        const target = app.querySelector(`.pl-pager [data-id="${id}"]`);
        (target && !target.disabled ? target : app.querySelector(".pl-pager .pl-secondary:not([disabled])"))?.focus();
        break;
      }
      case "photo-prev":
      case "photo-next": {
        const c = cardOf(id);
        const n = Math.max(1, c.photos.length);
        P.photoIdx[id] = ((P.photoIdx[id] || 0) + (name === "photo-next" ? 1 : -1) + n) % n;
        render();
        break;
      }
      case "listen": {
        const speaking = P.speaking === id;
        stopSpeaking();
        if (!speaking) {
          const c = cardOf(id);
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
      case "sticker-help":
        openStickerHelp();
        break;
      case "finish": {
        if (P.sending || !P.round) break;
        const count = P.round.cards.filter((card) => P.draft[card.id]).length;
        if (count < P.round.cards.length) {
          openStickerNotice(count === 0);
          break;
        }
        P.sending = true;
        render();
        try {
          const result = await submit(P.draft);
          if (sharedDevice) {
            location.replace(result.returnTo || "/main#result=" + encodeURIComponent(P.round.sessionId));
            return;
          }
        } catch (e) {
          if (e.status === 409 || e.status === 410) await openRound(P.round.roundId).catch(() => {});
          throw e;
        } finally {
          P.sending = false;
        }
        // 보낸 뒤에는 Figma 638-2724 '투표 완료' 화면을 띄운다. '홈으로 가기'(‹ · ✕ 포함)를 누르면 홈 탭으로 간다
        P.tab = "home";
        P.notice = "";
        P.active = null;
        P.view = "sent";
        if (location.hash.length > 1) history.replaceState(history.state, "", location.pathname + location.search); // 새로 고쳐도 투표 화면이 다시 열리지 않게
        render();
        window.scrollTo(0, 0);
        document.querySelector(".pl-vote-done-cta .pl-primary")?.focus();
        break;
      }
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

// 기록 남기기: 고른 사진을 작게 바로 보여 줘서 맞는 사진인지 알 수 있게 한다
app.addEventListener("change", (event) => {
  const input = event.target;
  if (input.name !== "photos" || !input.closest("#pl-review-form")) return;
  const box = input.closest("fieldset").querySelector(".pl-review-previews");
  box.querySelectorAll("img").forEach((img) => URL.revokeObjectURL(img.src));
  const files = [...input.files].filter((file) => file.type.startsWith("image/"));
  box.innerHTML = files.length > 3 ? '<p class="pl-error" role="alert">사진은 3장까지 고를 수 있어요.</p>' : "";
  for (const file of files.slice(0, 3)) {
    const img = document.createElement("img");
    img.src = URL.createObjectURL(file);
    img.alt = "고른 사진";
    box.append(img);
  }
});

app.addEventListener("submit", async (event) => {
  const form = event.target;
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
    const resized = await Promise.all(files.map(reviewPhoto)).catch(() => { throw Error("사진을 열 수 없어요. 다른 사진을 골라 주세요."); });
    // 사진은 한 장씩 저장소에 직접 올리고, 후기에는 올린 사진의 번호만 보낸다.
    let bar = null;
    const photos = await GorudaRuntime.uploadPhotos(resized, {
      path: "/api/play/uploads", kind: "visit", post,
      onProgress: ({ index, count, percent }) => {
        if (!bar) {
          bar = document.createElement("div");
          bar.className = "pl-upload-progress";
          bar.setAttribute("role", "status");
          bar.innerHTML = '<span></span><progress max="100" value="0"></progress>';
          button.before(bar);
        }
        bar.querySelector("span").textContent = `사진 올리는 중 ${Math.min(index + 1, count)}/${count} (${percent}%)`;
        bar.querySelector("progress").value = percent;
      },
    }).finally(() => bar?.remove());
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
  else if (P.active) {
    P.active = null;
    render();
  }
});
document.addEventListener(
  "error",
  (e) => {
    const el = e.target;
    if (el?.tagName === "IMG" && el.dataset.posterFallback) {
      const fallback = el.dataset.posterFallback;
      delete el.dataset.posterFallback;
      el.classList.add("pl-poster-default");
      el.alt = "기본 전시 이미지";
      el.src = fallback;
      return;
    }
    if (el?.tagName === "IMG" && el.closest("#play") && !el.dataset.fallback) {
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
    P.detail = null;
    P.detailCard = null;
    if (m) await openRound(m[1], { edit: sharedDevice });
    else {
      await loadHome();
      const tab = location.hash.slice(1);
      if (["records", "messages", "visits", "settings", "help"].includes(tab)) {
        P.tab = tab;
        history.replaceState(history.state, "", location.pathname + location.search);
        if (tab === "visits") markVisitsRead();
      }
      checkToast(P.home);
      if (P.tab === "messages") { markVisitsRead(); await markInboxRead(); }
    }
    // /main 에서 그룹에 막 들어왔으면 한 번 알려 준다
    try {
      const joined = sessionStorage.getItem("gw_joined_group");
      if (joined && !m) {
        sessionStorage.removeItem("gw_joined_group");
        P.flash = `✓ ‘${joined}’ 그룹에 들어왔어요!`;
      }
    } catch {}
    render();
    window.scrollTo(0, 0);
  } catch (e) {
    if (e.code === "NICKNAME_REQUIRED") {
      location.replace("/main#profile");
      return;
    }
    if (e.status === 403 && /^[0-9a-f-]{36}$/.test(e.sharedRoundId || "")) {
      location.replace("/play?shared=1#round=" + e.sharedRoundId);
      return;
    }
    showError(e);
  }
}
window.addEventListener("hashchange", route);
window.addEventListener("storage", (event) => {
  if (!sharedDevice && P.home?.mode === "account" && (event.key === "gw_token" || event.key === null))
    location.reload();
});
const playLive = GorudaRuntime.live("/api/play/live", {
  enabled: () => Boolean(P.home || P.round),
  bearer: () => !sharedDevice && (!P.home || P.home.mode === "account") ? GorudaRuntime.token.get() : "",
  refresh: refreshHomeNotifications,
  unauthorized: () => showError({ status: 401 }),
});
route();
