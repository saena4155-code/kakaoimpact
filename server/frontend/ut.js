"use strict";
const $ = (s) => document.querySelector(s),
  app = $("#app");
const initialQuery = new URLSearchParams(location.search);
const QR_TOKEN = initialQuery.get("qr") || (initialQuery.has("oauth") || initialQuery.has("oauth_error") ? sessionStorage.getItem("gw_oauth_qr") : "") || "";
sessionStorage.removeItem("gw_oauth_qr");
const INVITE_CODE = (initialQuery.get("join") || "").trim().toUpperCase();
const validInviteCode = (code) => /^[A-F0-9]{6}$/.test(code);
const S = {
  community: null,
  communityNotice: "",
  page: "login",
  role: "participant",
  token: GorudaRuntime.token.get() || "",
  user: null,
  events: [],
  total: 0,
  pageNum: 1,
  q: "",
  region: "",
  exhibitionStatus: "ongoing",
  visitStart: "",
  visitEnd: "",
  selected: [],
  proposals: [],
  proposalUnread: 0,
  catalogGroupId: "",
  proposalNotice: "",
  details: {},
  current: null,
  tab: "basic",
  session: null,
  results: null,
  resultMode: "exhibition",
  sessionFilter: "open",
  error: initialQuery.has("join") && !validInviteCode(INVITE_CODE) ? "이 참여 링크를 사용할 수 없어요. 지원자에게 새 링크를 요청해 주세요." : "",

  easyLoading: false,
  easySaving: false,
  easyError: "",
  easyConfirm: false,
  workerText: "",
  photoSaving: false,
  photoMessage: "",
  photoGallery: {},
  photoDrafts: {}, // 저장 전에 고른 사진(줄인 data URL). 화면을 다시 그려도 남는다.
  photoOriginalDraft: {}, // 저장 전 "기존 전시 함께 보여주기" 체크 상태
  includeOriginal: {},
  durationMinutes: 1440,
  inviteOpen: false,
  creating: false,
  explanationStatus: {},
  statusLoading: false,
  returnToChoose: false,
  pendingQr: QR_TOKEN,
  pendingInvite: validInviteCode(INVITE_CODE) ? INVITE_CODE : "",
  groups: [], // 지원자: 내가 만든 그룹 / 참여자: 내가 들어간 그룹
  groupsLoaded: false,
  groupsLoading: false,
  groupsError: false,
  groupId: "", // 투표를 보낼 그룹(지원자)
  newGroup: null, // 방금 만든 그룹(참여 코드 안내용)
  groupCreating: false,
};
// 계정이 하던 작업(고른 후보, 쉬운 설명, 저장 전 사진 등)은 그 계정 것이다.
// 로그아웃 뒤 같은 계정으로 다시 들어오면 그대로 이어서 하고,
// 새로고침 없이 다른 계정으로 들어오면 지운다(앞 사람 사진이 보이거나 그대로 저장되지 않게).
let workOwner = "";
function keepWorkForCurrentUser() {
  if (!S.user?.id) return;
  if (workOwner && workOwner !== S.user.id) forgetAccountWork();
  workOwner = S.user.id;
}
function forgetAccountWork() {
  Object.assign(S, {
    selected: [], current: null, session: null, results: null, workerText: "",
    photoSaving: false, photoMessage: "", photoGallery: {}, photoDrafts: {}, photoOriginalDraft: {},
    includeOriginal: {}, explanationStatus: {}, easyError: "", inviteOpen: false, returnToChoose: false,
  });
}
const inviteUrl = (code) => new URL("/main?join=" + encodeURIComponent(code), location.origin).href;
const inviteActions = (code) =>
  `<div class="code">${h(code)}</div><div class="invite-link">${h(inviteUrl(code))}</div><div class="invite-actions"><button class="btn" data-action="share-invite" data-code="${h(code)}">🔗 링크 공유하기</button><button class="btn outline" data-action="copy-invite" data-code="${h(code)}">링크 복사</button><button class="btn outline" data-action="copy-code" data-code="${h(code)}">참여 코드 복사</button></div>`;
const invitePanel = (code) =>
  `<section class="panel center invite-panel"><h3>🎟️ 투표 초대가 준비됐어요!</h3><p class="sub">참여코드나 링크를 참여자에게 전달해 주세요.</p>${inviteActions(code)}<p class="sub">링크를 받은 참여자는 로그인 후 해당 투표로 이동해요.</p></section>`;
// 그룹으로 보낸 투표 안내(참여코드 대신)
const groupSentPanel = (s) =>
  `<section class="panel center invite-panel"><h3>‘${h(s.groupName)}’ 그룹에 후보를 보냈어요!</h3><p class="sub">받는 사람의 화면에 자동으로 보여요.</p></section>`;
const sessionSentPanel = (s) => (s.groupName ? groupSentPanel(s) : invitePanel(s.code));
const h = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const val = (e, k) => e?.fields?.[k]?.value || "";
const facilityName = (e) => e?.venueIdentity?.facilityName || val(e,"venue");
const subVenue = (e) => e?.venueIdentity?.subVenue || "";
const img = (e) =>
  ["image", "poster", "thumbnail", "imageUrl", "img", "photo"]
    .map((k) => val(e, k))
    .find((v) => /^(https?:\/\/|data:image\/(?:jpeg|png|webp);base64,|\/media\/[A-Za-z0-9_-]{22}$)/i.test(v)) || "";
// 전시 사진: 사진이 없거나 못 불러오면 Figma 714-3244 기본 이미지로 바꾼다(지원자·참여자 화면 공통).
const DEFAULT_POSTER = "/icons/exhibition-default.svg?v=2"; // 이미지를 바꾸면 v를 올려 휴대폰 저장본을 새로 받게 한다
const exhibitImg = (src, cls = "", alt = "", lazy = false) => {
  const c = cls ? `class="${cls}${src ? "" : " gw-poster-default"}" ` : src ? "" : 'class="gw-poster-default" ';
  return src
    ? `<img ${c}src="${h(src)}" alt="${h(alt)}"${lazy ? ' loading="lazy"' : ""} data-fallback="${DEFAULT_POSTER}">`
    : `<img ${c}src="${DEFAULT_POSTER}" alt="기본 전시 이미지">`;
};
const poster = (e, cls = "poster") => exhibitImg(img(e), cls, "전시 사진", true);
const safeHttpUrl = (value) => {
  try {
    const u = new URL(String(value || ""));
    return ["https:", "http:"].includes(u.protocol) ? u.href : "";
  } catch {
    return "";
  }
};
function eventLinks(e) {
  const online = e.venueIdentity?.kind === "online";
  const venue = facilityName(e),
    address = val(e, "address");
  const query = address || venue;
  const publisherUrl = safeHttpUrl(e.publisherEventUrl);
  const exhibitionQuery = [val(e, "title"), venue].filter(Boolean).join(" ");
  const guideUrl = publisherUrl || "https://search.naver.com/search.naver?query=" + encodeURIComponent(exhibitionQuery);
  const directMapUrl = safeHttpUrl(e.naverMapUrl);
  const mapUrl = online ? "" : directMapUrl || (query ? "https://map.naver.com/p/search/" + encodeURIComponent(query) : "");
  const newWindow = '<span class="goruda-visually-hidden"> (새 창)</span>';
  const links = [];
  links.push(
    `<a class="ds-btn ds-btn-mid goruda-official-link" href="${h(guideUrl)}" target="_blank" rel="noopener noreferrer">${publisherUrl ? "홈페이지" : "전시 정보 검색"}<span class="ds-icon ds-icon-16 ds-icon-mask ds-icon-right" aria-hidden="true"></span>${newWindow}</a>`,
  );
  if (mapUrl)
    links.unshift(
      `<a class="ds-btn ds-btn-mid is-secondary goruda-map-link" href="${h(mapUrl)}" target="_blank" rel="noopener noreferrer">위치 확인<span class="ds-icon ds-icon-16 ds-icon-mask ds-icon-go" aria-hidden="true"></span>${newWindow}</a>`,
    );
  return `<section class="event-links"><h3>전시 안내</h3><div class="panel"><p>전시에 대한 정보를 더 자세히 살펴 보세요.</p><div class="event-link-grid">${links.join("")}</div>${mapUrl && !directMapUrl ? '<p class="sub">지도는 장소 검색 결과로 연결돼요. 방문 전에 위치를 확인해 주세요.</p>' : ""}</div></section>`;
}
const btn = (txt, fn, kind = "") => `<button class="btn ${kind}" data-action="${fn}">${txt}</button>`;
const title = (t, sub = "") => `<h2>${t}</h2>${sub ? `<p class="sub">${sub}</p>` : ""}`;
function kakaoStartLink() {
  const query = new URLSearchParams({ app: "ut", start: "1" });
  if (S.pendingInvite) query.set("join", S.pendingInvite);
  if (S.pendingQr) query.set("qr", S.pendingQr);
  return `<a class="social-button social-button-kakao" href="/api/oauth/kakao?${h(query.toString())}">
      <span class="ds-icon auth-kakao-icon" aria-hidden="true"></span>카카오톡으로 시작하기
    </a>`;
}
async function api(path, opts = {}) {
  const token = S.token;
  const [r, d] = await GorudaRuntime.json(path, {
    ...opts,
    credentials: "same-origin",
    headers: { ...(opts.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}), ...(opts.headers || {}) },
  });
  if (!r.ok) {
    if (r.status === 403 && path.startsWith("/api/ut/catalog/events")) {
      S.canBrowseExhibitions = false;
      S.events = [];
      S.total = 0;
      S.current = null;
      location.replace("/play");
    }
    if (r.status === 401 && token && token === S.token && !/\/api\/mobile\/(login|register)/.test(path)) {
      S.token = "";
      S.user = null;
      S.page = "login";
      try {
        GorudaRuntime.token.set("");
      } catch {}
      S.error = "로그인이 필요해요. 다시 로그인해 주세요.";
      render();
      throw Object.assign(Error(S.error), { status: 401 });
    }
    throw Object.assign(Error(GorudaRuntime.errorMessage(d)), { status: r.status });
  }
  return d;
}
const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data) });
function alertError(e) {
  S.error = e.message || String(e);
  render();
}
function nav() {
  if (!S.user) return "";
  const tabs =
    S.user.role === "worker"
      ? [
          ["home", "홈", "home"],
          ["search", "전시", "search"],
          ["sessions", "투표", "vote"],
          ["groups", "설정", "settings"],
        ]
      : [
          // 참여자 아래 바: /play 의 아래 바와 같은 순서
          ["play", "홈", "home-color"],
          ["play:records", "내 기록", "record"],
          ["play:messages", "받은 메시지", "bell"],
          ["play:visits", "갈 곳", ""] ,
        ];
  if (S.user.role !== "worker")
    return `<nav class="nav gw-p-nav">${tabs
      .map(([k, label, icon]) => {
        const inner = `${icon ? `<span class="ds-icon ds-icon-${icon}" aria-hidden="true"></span>` : ""}${label}`;
        if (k.startsWith("play")) return `<button data-action="go-play" data-value="${k.slice(5)}">${inner}</button>`;
        return `<button data-action="page" data-value="${k}" class="${S.page === k ? "active" : ""}">${inner}</button>`;
      })
      .join("")}</nav>`;
  const active = { choose:"sessions", detail: S.returnToChoose || S.detailFromResults ? "sessions" : "search",
    inviteReady: "sessions", resultDetail: "sessions" }[S.page] || S.page;
  return `<nav class="nav gw-worker-nav" aria-label="지원자 메뉴">${tabs.map(([k, label, icon]) => `<button data-action="page" data-value="${k}" ${active === k ? 'class="active" aria-current="page"' : ""}><span class="ds-icon ds-icon-${icon}" aria-hidden="true"></span><span>${label}</span></button>`).join("")}</nav>`;
}
function header() {
  const groupLine =
    S.user.role === "participant" && S.groups.length
      ? `<div class="gw-group-banner" aria-label="내 그룹">👥 ${S.groups.map((g) => h(g.name)).join(" · ")}</div>`
      : "";
  const proposals = S.user.role === "worker" ? proposalAlert() : "";
  return `<header class="header"><strong>🌼 고루다</strong><span class="gw-header-user"><span class="pill">${h(S.user.nickname)} · ${S.user.role === "worker" ? "지원자" : "참여자"}</span>${proposals}</span></header>${groupLine}`;
}
function proposalAlert() {
  const count = S.proposalUnread + (typeof GWPlay !== "undefined" ? GWPlay.unreadCount() : 0);
  // Figma 249-860 참여자 홈 '알림' 알약과 같은 모양: 종 아이콘 + 알림, 새 알림이 있으면 종에 빨간 점
  return `<button type="button" class="gw-alert-button" data-action="open-worker-alerts" aria-label="${count ? `알림 ${count}개` : "알림"}">
    <span id="gw-proposal-count" class="ds-icon ds-icon-bell${count ? "-badge" : ""}" aria-hidden="true"></span>알림</button>`;
}
function openWorkerAlerts() {
  if (S.user?.role !== "worker") return;
  if (S.page !== "workerAlerts") S.workerAlertReturn = S.page;
  S.page = "workerAlerts";
  render();
  window.scrollTo(0, 0);
  void refreshProposalBadge();
}
// 새 알림 배너: 앞서 확인한 개수보다 늘었을 때만 띄운다. 로그인 뒤 첫 확인은 기준만 잡고 띄우지 않는다.
let alertBaseline = null;
function workerAlertCounts() {
  return { userId: S.user?.id, proposals: S.proposalUnread, replies: typeof GWPlay !== "undefined" ? GWPlay.unreadCount() : 0 };
}
function announceWorkerAlerts() {
  const now = workerAlertCounts();
  const before = alertBaseline?.userId === now.userId ? alertBaseline : null;
  alertBaseline = now;
  if (!before || S.page === "workerAlerts") return;
  const title = now.replies > before.replies ? "조율하기 답장이 왔어요"
    : now.proposals > before.proposals ? "전시 제안이 도착했어요" : "";
  if (title) GorudaRuntime.alertBanner({ title, onOpen: openWorkerAlerts });
}
let refreshingAlerts = false;
async function refreshProposalBadge() {
  if (S.user?.role !== "worker" || document.hidden || refreshingAlerts || typeof GWPlay === "undefined") return;
  const worker = S.user;
  refreshingAlerts = true;
  try {
    const [proposals] = await Promise.allSettled([
      api(S.page === "workerAlerts" ? "/api/ut/proposals" : "/api/ut/proposals/unread"),
      GWPlay.refreshReplies(worker),
    ]);
    if (S.user !== worker) return;
    if (proposals.status === "fulfilled") {
      S.proposalUnread = proposals.value.unread;
      if (proposals.value.items) S.proposals = proposals.value.items;
      announceWorkerAlerts();
    }
    updateWorkerAlerts();
  } finally { refreshingAlerts = false; }
}
function notificationTime(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("ko-KR", { timeZone:"Asia/Seoul", month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", hour12:false });
}
function workerAlertList() {
  const replies = typeof GWPlay !== "undefined" ? GWPlay.replyNotifications() : [];
  const proposals = S.proposals.flatMap(({ event, proposals }) => proposals.map((proposal) => ({
    time: proposal.createdAt,
    html: `<button class="gw-worker-alert-row${proposal.readAt ? "" : " is-unread"}" data-action="open-proposals">
      <span class="gw-reply-icon" aria-hidden="true">♥</span><span><strong>전시 제안이 도착했어요</strong><small>${h(proposal.nickname)}님 · ${h(val(event, "title"))}</small></span>
      <time datetime="${h(proposal.createdAt)}">${h(notificationTime(proposal.createdAt))}</time></button>`,
  })));
  return [...replies, ...proposals].sort((a,b) => Date.parse(b.time) - Date.parse(a.time)).map(({ html }) => html).join("") ||
    '<p class="sub">아직 받은 알림이 없어요.</p>';
}
function workerAlertsView() {
  return `<section class="wire-visit-flow"><div class="wire-title"><button class="back" data-action="worker-alert-back" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>알림</strong></div><div id="gw-worker-alert-list" class="gw-worker-alert-list">${workerAlertList()}</div></section>`;
}
function updateWorkerAlerts() {
  if (S.user?.role !== "worker" || typeof GWPlay === "undefined") return;
  const count = S.proposalUnread + GWPlay.unreadCount();
  if (alertBaseline?.userId === S.user.id) {
    const now = workerAlertCounts();
    alertBaseline = { ...alertBaseline, proposals: Math.min(alertBaseline.proposals, now.proposals), replies: Math.min(alertBaseline.replies, now.replies) };
  }
  const badge = $("#gw-proposal-count");
  if (badge) {
    badge.className = `ds-icon ds-icon-bell${count ? "-badge" : ""}`;
    badge.parentElement.setAttribute("aria-label", count ? `알림 ${count}개` : "알림");
  }
  const homeCard = $("#gw-home-reply");
  if (homeCard) {
    const content = GWPlay.homeReplyCard();
    if (homeCard.innerHTML !== content) homeCard.innerHTML = content;
  }
  const list = $("#gw-worker-alert-list");
  if (list) {
    const content = workerAlertList();
    if (list.innerHTML !== content) list.innerHTML = content;
  }
}
function proposalButton(event) {
  // Figma 512:4139 — 오른쪽 위 알약: 가고 싶어요(회색 하트) → 알렸어요(빨간 하트)
  return `<button type="button" class="gw-wish ${event.proposed ? "is-sent" : ""}" data-action="propose"
    data-id="${h(event.id)}" ${event.proposed ? "disabled" : ""}><span class="ds-icon ds-icon-mask ds-icon-heart" aria-hidden="true"></span>${event.proposed ? "알렸어요" : "가고 싶어요"}</button>
    ${event.id === S.proposalNoticeEvent ? '<p class="gw-wish-toast" role="status"><span class="ds-icon ds-icon-mask ds-icon-heart" aria-hidden="true"></span>가고 싶다고 알렸어요</p>' : ""}`;
}
function proposalView() {
  // Figma 시안 없음: 알림 화면 머리 + ds-card 틀. 사진·전시명을 누르면 전시 상세, 'N명 제안'을 누르면 제안한 사람 작은 창
  const cards = S.proposals.map(({ event, proposals }) => {
    const people = new Set(proposals.map((proposal) => proposal.participantId));
    const added = proposals.every((proposal) => proposal.status === "candidate") && S.selected.includes(event.id);
    const name = val(event, "title");
    return `<article class="ds-card gw-proposed-card">
      <div class="gw-proposed-head">
        <button type="button" class="gw-proposed-thumb" data-action="detail" data-id="${h(event.id)}" aria-label="${h(name)} 전시 상세 보기">${poster(event)}</button>
        <div class="gw-proposed-text">
          <h3><button type="button" class="gw-proposed-name" data-action="detail" data-id="${h(event.id)}">${h(name)}</button></h3>
          <button type="button" class="gw-proposed-count" data-action="proposal-people" data-id="${h(event.id)}" aria-haspopup="dialog" aria-label="${people.size}명 제안, 제안한 사람 보기"><span class="ds-icon ds-icon-mask ds-icon-heart" aria-hidden="true"></span>${people.size}명 제안</button>
        </div>
      </div>
      <button type="button" class="ds-btn ds-btn-large gw-proposed-add${added ? " is-added" : ""}" data-action="add-proposal" data-id="${h(event.id)}" ${added ? "disabled" : ""}>${added ? "후보에 추가되었어요" : "후보에 추가하기"}</button>
    </article>`;
  }).join("");
  return `<section class="wire-visit-flow gw-proposed-page"><div class="wire-title"><button class="back" data-action="proposals-back" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>참여자가 제안한 전시</strong></div>
    <div class="gw-proposed-list">${cards || '<p class="gw-proposed-empty">아직 제안한 전시가 없어요.</p>'}</div></section>`;
}
function openProposalPeople(id) {
  const item = S.proposals.find(({ event }) => event.id === id);
  if (!item) return;
  const people = new Set(item.proposals.map((proposal) => proposal.participantId));
  const dialog = document.createElement("dialog");
  dialog.className = "gw-proposal-people";
  dialog.setAttribute("aria-label", `${val(item.event, "title")} · ${people.size}명 제안`);
  dialog.innerHTML = `<div class="gw-proposal-people-head"><h2 id="gw-proposal-people-title">${h(val(item.event, "title"))}</h2><form method="dialog"><button class="gw-proposal-people-close" aria-label="닫기"><span class="ds-icon ds-icon-mask ds-icon-close" aria-hidden="true"></span></button></form></div>
    <ul class="gw-proposal-people-list">${item.proposals.map((proposal) => `<li class="wire-visit-choice wire-result-person"><span class="wire-result-avatar" aria-hidden="true"></span><strong>${h(proposal.nickname)}</strong><span class="wire-response-state is-proposed">제안함</span></li>`).join("")}</ul>`;
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }); // 바깥 어두운 곳을 눌러도 닫힘
  document.body.append(dialog);
  dialog.showModal();
}
async function loadProposals() {
  const { items, unread } = await api("/api/ut/proposals");
  S.proposals = items;
  S.proposalUnread = unread;
}
let candidateOrigin;
let copyToastTimer;

// Figma 225:2573 Toast(노랑 알약) — 링크 공유·복사 뒤 버튼 위에 5초 동안 보인다.
const LINK_TOAST_MS = 5000;
function showLinkToast(message) {
  const toast = document.getElementById("link-copy-toast");
  if (!toast) return;
  clearTimeout(copyToastTimer);
  toast.classList.add("is-visible");
  toast.textContent = message;
  copyToastTimer = setTimeout(() => {
    toast.classList.remove("is-visible");
    toast.textContent = "";
  }, LINK_TOAST_MS);
}
async function copyLink(url, message = "링크가 복사되었어요.") {
  await navigator.clipboard.writeText(url);
  showLinkToast(message);
}

function rememberCandidateOrigin() {
  if (S.page !== "choose") candidateOrigin = { page: S.page, scrollY: window.scrollY };
}

async function addCandidate(event) {
  if (S.candidateAdding) return;
  S.candidateAdding = true;
  try {
    const isSelected = S.selected.includes(event.id);
    if (!isSelected && S.selected.length >= 4) throw Error("후보는 최대 4개까지 선택할 수 있어요.");
    const proposed = S.proposals.find((entry) => entry.event.id === event.id);
    if (proposed) await post("/api/ut/proposals/candidate", { eventId: event.id });
    if (!isSelected) S.selected.push(event.id);
    S.details[event.id] = S.details[event.id] || event;
    if (proposed) {
      for (const proposal of proposed.proposals) proposal.status = "candidate";
      // 화면 아래에 잠깐 떴다 사라지는 안내. 3초 뒤 지워서 다음 화면을 그릴 때 다시 나오지 않게 한다.
      S.proposalNotice = "후보에 추가되었어요.";
      clearTimeout(S.proposalNoticeTimer);
      S.proposalNoticeTimer = setTimeout(() => {
        S.proposalNotice = "";
        app.querySelector(".gw-proposal-toast")?.remove();
      }, 3000);
    }
    rememberCandidateOrigin();
    S.page = "choose";
    render();
    window.scrollTo(0, 0);
    await refreshExplanationStatus();
  } finally {
    S.candidateAdding = false;
  }
}
function proposalCount(eventId) {
  const proposals = S.proposals.find(({ event }) => event.id === eventId)?.proposals || [];
  return new Set(proposals.map(({ participantId }) => participantId)).size;
}
let groupsRequest = 0;
const isGroupManage = (page = S.page) => page === "groupSettings" || page === "groupMembers";
async function loadGroups() {
  const user = S.user;
  if (!user) return;
  const request = ++groupsRequest;
  S.groupsLoading = true;
  S.groupsError = false;
  try {
    const d = await api("/api/ut/groups");
    if (request !== groupsRequest || S.user !== user) return;
    if (!Array.isArray(d.items)) throw Error("그룹 정보를 불러오지 못했어요.");
    S.groups = d.items;
    S.canBrowseExhibitions = Boolean(d.canBrowseExhibitions);
    if (S.user.role === "participant" && !S.groups.some((g) => g.id === S.catalogGroupId && g.canBrowseExhibitions))
      S.catalogGroupId = S.groups.find((g) => g.canBrowseExhibitions)?.id || "";
    S.groupsLoaded = true;
    if (S.user.role === "worker" && !isGroupManage() && !S.groups.some((g) => g.id === S.groupId))
      S.groupId = S.groups[0]?.id || "";
  } catch (e) {
    if (request === groupsRequest && S.user === user) {
      S.groupsError = true;
      if (!isGroupManage()) S.error = e.message;
    }
  } finally {
    if (request === groupsRequest) S.groupsLoading = false;
  }
}
async function reloadGroupManage() {
  const { page, groupId, user } = S;
  const pending = loadGroups();
  render();
  await pending;
  if (S.user === user && S.page === page && S.groupId === groupId) render();
}
// 그룹 참여 코드든 예전 투표 참여코드든 같은 칸에 입력한다.
async function joinWithCode(code, qr = "") {
  const joined = await post("/api/ut/join", qr ? { qr } : { code });
  S.pendingInvite = "";
  S.pendingQr = "";
  if (location.search) history.replaceState(null, "", "/main");
  if (joined.group) {
    try {
      sessionStorage.setItem("gw_joined_group", joined.group.name);
    } catch {}
    location.replace("/play");
    return;
  }
  location.replace(joined.play.url); // 예전 투표 코드: 스티커로 고르기는 /play 화면에서
}
function joinForm(label = "그룹 들어가기") {
  return `<form id="join-form" class="gw-join-form"><label class="field"><span class="goruda-visually-hidden">참여 코드</span><input name="code" required maxlength="6" placeholder="예 : A1B2C3" value="${h(S.joinDraft || S.pendingInvite || "")}" class="gw-code-input" autocomplete="off" autocapitalize="characters"></label><button class="btn">${label}</button></form>`;
}
function card(e) {
  if (S.user?.role === "participant") return `<article class="gw-participant-exhibit">
    <div class="gw-pcard-image"><button type="button" class="gw-pcard-open" data-action="detail" data-id="${h(e.id)}" aria-label="${h(val(e, "title"))} 전시 보기">${poster(e)}</button>${proposalButton(e)}</div>
    <div class="gw-pcard-text"><h3><button type="button" data-action="detail" data-id="${h(e.id)}">${h(val(e, "title"))}</button></h3>
    ${e.easyExplanation ? `<p class="gw-easy-paragraph">${h(e.easyExplanation)}</p>` : `<p class="gw-pcard-place">${h(facilityName(e))}</p>`}</div></article>`;
  const schedule = e.schedule;
  let badge = "";
  if (schedule) {
    const label = schedule.status === "ended" ? "종료" :
      schedule.status === "upcoming" ? `시작 D-${schedule.days}` :
      schedule.days === 0 ? "오늘 마감" : schedule.startsToday ? "오늘 시작" : `마감 D-${schedule.days}`;
    badge = `<span class="goruda-visually-hidden gw-dday gw-dday-${h(schedule.status)}">${h(label)}</span>`;
  }
  const suggested = proposalCount(e.id);
  return `<article class="event"><div class="goruda-event-photo"><button type="button" class="goruda-poster-button" data-action="detail" data-id="${h(e.id)}" aria-label="${h(val(e,"title"))} 전시 상세">${poster(e)}</button><button type="button" class="ds-btn ds-btn-icon goruda-quick-add" data-action="catalog-add" data-id="${h(e.id)}" aria-label="${h(val(e,"title"))} 후보 추가"><span class="ds-icon ds-icon-16 ds-icon-mask ds-icon-${S.selected.includes(e.id) ? "check" : "plus"}" aria-hidden="true"></span></button></div><div class="info"><div class="gw-event-heading"><h3><button type="button" class="goruda-event-title" data-action="detail" data-id="${h(e.id)}"><span class="gw-event-name">${h(val(e, "title") || "제목 미확인")}</span></button></h3></div><div class="goruda-card-meta"><span>${h(val(e, "venue") || val(e, "address") || "장소 미확인")}</span>${val(e,"end") ? `<time datetime="${h(val(e,"end"))}" title="${h([val(e,"start"), val(e,"end")].filter(Boolean).join(" ~ "))}">– ${h(val(e,"end").slice(5).replace("-", "/"))}</time>` : ""}</div>${badge}${suggested ? `<p>♥ 참여자 ${suggested}명 제안</p>` : ""}</div></article>`;
}
function authView() {
  if (S.page === "login") {
    // Figma 707:2947: 로고 + 안내 문구, 아래에 카카오·다른 방법·회원가입
    return `<section class="goruda-welcome gw-auth-v2 gw-auth-start"><div class="gw-auth-hero"><span class="gw-auth-mark" aria-hidden="true"><img src="/icons/auth-logo-mark.svg" width="78" height="61" alt=""></span><h1 class="goruda-visually-hidden">고루다</h1><p>문화활동을 함께 고르려면<br>로그인해 주세요.</p></div>
    <div class="goruda-actions">${kakaoStartLink()}${btn("다른 방법으로 로그인","page-login","outline")}${btn("회원가입","signup","ghost")}</div></section>`;
  }
  // Figma 707:2991: 머리(뒤로) · 가운데 제목 · 입력칸 · 아래 고정 로그인 버튼
  if (S.page === "login-form") return `<section class="gw-auth-screen goruda-login-form gw-auth-v2 gw-auth-formpage">
      <button class="back" aria-label="뒤로" data-action="page" data-value="login"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><div class="brand"><h1>로그인</h1></div>
      <form id="login-form"><label class="field gw-text-left">아이디<input name="username" autocomplete="username" required placeholder="아이디를 입력해 주세요."></label><label class="field gw-text-left">비밀번호<input name="password" type="password" autocomplete="current-password" required placeholder="비밀번호를 입력해 주세요."></label><button class="btn">로그인</button></form>
      </section>`;
  if (S.page === "kakao-nickname")
    return `<section class="gw-auth-screen goruda-auth-register"><button class="back" aria-label="뒤로" data-action="page" data-value="kakao-role"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button>
      <div class="brand"><h1>고루다에서 사용할 이름을 정해요.</h1><p>지원자가 나를 알아볼 수 있는 이름을 적어 주세요.</p></div>
      <form id="kakao-nickname-form">
      <label class="field">사용할 이름<input name="nickname" autocomplete="nickname" minlength="2" maxlength="24" required></label>
      <div class="goruda-register-submit"><button class="btn" type="submit">시작하기</button></div></form></section>`;
  const kakaoRole = S.page === "kakao-role";
  const roleOptions = `<div class="goruda-role-options"><button class="role ${S.role === "participant" ? "active" : ""}" data-action="role" data-value="participant" aria-pressed="${S.role === "participant"}"><span class="auth-role-icon auth-role-participant" aria-hidden="true"><img src="/icons/auth-participant${S.role === "participant" ? "" : "-off"}.svg" alt=""><img src="/icons/auth-participant-frame.svg" alt=""></span><span class="auth-role-copy">참여자<small>시설 이용자예요</small></span></button><button class="role ${S.role === "worker" ? "active" : ""}" data-action="role" data-value="worker" aria-pressed="${S.role === "worker"}"><span class="auth-role-icon" aria-hidden="true"><img src="/icons/auth-worker${S.role === "worker" ? "-on" : ""}.svg" alt=""></span><span class="auth-role-copy">지원자<small>사회복지사 또는<br>보호자예요</small></span></button></div>`;
  // Figma 707:2966: 회원가입 역할 선택은 '다음으로' 없이, 누르면 연두색으로 표시된 뒤 회원가입 창으로 넘어간다
  if (S.page === "signup-role")
    return `<section class="gw-auth-screen goruda-auth-role gw-auth-v2 gw-auth-rolepage"><button class="back" aria-label="뒤로" data-action="page" data-value="login"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><div class="gw-auth-hero"><span class="gw-auth-mark" aria-hidden="true"><img src="/icons/auth-logo-mark.svg" width="78" height="61" alt=""></span><div class="brand">${title("고루다를 어떻게 이용하시나요?", "해당하는 역할을 선택해 주세요.")}</div></div>${roleOptions.replaceAll('data-action="role"', 'data-action="signup-pick-role"')}</section>`;
  if (kakaoRole)
    return `<section class="gw-auth-screen goruda-auth-role"><button class="back" aria-label="뒤로" data-action="${kakaoRole ? "cancel-kakao-role" : "page"}" data-value="login"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><div class="goruda-auth-steps" aria-label="가입 2단계 중 1단계"><span></span><span></span></div><div class="brand">${title("고루다를 어떻게 이용하시나요?", "해당하는 역할을 선택해 주세요.")}</div>${roleOptions}${btn("다음으로", kakaoRole ? "kakao-nickname" : "signup-form")}</section>`;
  // Figma 707:3010: 머리(뒤로) · 가운데 제목 · 입력칸 · 비밀번호 조건 체크 · 아래 고정 '회원가입 완료'
  return `<section class="gw-auth-screen goruda-auth-register gw-auth-v2 gw-auth-formpage"><button class="back" aria-label="뒤로" data-action="page" data-value="signup-role"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><div class="brand"><h1>회원가입</h1></div><form id="register-form"><label class="field gw-text-left">이름 또는 별명<input name="nickname" minlength="2" maxlength="24" required placeholder="어떻게 불러드릴까요?"></label><label class="field gw-text-left">아이디<input name="username" pattern="[a-z0-9_]{3,30}" required placeholder="아이디를 입력해 주세요."></label><label class="field gw-text-left">비밀번호<input name="password" type="password" autocomplete="new-password" id="signupPassword" placeholder="비밀번호를 입력해 주세요." data-signup-password aria-describedby="signupPasswordRules" required></label><ul id="signupPasswordRules" class="sub gw-text-left" aria-live="polite"><li data-password-rule="length">영문, 숫자, 특수문자 포함 8~15자<strong></strong></li><li data-password-rule="letters">영문 3자 이상<strong></strong></li><li data-password-rule="digits">숫자 3자 이상<strong></strong></li><li data-password-rule="symbol">특수문자 1자 이상<strong></strong></li></ul><label class="signup-password-toggle"><input type="checkbox" data-show-signup-password aria-controls="signupPassword">비밀번호 표시</label><div class="goruda-register-submit"><button class="btn" type="submit">회원가입 완료</button></div></form></section>`;
}
// 참여자 메인 화면은 캐릭터가 있는 /play 다. 여기(/main)는 로그인·회원가입·그룹 가입만 맡는다.
function home() {
  if (S.user.role === "participant") return '<p class="sub center">불러오는 중이에요…</p>';
  const group = S.groups.find((item) => item.id === S.groupId) || S.groups[0];
  const vote = group && S.homeActivity?.groupId === group.id ? S.homeActivity : null;
  const cover = vote?.visit && (/^(data:image\/(?:png|jpe?g|webp);base64,|\/media\/[A-Za-z0-9_-]{22}$)/i.test(vote.image||"") ? vote.image : safeHttpUrl(vote.image));
  const visitMessage = vote?.days > 0 ? `${vote.days}일 후 방문 예정이에요!` : vote?.days === 0 ? "오늘 방문 예정이에요!" : vote?.date ? `${vote.date} 방문 예정이에요!` : "방문할 곳이 정해졌어요!";
  // Figma 복지사-홈: 아이콘은 디자인 시스템 모양을 쓰고 색만 글자색으로 칠한다.
  const icon = (name, cls = "") => `<span class="ds-icon ds-icon-mask ds-icon-${name}${cls ? " " + cls : ""}" aria-hidden="true"></span>`;
  const arrow = icon("right", "ds-icon-16");
  const browse = `<button type="button" class="ds-btn ds-btn-list gw-home-browse" data-action="page" data-value="search">${group ? "전시 구경하기" : "전시 먼저 구경하기"}${arrow}</button>`;
  const replyCard = `<div id="gw-home-reply">${typeof GWPlay !== "undefined" ? GWPlay.homeReplyCard() : ""}</div>`;
  if (!group) return `<section class="gw-home gw-home-empty"><header class="goruda-home-heading"><h1>고루다</h1>${proposalAlert()}</header>
    <div class="gw-home-greet"><img class="gw-home-letter" src="/icons/goruda-character-letter.webp?v=3" width="124" height="200" alt="">
      <div class="ds-card gw-home-bubble"><div class="gw-home-bubble-text"><h2 class="ds-card-title">그룹을 만들어 주세요!</h2><p class="ds-card-info">그룹을 만들고 방문할 곳을 함께 골라봐요!</p></div>
        <button type="button" class="ds-btn ds-btn-mid" data-action="group-create">그룹 만들기${arrow}</button></div></div>
    ${replyCard}${browse}</section>`;
  const qr = S.groupQr?.id === group.id ? S.groupQr : null;
  const hasMembers = group.memberCount > 0;
  const inviteLink = qr?.url || inviteUrl(group.code);
  const hero = `<div class="ds-card-hero gw-home-hero${cover ? " is-exhibition" : ""}">
      ${cover ? `<img class="gw-home-cover" src="${h(cover)}" alt="" data-fallback="${DEFAULT_POSTER}">` : '<img class="gw-home-sea" src="/icons/goruda-hero-sea.webp" alt=""><img class="gw-home-stand" src="/icons/goruda-character-stand.webp?v=3" alt="">'}
      <div class="gw-home-hero-alert">${proposalAlert()}</div>
      <div class="ds-card-hero-text">${vote?.visit ? `<small>${h(group.name)}</small><h2>${h(vote.title || group.name)}</h2><p>${h(visitMessage)}</p>` : `<h2>${h(group.name)}</h2><p>${vote ? "함께 고를 전시가 있어요." : "아직 그룹에 예정된 활동이 없어요."}</p>`}</div></div>`;
  const voteSection = vote ? `<section class="gw-home-section" aria-labelledby="gw-home-vote"><h3 id="gw-home-vote">투표 안내</h3>
    <div class="ds-card gw-home-card"><h4 class="ds-card-title">${vote.visit ? "방문할 곳이 정해졌어요!" : "투표를 받고 있어요!"}</h4>
      ${vote.visit ? "" : `<div class="gw-home-part"><p class="ds-progress-label">${vote.invited}명 중 ${vote.responded}명 참여</p><progress class="ds-progress gw-home-progress" aria-label="투표 참여" max="${Math.max(1, vote.invited)}" value="${vote.responded}"></progress></div>`}
      <div class="gw-home-buttons">${vote.visit ? "" : `<button type="button" class="ds-btn ds-btn-mid is-secondary" disabled>참여 독려하기${icon("go", "ds-icon-16")}</button>`}<button type="button" class="ds-btn ds-btn-mid" data-action="result" data-id="${h(vote.id)}">결과 보기${arrow}</button></div></div></section>` : "";
  const inviteSection = hasMembers ? "" : `<section class="gw-home-section" aria-labelledby="gw-home-invite"><h3 id="gw-home-invite">그룹 초대</h3>
    <div class="ds-card gw-home-card"><h4 class="ds-card-title">참여자를 초대해 주세요!</h4>
      <div class="ds-code-box gw-home-code">${qr?.image && !qr.error ? `<div class="ds-code-qr gw-home-qr"><img class="gw-qr-image" src="${h(qr.image)}" alt="${h(group.name)} 참여 QR코드"></div>` : `<p class="ds-card-info" role="status">${h(qr?.error || "QR코드를 불러오는 중이에요.")}</p><button type="button" class="gw-home-text-link" data-action="group-qr" data-id="${h(group.id)}">QR코드 다시 불러오기</button>`}
        <div class="gw-home-code-text"><strong class="ds-code">${h(group.code)}</strong><span class="gw-home-link" title="${h(inviteLink)}">${icon("link", "ds-icon-16")}<span>${h(inviteLink)}</span></span></div></div>
      <div class="gw-home-buttons">${qr?.image && !qr.error ? '<button type="button" class="gw-home-text-link" data-action="zoom-qr">QR코드 확대하기</button>' : ""}<button type="button" class="ds-btn ds-btn-mid" data-action="share-invite" data-code="${h(group.code)}">링크 공유하기${icon("share", "ds-icon-16")}</button></div></div></section>`;
  const manage = `<section class="gw-home-section" aria-labelledby="gw-home-manage"><h3 id="gw-home-manage">그룹 관리</h3>
    <div class="ds-card-table gw-home-menu">
      <button type="button" class="ds-table-row" data-action="page" data-value="groupMembers">${icon("user", "gw-home-row-icon")}<span>멤버</span><small>${group.memberCount}명</small>${arrow}</button><hr>
      <button type="button" class="ds-table-row" data-action="page" data-value="groupSettings">${icon("filter", "gw-home-row-icon")}<span>그룹 설정</span>${arrow}</button><hr>
      <button type="button" class="ds-table-row" data-action="worker-group-history">${icon("folder", "gw-home-row-icon")}<span>지난 방문 기록</span>${arrow}</button></div></section>`;
  return `<section class="gw-home">${hero}${S.groups.length > 1 ? `<label class="field goruda-home-group">내 그룹<select class="ds-select" id="goruda-home-group">${S.groups.map((item)=>`<option value="${h(item.id)}" ${item.id === group.id ? "selected" : ""}>${h(item.name)}</option>`).join("")}</select></label>` : ""}
    <div data-home-activity-error${S.homeActivityError ? "" : " hidden"}>${homeActivityError(S.homeActivityError)}</div>
    ${voteSection}${inviteSection}${replyCard}${manage}${hasMembers && !vote ? browse : ""}</section>`;
}
function homeActivityError(message) {
  return message ? `<p role="alert">${h(message)}</p><button type="button" class="ds-btn ds-btn-mid" data-action="retry-home-activity">다시 불러오기</button>` : "";
}
// 지원자 전용: 그룹 만들기(그룹명 → 참여 코드)와 그룹 목록
function groupQrView(group) {
  const qr = S.groupQr?.id === group.id ? S.groupQr : null;
  return `<button class="btn" data-action="group-qr" data-id="${h(group.id)}">그룹 QR코드 보기</button>
    ${qr ? `<section class="gw-qr" aria-label="그룹 QR코드">
      ${qr.error ? `<p role="alert">${h(qr.error)}</p>` : `
        <p>휴대폰 카메라로 QR코드를 찍어 참여하세요.</p>
        <img class="gw-qr-image" src="${h(qr.image)}" alt="${h(group.name)} 참여 QR코드"><button class="back goruda-qr-link" data-action="zoom-qr">QR코드 확대하기</button>
        <button class="btn ghost" data-action="rotate-qr" data-id="${h(group.id)}">QR코드 재발급</button>`}
    </section>` : ""}`;
}
// Figma 732-3249 '투표결과_참여자별' 707:3293 · 707:3356: 참여자별 응답 아래 '이 기기에서 함께 고르기'.
// 원래 그룹 멤버 화면에 있던 것을 지금 보고 있는 투표로 옮겼다. '새 참여자 추가'를 누르면 이름 입력칸이 열린다.
function sharedDeviceView(group, sessionId, answered = new Set()) {
  const guests = (group.members || []).filter((member) => member.guestClientId);
  const draft = S.sharedDeviceDraft?.groupId === group.id ? S.sharedDeviceDraft : null;
  const guest = guests.find((member) => member.clientId === draft?.clientId) || (guests.length === 1 ? guests[0] : null);
  const adding = S.sharedGuestAdding === group.id || !guests.length;
  const formId = "gw-shared-form-" + group.id;
  const people = guests.map((member) => `<label class="gw-shared-person"><input type="radio" name="clientId" value="${h(member.clientId)}" required ${member === guest ? "checked" : ""}><span class="gw-shared-radio" aria-hidden="true"></span><span class="gw-shared-name">${h(member.nickname)}</span><span class="gw-shared-state">${answered.has(member.clientId) ? "선택 완료" : "선택 전"}</span></label>`).join("<hr>");
  return `<section class="gw-shared-device" data-shared-section>
      <div class="gw-shared-head"><h3>이 기기에서 함께 고르기</h3><p>개인 기기 없이 지원자의 기기에서 함께 전시를 고를 수 있어요.</p></div>
      <form id="${h(formId)}" class="gw-shared-form" data-shared-device data-group="${h(group.id)}">
        <input type="hidden" name="sessionId" value="${h(sessionId)}"><input type="hidden" name="mode" value="direct">
        <fieldset class="gw-shared-recipients"><legend><span>함께 고를 참여자</span><span class="gw-shared-count">${guests.length}명</span></legend>
          <div class="gw-shared-list">${people || '<p class="gw-shared-empty">직접 등록한 참여자가 아직 없어요.</p>'}
            ${adding ? "" : `${people ? "<hr>" : ""}<button type="button" class="gw-shared-add-open" data-action="shared-guest-add" data-id="${h(group.id)}"><span class="ds-icon ds-icon-mask ds-icon-plus" aria-hidden="true"></span>새 참여자 추가</button>`}</div>
        </fieldset>
      </form>
      ${adding ? `<form class="gw-register-guest gw-shared-add" data-guest-group="${h(group.id)}"><input name="alias" maxlength="24" required placeholder="참여자 이름을 입력해 주세요." aria-label="새 참여자 이름" autocomplete="off"><button class="gw-shared-add-btn">추가</button></form>` : ""}
      <button form="${h(formId)}" class="ds-btn ds-btn-large gw-shared-go" ${guest ? "" : "disabled"}>고르러 가기</button>
      <p class="error" role="alert" hidden></p>
    </section>`;
}
function catalogSettings(group) {
  const personal = (group.members || []).filter((member) => member.userId);
  const switchFor = (member) => {
    const enabled = member?.canBrowseExhibitions ?? group.canBrowseExhibitions;
    return `
      <button type="button" class="gw-catalog-switch" role="switch" data-action="set-catalog"
        data-group="${h(group.id)}" data-id="${h(member?.userId || "")}"
        aria-label="${h(member?.nickname || group.name)} 전시 탐색 허용" aria-checked="${enabled}">
        <span class="gw-catalog-state goruda-visually-hidden" aria-hidden="true">${enabled ? "켜짐" : "꺼짐"}</span>
        <span class="gw-catalog-track" aria-hidden="true"></span>
      </button>`;
  };
  return `<section class="gw-group-catalog-card" data-catalog-settings aria-label="참여자 전시 보기">
    <div class="gw-catalog-setting"><span>참여자 전시 보기</span>${switchFor(null)}</div>
    ${personal.length ? `<hr>${personal.map((member) => `<div class="gw-catalog-setting"><span>${h(member.nickname)}</span>${switchFor(member)}</div>`).join("")}` : ""}
    <p class="gw-catalog-feedback sub" role="status"></p>
    </section>`;
}
let activityRequest = 0;
async function loadHomeActivity() {
  const request = ++activityRequest;
  const groupId = S.groupId;
  const user = S.user;
  const current = () => request === activityRequest && S.groupId === groupId && S.user === user;
  S.homeActivityError = "";
  if (S.homeActivity?.groupId !== groupId) S.homeActivity = null;
  if (!groupId || S.user?.role !== "worker") return;
  const group = S.groups.find((item) => item.id === groupId);
  if (group?.memberCount === 0 && S.groupQr?.id !== groupId) {
    const id = groupId;
    try { const qr = await api("/api/ut/groups/" + encodeURIComponent(id) + "/qr"); if (current()) S.groupQr = {id,...qr}; }
    catch (err) { if (current()) S.groupQr = {id,error:err.message}; }
  }
  const unavailable = (error) => {
    if (current()) S.homeActivityError = error.message;
    return null;
  };
  const data = await api("/api/ut/sessions").catch(unavailable);
  if (!data || !current()) return;
  const { items } = data;
  const votes = items.filter((item) => item.groupId === groupId);
  const vote = votes.find((item) => item.status === "open") || votes[0];
  if (!vote) { S.homeActivity = null; return; }
  const detail = await api("/api/play/sessions/" + encodeURIComponent(vote.id)).catch(unavailable);
  if (!detail || !current()) return;
  const schedule = detail.visitSchedule;
  const visit = detail.decision?.decision === "visit" && (!schedule || schedule.status === "planned") ? detail.visitCard : null;
  if (vote.status !== "open" && !visit) { S.homeActivity = null; return; }
  S.homeActivity = {groupId,id:vote.id,title:visit?.title,image:visit?.photos?.[0] || visit?.image,visit:!!visit,date:visit ? schedule?.date : "",days:visit ? schedule?.days : undefined,
    invited:detail.cases?.invited || 0,responded:detail.cases?.responded || 0};
}
// Figma 「지원자 - 그룹」: 그룹 만들기·참여 코드·그룹 설정·그룹 멤버 화면이 같은 머리말을 쓴다.
function groupHeader(title, { back = "", close = "" } = {}) {
  const icon = (name, label, attrs) => `<button type="button" class="gw-group-icon-btn" ${attrs} aria-label="${label}"><span class="ds-icon ds-icon-mask ds-icon-${name}" aria-hidden="true"></span></button>`;
  return `<header class="gw-group-header">${back ? icon("back", "뒤로", back) : "<span></span>"}<h2>${title}</h2>${close ? icon("close", "닫기", close) : "<span></span>"}</header>`;
}
function groupCreateView() {
  return `<section class="gw-group-screen">${groupHeader("그룹 만들기", { back: 'data-action="page" data-value="groups"' })}
  <form id="group-form" class="gw-group-form"><label class="gw-group-field"><span>그룹 이름</span><input name="name" required maxlength="30" placeholder="예: 햇살반" autocomplete="off"></label>
    <div class="gw-group-bottom"><button class="ds-btn ds-btn-large" ${S.groupCreating ? "disabled" : ""}>${S.groupCreating ? "만드는 중…" : "만들기"}</button></div></form></section>`;
}
function navigationOrigin() {
  return { page: S.page, scrollY: window.scrollY };
}
function openGroupCode(origin, createdGroup = null) {
  S.groupCodeOrigin = origin;
  S.newGroup = createdGroup;
  S.page = "groupCode";
  render();
  window.scrollTo(0, 0);
}
function groupCodeView() {
  const g = S.groups.find((group) => group.id === S.groupId);
  if (!g) return groupsView();
  const qr = S.groupQr?.id === g.id ? S.groupQr : null;
  const url = qr?.url || inviteUrl(g.code);
  return `<section class="gw-group-screen gw-group-code">${groupHeader("참여 코드", { close: 'data-action="group-code-back"' })}
    <div class="gw-group-content">
      <section class="gw-group-code-section"><div class="gw-group-code-title">${S.newGroup?.id === g.id ? "<h3>참여 코드가 생성됐어요!</h3>" : ""}<p>참여 코드를 복사하거나 링크를 공유해 주세요.</p></div>
        <div class="ds-card gw-group-code-card">${qr?.image ? `<div class="ds-code-qr gw-group-qr"><img class="gw-qr-image" src="${h(qr.image)}" alt="그룹 참여 QR코드"></div>` : `<p class="ds-card-info" role="status">${h(qr?.error || "QR코드를 불러오는 중이에요.")}</p><button type="button" class="gw-home-text-link" data-action="group-qr" data-id="${h(g.id)}">다시 불러오기</button>`}
          <div class="gw-group-code-box"><button type="button" class="gw-group-code-value" data-action="copy-code" data-code="${h(g.code)}" aria-label="참여 코드 ${h(g.code)} 복사">${h(g.code)}</button></div>
          ${qr?.image ? '<button type="button" class="gw-home-text-link" data-action="zoom-qr">QR코드 확대하기</button>' : ""}</div></section>
      <p class="gw-group-note">참여 코드 링크를 통해 접속한 사람은<br>그룹에 바로 가입할 수 있어요.</p></div>
    <div class="gw-group-bottom"><button type="button" class="ds-btn ds-btn-large" data-action="share-invite" data-code="${h(g.code)}" data-url="${h(url)}">링크 공유하기</button></div></section>`;
}
function groupManageView(members) {
  const g = S.groups.find((group) => group.id === S.groupId);
  const header = groupHeader(members ? "그룹 멤버" : "그룹 설정", { back: `data-action="page" data-value="${S.groupManageOrigin || "home"}"` });
  const arrow = '<span class="ds-icon ds-icon-mask ds-icon-right ds-icon-16" aria-hidden="true"></span>';
  const invite = (label) => `<button type="button" class="ds-btn ds-btn-list" data-action="open-group-code" data-id="${h(g.id)}">${label}${arrow}</button>`;
  let status = "";
  if (members || !g) {
    if (S.groupsLoading || (!S.groupsLoaded && !S.groupsError))
      status = '<p class="ds-card-info" role="status">참여 멤버를 불러오는 중이에요.</p>';
    else if (S.groupsError)
      status = `<div><p class="ds-card-info" role="alert">그룹 정보를 불러오지 못했어요.</p>${btn("다시 시도", "retry-group-manage", "outline")}</div>`;
    else if (!g)
      status = '<p class="ds-card-info" role="status">그룹을 찾을 수 없어요.</p>';
  }
  if (!members && !g) return `<section class="gw-group-screen gw-group-settings">${header}<div class="gw-group-content">${status}</div></section>`;
  const rows = members
    ? (status || (g.members?.length ? g.members.map((m) => `<div class="ds-table-row gw-group-member"><span>${h(m.nickname)}</span><button type="button" class="gw-group-remove" data-action="remove-group-member" data-group="${h(g.id)}" data-id="${h(m.clientId)}" data-value="${h(m.nickname)}" aria-label="${h(m.nickname)} 제외">제외</button></div>`).join("<hr>") : `<div><strong>아직 참여한 멤버가 없어요.</strong><p class="ds-card-info">그룹에 함께할 멤버를 추가해 주세요.</p>${invite("멤버 초대하기")}</div>`))
    : [["이름", g.name], ["생성", g.createdAt?.slice(0, 10).replaceAll("-", ".")], ["코드", g.code]].map(([label, value]) => `<div class="gw-group-meta-row"><span>${label}</span><span>${h(value || "")}</span></div>`).join("<hr>");
  return `<section class="gw-group-screen${members ? "" : " gw-group-settings"}">${header}
    <div class="gw-group-content">
      <section class="gw-group-section-block${members ? " is-members" : ""}"><h3>${members ? "참여 중 멤버" : "그룹 정보"}</h3><div class="${members ? "ds-card-table gw-group-members" : "ds-card-table is-meta"}">${rows}</div></section>
      ${members ? `<div data-group-member-actions>${status ? "" : `${g.members?.length ? invite("참여 코드") : ""}`}</div>`
        : `${catalogSettings(g)}<button type="button" class="ds-btn ds-btn-list" data-action="delete-group" data-id="${h(g.id)}" data-value="${h(g.name)}">그룹 삭제${arrow}</button>`}
    </div></section>`;
}
const groupProfileColors = { green: "초록색", pink: "분홍색", yellow: "노란색" };

function groupProfileIcon(color) {
  const variant = Object.hasOwn(groupProfileColors, color) ? color : "green";
  return `<span class="group-profile-icon group-profile-${variant}"><img src="/icons/group-profile-${variant}.webp" alt=""></span>`;
}

function groupsView() {
  if (S.user.role !== "worker") return home();
  const group = S.groups.find((item) => item.id === S.groupId);
  const currentColor = group?.profileColor || "green";
  return `<section class="worker-settings worker-settings-profile">
    <section class="worker-profile-summary"><h1>설정</h1>
      ${group ? `<div class="worker-profile-picture"><button type="button" class="worker-profile-photo" popovertarget="worker-profile-colors" aria-label="그룹 프로필 사진 바꾸기" ${S.groupProfileSaving ? "disabled" : ""}>${groupProfileIcon(currentColor)}</button>
        <button type="button" class="worker-profile-edit" popovertarget="worker-profile-colors" aria-label="그룹 프로필 사진 편집" ${S.groupProfileSaving ? "disabled" : ""}><img src="/icons/group-profile-edit.svg" width="16" height="16" alt=""></button></div>
        <button type="button" class="worker-profile-group" popovertarget="worker-group-picker">${h(group.name)}<span class="ds-icon ds-icon-down" aria-hidden="true"></span></button>` : '<button type="button" class="btn" data-action="group-create">새 그룹 만들기</button>'}
    </section>
    <section class="worker-profile-section" aria-labelledby="worker-profile-name">
      <div class="worker-profile-heading"><h2 id="worker-profile-name">내 정보</h2><button type="button" data-action="worker-account-edit" aria-label="내 정보 수정">수정</button></div>
      <dl><div><dt>이름 또는 별명</dt><dd>${h(S.user.nickname)}</dd></div><div><dt>아이디</dt><dd>${h(S.user.socialLogin ? "카카오 계정" : S.user.username)}</dd></div><div><dt>비밀번호</dt><dd>${S.user.socialLogin ? "카카오 계정" : "************"}</dd></div></dl>
    </section>
    <section class="worker-profile-section" aria-labelledby="worker-profile-account">
      <h2 id="worker-profile-account">계정</h2>
      <button type="button" class="worker-setting-row" data-action="logout">로그아웃</button>
      <button type="button" class="worker-setting-row worker-setting-danger" data-action="withdraw-open">회원 탈퇴</button>
    </section>
    <div id="worker-group-picker" class="worker-profile-picker" popover role="dialog" aria-label="그룹 바꾸기"><h2>그룹 바꾸기</h2>${S.groups.map((item) => `<button type="button" class="worker-setting-row worker-profile-option" data-action="worker-switch-group" data-id="${h(item.id)}" aria-current="${item.id === S.groupId}">${groupProfileIcon(item.profileColor)}<span><strong>${h(item.name)}</strong><small>멤버 ${item.memberCount}명</small></span>${item.id === S.groupId ? '<span class="ds-icon ds-icon-check" aria-hidden="true"></span>' : ""}</button>`).join("")}
      <button type="button" class="worker-setting-row worker-profile-create" data-action="group-create"><span class="ds-icon ds-icon-plus" aria-hidden="true"></span>새 그룹 만들기</button>
    </div>
    ${group ? `<div id="worker-profile-colors" class="worker-profile-picker" popover role="dialog" aria-label="그룹 프로필 사진 색상"><h2>그룹 프로필 사진 편집</h2>
      <div class="worker-profile-colors">${Object.entries(groupProfileColors).map(([color, label]) => `<button type="button" data-action="worker-profile-color" data-id="${h(group.id)}" data-value="${color}" aria-pressed="${currentColor === color}">${groupProfileIcon(color)}<span>${label}</span></button>`).join("")}</div></div>` : ""}
  </section>`;
}
const workerHistoryDate = new Intl.DateTimeFormat("ko-KR", { month: "numeric", day: "numeric", weekday: "short", timeZone: "Asia/Seoul" });
// Figma 지난 방문 기록: "11월 28일(토)"
function workerHistoryDay(date) {
  const part = Object.fromEntries(workerHistoryDate.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${part.month}월 ${part.day}일(${part.weekday})`;
}

// 월 안에서 지원자가 적은 일정 이름으로 한 번 더 묶어요(이름이 없던 예전 일정은 제목 없이 보여요).
function workerHistorySessions(items) {
  const sessions = new Map();
  for (const visit of items) {
    const key = visit.sessionTitle ? "session:" + (visit.sessionId || visit.sessionTitle) : "untitled:" + (visit.sessionId || visit.id);
    if (!sessions.has(key)) sessions.set(key, { title: visit.sessionTitle || "", visits: [] });
    sessions.get(key).visits.push(visit);
  }
  return [...sessions.values()];
}
function workerHistoryView() {
  const months = new Map();
  const visits = [...(S.groupVisitHistory || [])].sort((a, b) => (b.visitDate || b.decidedAt).localeCompare(a.visitDate || a.decidedAt));
  for (const visit of visits) {
    const month = (visit.visitDate || visit.decidedAt).slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(visit);
  }
  const card = (visit) => `<button type="button" class="worker-history-visit" data-action="visit-questions" data-id="${h(visit.id)}"><span class="worker-history-thumb">${exhibitImg(visit.image)}</span>
    <span class="worker-history-text"><span class="worker-history-name"><strong>${h(visit.title)}</strong><span>${h(visit.venue)}</span></span><small>${h(workerHistoryDay(new Date((visit.visitDate || visit.decidedAt).slice(0, 10) + "T00:00:00+09:00")))}</small></span></button>`;
  const empty = S.groupVisitHistory && !S.groupVisitError && !months.size;
  return `<section class="worker-settings worker-history${empty ? " is-empty" : ""}"><div class="wire-title"><button class="back" data-action="page" data-value="${S.groupHistoryOrigin || "groups"}" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>지난 방문 기록</strong></div>
    ${S.groupVisitError ? `<p role="alert">${h(S.groupVisitError)}</p>` : S.groupVisitHistory ? "" : '<p class="sub" role="status">방문 기록을 불러오는 중이에요.</p>'}
    ${[...months].map(([month, items]) => `<section class="worker-history-month"><h2>${h(month.slice(0, 4))}년 ${Number(month.slice(5))}월</h2>${workerHistorySessions(items).map(({ title, visits }) => `<div class="worker-history-session">${title ? `<h3>${h(title)}</h3>` : ""}<div class="worker-history-list">${visits.map(card).join("")}</div></div>`).join("")}</section>`).join("") || (empty ? '<div class="worker-history-empty"><img src="/icons/goruda-pray.webp" width="125" height="205" alt=""><h2>지난 방문 기록이 없어요.</h2></div>' : "")}</section>`;
}

function searchEntryView() {
  return `<section class="goruda-flow goruda-search-entry">${groupHeader("검색", { back: 'data-action="page" data-value="search"' })}
    <form id="goruda-keyword" class="gw-catalog-bar"><div class="search"><input name="q" type="search" value="${h(S.q)}" placeholder="전시, 장소 검색" aria-label="전시, 장소 검색" enterkeyhint="search"><button type="submit" class="goruda-search-icon" aria-label="검색"><span class="ds-icon ds-icon-16 ds-icon-mask ds-icon-search" aria-hidden="true"></span></button></div></form>
    <h3>이런 단어로 찾아보세요</h3><div class="goruda-keywords">${["개인전","테마","마포구","국중박","계절","고흐","이중섭"].map(word=>`<button type="button" class="ds-btn ds-btn-round" data-action="catalog-keyword" data-value="${word}">${word}</button>`).join("")}</div></section>`;
}
const catalogSortOptions = [["", "기본순"], ["ending", "마감 빠른순"], ["new", "최근 시작순"]];
// 기본순일 때는 시안처럼 "정렬"만 보여 주고, 다른 순서를 고르면 그 이름을 보여 준다.
const catalogSortLabel = (value) => (value && catalogSortOptions.find(([option]) => option === value)?.[1]) || "정렬";

function catalogSortView() {
  const current = S.searchSort || "";
  return `<details class="goruda-sort">
    <summary><span data-sort-label>${catalogSortLabel(current)}</span><span class="ds-icon ds-icon-16 ds-icon-down" aria-hidden="true"></span></summary>
    <div id="goruda-sort-options"><fieldset aria-label="전시 정렬">${catalogSortOptions.map(([value, label]) => `<label><input type="radio" name="sort" value="${value}" ${value === current ? "checked" : ""}><span>${label}</span></label>`).join("")}</fieldset></div>
  </details>`;
}

const catalogCountText = () => (S.searchLoading ? "" : `${S.total.toLocaleString()}건`);

const catalogFacilityLabels = { disabledEntrance: "전용 출입문", accessibleParking: "전용 주차장" };

// 지원자 전시 찾기 (Figma 695-2966)
function workerCatalogView() {
  const statuses = [["ongoing", "진행 중"], ["upcoming", "진행 예정"], ["active", "전체 전시"]];
  const filterCount = Number(Boolean(S.region)) + Number(Boolean(S.visitStart || S.visitEnd));
  const bar = S.q
    ? `<div class="gw-catalog-bar"><div class="goruda-query"><button type="button" data-action="page" data-value="searchEntry" aria-label="검색어 수정: ${h(S.q)}">${h(S.q)}</button><button type="button" data-action="catalog-clear" aria-label="검색어 지우기"><span class="ds-icon ds-icon-16 ds-icon-cancel" aria-hidden="true"></span></button></div></div>`
    : `<div class="gw-catalog-bar goruda-search-toolbar" role="group" aria-label="전시 상태">${statuses.slice(0, 2).map(([value, label]) => `<button type="button" data-action="catalog-status" data-value="${value}" aria-pressed="${searchStatus() === value}">${label}</button>`).join("")}</div>`;
  return `<div class="gw-catalog-head"><div class="goruda-catalog-heading"><h2>고루다</h2><button type="button" class="goruda-search-icon" data-action="page" data-value="searchEntry" aria-label="검색 화면 열기"><span class="ds-icon ds-icon-search" aria-hidden="true"></span></button></div></div>
    <form id="search-form" class="goruda-search gw-catalog-form">
      <input type="hidden" name="q" value="${h(S.q)}">${bar}
      <div class="goruda-facilities gw-catalog-facilities" role="group" aria-label="필요한 시설">${ACCESS_ITEMS.map(([key, , label]) => `<label><input type="checkbox" name="facility" value="${key}" ${S.facilities?.includes(key) ? "checked" : ""}>${catalogFacilityLabels[key] || label}</label>`).join("")}</div>
      <div class="gw-catalog-tools">${S.q ? `<p class="gw-catalog-count" id="gw-catalog-count">${catalogCountText()}</p>` : ""}
        <button type="button" class="ds-btn ds-btn-small goruda-filter-open" data-action="catalog-filter"><span class="ds-icon ds-icon-16 ds-icon-filter" aria-hidden="true"></span>필터${filterCount ? `<span class="ds-count goruda-filter-badge"><span class="goruda-visually-hidden">적용한 조건 </span>${filterCount}</span>` : ""}</button>
        ${catalogSortView()}
      </div>
      <dialog class="goruda-filter" aria-labelledby="catalog-filter-title">
        <header><button type="button" class="gw-filter-reset" data-action="search-reset">초기화</button><h2 id="catalog-filter-title">필터</h2><button type="button" class="gw-group-icon-btn" data-action="catalog-filter-close" aria-label="닫기"><span class="ds-icon ds-icon-mask ds-icon-close" aria-hidden="true"></span></button></header>
        <div class="goruda-filter-body">
          <fieldset class="gw-visit-filter"><legend>기간</legend>
            <div class="goruda-date-range"><span class="ds-icon ds-icon-16 ds-icon-calendar" aria-hidden="true"></span>
              <label class="field"><span class="goruda-visually-hidden">시작 날짜</span><input type="date" name="visitStart" value="${h(S.visitStart)}"></label>
              <span aria-hidden="true">–</span>
              <label class="field"><span class="goruda-visually-hidden">마지막 날짜</span><input type="date" name="visitEnd" value="${h(S.visitEnd)}"></label>
            </div>
            <p class="error" data-search-error role="alert" hidden></p>
          </fieldset>
          <label class="field gw-sheet-field"><span class="gw-field-title">지역</span><select class="ds-select" name="region"><option value="">전체 지역</option>${["서울", "경기"].map((region) => `<option value="${region}" ${S.region === region ? "selected" : ""}>${region}</option>`).join("")}</select></label>
          <label class="field" hidden>전시 상태<select class="ds-select" name="status">${statuses.map(([key, label]) => `<option value="${key}" ${searchStatus() === key ? "selected" : ""}>${label}</option>`).join("")}</select></label>
        </div>
        <footer><button type="submit" class="ds-btn ds-btn-large" data-apply-search>필터 적용하기</button></footer>
      </dialog>
    </form>
    <div id="gw-search-results" aria-live="polite">${searchResults()}</div>
    <button type="button" class="ds-btn ds-btn-floating goruda-candidates" data-action="page" data-value="choose"><span class="ds-icon ds-icon-mask ds-icon-vote" aria-hidden="true"></span><span>후보</span>${S.selected.length ? `<span class="ds-count">${S.selected.length}<span class="goruda-visually-hidden">개 담김</span></span>` : ""}</button>`;
}

function searchView() {
  const participating = S.user?.role === "participant";
  if (!participating) return workerCatalogView();
  const statuses = participating ? [["ongoing", "지금 하고 있어요"], ["upcoming", "나중에 열릴 거예요"]] :
    [["ongoing", "진행 중"], ["upcoming", "진행 예정"], ["active", "전체 전시"]];
  const participantBack = participating ? `<header class="gw-pfind-head"><a class="back" href="/play" aria-label="참여자 홈으로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></a><h2>전시 찾기</h2><span aria-hidden="true"></span></header>` : "";
  const eligible = participantBack ? S.groups.filter((group) => group.canBrowseExhibitions) : [];
  const groupChoice = eligible.length > 1 ? `<label class="field">제안을 보낼 그룹<select class="ds-select" id="catalog-group">
    ${eligible.map((group) => `<option value="${h(group.id)}" ${group.id === S.catalogGroupId ? "selected" : ""}>${h(group.name)}</option>`).join("")}
    </select></label>` : "";
  return `${participantBack}${participating ? "" : `<div class="goruda-catalog-heading"><h2>고루다</h2><button class="goruda-search-icon" data-action="page" data-value="searchEntry" aria-label="검색 화면 열기"><span class="ds-icon ds-icon-search" aria-hidden="true"></span></button></div>`}${groupChoice}
    <form id="search-form" class="${participating ? "gw-pfind" : "goruda-search"}">
      ${participating ? `<div class="gw-pfind-search"><span class="ds-icon ds-icon-mask ds-icon-search" aria-hidden="true"></span><input type="search" name="q" value="${h(S.q)}" aria-label="전시 이름이나 장소로 찾기" placeholder="원하는 전시 찾아보세요" autocomplete="off" enterkeyhint="search"></div>
        <input type="hidden" name="region" value="${h(S.region || "")}"><input type="hidden" name="status" value="${h(searchStatus())}">
        <div class="gw-pfind-tabs" role="group" aria-label="전시 상태">${[["ongoing", "진행 중"], ["upcoming", "진행 예정"]].map(([value, label]) => `<button type="button" data-action="catalog-status" data-value="${value}" aria-pressed="${searchStatus() === value}">${label}</button>`).join("")}</div>` : `<input type="hidden" name="q" value="${h(S.q)}">${S.q ? `<div class="goruda-query"><button type="button" data-action="page" data-value="searchEntry" aria-label="검색어 수정">${h(S.q)}</button><button type="button" data-action="catalog-clear" aria-label="검색어 지우기">×</button></div>` : ""}`}
      ${participating ? "" : `<div class="goruda-search-tools"><div class="goruda-search-toolbar" role="group" aria-label="전시 상태">${statuses.slice(0, 2).map(([value,label])=>`<button type="button" data-action="catalog-status" data-value="${value}" aria-pressed="${searchStatus() === value}">${label}</button>`).join("")}</div>${catalogSortView()}</div><button type="button" class="goruda-filter-open" data-action="catalog-filter"><span class="ds-icon ds-icon-filter" aria-hidden="true"></span>필터${(S.facilities?.length || S.region || S.visitStart || S.visitEnd) ? `<span class="goruda-filter-badge">${(S.facilities?.length || 0) + Number(Boolean(S.region)) + Number(Boolean(S.visitStart || S.visitEnd))}</span>` : ""}</button><dialog class="goruda-filter" aria-labelledby="catalog-filter-title"><header><button type="button" data-action="search-reset">초기화</button><h2 id="catalog-filter-title">필터</h2><button type="button" data-action="catalog-filter-close" aria-label="닫기"><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button></header><div class="goruda-filter-body">`}
      ${participating ? "" : `      <div class="gw-search-fields">
        <label class="field">지역<select class="ds-select" name="region"><option value="">전체 지역</option>${["서울", "경기"].map((region) => `<option value="${region}" ${S.region === region ? "selected" : ""}>${region}</option>`).join("")}</select></label>
        <label class="field" ${participating ? "" : "hidden"}>전시 상태<select class="ds-select" name="status">${statuses.map(([key, label]) => `<option value="${key}" ${searchStatus() === key ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      </div>`}
      ${participating ? "" : `<fieldset class="gw-visit-filter">
        <legend>기간</legend>
        <div class="gw-search-fields goruda-date-range">
          <label class="field"><span class="goruda-visually-hidden">시작 날짜</span><input type="date" name="visitStart" value="${h(S.visitStart)}"></label>
          <span aria-hidden="true">–</span><label class="field"><span class="goruda-visually-hidden">마지막 날짜</span><input type="date" name="visitEnd" value="${h(S.visitEnd)}"></label>
        </div>
        <p class="error" data-search-error role="alert" hidden></p>
      </fieldset>`}
      ${participating ? "" : `<fieldset class="goruda-facilities"><legend>필요한 시설</legend>${ACCESS_ITEMS.map(([key,,label])=>`<label><input type="checkbox" name="facility" value="${key}" ${S.facilities?.includes(key) ? "checked" : ""}> ${label}</label>`).join("")}</fieldset>`}
      ${participating ? "" : `</div><footer><button type="submit" class="btn" data-apply-search>필터 적용하기</button></footer></dialog>`}</form><div id="gw-search-results" aria-live="polite">${searchResults()}</div>${participating ? "" : `<button class="goruda-candidates" data-action="page" data-value="choose"><span class="goruda-candidate-icon" aria-hidden="true"></span><span>후보${S.selected.length ? " "+S.selected.length : ""}</span></button>`}`;
}

function searchResults() {
  if (S.searchLoading) return '<p class="sub" role="status">조건에 맞는 전시를 찾고 있어요.</p>';
  const pages = Math.max(1, Math.ceil(S.total / 24));
  const from = S.total ? (S.pageNum - 1) * 24 + 1 : 0;
  const to = Math.min(S.pageNum * 24, S.total);
  const participating = S.user?.role === "participant";
  const status = searchStatus();
  const period = S.visitStart && S.visitEnd ? `${S.visitStart} ~ ${S.visitEnd}` :
    S.visitStart ? `${S.visitStart}부터` : S.visitEnd ? `${S.visitEnd}까지` : "";
  const filters = [
    S.q.trim(),
    S.region,
    status === "ongoing" ? (participating ? "지금 하고 있어요" : "현재 전시") :
      status === "upcoming" ? (participating ? "나중에 열릴 거예요" : "예정 전시") : "",
    participating ? "" : period,
  ].filter(Boolean);
  return `<p id="gw-search-summary" class="goruda-visually-hidden" tabindex="-1">${S.total.toLocaleString()}건${participating ? ` · ${from}~${to}건 표시 (${S.pageNum}/${pages}페이지)` : ""}${filters.length ? `<br>적용한 조건 · ${h(filters.join(" · "))}` : ""}</p>${S.events.length ? `<div class="gw-exhibition-grid">${S.events.map(card).join("")}</div>` : '<div class="panel">조건에 맞는 전시가 없습니다.</div>'}<div class="pagination"><button data-action="prev-page" ${S.pageNum <= 1 ? "disabled" : ""}>← 이전</button><span>${S.pageNum} / ${pages}</span><button data-action="next-page" ${S.pageNum >= pages ? "disabled" : ""}>다음 →</button></div>`;
}

const ACCESS_ITEMS = [
  ["disabledEntrance", "🚪", "장애인용 출입구"],
  ["wheelchairRental", "♿", "휠체어 대여"],
  ["accessibleRestroom", "🚻", "장애인 화장실"],
  ["accessibleParking", "🅿️", "장애인 전용 주차장"],
];
function accessStatus(value) {
  const v = String(value ?? "")
    .trim()
    .toUpperCase();
  if (["YES", "Y", "TRUE", "AVAILABLE", "SUPPORTED", "O", "1", "가능", "있음", "제공"].includes(v))
    return ["이용 가능", "available"];
  if (["NO", "N", "FALSE", "UNAVAILABLE", "X", "0", "불가", "없음", "미제공"].includes(v))
    return ["이용 불가", "unavailable"];
  return ["확인 필요", "unknown"];
}
const facilityIcons = { accessibleRestroom: "wc", wheelchairRental: "accessible", disabledEntrance: "door", accessibleParking: "parking" };
function accessibilityView(data) {
  const a = data && typeof data === "object" ? data : {};
  if (a.state === "not_applicable") return '<p class="sub">온라인 전시에는 방문 시설 접근성 정보가 해당되지 않아요.</p>';
  const unmatched = !a.adminUpdatedAt && (!a.facility || a.state === "not_listed" || a.reason === "no_match");
  const statuses = ACCESS_ITEMS.map(([key]) => {
    const raw = a.items?.[key];
    return unmatched ? ["확인 필요", "unknown"] : accessStatus(raw && typeof raw === "object" ? raw.status : raw);
  });
  const items = ACCESS_ITEMS.map(([key, emoji, name], i) => {
    const [label, cls] = statuses[i];
    return `<div class="access-item">${facilityIcons[key] ? `<span class="ds-icon ds-icon-40 ds-icon-mask ds-icon-${facilityIcons[key]} access-icon" aria-hidden="true"></span>` : `<span class="access-emoji" aria-hidden="true">${emoji}</span>`}<div><strong>${name}</strong><span class="access-status ${cls}">${label}</span></div></div>`;
  }).join("");
  // 시안(263:4349): 편의시설 카드 바로 밑 가운데 '정보 수정 요청' → 운영자에게 보내는 시트(정보 수정 요청 시안 B안)
  const facilityRows = ACCESS_ITEMS.map(([key, , name], i) => `<label class="gw-request-facility">
        <input type="radio" class="ds-radio" name="field" value="${key}" required>
        <span class="ds-icon ds-icon-mask ds-icon-${facilityIcons[key]} gw-request-facility-icon" aria-hidden="true"></span>
        <span class="gw-request-facility-name">${h(name)}</span>
        <span class="gw-request-facility-now is-${statuses[i][1]}">지금 ${statuses[i][0]}</span></label>`).join("");
  const correction = S.user?.role === "worker" ? `${accessSheetStart("정보 수정 요청", "정보 수정 요청")}
    <form data-access-post="request" class="gw-sheet-form gw-request-form" novalidate><div class="gw-sheet-fields">
      <p class="gw-request-intro">직접 가서 확인한 편의시설 정보를 운영자에게 알려 주세요.</p>
      <fieldset class="gw-sheet-field gw-request-fieldset"><legend>${fieldTitle("어떤 시설인가요?", true)}</legend>
        <div class="gw-request-facilities">${facilityRows}</div></fieldset>
      <fieldset class="gw-sheet-field gw-request-fieldset"><legend>${fieldTitle("실제로는 어땠나요?", true)}</legend>
        <div class="gw-request-segment">
          <label><input type="radio" name="status" value="AVAILABLE" required><span>이용 가능</span></label>
          <label><input type="radio" name="status" value="UNAVAILABLE" required><span>이용 불가</span></label>
        </div></fieldset>
      <label class="field gw-sheet-field">${fieldTitle('더 알려 줄 내용 <span class="gw-field-optional">(선택)</span>')}<textarea name="body" maxlength="500" rows="3" placeholder="예: 매표소에서 휠체어를 빌려줘요."></textarea></label>
      <div class="gw-sheet-field">${fieldTitle('증빙 사진 <span class="gw-field-optional">(선택)</span>')}<span class="gw-field-info">시설이 보이게 찍은 사진, 최대 3장까지 올릴 수 있어요.</span>
        <div class="gw-request-photos"><div class="gw-request-photo-tiles" data-photo-preview></div>
          <label class="gw-request-photo-add"><input type="file" class="goruda-visually-hidden" accept="image/jpeg,image/png,image/webp" multiple data-review-photos><span class="ds-icon ds-icon-mask ds-icon-plus" aria-hidden="true"></span><span data-photo-count>사진 추가 0/3</span></label></div>
        <p class="sub" data-photo-status role="status"></p></div>
    </div><button class="ds-btn ds-btn-large" type="submit">운영자에게 보내기</button>
    </form></dialog>` : "";
  return `<section class="access-section"><h3>편의시설</h3><div class="access-grid">${items}</div>${correction}</section>`;
}

// 정보 수정 요청을 보낸 뒤 시트 안에 보여 주는 화면(시안 '보낸 뒤'). 닫으면 다시 그려서 빈 요청 칸으로 돌아간다.
function requestSentView() {
  return `<div class="gw-request-sent" data-request-sent>
    <div class="gw-request-sent-message"><img src="/icons/goruda-character-letter.webp?v=3" alt="" width="112" height="180">
      <h3 tabindex="-1">운영자에게 보냈어요</h3><p>운영자가 검토 후 반영할 예정입니다.</p></div>
    <button type="button" class="ds-btn ds-btn-large" data-action="access-sheet-close">전시 정보로 돌아가기</button></div>`;
}

function communityPath(eventId) {
  return "/api/ut/access-community/" + encodeURIComponent(eventId);
}

const reviewPhotoDrafts = new WeakMap();
const reviewPhotoLimit = 350000;

// 시트 입력칸 제목(시안의 Title + 빨간 별표). 입력칸 글자는 16px 이상을 지킨다(AGENTS.md).
const fieldTitle = (text, required = false) =>
  `<span class="gw-field-title">${text}${required ? '<span class="gw-required" aria-hidden="true">*</span>' : ""}</span>`;

function reviewPhotoEditor() {
  return `<div class="gw-sheet-field">${fieldTitle("사진 첨부")}<span class="gw-field-info">사진은 최대 3장까지 올릴 수 있어요.</span>
    <label class="gw-photo-pick"><input type="file" class="goruda-visually-hidden" accept="image/jpeg,image/png,image/webp" multiple data-review-photos>첨부할 사진 선택하세요.</label>
    <div class="gw-review-photos" data-photo-preview></div><p class="sub" data-photo-status role="status"></p></div>`;
}

function paintReviewPhotos(container, photos, remove) {
  const tiles = photos.map((src, index) => {
    const tile = document.createElement("div");
    const image = document.createElement("img");
    image.src = src;
    image.alt = `접근성 후기 사진 ${index + 1}`;
    tile.append(image);
    if (remove) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn outline";
      button.textContent = "사진 빼기";
      button.setAttribute("aria-label", `${index + 1}번째 사진 빼기`);
      button.onclick = () => remove(index);
      tile.append(button);
    }
    return tile;
  });
  container.replaceChildren(...tiles);
}

// 정보 수정 요청의 증빙 사진: 92px 사진 칸 + 오른쪽 위 빼기 단추(전시 사진 추가와 같은 모양)
function paintRequestPhotos(form, photos) {
  const tiles = photos.map((src, index) => {
    const tile = document.createElement("div");
    tile.className = "gw-photo-pick-tile";
    const image = document.createElement("img");
    image.src = src;
    image.alt = `증빙 사진 ${index + 1}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "gw-photo-pick-remove";
    remove.setAttribute("aria-label", `증빙 사진 ${index + 1} 빼기`);
    remove.innerHTML = '<span class="ds-icon ds-icon-close" aria-hidden="true"></span>';
    remove.onclick = () => {
      photos.splice(index, 1);
      paintReviewDraft(form);
    };
    tile.append(image, remove);
    return tile;
  });
  form.querySelector("[data-photo-preview]").replaceChildren(...tiles);
  form.querySelector("[data-photo-count]").textContent = `사진 추가 ${photos.length}/3`;
  form.querySelector(".gw-request-photo-add").hidden = photos.length >= 3;
  form.querySelector("[data-photo-status]").textContent = "";
}

function paintReviewDraft(form) {
  const photos = reviewPhotoDrafts.get(form) || [];
  if (form.dataset.accessPost === "request") return paintRequestPhotos(form, photos);
  paintReviewPhotos(form.querySelector("[data-photo-preview]"), photos, (index) => {
    photos.splice(index, 1);
    paintReviewDraft(form);
  });
  form.querySelector("[data-photo-status]").textContent = `${photos.length}/3장`;
}

async function loadVisibleReviewPhotos(details) {
  if (details.dataset.loaded || details.dataset.loading) return;
  const eventId = S.current?.id;
  if (!eventId || S.tab !== "access") return;
  const form = details.querySelector("form");
  const submit = form?.querySelector('[type="submit"]');
  const input = form?.querySelector("[data-review-photos]");
  const gallery = !form && details.querySelector(".gw-review-photos");
  const status = form?.querySelector("[data-photo-status]") || gallery;
  const id = details.dataset.loadReview || details.dataset.viewReview;
  details.dataset.loading = "true";
  if (submit) submit.disabled = true;
  if (input) input.disabled = true;
  status.textContent = "사진을 불러오는 중이에요.";
  try {
    const { photos } = await api(communityPath(eventId) + "/review/" + encodeURIComponent(id));
    if (!details.isConnected) return;
    if (form) {
      reviewPhotoDrafts.set(form, photos);
      paintReviewDraft(form);
      submit.disabled = false;
      input.disabled = false;
    } else paintReviewPhotos(gallery, photos);
    details.dataset.loaded = "true";
  } catch (error) {
    if (details.isConnected) status.textContent = "사진을 불러오지 못했어요.";
  } finally {
    delete details.dataset.loading;
  }
}

// '보낸 뒤' 화면이 든 정보 수정 요청 시트를 닫으면(버튼·X·Esc) 다시 그려 빈 요청 칸으로 돌린다.
app.addEventListener("close", (event) => {
  if (event.target.querySelector?.("[data-request-sent]")) render();
}, true);

app.addEventListener("change", async (event) => {
  const input = event.target;
  if (!input.matches?.("[data-review-photos]") || !input.files?.length) return;
  const form = input.form;
  const files = [...input.files];
  const photos = reviewPhotoDrafts.get(form) || [];
  const status = form.querySelector("[data-photo-status]");
  input.value = "";
  if (files.length + photos.length > 3) {
    status.textContent = "사진은 최대 3장까지 첨부할 수 있어요.";
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  input.disabled = true;
  submit.disabled = true;
  status.textContent = "사진을 준비하는 중이에요.";
  try {
    const added = [];
    for (const file of files) added.push(await resizePhoto(file, reviewPhotoLimit));
    if (!form.isConnected) return;
    reviewPhotoDrafts.set(form, [...photos, ...added]);
    paintReviewDraft(form);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    input.disabled = false;
    submit.disabled = false;
  }
});

async function openAccessibility(preferredTab = "review") {
  const id = S.current?.id;
  if (!id) return;
  S.tab = "access";
  S.community = null;
  S.communityNotice = "";
  render();
  const data = await api(communityPath(id));
  if (S.page === "detail" && S.current?.id === id && S.tab === "access") {
    S.community = data;
    render();
    if (preferredTab === "question") document.getElementById("goruda-questions")?.scrollIntoView();
  }
}

// 시트 머리(시안: 가운데 제목 + 오른쪽 닫기). trigger는 시트를 여는 버튼이고, 바로 다음 형제가 dialog여야 한다.
function accessSheetStart(title, label, { trigger = "gw-text-link", aria = "" } = {}) {
  return `<button type="button" class="${trigger} goruda-access-open" data-action="access-sheet"${aria ? ` aria-label="${h(aria)}"` : ""}>${label}</button><dialog class="goruda-access-sheet" aria-label="${h(title)}">${groupHeader(h(title), { close: 'data-action="access-sheet-close"' })}`;
}
function accessCommunityView(kind) {
  const worker = S.user?.role === "worker";
  const isReview = kind === "review";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format();
  const visitDate = (date = day) => `<label class="field gw-sheet-field">${fieldTitle("방문일", true)}<span class="gw-date-input"><span class="ds-icon ds-icon-16 ds-icon-calendar" aria-hidden="true"></span><input type="date" name="visitedOn" value="${h(date)}" max="${day}" required></span></label>`;
  const visitField = visitDate();
  const textArea = (title, placeholder, value = "") => `<label class="field gw-sheet-field">${title}<textarea name="body" maxlength="500" rows="4" required placeholder="${placeholder}">${value}</textarea></label>`;
  const addLabel = '<span class="ds-icon ds-icon-16 ds-icon-mask ds-icon-plus" aria-hidden="true"></span>추가하기';
  const form = worker ? `${accessSheetStart(isReview ? "방문 후기" : "질의응답", addLabel, { trigger: "gw-add-link", aria: isReview ? "방문 후기 추가하기" : "질문 추가하기" })}
    <form data-access-post="${kind}" class="gw-sheet-form"><div class="gw-sheet-fields">
      ${isReview ? visitField : ""}
      ${textArea(fieldTitle(isReview ? "전시 후기" : "남기고 싶은 질문", true), isReview ? "전시 후기를 자유롭게 작성해 주세요." : "질문 내용을 자유롭게 작성해 주세요.")}
      ${isReview ? reviewPhotoEditor() : ""}
    </div><button class="ds-btn ds-btn-large" type="submit">${isReview ? "후기 남기기" : "질문 올리기"}</button>
    </form></dialog>` : "";
  const posts = S.community?.posts.filter((post) => post.kind === kind) || [];
  const list = posts.map((post) => `<article class="gw-access-post ${isReview ? "is-review" : "is-question"}">
    ${isReview ? `<p class="gw-access-meta">${post.own ? "내 후기" : "지원자"} · ${h(post.visited_on)} 방문</p>` : `<p class="gw-access-meta">${post.own ? "내 질문" : "지원자 질문"}</p>`}
    <p class="gw-access-body">${isReview ? "" : "Q. "}${h(post.body)}</p>
    ${isReview && post.photo_count ? `<section class="gw-review-gallery" data-view-review="${post.id}"><h3 class="goruda-visually-hidden">사진 ${post.photo_count}장</h3><div class="gw-review-photos"></div></section>` : ""}
    ${post.answers.map((answer) => `<div class="gw-access-answer"><p class="gw-access-body">A. ${h(answer.body)}</p><p class="gw-access-meta">지원자 답변 · ${h(answer.visited_on)} 방문</p></div>`).join("")}
    ${!isReview && !post.answers.length ? '<p class="gw-access-meta">아직 답변이 없어요.</p>' : ""}
    ${isReview && worker && post.own ? `<div class="gw-review-actions">
      <section class="gw-access-compose" data-load-review="${post.id}"><h3>수정</h3>
        <form data-access-post="review" data-review-id="${post.id}" class="gw-sheet-form"><div class="gw-sheet-fields">
          ${visitDate(post.visited_on)}${textArea(fieldTitle("내 후기", true), "전시 후기를 자유롭게 작성해 주세요.", h(post.body))}
          ${reviewPhotoEditor()}</div><button class="ds-btn ds-btn-mid" type="submit">후기 수정 저장</button>
        </form>
      </section>
      <button type="button" class="ds-btn ds-btn-small" data-action="delete-access-review" data-id="${post.id}">삭제</button>
    </div>` : ""}
    ${!isReview && worker && post.own ? `<div class="gw-review-actions">
      <section class="gw-access-compose"><h3>수정</h3>
        <form data-access-post="question" data-question-id="${post.id}" class="gw-sheet-form"><div class="gw-sheet-fields">
          ${textArea(fieldTitle("내 질문", true), "질문 내용을 자유롭게 작성해 주세요.", h(post.body))}
          </div><button class="ds-btn ds-btn-mid" type="submit">질문 수정 저장</button>
        </form>
      </section>
      <button type="button" class="ds-btn ds-btn-small" data-action="delete-access-question" data-id="${post.id}">삭제</button>
    </div>` : ""}
    ${!isReview && S.community.canAnswer ? `${accessSheetStart("질문 상세보기", "답변하기", { trigger: "ds-btn ds-btn-small", aria: `답변하기: ${post.body.slice(0, 40)}` })}
      <form data-access-post="answer" class="gw-sheet-form"><input type="hidden" name="questionId" value="${post.id}"><div class="gw-sheet-fields">
        ${textArea(`<span class="gw-field-title">Q. ${h(post.body)}</span>`, "답변을 자유롭게 작성해 주세요.")}
        ${visitField}
        <p class="gw-sheet-note">모두에게 공개되는 내용이에요.<br>확실하지 않은 내용은 작성하지 말아주세요.</p>
      </div><button class="ds-btn ds-btn-large" type="submit">답변 남기기</button>
      </form></dialog>` : ""}
  </article>`).join("");
  return `<section class="gw-access-community" ${isReview ? "" : 'id="goruda-questions"'}>
    <div class="goruda-access-heading"><h3>${isReview ? "방문 후기" : "질의응답"}</h3>${form}</div>
    ${list || `<p class="sub">${S.community ? (isReview ? "아직 접근성 후기가 없어요." : "아직 질문이 없어요.") : "접근성 정보를 불러오는 중이에요."}</p>`}
  </section>`;
}

const exhibitionSentences = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("ko", { granularity: "sentence" })
  : null;

function exhibitionDescription(text) {
  const original = text?.trim();
  if (!original) return "";
  const paragraphs = original.split(/\r?\n[ \t]*\r?\n+/);
  const content = paragraphs.map((paragraph) => {
    const sentences = paragraph.split(/\r?\n/).flatMap((line) =>
      exhibitionSentences
        ? Array.from(exhibitionSentences.segment(line), ({ segment }) => segment.trim())
        : [line.trim()],
    );
    return `<p>${sentences.filter(Boolean).map((sentence) => `<span>${h(sentence)}</span>`).join("")}</p>`;
  });
  return `<div class="exhibition-description">${content.join("")}</div>`;
}

// collapsible이면 시안처럼 세 줄만 보여 주고 "전체보기"로 펼친다(상세 기본 정보 탭).
function officialExhibitionIntro(e, collapsible = false, moreLabel = "전체보기") {
  const original = (e.descriptionText ?? val(e, "description"))?.trim();
  const description = exhibitionDescription(original);
  const toggle = collapsible && original?.length > 80;
  return `<section class="goruda-intro${toggle ? " is-collapsible" : ""}"><h3>전시 설명</h3><div class="panel">${description ? description.replace(/<\/div>$/, introSource(e) + "</div>") : '<p class="sub">공식 전시 소개를 아직 확인하지 못했어요.</p>'}${toggle ? `<button type="button" class="gw-text-link" data-action="intro-toggle" data-label="${h(moreLabel)}" aria-expanded="false">${h(moreLabel)}</button>` : ""}</div></section>`;
}

// 전시 설명 원문 출처 한 줄. 원문 맨 끝에 붙어서 접으면 같이 가려지고, 글자색도 원문과 같다. 원문을 가져온 주소가 있을 때만 보인다.
function introSource(e) {
  const fromVerified = e.verifiedSource?.original && e.descriptionText === e.verifiedSource.original;
  const url = safeHttpUrl((fromVerified && e.verifiedSource.source_url) || e.officialEventUrl || e.publicInstitutionUrl);
  if (!url) return "";
  const host = new URL(url).hostname.replace(/^www\./, "");
  const instHost = safeHttpUrl(e.institution?.official_url || e.publicInstitutionUrl);
  const sameSite = instHost && new URL(instHost).hostname.replace(/^www\./, "") === host;
  const label = (sameSite && e.institution?.name) || host;
  return `<p class="intro-source"><small>출처: <a href="${h(url)}" target="_blank" rel="noopener noreferrer">${h(label)}</a></small></p>`;
}

function workerEditView() {
  const e = S.current;
  const back = S.returnToChoose ? "back-to-choose" : "tab";
  const photos = S.photoGallery[e.id] || [];
  return `<section class="wire-editor"><div class="wire-title"><button class="back" data-action="${back}" data-value="basic" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>쉬운 소개 만들기</strong></div>
    <h2 class="wire-event-title">${h(val(e, "title"))}</h2><div class="wire-carousel"><div class="wire-slides"><div><span>대표</span>${poster(e, "wire-photo")}</div>${photos.map((src) => `<div><img class="wire-photo" src="${h(src)}" alt="추가 전시 이미지" data-fallback="${DEFAULT_POSTER}"></div>`).join("")}</div>${photos.length ? `<button type="button" data-action="wire-slide" data-value="-1" aria-label="이전 사진"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><button type="button" data-action="wire-slide" data-value="1" aria-label="다음 사진">›</button>` : ""}</div>
    <form id="worker-edit-form"><label for="worker-intro">쉬운 소개</label><p class="sub" id="worker-intro-help">선택한 전시의 쉬운 소개를 작성해 주세요.</p><textarea id="worker-intro" aria-describedby="worker-intro-help" name="text" rows="6" maxlength="4000" required ${S.easyLoading || S.easySaving ? "readonly" : ""} placeholder="AI를 통해 초안을 생성할 수 있어요.">${h(S.workerText ?? "")}</textarea>
    <button class="btn wire-add wire-editor-generate" type="button" data-action="generate-easy" ${S.easyLoading ? "disabled" : ""}>${S.easyLoading ? "AI 생성 중…" : "AI로 생성하기"}</button>${S.easyError ? `<p class="error" role="alert">${h(S.easyError)}</p>` : ""}</form>
    ${photoEditor(e)}
    <section class="wire-official"><h3>공식 정보</h3><dl>${[["장소", val(e,"venue")],["기간", [val(e,"start"),val(e,"end")].filter(Boolean).join(" ~ ")],["시간", val(e,"hours")]].filter(([, value]) => value).map(([label, value]) => `<dt>${label}</dt><dd>${h(value)}</dd>`).join("")}
    </dl>${officialExhibitionIntro(e, true, "더보기")}</section><button class="btn wire-primary wire-editor-save" type="submit" form="worker-edit-form" ${S.easyLoading || S.easySaving ? "disabled" : ""}>저장하기</button></section>`;
}
let workerTextRevision = 0;
async function loadWorkerText() {
  if (S.user?.role !== "worker" || !S.current) return;
  const id = S.current.id;
  const revision = ++workerTextRevision;
  const isCurrentEditor = () => S.page === "detail" && S.tab === "edit" && S.current?.id === id;
  try {
    const d = await api("/api/worker/explanations/" + encodeURIComponent(id));
    if (isCurrentEditor() && revision === workerTextRevision) {
      S.explanationStatus[id] = { loaded: true, text: (d.text || "").trim() };
      S.workerText = d.text || "";
      render();
    }
  } catch (e) {
    if (!isCurrentEditor() || revision !== workerTextRevision) return;
    S.easyError = e.message;
    render();
  }
}
function photoEditor(e) {
  const photos = S.photoGallery[e.id] || [];
  const drafts = S.photoDrafts[e.id] || [];
  const checked = S.photoOriginalDraft[e.id] ?? (photos.length === 0 || S.includeOriginal[e.id] !== false);
  return `<section class="gw-photo-editor"><h3>사진 추가</h3><p class="sub">전시를 이해하는 데 도움이 되는 사진을 추가해 주세요.</p><div class="gw-gallery-preview">${photos.map((url, i) => `<button type="button" class="gw-gallery-zoom" data-action="zoom-photo" data-src="${h(url)}" aria-label="등록한 전시 사진 ${i + 1} 크게 보기"><img src="${h(url)}" alt="등록한 전시 사진 ${i + 1}"></button>`).join("")}</div><label class="gw-photo-option"><input id="gw-include-original" type="checkbox" ${checked ? "checked" : ""}> 기존 전시 함께 보여주기</label><p class="sub gw-photo-option-help"><span>선택하면 원래 전시 사진과 추가 사진을 함께 보여줘요.</span><span>선택하지 않으면 추가한 사진만 보여줘요.</span></p><div class="gw-photo-picks">${drafts.map((url, i) => `<div class="gw-photo-pick-tile"><img src="${h(url)}" alt="새로 고른 사진 ${i + 1}"><button type="button" class="gw-photo-pick-remove" data-action="remove-photo-draft" data-index="${i}" aria-label="새로 고른 사진 ${i + 1} 빼기"${S.photoSaving ? " disabled" : ""}><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button></div>`).join("")}<input id="gw-photo-file" type="file" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" multiple class="goruda-visually-hidden" aria-label="전시 사진 여러 장 선택"${S.photoSaving ? " disabled" : ""}><label class="wire-photo-add" for="gw-photo-file"><span class="ds-icon ds-icon-plus" aria-hidden="true"></span><span class="goruda-visually-hidden">사진 선택</span></label></div><button class="btn outline" data-action="save-photo" ${S.photoSaving ? "disabled" : ""}>${S.photoSaving ? "사진 저장 중…" : "사진 저장하기"}</button><p id="gw-photo-feedback" class="sub" role="status">${h(S.photoMessage || "사진은 최대 10장까지 등록할 수 있어요.")}</p></section>`;
}
const visibleBasicRefreshes=new Set();
async function refreshVisibleBasics(event) {
  if (S.user?.role!=="worker" || !event ||
      !["hours","price","phone","address"].some(key=>/^(?:정보\s*미확인|미확인|미정|없음|null|[-–—])?$/iu.test(String(val(event,key)).trim()))) return;
  if (visibleBasicRefreshes.has(event.id)) return;
  visibleBasicRefreshes.add(event.id);
  const id=encodeURIComponent(event.id);
  const stillVisible=()=>S.user?.role==="worker" && S.page==="detail" && S.tab==="basic" && S.current?.id===event.id;
  try {
    const result=await post("/api/ut/events/"+id+"/basic-refresh",{});
    if (!result.pending) return;
    for (let attempt=0;attempt<7;attempt++) {
      await new Promise(resolve=>setTimeout(resolve,3500+attempt*1500));
      if (!stillVisible()) return;
      const current=await api("/api/events/"+id,{cache:"no-store"});
      if (!stillVisible()) return;
      const keys=["hours","price","phone","address"];
      if (keys.some(key=>val(current,key)!==val(S.current,key))) {
        S.current=current;
        S.details[event.id]=current;
        render();
      }
      if (keys.every(key=>!/^(?:정보\s*미확인|미확인|미정|없음|null|[-–—])?$/iu.test(String(val(current,key)).trim()))) return;
    }
  } catch { /* Keep the existing card if the optional refresh could not be requested. */ }
  finally { visibleBasicRefreshes.delete(event.id); }
}
function detailView() {
  const e = S.current;
  if (!e) return home();
  if (S.user?.role === "participant") {
    // 참여자 전시 찾기 > 전시 상세: 전시 찾기와 같은 머리(뒤로 · 제목), 하단바 없음, design-system 글꼴·색
    const period = [val(e, "start"), val(e, "end")].filter(Boolean).join(" ~ ");
    const facts = [
      ["location", "위치", [facilityName(e), subVenue(e)].filter(Boolean).join(" · ")],
      ["calendar-color", "기간", period],
      ["person", "작가", val(e, "artist")],
      ["location", "주소", val(e, "address")],
      ["calendar-color", "관람 시간", val(e, "hours")],
      ["", "요금", val(e, "price")],
      ["", "문의", val(e, "phone")],
    ].filter(([, , value]) => value);
    return `<section class="gw-pdetail"><header class="gw-pfind-head"><button type="button" class="back" data-action="page" data-value="search" aria-label="전시 목록으로 돌아가기"><span class="ds-icon ds-icon-mask ds-icon-back" aria-hidden="true"></span></button><h2>전시 상세</h2><span aria-hidden="true"></span></header>
      <div class="gw-pdetail-poster">${poster(e, "photo")}</div>
      <h1 class="gw-pdetail-title">${h(val(e, "title"))}</h1>
      ${facts.length ? `<dl class="gw-pdetail-facts">${facts.map(([icon, label, value]) => `<div><dt>${icon ? `<span class="ds-icon ds-icon-${icon}" aria-hidden="true"></span>` : ""}${label}</dt><dd>${h(value)}</dd></div>`).join("")}</dl>` : ""}
      <div class="gw-pdetail-wish">${proposalButton(e)}</div>
      ${safeHttpUrl(e.publisherEventUrl) ? `<a class="gw-text-link" href="${h(safeHttpUrl(e.publisherEventUrl))}" target="_blank" rel="noopener noreferrer">공식 전시 안내 (새 창)</a>` : ""}
      <section class="gw-pdetail-easy" aria-labelledby="gw-pdetail-easy-title"><h2 id="gw-pdetail-easy-title">쉬운 소개</h2>${e.easyExplanation ? `<p class="gw-easy-paragraph">${h(e.easyExplanation)}</p>` : `<p class="gw-pdetail-empty">${({source_missing:"한국어 전시 소개를 아직 찾지 못했어요.",permission_review:"쉬운 소개를 만들 수 있는지 확인하고 있어요.",generation_pending:"쉬운 소개를 준비하고 있어요."})[e.easyExplanationStatus] || "쉬운 소개가 아직 없어요."}</p>`}</section>
    </section>`;
  }
  let content = "";
  let intro = "";
  if (S.tab === "edit") return workerEditView();
  if (S.tab === "basic") {
    content = [
      ["장소", facilityName(e)],
      ...(val(e,"artist") ? [["작가",val(e,"artist")]] : []),
      ...(subVenue(e) ? [["세부 전시장",subVenue(e)]] : []),
      ["주소", e.venueIdentity?.kind === "online" ? "해당 없음" : val(e, "address")],
      ["기간", `${val(e, "start")} ~ ${val(e, "end")}`],
      ["관람 시간", val(e, "hours")],
      ["요금", val(e, "price")],
      ["문의", [val(e, "phone"), e.institution?.phone].find((phone) => /\d/.test(phone || ""))],
    ]
      .map(([k, v]) => `<div class="line"><b>${k}</b><div class="sub">${h(v || "정보 미확인")}</div></div>`)
      .join("");
    intro = officialExhibitionIntro(e, true);
  } else if (S.tab === "access") content = accessibilityView(e.accessibility) + (S.user?.role === "worker" ? `<p class="sub" role="status">${h(S.communityNotice)}</p>${accessCommunityView("review")}${accessCommunityView("question")}` : "");
  return `<header class="gw-group-header goruda-detail-heading"><button type="button" class="gw-group-icon-btn" aria-label="뒤로" data-action="${S.returnToChoose ? "back-to-choose" : "page"}" data-value="${S.detailFromResults ? "resultDetail" : S.detailFromHistory ? "groupHistory" : S.detailFromProposals ? "proposals" : "search"}"><span class="ds-icon ds-icon-mask ds-icon-back" aria-hidden="true"></span></button><h1>전시 상세</h1><span></span></header>${S.returnToChoose ? '<p class="gw-explain-ok">설명을 저장하면 이 화면에서 바로 확인할 수 있어요.</p>' : ""}<div class="goruda-detail-poster">${poster(e, "photo")}</div><h2 class="goruda-detail-name">${h(val(e, "title"))}</h2><div class="goruda-detail-meta"><span>${h(val(e, "venue"))}</span>${val(e, "end") ? `<time datetime="${h(val(e, "end"))}">– ${h(val(e, "end").slice(5).replace("-", "."))}</time>` : ""}</div><div class="tabs">${[
    ["basic", "기본 정보"],
    ["access", "접근성 정보"],
  ]
    .map(([k, t]) => `<button data-action="tab" data-value="${k}" class="${S.tab === k ? "active" : ""}">${t}</button>`)
    .join(
      "",
    )}</div><div class="${S.tab === "access" ? "goruda-access-content" : "panel goruda-detail-facts"}">${content}</div>${intro}${eventLinks(e)}`;
}
function explanationState(id) {
  return S.explanationStatus[id] || { loaded: false, text: "" };
}
function explanationBadge(id, compact = false) {
  const st = explanationState(id);
  return st.loaded
    ? st.text
      ? `<span class="gw-explain-ok">${compact ? "소개 작성 완료" : "✓ 쉬운 설명 작성 완료"}</span>`
      : `<span class="gw-explain-missing">${compact ? "소개 작성 필요" : "⚠ 쉬운 설명 필요"}</span>`
    : '<span class="gw-explain-pending">설명 확인 중…</span>';
}
async function refreshExplanationStatus() {
  if (S.user?.role !== "worker" || !S.selected.length) return;
  S.statusLoading = true;
  render();
  const ids = [...S.selected];
  await Promise.all(
    ids.map(async (id) => {
      try {
        const d = await api("/api/worker/explanations/" + encodeURIComponent(id));
        S.explanationStatus[id] = { loaded: true, text: (d.text || "").trim() };
      } catch (e) {
        S.explanationStatus[id] = { loaded: false, text: "", error: e.message };
      }
    }),
  );
  S.statusLoading = false;
  render();
}
async function openExplanationEditor(id) {
  S.returnToChoose = true;
  S.inviteOpen = false;
  S.error = "";
  S.current = S.details[id] || null;
  if (!S.current) {
    S.current = await api("/api/events/" + encodeURIComponent(id));
    S.details[id] = S.current;
  }
  S.tab = "edit";
  S.workerText = explanationState(id).text || "";
  S.page = "detail";
  render();
  await Promise.all([
    loadWorkerText(),
    api("/api/worker/photo-gallery/" + encodeURIComponent(id)).then(({ images }) => {
      S.photoGallery[id] = images || [];
      if (S.current?.id === id && S.tab === "edit" && images?.length) render();
    }).catch(() => {}),
  ]);
}
// Figma ResCharacterNoti — 투명 배경 캐릭터(예전 webm은 iOS에서 배경이 검게 보였어요)
function workerVoteCharacter() {
  return `<img class="wire-vote-character wire-vote-sent-character" src="/icons/goruda-vote-sent.webp?v=3" width="125" height="200" alt="">`;
}
function chooseView() {
  const recipientIds = S.recipientIds || [];
  const members = S.groups.find((group) => group.id === S.groupId)?.members || [];
  const missing = S.selected.filter((id) => !explanationState(id).text);
  const unknown = S.selected.filter((id) => !explanationState(id).loaded);
  const ready = !S.statusLoading && !unknown.length && !missing.length;
  const cards = S.selected
    .map((id) => {
      const e = S.details[id] || S.events.find((x) => x.id === id);
      const suggested = proposalCount(id);
      return `<article class="candidate-card"><div class="candidate-thumb">${poster(e, "candidate-image")}</div><div class="candidate-body"><div class="gw-candidate-heading"><button class="goruda-event-title wire-card-edit" data-action="edit-candidate" data-id="${h(id)}"><span class="gw-candidate-name">${h(val(e, "title") || id)}</span></button></div><small>${h(val(e, "venue") || "장소 미확인")}</small>${suggested ? `<small>♥ 참여자 ${suggested}명 제안</small>` : ""}${explanationBadge(id, true)}</div><button class="candidate-remove" data-action="remove" data-id="${h(id)}" aria-label="후보 제거">×</button></article>`;
    })
    .join("");
  return `<section class="wire-candidate-page"><div class="wire-title wire-candidate-title"><button class="back wire-list-return" data-action="leave-candidates" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>콘텐츠 후보</strong><button class="back" data-action="leave-candidates" aria-label="닫기"><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button></div><h2>쉬운 소개를 만들고<br>후보를 등록해 주세요.</h2><p class="sub">동시에 4개까지 후보로 등록할 수 있어요.</p><div class="candidate-list">${cards || '<p class="sub">전시를 선택해 주세요.</p>'}</div><button class="btn wire-add" data-action="page" data-value="search" ${S.selected.length >= 4 ? "disabled" : ""}>후보 추가하기</button><button class="back wire-candidate-proposals" data-action="open-proposals">참여자가 제안한 전시</button><div class="wire-bottom"><button class="btn wire-primary" data-action="invite" ${S.selected.length < 2 || S.selected.length > 4 ? "disabled" : ""}>선호 조사하기</button></div></section>${
    S.inviteOpen
      ? `<div class="sheet-backdrop"><section class="wire-sheet wire-recipient-sheet" role="dialog" aria-modal="true" aria-labelledby="wire-sheet-title"><div class="sheet-handle"></div><button class="back wire-sheet-close" data-action="close-invite" aria-label="닫기"><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button><h3 id="wire-sheet-title">보내는 콘텐츠 후보</h3><p class="sub">투표가 시작되면 후보의 쉬운 설명을 수정할 수 없어요.</p><div class="sheet-grid">${S.selected
          .map((id) => {
            const e = S.details[id] || S.events.find((x) => x.id === id);
            const explanation = explanationState(id).text;
            const facts = [val(e, "venue"), [val(e, "start"), val(e, "end")].filter(Boolean).join(" ~ "), val(e, "price")].filter(Boolean);
            // Figma 305:2089 — 사진 + 이름 카드. 보낼 내용·설명 수정은 ‘보낼 내용 보기’ 안에 접어 둬요(설명이 없으면 바로 작성 버튼을 그대로 보여요).
            const preview = `<section class="gw-candidate-preview"><h3>보낼 내용 확인</h3>
                ${facts.length ? `<p class="sub">${facts.map(h).join(" · ")}</p>` : ""}
                ${explanation ? `<p class="gw-easy-paragraph">${h(explanation)}</p>` : '<p class="sub">저장된 쉬운 소개가 없어요.</p>'}
              </section>`;
            const edit = `<button class="gw-edit-shortcut" data-action="edit-candidate" data-id="${h(id)}">${explanation ? "설명 수정" : "바로 작성"}</button>`;
            return `<div class="gw-sheet-item">${poster(e, "sheet-image")}<small>${h(val(e, "title") || id)}</small>${explanation ? `<details class="gw-sheet-more"><summary>보낼 내용 보기</summary>${preview}${edit}</details>` : `${explanationBadge(id)}${edit}`}</div>`;
          })
          .join(
            "",
          )}</div><label class="field gw-session-title-field"><span class="gw-field-title">일정 이름</span><input id="gw-session-title" name="sessionTitle" maxlength="40" required autocomplete="off" placeholder="예 : 12월 미술관 나들이" value="${h(S.sessionTitle || "")}"></label><h3 class="gw-sheet-section-title">받는 사람</h3>${
            S.groups.length
              ? `<label class="field gw-group-field"><span class="sr-only">보낼 그룹</span><select class="ds-select" id="gw-group">${S.groups.map((g) => `<option value="${h(g.id)}" ${S.groupId === g.id ? "selected" : ""}>${h(g.name)} · 참여자 ${g.memberCount}명</option>`).join("")}</select></label><div class="wire-recipients">${members.length ? `<label class="wire-select-all"><strong>모두 참여</strong><input type="checkbox" class="ds-check" name="wire-recipient-all" ${members.every((member) => recipientIds.includes(member.clientId)) ? "checked" : ""}></label>` : ""}${members.map((member) => `<label><span class="wire-avatar" aria-hidden="true">${h(member.nickname.slice(0, 1))}</span><strong>${h(member.nickname)}</strong><input type="checkbox" class="ds-check" name="wire-recipient" value="${h(member.clientId)}" ${recipientIds.includes(member.clientId) ? "checked" : ""}></label>`).join("") || '<p class="sub">이 그룹에 참여자가 없어요.</p>'}</div>`
              : `<p class="gw-explain-missing" role="status">${S.groupsLoaded ? "아직 그룹이 없어요. 먼저 그룹을 만들고 참여 코드를 전달해 주세요." : "그룹을 불러오는 중이에요."}</p>${S.groupsLoaded ? '<button class="btn outline" data-action="page" data-value="groups">👥 그룹 만들러 가기</button>' : ""}`
          }${ready ? '<p class="gw-explain-ok">✓ 모든 후보의 쉬운 설명이 준비됐어요.</p>' : `<p class="gw-explain-missing" role="status">${S.statusLoading ? "쉬운 설명 저장 상태를 확인하고 있어요." : `쉬운 설명이 없는 전시 ${missing.length}개${unknown.length ? ` · 확인되지 않은 전시 ${unknown.length}개` : ""}. 위의 ‘바로 작성’을 눌러 주세요.`}</p>`}<label class="field">투표 진행 시간<select class="ds-select" id="gw-duration" data-action="duration-change">${[
          [30, "30분"],
          [60, "1시간"],
          [360, "6시간"],
          [1440, "24시간"],
          [4320, "3일"],
          [10080, "7일"],
          [43200, "30일"],
        ]
          .map(([n, label]) => `<option value="${n}" ${S.durationMinutes === n ? "selected" : ""}>${label}</option>`)
          .join(
            "",
          )}</select></label><p class="sub">마감되면 더 이상 고를 수 없고, 결과는 남아요. 지원자는 언제든 일찍 종료할 수 있어요.</p>${S.error ? `<p class="error" role="alert">${h(S.error)}</p>` : ""}<button class="btn wire-primary wire-send" data-action="create" ${S.creating || !ready || !S.groupId || !recipientIds.length ? "disabled" : ""}>${S.creating ? "개설 중..." : "선호 조사하기"}</button></section></div>`
      : ""
  }${S.session ? sessionSentPanel(S.session) + btn("결과 확인", "sessions", "outline") : ""}`;
}
function inviteReadyView() {
  if (!S.session?.code) return chooseView();
  return `<div class="wire-title"><button class="back" data-action="sessions" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>투표 개설 완료</strong></div><div class="wire-vote-success wire-vote-sent"><img class="wire-vote-sent-character" src="/icons/goruda-vote-sent.webp?v=3" width="125" height="200" alt="">${sessionSentPanel(S.session)}</div><div class="wire-bottom wire-vote-sent-actions"><button class="btn wire-add" data-action="result" data-id="${h(S.session.id)}">투표 결과 확인하기</button><button class="btn wire-primary" data-action="page" data-value="choose">후보 목록으로 돌아가기</button></div>`;
}
function sessionsView() {
  return `<section class="wire-vote-home"><h1>고루다</h1><div class="gw-session-tabs"><button data-action="session-filter" data-value="open" aria-pressed="${S.sessionFilter === "open"}" class="${S.sessionFilter === "open" ? "active" : ""}">진행 중</button><button data-action="session-filter" data-value="closed" aria-pressed="${S.sessionFilter === "closed"}" class="${S.sessionFilter === "closed" ? "active" : ""}">종료</button></div><div id="sessions-list" aria-live="polite"><p class="sub">투표를 불러오는 중이에요.</p></div><div class="wire-vote-add"><button class="btn wire-primary" data-action="page" data-value="choose">투표 추가하기</button></div></section>`;
}
function joinView() {
  if (S.joinPreview) return `<section class="goruda-flow goruda-code goruda-join-confirm"><header><button class="back" data-action="join-cancel" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><h2>그룹 참여</h2></header><div class="goruda-join-confirm-body"><h3>이 그룹이 맞나요?</h3><p>그룹을 확인해주세요.</p><div class="goruda-group-mark"><img src="/icons/group-profile-green.webp" alt=""></div><p class="pill">${h(S.joinPreview.name)}</p></div><div class="goruda-join-decisions">${btn("아니에요","join-cancel","outline")}${btn("맞아요","join-confirm")}</div></section>`;
  const groups = S.user.role === "participant" && S.groups.length
    ? `<section class="panel"><h3>내 그룹</h3>${S.groups.map((g) => `<div class="gw-p-session"><b>👥 ${h(g.name)}</b><button class="btn outline gw-group-leave" data-action="leave-group" data-id="${h(g.id)}" data-value="${h(g.name)}">그룹 해제</button></div>`).join("")}<p class="sub">그룹을 해제해도 이미 고른 기록은 ‘내 선택’에 남아요.</p></section>`
    : "";
  return `<section class="goruda-flow goruda-join"><header><a class="back" href="/play" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></a><h2>그룹 참여</h2></header><div class="goruda-join-copy"><span class="ds-icon ds-icon-code goruda-join-lock" aria-hidden="true"></span><h3>참여코드</h3><p>코드는 지원자가 문자로 보내줘요.</p></div>${joinForm()}${groups}</section>`;
}
function resultsDetailView({ live = false } = {}) {
  const d = S.results;
  if (!d) return "<p>결과를 불러오는 중이에요.</p>";
  const flow = !live && typeof GWPlay !== "undefined" && GWPlay.screen(d);
  if (flow) return flow;
  const votes = d.votes || [];
  const items = (d.events || []).map((e) => {
    const vs = votes.filter((v) => v.event_id === e.id);
    return {
      ...e,
      counts: {
        like: vs.filter((v) => v.vote === "like").length,
        unsure: vs.filter((v) => v.vote === "unsure").length,
        dislike: vs.filter((v) => v.vote === "dislike").length,
      },
      votes: vs,
    };
  }).map((item, index) => ({ ...item, index }))
    // 좋아요가 많은 전시부터 위에 보여 줘요(같으면 싫어요가 적은 순, 그다음 후보 순서). 보여 주는 순서일 뿐, 방문은 지원자가 직접 결정해요.
    .sort((a, b) => b.counts.like - a.counts.like || a.counts.dislike - b.counts.dislike || a.index - b.index);
  const topLike = items[0]?.counts.like || 0;
  if (S.resultMode === "shared")
    return `<button class="back" data-action="result-mode" data-value="exhibition">← 투표 결과</button><section class="panel"><h2>결과 함께 보기</h2>${items.map((item) =>
      `<article class="result-event"><div class="result-event-heading">${exhibitImg(item.image)}<strong>${h(item.title || item.id)}</strong></div><p>좋아요 ${item.counts.like} · 싫어요 ${item.counts.dislike} · 모르겠어요 ${item.counts.unsure}</p></article>`
    ).join("")}</section>`;
  return `<div class="wire-result-page"><div class="wire-title"><button class="back" data-action="sessions" aria-label="뒤로"><span class="ds-icon ds-icon-back" aria-hidden="true"></span></button><strong>투표 결과</strong></div><section class="wire-results"><div class="result-mode"><button data-action="result-mode" data-value="exhibition" aria-pressed="${S.resultMode === "exhibition"}" class="${S.resultMode === "exhibition" ? "active" : ""}">전체 응답</button><button data-action="result-mode" data-value="participant" aria-pressed="${S.resultMode === "participant"}" class="${S.resultMode === "participant" ? "active" : ""}">참여자별 응답</button></div>${
    S.resultMode === "exhibition"
      ? items
          .map((e) => {
            const n = e.votes.length;
            const metadata = [e.period, e.venue].filter(Boolean).join(" · ");
            return `<article class="result-event${topLike && e.counts.like === topLike ? " is-top" : ""}"><button class="result-event-heading wire-result-event-link" data-action="result-event-detail" data-id="${h(e.id)}">${exhibitImg(e.image, "", "", true)}<div><strong>${h(e.title || e.id)}</strong>${metadata ? `<small>${h(metadata)}</small>` : ""}</div></button><div class="result-bars">${[
              ["like", "좋아요"],
              ["dislike", "싫어요"],
              ["unsure", "모르겠어요"],
            ].map(([key, name]) => `<div><span><i class="wire-vote-symbol ${key}" aria-hidden="true"></i> ${e.counts[key]}명</span><progress class="result-meter ${key}" max="${n || 1}" value="${e.counts[key]}" aria-label="${name} ${e.counts[key]}명"></progress></div>`).join("")}</div></article>`;
          })
          .join("")
      : (typeof GWPlay !== "undefined" ? GWPlay.peopleView(d) : "")
  }</section>${!live && typeof GWPlay !== "undefined" ? GWPlay.panel(d) : ""}</div>`;
}
function profileView() {
  if (!S.user.needsNickname) return `<section class="goruda-flow"><h1>내 정보</h1><p>내 이름은 <strong>${h(S.user.nickname)}</strong>이에요.</p></section>`;
  return `<section class="goruda-flow"><h1>고루다에서 사용할 이름을 정해요.</h1><p>지원자가 나를 알아볼 수 있는 이름을 적어 주세요.</p><form id="profile-form"><label class="field">사용할 이름<input name="nickname" minlength="2" maxlength="24" required></label><button class="btn">시작하기</button></form></section>`;
}
function openWithdrawal() {
  if (!S.user || app.querySelector(".gw-withdraw-dialog")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "gw-withdraw-dialog";
  dialog.setAttribute("aria-labelledby", "gw-withdraw-title");
  dialog.innerHTML = `<h2 id="gw-withdraw-title">고루다를 그만 이용할까요?</h2><p>회원탈퇴를 하면 내 이름과 활동 기록이 삭제돼요.<br>삭제한 정보는 다시 가져올 수 없어요.</p>
    <form id="withdraw-form">
      ${S.user.socialLogin ? '<p>로그인한 지 10분이 지났다면 카카오로 다시 로그인해 주세요.</p><button type="button" class="btn outline" data-action="withdraw-reauth">카카오로 다시 로그인</button>' : `<label class="field">비밀번호<input name="password" type="password" autocomplete="current-password" required></label>`}
      ${S.user.role === "worker" ? `<label class="field">그룹을 맡을 같은 기관 지원자의 아이디<input name="successor" autocomplete="off"></label><p>비워 두면 내 그룹의 새 활동이 멈춰요. 다른 참여자의 기록은 남아요.</p>` : ""}
      <p role="alert" class="error" hidden></p>
      <div class="gw-account-actions"><button class="btn outline" type="button" data-action="withdraw-close" autofocus>계속 이용하기</button><button class="btn outline gw-withdraw" type="submit">회원탈퇴</button></div>
    </form>`;
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (S.page === "withdraw") location.replace(S.user.role === "participant" ? "/play#settings" : "/main#groups");
  }, { once: true });
  app.append(dialog);
  dialog.showModal();
}
function render() {
  queueMicrotask(() => app.querySelectorAll("[data-load-review],[data-view-review]").forEach(loadVisibleReviewPhotos));
  window.GWTextSize?.apply(S.user?.role === "participant");
  keepWorkForCurrentUser();
  if (S.user?.needsNickname && S.page !== "withdraw") S.page = "profile";
  if (S.user?.role === "participant" && S.page === "home") {
    location.replace("/play");
    return;
  }
  rememberScreen();
  if (S.page !== "search") searchController?.abort();
  if (S.user?.role === "worker") mainLive.start();
  else mainLive.stop();
  let view = S.user
    ? (
        {
          home: home,
          profile: profileView,
          withdraw: () => "",
          search: searchView,
          searchEntry: searchEntryView,
          detail: detailView,
          choose: chooseView,
          inviteReady: inviteReadyView,
          sessions: sessionsView,
          resultDetail: resultsDetailView,
          join: joinView,
          groups: groupsView,
          groupHistory: workerHistoryView,
          groupCreate: groupCreateView,
          groupCode: groupCodeView,
          groupSettings: () => groupManageView(false),
          groupMembers: () => groupManageView(true),
          proposals: proposalView,
          workerAlerts: workerAlertsView,
        }[S.page] || home
      )()
    : authView();
  const fixedDetailActions = S.user?.role === "worker" && S.page === "detail" && S.tab !== "edit" && !!S.current;
  const worker = S.user?.role === "worker";
  const groupScreen = worker && ["groupCreate", "groupCode", "groupSettings", "groupMembers"].includes(S.page);
  const participantFind = S.user?.role === "participant" && ["search", "detail"].includes(S.page); // Figma 512:4139: 머리·하단바 없이 뒤로만
  const showNav = S.user && !S.user.needsNickname && !groupScreen && !participantFind && !["join","searchEntry","withdraw","workerAlerts","proposals"].includes(S.page) && (worker ? !["detail","choose","resultDetail","groupHistory"].includes(S.page) : S.page !== "home");
  const added = fixedDetailActions && S.selected.includes(S.current.id);
  const detailActions = fixedDetailActions ? `<div class="gw-detail-actions"><button type="button" class="ds-btn ds-btn-large${added ? " is-added" : ""}" data-action="add">${added ? "후보에 담겼어요 · 후보 보기" : "후보 추가하기"}</button></div>` : "";
  app.dataset.gorudaPage = S.page;
  app.classList.toggle("goruda-auth", !S.user);
  app.classList.toggle("gw-worker", worker);
  app.classList.toggle("gw-participant-find", participantFind);
  app.classList.toggle("group-wire-page", groupScreen);
  app.classList.toggle("gw-worker-detail", worker && S.page === "detail");
  app.classList.toggle("gw-has-detail-actions", fixedDetailActions);
  app.innerHTML =
    (S.user && !groupScreen && !participantFind && !["choose","sessions","inviteReady","resultDetail","join","searchEntry","withdraw","workerAlerts","proposals"].includes(S.page) && !(worker && ["home", "search", "detail", "groups", "groupHistory"].includes(S.page)) ? header() : "") +
    (S.error ? `<div class="error" role="alert">${h(S.error)}</div>` : "") +
    (S.groupsError && S.user?.role === "worker" && ["home","groups"].includes(S.page) ? btn("그룹 다시 불러오기", "retry-groups", "outline") : "") +
    (!S.user && S.token && S.error ? btn("로그인 상태 다시 확인", "retry-session-check", "outline") : "") +
    `<div aria-live="polite" role="status">${S.proposalNotice ? `<p class="gw-wish-toast gw-proposal-toast">${h(S.proposalNotice)}</p>` : ""}</div>` +
    view +
    detailActions + (showNav ? nav() : "") +
    (S.easyConfirm
      ? `<div class="gw-confirm-backdrop" role="presentation"><section class="gw-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="gw-confirm-title"><h3 id="gw-confirm-title">AI로 쉬운 설명을 다시 만들까요?</h3><p>새 설명이 만들어지면 입력창에 표시돼요. 확인을 누르면 저장돼요.</p><div class="gw-confirm-actions"><button class="btn outline" data-action="easy-no">아니요</button><button class="btn" data-action="easy-yes">다시 생성</button></div></section></div>`
      : "");
  // 사진 고르기는 입력칸에 직접 연결한다. 휴대폰 갤러리를 여는 동안 화면을 다시 그려도
  // 예전 입력칸에서 change가 오므로 고른 사진을 놓치지 않는다.
  const photoInput = $("#gw-photo-file");
  if (photoInput) photoInput.onchange = pickPhotos;
  if (S.page === "sessions") {
    loadSessions();
  }
}
// 화면을 다시 그리기 전에 저장하지 않은 체크 상태를 기억한다.
function keepPhotoOption() {
  const box = $("#gw-include-original");
  if (box && S.current) S.photoOriginalDraft[S.current.id] = box.checked;
}
async function pickPhotos(event) {
  const input = event.target;
  const files = [...(input.files || [])];
  const eventId = S.current?.id;
  input.value = "";
  if (!files.length || !eventId || S.photoSaving) return;
  const drafts = S.photoDrafts[eventId] || [];
  const saved = (S.photoGallery[eventId] || []).length;
  if (saved + drafts.length + files.length > 10) {
    S.photoMessage = `⚠ 전시당 사진은 최대 10장이에요. ${Math.max(0, 10 - saved - drafts.length)}장 더 고를 수 있어요.`;
    render();
    return;
  }
  keepPhotoOption();
  S.photoMessage = "사진을 준비하는 중이에요.";
  render();
  try {
    const added = [];
    for (const file of files) added.push(await resizePhoto(file));
    S.photoDrafts[eventId] = [...(S.photoDrafts[eventId] || []), ...added];
    S.photoMessage = `사진 ${S.photoDrafts[eventId].length}장을 골랐어요. 사진 저장하기를 눌러 주세요.`;
  } catch (error) {
    S.photoMessage = "⚠ " + (error.message || String(error));
  }
  render();
}
let sessionsRequest = 0;
async function loadSessions({ background = false } = {}) {
  const request = ++sessionsRequest;
  const target = $("#sessions-list");
  const current = () => request === sessionsRequest && target?.isConnected && S.page === "sessions";
  try {
    const d = await api("/api/ut/sessions");
    if (!current()) return;
    const voteHome = target.closest(".wire-vote-home");
    voteHome.classList.toggle("is-empty", !d.items.length);
    const template = document.createElement("template");
    template.innerHTML =
      d.items
        .filter((x) => x.status === S.sessionFilter)
        .map(
          (x) => {
            // Figma 567-2434: 카드 제목은 일정 이름(예전 투표는 그룹 이름), 아래 줄에 만든 날짜 · 전시 수
            const name = h(x.title || x.groupName || `참여 코드: ${x.code}`);
            const dot = '<span class="ds-icon ds-icon-dot" aria-hidden="true"></span>';
            const summary = `<p class="wire-vote-meta">${h(x.createdAt.slice(0, 10).replaceAll("-", "."))}${dot}전시 ${x.eventIds.length}개</p>`;
            const due = x.expiresAt ? new Date(x.expiresAt) : null;
            const dueText = due ? `${due.getFullYear()}.${String(due.getMonth() + 1).padStart(2, "0")}.${String(due.getDate()).padStart(2, "0")} ${String(due.getHours()).padStart(2, "0")}:${String(due.getMinutes()).padStart(2, "0")}` : "";
            if (x.status !== "open") return `<article class="wire-vote-item wire-vote-closed"><h3>${name}</h3>${summary}<button class="btn wire-result-btn" data-action="result" data-id="${h(x.id)}">투표 결과 보기</button></article>`;
            return `<article class="wire-vote-item"><div class="gw-code-line"><h3>${name}${x.groupDeleted ? ' <small class="sub">(종료된 그룹)</small>' : ""}</h3><button class="gw-end-vote-mini" data-action="close-session" data-id="${h(x.id)}" aria-label="투표 끝내기">투표 종료</button></div>${summary}${dueText ? `<p class="wire-vote-meta">마감 ${h(dueText)}</p>` : ""}<button class="btn wire-add wire-result-btn" data-action="result" data-id="${h(x.id)}">투표 결과 보기</button>${x.canExpandAudience ? `<div class="wire-vote-audience"><p>지금 있는 멤버와 새로 들어오는 멤버 모두 이 투표에 참여할 수 있어요.</p><button class="btn outline" data-action="expand-vote-audience" data-id="${h(x.id)}">그룹 멤버 모두 참여시키기</button></div>` : ""}${x.groupName ? "" : `<div class="invite-list-actions"><button class="btn outline" data-action="share-invite" data-code="${h(x.code)}">🔗 초대 링크 공유</button><button class="btn outline" data-action="copy-invite" data-code="${h(x.code)}">링크 복사</button></div>`}</article>`;
          },
        )
        .join("") ||
      (S.sessionFilter === "open"
        ? `<div class="wire-vote-empty"><span class="wire-vote-stand"><img src="/icons/goruda-character-stand.webp?v=3" alt=""></span><h2>아직 진행 중인 투표가 없어요.</h2><p class="sub">새 투표를 만들어 참여자의 의견을 모아보세요.</p></div>`
        : '<div class="panel">종료된 투표가 없어요. 종료된 투표의 결과는 여기에 보관돼요.</div>');
    GorudaRuntime.reconcile(target, template.content.children, (node) => node.querySelector(".wire-result-btn")?.dataset.id || node.className);
  } catch (e) {
    if (current() && !background) target.innerHTML = `<p role="alert">${h(e.message)}</p>${btn("다시 불러오기", "sessions")}`;
  }
}
async function openResult(id) {
  S.results = await api("/api/ut/results/" + encodeURIComponent(id));
  S.resultMode = "exhibition";
  S.page = "resultDetail";
}
async function run(action, el) {
  S.error = "";
  const v = el.dataset.value,
    id = el.dataset.id;
  try {
    switch (action) {
      case "retry-search":
        await search();
        break;
      case "retry-groups":
        el.disabled = true;
        await loadGroups();
        if (S.page === "home") await loadHomeActivity();
        if (el.isConnected) render();
        break;
      case "retry-home-activity":
        el.disabled = true;
        await refreshLiveWorker(new Set(["visit"]));
        if (el.isConnected) el.disabled = false;
        break;
      case "retry-session-check":
        location.reload();
        break;
      case "session-filter":
        S.sessionFilter = v;
        render();
        break;
      case "expand-vote-audience":
        if (!confirm("이 투표에 현재 그룹 멤버와 새로 들어오는 멤버 모두 참여하게 할까요?")) break;
        await post("/api/ut/sessions/" + encodeURIComponent(id) + "/all-members", {});
        await loadSessions();
        break;
      case "close-session": {
        if (!confirm("투표를 지금 종료할까요? 종료 후에는 참여코드가 만료되고 투표를 수정할 수 없어요.")) break;
        await post("/api/ut/sessions/" + encodeURIComponent(id) + "/close", {});
        S.sessionFilter = "closed";
        if (S.page === "resultDetail") {
          S.results = await api("/api/ut/results/" + encodeURIComponent(id));
          render();
        } else if (S.page === "sessions") render();
        break;
      }
      case "save-photo": {
        if (S.user?.role !== "worker" || !S.current) throw Error("지원자만 사진을 등록할 수 있어요.");
        const eventId = S.current.id;
        const drafts = [...(S.photoDrafts[eventId] || [])];
        const includeOriginal =
          !!$("#gw-include-original")?.checked ||
          ((S.photoGallery[eventId] || []).length === 0 && drafts.length === 0);
        S.photoSaving = true;
        S.photoMessage = "사진 저장 중…";
        el.disabled = true;
        el.textContent = "사진 저장 중…";
        const bar = uploadProgress($("#gw-photo-feedback"));
        try {
          // 사진은 한 장씩 저장소에 직접 올리고, 저장 API에는 올린 사진의 번호만 보낸다.
          const images = await GorudaRuntime.uploadPhotos(drafts, {
            path: "/api/ut/uploads", kind: "gallery", post,
            onProgress: ({ index, count, percent }) => {
              bar.show(percent, `사진 올리는 중 ${Math.min(index + 1, count)}/${count}`);
              el.textContent = `사진 올리는 중 ${percent}%`;
            },
          });
          const saved = await post("/api/worker/photo-gallery/" + encodeURIComponent(eventId), {
            images,
            includeOriginal,
          });
          if (!saved.ok) throw Error("사진 저장에 실패했어요.");
          const verified = await api("/api/worker/photo-gallery/" + encodeURIComponent(eventId));
          if (!Array.isArray(verified.images) || verified.includeOriginal !== includeOriginal)
            throw Error("사진 설정을 저장했지만 다시 불러오지 못했어요.");
          S.photoGallery[eventId] = verified.images;
          delete S.photoDrafts[eventId];
          delete S.photoOriginalDraft[eventId];
          S.includeOriginal[eventId] = verified.includeOriginal !== false;

          S.photoMessage = `✓ 사진 ${verified.images.length}장 저장 완료 · 기존 전시 사진 ${verified.includeOriginal ? "포함" : "제외"}`;
        } catch (err) {
          S.photoMessage = "⚠ 사진 저장 실패: " + (err.message || String(err));
        } finally {
          bar.remove();
          S.photoSaving = false;
          render();
        }
        break;
      }
      case "remove-photo-draft": {
        const drafts = S.photoDrafts[S.current?.id];
        if (S.photoSaving || !drafts) break;
        keepPhotoOption();
        drafts.splice(Number(el.dataset.index), 1);
        S.photoMessage = "";
        render();
        break;
      }
      case "group-code-back": {
        const origin = S.groupCodeOrigin;
        if (S.page !== "groupCode" || !origin) break;
        S.groupCodeOrigin = null;
        S.newGroup = null;
        S.page = origin.page;
        render();
        window.scrollTo(0, origin.scrollY);
        break;
      }
      case "open-group-code":
      case "group-qr":
      case "rotate-qr": {
        if (action === "open-group-code") openGroupCode(navigationOrigin());
        const codeOrigin = S.page === "groupCode" ? S.groupCodeOrigin : null;
        const rotate = action === "rotate-qr";
        if (rotate && !confirm("기존에 저장하거나 인쇄한 QR코드는 사용할 수 없게 돼요. 새로 만들까요?")) break;
        el.disabled = true;
        const path = "/api/ut/groups/" + encodeURIComponent(id) + "/qr";
        let qr;
        try {
          qr = { id, ...(await (rotate ? post(path, {}) : api(path))) };
        } catch (err) {
          qr = { id, error: err.message };
        }
        if (codeOrigin && S.groupCodeOrigin !== codeOrigin) break;
        S.groupQr = qr;
        render();
        break;
      }
      case "shared-guest-add":
        S.sharedGuestAdding = id;
        render();
        app.querySelector(".gw-shared-add input")?.focus();
        break;
      case "zoom-qr": {
        const dialog = document.createElement("dialog");
        dialog.className = "goruda-qr-dialog";
        dialog.innerHTML = `<form method="dialog"><button class="back" aria-label="닫기"><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button></form><img src="${h(S.groupQr.image)}" alt="그룹 참여 QR코드">`;
        dialog.addEventListener("close", () => dialog.remove(), {once:true});
        document.body.append(dialog);
        dialog.showModal();
        break;
      }
      case "zoom-photo": {
        // 저장한 사진을 크게 보기. QR코드 확대와 같은 창이고, 닫기 버튼이나 바깥 어두운 곳을 누르면 닫힌다.
        const dialog = document.createElement("dialog");
        dialog.className = "goruda-qr-dialog goruda-photo-dialog";
        dialog.setAttribute("aria-label", el.getAttribute("aria-label") || "전시 사진 크게 보기");
        dialog.innerHTML = `<form method="dialog"><button class="back" aria-label="닫기"><span class="ds-icon ds-icon-close" aria-hidden="true"></span></button></form><img src="${h(el.dataset.src)}" alt="${h(el.querySelector("img")?.alt || "전시 사진")}">`;
        dialog.addEventListener("close", () => dialog.remove(), {once:true});
        dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }); // 바깥 어두운 곳을 눌러도 닫힘
        document.body.append(dialog);
        dialog.showModal();
        break;
      }
      case "copy-code":
        await copyLink(el.dataset.code, "참여 코드가 복사되었어요.");
        break;
      case "copy-invite":
        await copyLink(inviteUrl(el.dataset.code));
        break;
      case "copy-group-link":
        await copyLink(el.dataset.url);
        break;
      case "share-invite": {
        const url = el.dataset.url || inviteUrl(el.dataset.code);
        if (navigator.share) {
          try {
            await navigator.share({
              title: "고루다 초대",
              text: "고루다에서 함께 전시를 골라요! 참여 코드: " + el.dataset.code,
              url,
            });
            showLinkToast("링크가 공유되었어요.");
          } catch (e) {
            if (e.name !== "AbortError") throw e;
          }
        } else {
          await copyLink(url);
        }
        break;
      }
      case "catalog-keyword":
        S.q = v;
        S.pageNum = 1;
        await search();
        break;
      case "catalog-add": {
        const event = S.events.find((item) => item.id === id);
        if (!event) break;
        await addCandidate(event);
        break;
      }
      case "catalog-clear":
        S.q = "";
        S.pageNum = 1;
        await search();
        break;
      case "catalog-filter": {
        const dialog = el.form.querySelector("dialog");
        dialog.addEventListener("close", () => el.form.reset(), { once: true });
        dialog.showModal();
        break;
      }
      case "catalog-filter-close":
        el.closest("dialog").close();
        break;
      case "catalog-status": {
        const form = el.form;
        form.elements.status.value = v;
        for (const button of form.querySelectorAll('[data-action="catalog-status"]'))
          button.setAttribute("aria-pressed", String(button.dataset.value === v));
        await applySearchFilters(form);
        break;
      }
      case "search-reset":
      case "search-reset-dates": {
        const form = el.form;
        if (form.elements.visitStart) form.elements.visitStart.value = "";
        if (form.elements.visitEnd) form.elements.visitEnd.value = "";
        if (action === "search-reset") {
          if (el.closest("dialog")) {
            form.elements.region.value = "";
            for (const input of el.closest("dialog").querySelectorAll('input[name="facility"]')) input.checked = false;
            break;
          }
          form.elements.q.value = "";
          form.elements.region.value = "";
          for (const input of form.querySelectorAll('input[name="facility"]')) input.checked = false;
          const defaultSort = form.querySelector('input[name="sort"][value=""]');
          if (defaultSort) defaultSort.checked = true;
          form.elements.status.value = S.user?.role === "participant" ? "ongoing" : "active";
        }
        if (!el.closest("dialog")) await applySearchFilters(form);
        break;
      }
      case "prev-page":
        if (S.pageNum > 1) {
          S.pageNum--;
          await search();
        }
        break;
      case "next-page":
        if (S.pageNum * 24 < S.total) {
          S.pageNum++;
          await search();
        }
        break;
      case "leave-candidates": {
        const origin = candidateOrigin;
        candidateOrigin = null;
        if (!origin) {
          S.page = "sessions";
          await loadSessions();
          render();
          break;
        }
        S.page = origin.page;
        render();
        window.scrollTo(0, origin.scrollY);
        break;
      }
      case "page":
        if (isGroupManage(v) && ["groups", "home"].includes(S.page)) S.groupManageOrigin = S.page;
        if (v === "choose") rememberCandidateOrigin();
        if (S.page !== v && el.closest(".gw-worker-nav")) window.scrollTo(0, 0);
        S.page = v;
        if (S.user?.role === "worker" && isGroupManage()) {
          await reloadGroupManage();
          break;
        }
        if (v === "join") S.joinPreview = null;
        if (S.user?.role === "worker" && ["search", "choose"].includes(v)) await loadProposals().catch(() => {});
        if (v === "groups" || v === "home") {
          if (v === "groups") S.newGroup = null;
          await loadGroups();
          if (v === "home") await loadHomeActivity();
        }
        if (v === "search" && !S.events.length) await search();
        else {
          render();
          if (v === "choose") {
            window.scrollTo(0, 0);
            await refreshExplanationStatus();
          }
        }
        break;
      case "retry-group-manage":
        if (S.user?.role === "worker" && isGroupManage()) await reloadGroupManage();
        break;
      case "join-cancel":
        S.joinDraft = S.joinPreview?.code || "";
        S.joinPreview = null;
        render();
        break;
      case "join-confirm":
        el.disabled = true;
        try { await joinWithCode(S.joinPreview.code); } finally { el.disabled = false; }
        break;
      case "group-create":
        S.groupCreateOrigin = navigationOrigin();
        S.page = "groupCreate";
        render();
        break;
      case "page-login":
        S.page = "login-form";
        render();
        break;
      case "signup":
        S.role = "";
        S.page = "signup-role";
        render();
        break;
      case "signup-pick-role":
        // 고른 역할을 연두색으로 잠깐 보여 준 뒤 회원가입 창으로 넘어간다
        S.role = v;
        render();
        await new Promise((resolve) => setTimeout(resolve, 350));
        if (S.page === "signup-role" && S.role === v) {
          S.page = "signup-form";
          render();
          window.scrollTo(0, 0);
        }
        break;
      case "cancel-kakao-role": {
        const url = new URL(location.href);
        url.searchParams.delete("oauth");
        history.replaceState(null, "", url);
        S.page = "login";
        render();
        break;
      }
      case "kakao-nickname":
        if (S.page === "kakao-role") {
          S.page = "kakao-nickname";
          render();
        }
        break;
      case "signup-form":
        S.page = "signup-form";
        render();
        break;
      case "role":
        S.role = v;
        render();
        break;
      case "withdraw-open":
        S.page = "withdraw";
        render();
        openWithdrawal();
        break;
      case "withdraw-reauth":
        sessionStorage.setItem("gw_withdraw_user", S.user.id);
        location.assign("/api/oauth/kakao?app=ut&withdraw=1");
        break;
      case "withdraw-close":
        el.closest("dialog").close();
        break;
      case "logout":
        await api("/api/mobile/logout", { method: "POST" }).catch(() => {});
        S.token = "";
        S.user = null;
        S.session = null;
        S.groups = [];
        S.proposals = [];
        S.proposalUnread = 0;
        S.proposalNotice = "";
        S.proposalNoticeEvent = null;
        S.groupsLoaded = false;
        S.groupId = "";
        GorudaRuntime.token.set("");
        S.page = "login";
        render();
        break;
      case "set-catalog": {
        if (el.disabled || !el.isConnected) break;
        const section = el.closest("[data-catalog-settings], .gw-group-catalog-card");
        const feedback = section?.querySelector(".gw-catalog-feedback");
        if (!feedback) break;
        const toggles = section.querySelectorAll('[role="switch"]');
        for (const toggle of toggles) toggle.disabled = true;
        // 저장 중에도 문구 없이 스위치만 잠깐 잠근다(실패할 때만 안내).
        feedback.textContent = "";
        try {
          const { enabled } = await post("/api/ut/groups/" + encodeURIComponent(el.dataset.group) + "/catalog-access",
            { enabled: el.getAttribute("aria-checked") !== "true", ...(id ? { participantId: id } : {}) });
          const group = S.groups.find((item) => item.id === el.dataset.group);
          if (group && id) {
            const member = group.members?.find((item) => item.userId === id);
            if (member) member.canBrowseExhibitions = enabled;
          } else if (group) {
            group.canBrowseExhibitions = enabled;
            for (const member of group.members || []) if (member.userId) member.canBrowseExhibitions = enabled;
            for (const toggle of toggles) {
              toggle.setAttribute("aria-checked", String(enabled));
              toggle.querySelector(".gw-catalog-state").textContent = enabled ? "켜짐" : "꺼짐";
            }
          }
          el.setAttribute("aria-checked", String(enabled));
          el.querySelector(".gw-catalog-state").textContent = enabled ? "켜짐" : "꺼짐";
          // 스위치 모양으로 켜고 끈 게 보이니 완료 문구는 따로 띄우지 않는다(실패할 때만 안내).
          feedback.textContent = "";
        } catch (err) {
          feedback.textContent = err.message === "NOT_FOUND"
            ? "연결된 서버에서 전시 탐색 설정을 찾을 수 없어요. 서버 업데이트가 필요해요."
            : err.message;
        } finally {
          for (const toggle of toggles) toggle.disabled = false;
        }
        if (el.isConnected) el.focus();
        break;
      }
      case "open-worker-alerts":
        openWorkerAlerts();
        break;
      case "proposal-people":
        openProposalPeople(id);
        break;
      case "proposals-back":
        S.page = S.proposalReturn || "home";
        render();
        window.scrollTo(0, 0);
        break;
      case "worker-alert-back":
        S.page = S.workerAlertReturn || "home";
        render();
        break;
      case "open-proposals": {
        await loadProposals();
        const throughId = S.proposals.reduce((latest, { proposals }) =>
          proposals.reduce((max, proposal) => Math.max(max, proposal.id), latest), 0);
        if (S.proposalUnread && throughId) await post("/api/ut/proposals/read", { throughId });
        if (S.page !== "proposals" && S.page !== "detail") S.proposalReturn = S.page;
        S.page = "proposals";
        S.proposalUnread = 0;
        render();
        window.scrollTo(0, 0);
        break;
      }
      case "propose": {
        if (el.disabled) break;
        const groupId = S.catalogGroupId;
        el.disabled = true;
        try {
          await post("/api/ut/groups/" + encodeURIComponent(groupId) + "/proposals", { eventId: id });
          if (S.catalogGroupId === groupId) {
            for (const item of [S.current, ...S.events]) if (item?.id === id) item.proposed = true;
            S.proposalNoticeEvent = id;
            render();
          }
        } finally {
          el.disabled = false;
        }
        break;
      }
      case "add-proposal": {
        const item = S.proposals.find(({ event }) => event.id === id);
        if (item && !el.disabled) {
          el.disabled = true;
          try { await addCandidate(item.event); }
          finally { el.disabled = false; }
        }
        break;
      }
      case "result-event-detail":
      case "detail":
        S.detailFromProposals = S.page === "proposals";
        S.detailFromHistory = false;
        S.current = await api((action === "detail" ? catalogPath() : "/api/events") + "/" + encodeURIComponent(id) +
          (S.user?.role === "participant" && action === "detail" ? "?groupId=" + encodeURIComponent(S.catalogGroupId) : ""));
        S.detailFromResults = action === "result-event-detail";
        S.returnToChoose = false;
        S.details[id] = S.current;
        S.tab = "basic";
        S.photoMessage = "";
        S.easyError = "";
        S.easyLoading = false;
        S.workerText = "";
        S.page = "detail";
        render();
        void refreshVisibleBasics(S.current);
        break;
      case "tab":
        if (v === "access" && S.user?.role === "worker") {
          await openAccessibility();
          break;
        }
        S.tab = v;
        render();
        if (v==="basic") void refreshVisibleBasics(S.current);
        break;
      case "access-sheet":
        el.nextElementSibling.showModal();
        break;
      case "intro-toggle": {
        const open = el.getAttribute("aria-expanded") !== "true";
        el.setAttribute("aria-expanded", String(open));
        el.textContent = open ? "접기" : el.dataset.label || "전체보기";
        el.closest(".goruda-intro").classList.toggle("is-open", open);
        break;
      }
      case "access-sheet-close":
        el.closest("dialog").close();
        break;
      case "delete-access-review":
      case "delete-access-question": {
        const eventId = S.current?.id;
        const question = action === "delete-access-question";
        if (!eventId || !confirm(question ? "내 질문을 삭제할까요? 달린 답변도 함께 삭제돼요." : "내 후기를 삭제할까요?")) break;
        const data = await api(communityPath(eventId) + (question ? "/question/" : "/review/") + encodeURIComponent(id), { method: "DELETE" });
        if (S.current?.id !== eventId || S.page !== "detail" || S.tab !== "access") break;
        S.community = data;
        S.communityNotice = question ? "질문을 삭제했어요." : "후기를 삭제했어요.";
        render();
        break;
      }
      case "worker-profile-color": {
        const group = S.groups.find((item) => item.id === id);
        if (!group || !Object.hasOwn(groupProfileColors, v) || S.groupProfileSaving) break;
        const previous = group.profileColor;
        group.profileColor = v;
        S.groupProfileSaving = true;
        render();
        try {
          const saved = await post("/api/ut/groups/" + encodeURIComponent(id) + "/profile-color", { color: v });
          group.profileColor = saved.profileColor;
        } catch (error) {
          group.profileColor = previous;
          throw error;
        } finally {
          S.groupProfileSaving = false;
          if (S.page === "groups") {
            render();
            $(".worker-profile-edit")?.focus({ preventScroll: true });
          }
        }
        break;
      }
      case "worker-switch-group":
        if (S.groups.some((group) => group.id === id)) {
          S.groupId = id;
          S.recipientIds = [];
          render();
        }
        break;
      case "worker-group-history": {
        S.groupHistoryOrigin = S.page;
        const groupId = S.groupId;
        S.groupVisitHistory = null;
        S.groupVisitError = "";
        S.page = "groupHistory";
        render();
        window.scrollTo(0, 0);
        try {
          const { visits } = await api("/api/ut/access-community/visits?groupId=" + encodeURIComponent(groupId));
          if (S.groupId === groupId) S.groupVisitHistory = visits;
        } catch (error) {
          if (S.groupId === groupId) S.groupVisitError = error.message;
        }
        if (S.page === "groupHistory" && S.groupId === groupId) render();
        break;
      }
      case "worker-guide":
        alert("그룹에서 참여 코드를 보내고, 전시 탭에서 후보를 추가해 투표를 시작할 수 있어요.");
        break;
      case "worker-contact":
        alert("문의할 내용과 문제가 발생한 화면을 고루다 운영 담당자에게 알려 주세요.");
        break;
      case "worker-account-edit": {
        const social = S.user.socialLogin;
        const dialog = document.createElement("dialog");
        dialog.className = "gw-withdraw-dialog gw-account-dialog";
        dialog.setAttribute("aria-labelledby", "gw-account-title");
        const closeButton = '<button type="button" class="btn outline" data-close-account>닫기</button>';
        dialog.innerHTML = `<form id="worker-account-form"><h2 id="gw-account-title">내 정보 수정</h2>
            <label class="field">이름 또는 별명<input name="nickname" minlength="2" maxlength="24" required autocomplete="nickname" value="${h(S.user.nickname)}"></label>
            ${social ? '<p class="sub">카카오 계정의 비밀번호는 카카오에서 바꿔 주세요.</p>' : `<fieldset class="gw-account-password"><legend>비밀번호 변경</legend>
              <label class="field">현재 비밀번호<input type="password" name="currentPassword" autocomplete="current-password" required></label>
              <p class="sub">비밀번호를 유지하려면 아래 두 칸을 비워 두세요. 새 비밀번호는 영문 3자·숫자 3자·특수문자 1자 이상, 8~15자예요.</p>
              <label class="field">새 비밀번호<input type="password" name="newPassword" autocomplete="new-password" maxlength="15"></label>
              <label class="field">새 비밀번호 확인<input type="password" name="newPasswordAgain" autocomplete="new-password" maxlength="15"></label></fieldset>`}
            <p class="error" role="alert"></p><button type="submit" class="btn">저장하기</button>${closeButton}</form>`;
        dialog.addEventListener("click", (event) => {
          if (event.target.closest("[data-close-account]")) dialog.close();
        });
        dialog.addEventListener("close", () => dialog.remove(), { once: true });
        dialog.addEventListener("submit", async (event) => {
          event.preventDefault();
          event.stopPropagation();
          const form = event.target;
          const button = form.querySelector('[type="submit"]');
          const alertBox = form.querySelector('[role="alert"]');
          const data = Object.fromEntries(new FormData(form));
          button.disabled = true;
          alertBox.textContent = "";
          try {
            const saved = await api("/api/mobile/account", { method: "PUT", body: JSON.stringify(data) });
            S.user = { ...S.user, ...saved.user };
            dialog.close();
            render();
            alert(saved.passwordChanged ? "내 정보와 비밀번호를 바꿨어요." : "내 정보를 바꿨어요.");
          } catch (error) {
            alertBox.textContent = error.message;
          } finally {
            if (button.isConnected) button.disabled = false;
          }
        });
        app.append(dialog);
        dialog.showModal();
        break;
      }
      case "visit-questions":
        S.detailFromHistory = S.page === "groupHistory";
        S.detailFromResults = false;
        S.detailFromProposals = false;
        S.current = await api("/api/events/" + encodeURIComponent(id));
        S.details[id] = S.current;
        S.page = "detail";
        await openAccessibility("question");
        break;
      case "edit-candidate":
        await openExplanationEditor(id);
        break;
      case "back-to-choose":
        S.returnToChoose = false;
        S.page = "choose";
        render();
        await refreshExplanationStatus();
        break;
      case "generate-easy": {
        if (S.user?.role !== "worker" || S.tab !== "edit" || !S.current) break;
        workerTextRevision++;
        const draft = document.querySelector('#worker-edit-form textarea[name="text"]')?.value || "";
        S.workerText = draft;
        S.easyError = "";
        if (draft.trim()) {
          S.easyConfirm = true;
          render();
        } else {
          await generateEasyExplanation();
        }
        break;
      }
      case "easy-no":
        S.easyConfirm = false;
        render();
        break;
      case "easy-yes":
        S.easyConfirm = false;
        render();
        await generateEasyExplanation(true);
        break;
      case "add":
        await addCandidate(S.current);
        break;
      case "remove":
        S.selected = S.selected.filter((x) => x !== id);
        render();
        break;
      case "invite":
        S.inviteOpen = true;
        S.error = "";
        render();
        await loadGroups();
        await refreshExplanationStatus();
        break;
      case "wire-slide": {
        const strip = el.closest(".wire-carousel").querySelector(".wire-slides");
        strip.scrollBy({ left: Number(v) * (strip.clientWidth + 8), behavior: "smooth" });
        break;
      }
      case "close-invite":
        S.inviteOpen = false;
        render();
        break;
      case "create": {
        if (S.creating) break;
        S.creating = true;
        render();
        try {
          if (!S.groupId) throw Error("후보를 보낼 그룹을 골라 주세요.");
          const title = String(S.sessionTitle || "").trim();
          if (!title) throw Error("일정 이름을 적어 주세요.");
          const created = await post("/api/ut/sessions", {
            title,
            recipientIds: S.recipientIds || [],
            eventIds: S.selected,
            durationMinutes: S.durationMinutes,
            groupId: S.groupId,
          });
          if (!created.code)
            throw Error("서버가 참여코드를 반환하지 않았어요. 결과 화면에서 생성 여부를 확인해 주세요.");
          S.session = created;
          S.sessionTitle = "";
          S.recipientIds = [];
          S.inviteOpen = false;
          S.page = "inviteReady";
          render();
        } catch (err) {
          S.error = err.message || String(err);
          S.inviteOpen = true;
          render();
        } finally {
          S.creating = false;
        }
        break;
      }
      case "sessions":
        S.page = "sessions";
        render();
        break;
      case "result": {
        await openResult(id);
        render();
        break;
      }
      case "result-mode":
        S.resultMode = v;
        render();
        break;
      case "home":
        S.page = "home";
        render();
        break;
      case "leave-group": {
        if (!confirm(`‘${v}’ 그룹을 해제할까요?
이 그룹의 새 투표는 더 이상 보이지 않아요. 이미 고른 기록은 남아요.`)) break;
        await post("/api/ut/groups/" + encodeURIComponent(id) + "/leave", {});
        await loadGroups();
        render();
        break;
      }
      case "remove-group-member":
        if (!confirm(`‘${v}’님을 그룹에서 제외할까요?`)) break;
        await api(`/api/ut/groups/${encodeURIComponent(el.dataset.group)}/members/${encodeURIComponent(id)}`, { method: "DELETE" });
        await loadGroups();
        render();
        break;
      case "delete-group": {
        if (!confirm(`‘${v}’ 그룹을 삭제할까요?
참여자에게서 그룹과 방문할 전시가 사라지고, 진행 중인 투표는 끝나요.
이전 투표 결과는 ‘결과’에 그대로 남아요.`)) break;
        await api("/api/ut/groups/" + encodeURIComponent(id), { method: "DELETE" });
        if (S.newGroup?.id === id) S.newGroup = null;
        await loadGroups();
        if (S.page === "groupSettings") S.page = "groups";
        render();
        break;
      }
      case "go-play":
        location.href = v ? "/play#" + v : "/play";
        break;
      default:
        // [B] 참여자 링크·방문 결정 패널(ut-play.js)
        if (typeof GWPlay !== "undefined") await GWPlay.run(action, el);
    }
  } catch (e) {
    alertError(e);
  }
}
let searchRequest = 0;
let searchController;
function catalogPath() {
  return S.user?.role === "participant" ? "/api/ut/catalog/events" : "/api/events";
}
function searchStatus() {
  return S.user?.role === "participant" && S.exhibitionStatus === "active" ? "ongoing" : S.exhibitionStatus;
}
function applySearchFilters(form) {
  const fields = new FormData(form);
  const { q, region, status, visitStart = "", visitEnd = "", sort = "" } = Object.fromEntries(fields);
  const error = form.querySelector("[data-search-error]");
  const reversed = visitStart && visitEnd && visitStart > visitEnd;
  if (error) {
    error.hidden = !reversed;
    error.textContent = reversed ? "마지막 날짜는 시작 날짜와 같거나 이후여야 해요." : "";
    form.elements.visitEnd.setAttribute("aria-invalid", String(Boolean(reversed)));
  }
  if (reversed) {
    form.elements.visitEnd.focus();
    return;
  }
  Object.assign(S, { q, region, exhibitionStatus: status, visitStart, visitEnd, searchSort: sort, facilities: fields.getAll("facility"), pageNum: 1 });
  return search();
}
async function search({ keepResults = false } = {}) {
  searchController?.abort();
  const controller = searchController = new AbortController();
  const request = ++searchRequest;
  S.page = "search";
  S.searchLoading = true;
  if (!keepResults) {
    S.events = [];
    S.total = 0;
    const target = document.getElementById("gw-search-results");
    if (target && S.user?.role !== "worker") target.innerHTML = searchResults();
    else render();
  }
  try {
    const query = new URLSearchParams({ q: S.q, region: S.region, status: searchStatus(), page: String(S.pageNum), includeAccessibility: "0" });
    if (S.user?.role === "participant") query.set("groupId", S.catalogGroupId);
    else {
      if (S.searchSort) query.set("sort", S.searchSort);
      if (S.facilities?.length) query.set("facilities", S.facilities.join(","));
      if (S.visitStart) query.set("visitStart", S.visitStart);
      if (S.visitEnd) query.set("visitEnd", S.visitEnd);
    }
    const d = await api(catalogPath() + "?" + query, { signal: controller.signal });
    if (request !== searchRequest || controller.signal.aborted) return;
    S.searchLoading = false;
    if (S.page !== "search") return;
    S.events = d.items || [];
    S.total = d.total || 0;
    const results = document.getElementById("gw-search-results");
    if (results) {
      results.innerHTML = searchResults();
      const count = document.getElementById("gw-catalog-count");
      if (count) count.textContent = catalogCountText();
    } else render();
    rememberScreen();
    return true;
  } catch (e) {
    if (request !== searchRequest || controller.signal.aborted) return;
    S.searchLoading = false;
    if (S.page !== "search") return;
    const results = document.getElementById("gw-search-results");
    if (results) {
      results.innerHTML = `<p class="error" role="alert">${h(e.message)}</p>${btn("다시 불러오기", "retry-search")}`;
    } else alertError(e);
  }
}
app.addEventListener("input", (e) => {
  if (e.target.id === "worker-intro") {
    workerTextRevision++;
    S.workerText = e.target.value;
  }
  if (e.target.id === "gw-session-title") S.sessionTitle = e.target.value;
});
app.addEventListener(
  "error",
  (e) => {
    const el = e.target;
    if (el?.tagName === "IMG" && el.dataset.fallback) {
      const fallback = el.dataset.fallback;
      delete el.dataset.fallback;
      el.classList.add("gw-poster-default");
      el.alt = "기본 전시 이미지";
      el.src = fallback;
      return;
    }
    if (el?.tagName === "IMG" && !el.dataset.gwFallback) {
      el.dataset.gwFallback = "1";
      el.removeAttribute("src");
      el.alt = "사진을 불러오지 못했어요";
      el.classList.add("gw-image-failed");
    }
  },
  true,
);
async function generateEasyExplanation(refresh = false) {
  if (S.user?.role !== "worker" || !S.current || S.tab !== "edit" || S.easyLoading || S.easySaving) return;
  const eventId = S.current.id;
  const original = S.workerText;
  S.easyLoading = true;
  S.easyError = "";
  render();
  try {
    // AI generation does not persist until the worker presses Save.
    const path = "/api/easy-description/" + encodeURIComponent(eventId);
    const result = await (refresh ? post(path, {}) : api(path));
    if (S.current?.id !== eventId) return;
    if (!String(result.text || "").trim()) throw Error("AI 설명이 비어 있어요.");
    S.workerText = String(result.text);
  } catch (err) {
    if (S.current?.id === eventId) {
      S.workerText = original;
      S.easyError = err.message || String(err);
    }
  } finally {
    S.easyLoading = false;
    render();
  }
}
app.addEventListener("click", (e) => {
  if (S.pendingQr && e.target.closest(".social-button")) sessionStorage.setItem("gw_oauth_qr", S.pendingQr);
  const b = e.target.closest("[data-action]");
  if (!b) return;
  if (b.matches(".wire-editor .wire-title .back")) {
    if (S.easySaving || S.easyLoading) return;
    const saved = S.explanationStatus[S.current.id]?.text || "";
    if ($("#worker-intro").value.trim() !== saved.trim() &&
        !confirm("저장하지 않은 쉬운 소개가 있어요. 저장하지 않고 나갈까요?")) return;
    S.workerText = saved;
    S.easyError = "";
  }
  run(b.dataset.action, b);
});
app.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  const d = Object.fromEntries(new FormData(f));
  S.error = "";
  try {
    if (f.dataset.accessPost && S.current) {
      const id = S.current.id;
      const action = f.dataset.accessPost;
      const submit = f.querySelector('button[type="submit"]');
      const reviewId = f.dataset.reviewId;
      const postId = reviewId || f.dataset.questionId;
      if (submit.disabled || (reviewId && !reviewPhotoDrafts.has(f))) return;
      submit.disabled = true;
      try {
        if (action === "request" && (!d.field || !d.status))
          throw new Error(!d.field ? "어떤 시설인지 골라 주세요." : "실제로 어땠는지 골라 주세요.");
        if (action === "review" || action === "request") {
          const bar = uploadProgress(submit);
          try {
            d.photos = await GorudaRuntime.uploadPhotos(reviewPhotoDrafts.get(f) || [], {
              path: "/api/ut/uploads", kind: "access", post,
              onProgress: ({ index, count, percent }) => bar.show(percent, `사진 올리는 중 ${Math.min(index + 1, count)}/${count}`),
            });
          } finally {
            bar.remove();
          }
        }
        const path = communityPath(id) + "/" + action + (postId ? "/" + encodeURIComponent(postId) : "");
        const result = postId ? await api(path, { method: "PUT", body: JSON.stringify(d) }) : await post(path, d);
        if (S.current?.id !== id || S.page !== "detail" || S.tab !== "access") return;
        S.community = result;
        if (action === "request") {
          // 시트는 열어 둔 채 '보낸 뒤' 화면으로 바꾼다. 시트를 닫으면(close 이벤트) 다시 그린다.
          f.insertAdjacentHTML("afterend", requestSentView());
          f.remove();
          document.querySelector(".gw-request-sent h3")?.focus();
          return;
        }
        S.communityNotice = postId ? "수정했어요." : "등록했어요.";
        render();
      } catch (err) {
        const dialog = f.closest("dialog");
        if (!dialog) throw err;
        let message = f.querySelector("[role=alert]");
        if (!message) {
          message = document.createElement("p");
          message.className = "error";
          message.setAttribute("role", "alert");
          submit.before(message);
        }
        message.textContent = err.message;
      } finally {
        submit.disabled = false;
      }
    } else if (f.id === "withdraw-form") {
      const submit = f.querySelector("[type=submit]");
      if (submit.disabled) return;
      const message = f.querySelector("[role=alert]");
      submit.disabled = true;
      message.hidden = true;
      try {
        const result = await post("/api/mobile/withdraw", { confirm: true, password: d.password, successor: d.successor });
        GorudaRuntime.token.set("");
        sessionStorage.setItem("gw_withdraw_notice", result.kakao === "pending" ? "고루다 계정을 삭제했어요. 카카오 연결 끊기는 다시 시도할 예정이에요." : "회원탈퇴를 완료했어요.");
        location.replace("/main");
      } catch (error) {
        message.textContent = error.message;
        message.hidden = false;
      } finally { submit.disabled = false; }
    } else if (f.id === "kakao-nickname-form") {
      const submit = f.querySelector("button[type=submit]");
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await post("/api/oauth/mobile-session", { role: S.role, nickname: d.nickname });
        S.token = result.token;
        S.user = result.user;
        GorudaRuntime.token.set(S.token);
        const url = new URL(location.href);
        url.searchParams.delete("oauth");
        history.replaceState(null, "", url);
        if (S.user.needsNickname) {
          S.page = "profile";
          render();
        } else if (S.user.role === "participant" && (S.pendingInvite || S.pendingQr)) {
          S.page = "join";
          await joinPendingInvite();
        } else {
          S.page = "home";
          if (S.user.role === "worker") {
            await loadGroups();
            await loadHomeActivity();
          }
          render();
        }
      } finally { submit.disabled = false; }
    } else if (f.id === "profile-form") {
      const submit = f.querySelector("button");
      submit.disabled = true;
      try {
        const result = await api("/api/mobile/profile", { method: "PUT", body: JSON.stringify({ nickname: d.nickname }) });
        S.user = result.user;
        if (S.user.role === "participant" && (S.pendingInvite || S.pendingQr)) {
          S.page = "join";
          await joinPendingInvite();
        } else {
          S.page = S.user.role === "worker" ? "groups" : "home";
          render();
        }
      } finally { submit.disabled = false; }
    } else if (f.id === "login-form" || f.id === "register-form") {
      const mode = f.id === "login-form" ? "login" : "register";
      const res = await post("/api/mobile/" + mode, {
        ...d,
        ...(mode === "register" ? { role: S.role } : {}),
      });
      S.token = res.token;
      S.user = res.user;
      GorudaRuntime.token.set(S.token);
      await loadGroups();
      if (S.user.role === "worker") await loadHomeActivity();
      S.page = (S.pendingInvite || S.pendingQr) && S.user.role === "participant" ? "join" : "home";
      render();
      void refreshProposalBadge();
      if (S.page === "join") await joinPendingInvite();
    } else if (f.id === "worker-edit-form") {
      if (S.user?.role !== "worker") throw Error("지원자만 설명을 수정할 수 있어요.");
      if (S.easyLoading || S.easySaving) return;
      const eventId = S.current.id;
      S.workerText = d.text;
      S.easyError = "";
      if (!d.text.trim()) {
        S.easyError = "쉬운 소개를 입력해 주세요.";
        render();
        return;
      }
      S.easySaving = true;
      render();
      try {
        await post("/api/worker/explanations/" + encodeURIComponent(eventId), { text: d.text });
        const verified = await api("/api/worker/explanations/" + encodeURIComponent(eventId));
        if (!verified.text?.trim()) throw Error("서버에서 저장한 설명을 확인하지 못했어요. 다시 저장해 주세요.");
        S.explanationStatus[eventId] = { loaded: true, text: verified.text.trim() };
        if (S.current?.id !== eventId || S.tab !== "edit") return;
        S.workerText = verified.text;
      } catch (err) {
        S.easyError = err.message;
        return;
      } finally {
        S.easySaving = false;
        render();
      }
      if (S.returnToChoose) {
        S.returnToChoose = false;
        S.page = "choose";
        render();
        await refreshExplanationStatus();
      } else {
        S.tab = "basic";
        render();
      }
    } else if (f.id === "goruda-keyword") {
      S.q = String(d.q || "");
      S.pageNum = 1;
      await search();
    } else if (f.id === "search-form") {
      const applyButton = e.submitter?.hasAttribute("data-apply-search") ? e.submitter : null;
      const applyLabel = applyButton?.textContent;
      if (applyButton) {
        applyButton.disabled = true;
        applyButton.textContent = "적용 중…";
      }
      try {
        if (await applySearchFilters(f) && applyButton) {
          document.getElementById("gw-search-summary")?.focus();
        }
      } finally {
        if (applyButton) {
          applyButton.disabled = false;
          applyButton.textContent = applyLabel;
        }
      }
    } else if (f.id.startsWith("gwp-") && typeof GWPlay !== "undefined") {
      await GWPlay.submit(f);
    } else if (f.id === "join-form") {
      const code = String(d.code || "").trim().toUpperCase();
      const preview = await post("/api/ut/join", {code, preview:true});
      if (preview.group) { S.joinPreview = {code,name:preview.group.name}; render(); }
      else await joinWithCode(code);
    } else if (f.dataset.guestGroup) {
      const button = f.querySelector("button");
      if (button.disabled) return;
      button.disabled = true;
      try {
        const settings = new FormData(f.closest("[data-shared-section]").querySelector("[data-shared-device]"));
        const { client } = await post("/api/play/groups/" + encodeURIComponent(f.dataset.guestGroup) + "/participants",
          { alias: d.alias, sharedOnly: true });
        S.sharedDeviceDraft = { groupId: f.dataset.guestGroup, sessionId: settings.get("sessionId"), mode: settings.get("mode"), clientId: client.id };
        S.sharedGuestAdding = null;
        await loadGroups();
        render();
      } finally {
        button.disabled = false;
      }
    } else if (f.hasAttribute("data-shared-device")) {
      const section = f.closest("[data-shared-section]");
      const button = section.querySelector(".gw-shared-go");
      if (button.disabled) return;
      const error = section.querySelector('[role="alert"]');
      button.disabled = true;
      error.hidden = true;
      try {
        const result = await post("/api/play/groups/" + encodeURIComponent(f.dataset.group) + "/shared-device", {
          clientId: d.clientId, sessionId: d.sessionId, mode: d.mode,
        });
        location.assign(result.url);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
        button.disabled = false;
      }
    } else if (f.id === "group-form") {
      if (S.user?.role !== "worker") throw Error("지원자만 그룹을 만들 수 있어요.");
      const origin = S.groupCreateOrigin || navigationOrigin();
      S.groupCreating = true;
      render();
      try {
        const group = await post("/api/ut/groups", { name: d.name });
        await loadGroups();
        S.groupId = group.id;
        openGroupCode(origin, group);
        const id = group.id;
        let qr;
        try { qr = { id, ...(await api("/api/ut/groups/" + encodeURIComponent(id) + "/qr")) }; }
        catch (err) { qr = { id, error: err.message }; }
        if (S.groupCodeOrigin === origin) S.groupQr = qr;
      } finally {
        S.groupCreating = false;
        render();
      }
    }
  } catch (err) {
    alertError(err);
  }
});
async function joinPendingInvite() {
  if ((!S.pendingInvite && !S.pendingQr) || S.user?.role !== "participant") return;
  try {
    await joinWithCode(S.pendingInvite, S.pendingQr);
  } catch (e) {
    S.page = "join";
    S.error = e.message;
    render();
  }
}
let liveRefreshing = false;
const livePending = new Set();
async function refreshLiveWorker(types) {
  if (liveRefreshing) { for (const type of types) livePending.add(type); return; }
  liveRefreshing = true;
  try {
    const worker = S.user;
    if (["sync", "proposal", "reply"].some((type) => types.has(type))) await refreshProposalBadge();
    if (S.user !== worker || worker?.role !== "worker") return;
    if (types.has("membership") || types.has("sync")) {
      const groupId = S.groupId;
      await loadGroups();
      if (S.user !== worker) return;
      if (S.groupId !== groupId && ["home", "groupMembers", "groups"].includes(S.page)) {
        if (S.page === "home") await loadHomeActivity();
        if (S.user === worker) render();
        return;
      }
      if (S.groupId === groupId && S.page === "home") {
        const count = S.groups.find((group) => group.id === groupId)?.memberCount;
        const label = app.querySelector('.gw-home-menu [data-value="groupMembers"] small');
        if (label && count != null) label.textContent = count + "명";
      }
      if (isGroupManage()) {
        const members = S.page === "groupMembers";
        const list = app.querySelector(".gw-group-members");
        const template = document.createElement("template");
        template.innerHTML = groupManageView(members);
        const next = template.content.querySelector(".gw-group-members");
        if (list && next) GorudaRuntime.reconcile(list, next.children, (node) =>
          node.querySelector("[data-id]")?.dataset.id || (node.tagName === "HR"
            ? "separator:" + node.previousElementSibling?.querySelector("[data-id]")?.dataset.id : "empty"));
        const selector = members ? "[data-group-member-actions]" : "[data-catalog-settings]";
        const actions = app.querySelector(selector);
        const fresh = template.content.querySelector(selector);
        if (!members && Boolean(actions) !== Boolean(fresh)) render();
        else if (actions && fresh && !actions.isEqualNode(fresh) &&
          !actions.contains(document.activeElement) && !actions.querySelector('[role="switch"]:disabled')) actions.replaceWith(fresh);
      }
    }
    if (S.page === "sessions") await loadSessions({ background: true });
    else if (S.page === "home" && (types.has("round") || types.has("visit") || types.has("membership") || types.has("sync") || !S.homeActivity)) {
      const homeView = app.querySelector(".gw-home");
      const groupId = S.groupId;
      await loadHomeActivity();
      if (!homeView?.isConnected || S.page !== "home" || S.groupId !== groupId || S.user !== worker) return;
      const template = document.createElement("template");
      template.innerHTML = home();
      const oldHero = homeView.querySelector(".gw-home-hero");
      const newHero = template.content.querySelector(".gw-home-hero");
      if (oldHero && newHero) {
        if (oldHero.classList.contains("is-exhibition") !== newHero.classList.contains("is-exhibition")) {
          oldHero.replaceWith(newHero);
        } else {
          for (const selector of [".gw-home-cover", ".ds-card-hero-text"]) {
            const before = oldHero.querySelector(selector);
            const after = newHero.querySelector(selector);
            if (before && after && !before.isEqualNode(after)) before.replaceWith(after);
          }
        }
      }
      const activityError = homeView.querySelector("[data-home-activity-error]");
      if (activityError) {
        const message = homeActivityError(S.homeActivityError);
        if (activityError.innerHTML !== message) activityError.innerHTML = message;
        activityError.hidden = !message;
      }
      const reply = homeView.querySelector("#gw-home-reply");
      const oldInvite = homeView.querySelector('[aria-labelledby="gw-home-invite"]');
      const newInvite = template.content.querySelector('[aria-labelledby="gw-home-invite"]');
      if (oldInvite && !newInvite) oldInvite.remove();
      else if (!oldInvite && newInvite) homeView.insertBefore(newInvite, reply);
      else if (oldInvite && newInvite && !oldInvite.isEqualNode(newInvite) &&
        !oldInvite.contains(document.activeElement)) oldInvite.replaceWith(newInvite);
      const selector = '[aria-labelledby="gw-home-vote"]';
      const before = homeView.querySelector(selector);
      const after = template.content.querySelector(selector);
      if (before && after && !before.isEqualNode(after)) {
        const oldProgress = before.querySelector("progress");
        const nextProgress = after.querySelector("progress");
        const unchangedVote = before.querySelector('[data-action="result"]')?.dataset.id === after.querySelector('[data-action="result"]')?.dataset.id;
        if (oldProgress && nextProgress && unchangedVote) {
          oldProgress.max = nextProgress.max;
          oldProgress.value = nextProgress.value;
          before.querySelector(".ds-progress-label").textContent = after.querySelector(".ds-progress-label").textContent;
        } else before.replaceWith(after);
      }
      else if (before && !after) before.remove();
      else if (after && !before) homeView.insertBefore(after, homeView.querySelector('[aria-labelledby="gw-home-invite"]') || reply);
    } else if (S.page === "home" && S.homeActivity && !S.homeActivity.visit) {
      const activity = S.homeActivity;
      const detail = await api("/api/play/sessions/" + encodeURIComponent(activity.id));
      if (S.page !== "home" || S.homeActivity !== activity || S.user !== worker) return;
      const count = activity.responded = detail.cases?.responded ?? activity.responded;
      const total = activity.invited = detail.cases?.invited ?? activity.invited;
      const label = app.querySelector(".gw-home-part .ds-progress-label");
      const progress = app.querySelector(".gw-home-progress");
      if (label) label.textContent = `${total}명 중 ${count}명 참여`;
      if (progress) { progress.max = Math.max(1, total); progress.value = count; }
    } else if (S.page === "resultDetail" && S.results && app.querySelector(".wire-results, .wire-person-identity")) {
      const current = S.results;
      const next = await api("/api/ut/results/" + encodeURIComponent(current.id));
      if (S.page !== "resultDetail" || S.results !== current) return;
      await GWPlay.refreshDisplayedResult(next, current);
    }
  } catch {
    // Keep the existing view during a transient disconnect.
  } finally {
    liveRefreshing = false;
    if (livePending.size) {
      const pending = new Set(livePending);
      livePending.clear();
      void refreshLiveWorker(pending);
    }
  }
}

const mainLive = GorudaRuntime.live("/api/live/main", {
  enabled: () => S.user?.role === "worker" && Boolean(S.token),
  bearer: () => S.token,
  refresh: refreshLiveWorker,
  unauthorized: () => void api("/api/mobile/me").catch(() => {}),
});

const screenKeys = ["page", "groupId", "groupManageOrigin", "current", "tab", "results", "resultMode",
  "sessionFilter", "returnToChoose", "detailFromResults", "detailFromHistory", "q", "region", "exhibitionStatus",
  "searchSort", "facilities", "visitStart", "visitEnd", "pageNum", "events", "total"];
const screens = new Map();
const screenDocument = performance.timeOrigin;
let screenIndex = 0;
let activeScreen;
let restoringScreen = false;
function rememberScreen() {
  if (!S.user) { screens.clear(); activeScreen = undefined; return; }
  const identity = [S.page, S.page === "detail" ? S.current?.id : S.page === "resultDetail" ? S.results?.id : isGroupManage() ? S.groupId : ""].join(":");
  const old = screens.get(activeScreen);
  if (!restoringScreen && old?.identity !== identity) {
    activeScreen = ++screenIndex;
    const method = old ? "pushState" : "replaceState";
    const url = new URL(location.href);
    const mainViews = { home: "", groups: "#groups", search: "#exhibitions", sessions: "#votes", profile: "#profile" };
    if (S.user.role === "worker") {
      if (Object.hasOwn(mainViews, S.page)) url.hash = mainViews[S.page];
      else if (S.page === "detail" && S.current?.id) url.hash = "exhibition=" + encodeURIComponent(S.current.id);
      else if (S.page === "resultDetail" && /^[0-9a-f-]{36}$/i.test(S.results?.id || ""))
        url.hash = "result=" + encodeURIComponent(S.results.id);
      else if (isGroupManage() && S.groupId)
        url.hash = (S.page === "groupMembers" ? "group-members=" : "group-settings=") + encodeURIComponent(S.groupId);
    }
    history[method]({ gorudaScreen: activeScreen, gorudaDocument: screenDocument }, "", url);
  }
  const state = Object.fromEntries(screenKeys.map((key) => [key, S[key]]));
  screens.set(activeScreen, { identity, state, scroll: old?.identity === identity ? old.scroll : 0 });
  if (screens.size > 60) screens.delete(screens.keys().next().value);
}
window.addEventListener("scroll", () => {
  const entry = screens.get(activeScreen);
  if (entry && !restoringScreen) entry.scroll = window.scrollY;
}, { passive: true });
window.addEventListener("popstate", (event) => {
  const index = event.state?.gorudaScreen;
  if (S.user && index && event.state.gorudaDocument !== screenDocument) {
    location.reload();
    return;
  }
  const entry = screens.get(index);
  if (!S.user || !entry) return;
  activeScreen = index;
  restoringScreen = true;
  Object.assign(S, entry.state, { error: "", searchLoading: false });
  render();
  if (S.page === "search" && !S.events.length) void search({ keepResults: true });
  requestAnimationFrame(() => {
    window.scrollTo(0, entry.scroll);
    restoringScreen = false;
  });
});
window.addEventListener("storage", (event) => {
  if ((event.key === "gw_token" || event.key === null) && GorudaRuntime.token.get() !== S.token)
    location.reload();
});

(async () => {
  const withdrawn = sessionStorage.getItem("gw_withdraw_notice");
  if (withdrawn) { S.error = withdrawn; sessionStorage.removeItem("gw_withdraw_notice"); }
  const oauthError = initialQuery.get("oauth_error");
  if (initialQuery.get("oauth") === "complete" || oauthError) {
    const clean = new URL(location.href);
    for (const key of ["oauth", "oauth_error", "role"]) clean.searchParams.delete(key);
    history.replaceState(null, "", clean);
    const role = initialQuery.get("role");
    if (role === "worker" || role === "participant") {
      S.role = role;
      S.page = "signup-form";
    }
    if (oauthError === "signup_required") {
      S.page = "signup-role";
      S.error = "처음 이용한다면 역할을 고른 뒤 같은 소셜 계정으로 가입해 주세요.";
    } else if (oauthError) {
      S.error = oauthError === "unconfigured"
        ? "이 소셜 로그인은 아직 설정되지 않았어요."
        : oauthError === "rate_limited" ? "카카오 로그인 요청이 많아요. 5분 뒤 다시 시도해 주세요."
        : "소셜 로그인을 완료하지 못했어요. 다시 시도해 주세요.";
    } else {
      try {
        const result = await post("/api/oauth/mobile-session", {});
        if (result.needsRole) {
          S.role = "participant";
          S.page = "kakao-role";
          clean.searchParams.set("oauth", "complete");
          history.replaceState(null, "", clean);
          render();
          return;
        }
        S.token = result.token;
        S.user = result.user;
        GorudaRuntime.token.set(S.token);
        S.page = (S.pendingInvite || S.pendingQr) && S.user.role === "participant" ? "join" : "home";
      } catch (error) {
        S.error = error.message;
      }
    }
  }
  if (S.token && !S.user) {
    try {
      const d = await api("/api/mobile/me");
      S.user = d.user;
      S.page = (S.pendingInvite || S.pendingQr) && S.user.role === "participant" ? "join" : "home";
    } catch (error) {
      if (error.status !== 401) S.error = error.message;
    }
  }
  if (S.user?.role === "participant" && location.hash === "#join") {
    S.page = "join";
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (S.user?.role === "worker" && location.hash === "#groups") S.page = "groups";
  const groupManageLink = /^#group-(members|settings)=([0-9a-f-]{36})$/i.exec(location.hash);
  if (S.user?.role === "worker" && groupManageLink) {
    S.page = groupManageLink[1] === "members" ? "groupMembers" : "groupSettings";
    S.groupId = groupManageLink[2];
  }
  if (S.user?.role === "worker" && location.hash === "#votes") S.page = "sessions";
  const exhibitionLink = /^#exhibition=([^&]{1,600})$/.exec(location.hash);
  if (S.user?.role === "worker" && exhibitionLink) {
    try {
      const id = decodeURIComponent(exhibitionLink[1]);
      S.current = await api(catalogPath() + "/" + encodeURIComponent(id));
      S.details[id] = S.current;
      S.page = "detail";
    } catch (error) {
      if (S.user) S.page = "search";
      S.error = error.message;
    }
  }
  const sharedResult = /^#result=([0-9a-f-]{36})$/.exec(location.hash);
  if (S.user?.role === "worker" && sharedResult) {
    try {
      await openResult(sharedResult[1]);
    } catch (error) {
      S.page = "sessions";
      S.error = error.message;
    }
  }
  const withdrawalReturn = initialQuery.get("withdraw") === "1";
  const priorWithdrawalUser = withdrawalReturn ? sessionStorage.getItem("gw_withdraw_user") : null;
  if (withdrawalReturn) sessionStorage.removeItem("gw_withdraw_user");
  if (S.user && (location.hash === "#withdraw" || withdrawalReturn)) {
    S.page = "withdraw";
    history.replaceState(null, "", location.pathname + location.search);
    render();
    if (!withdrawalReturn || (!oauthError && priorWithdrawalUser === S.user.id)) openWithdrawal();
    else {
      sessionStorage.setItem("gw_withdraw_notice", oauthError ? S.error : "탈퇴하려는 카카오 계정으로 로그인했는지 확인해 주세요.");
      location.replace("/main");
    }
    return;
  }
  if (S.user?.needsNickname || (S.user && location.hash === "#profile")) {
    S.page = "profile";
    render();
    return;
  }
  if (S.user?.role === "worker" && isGroupManage()) await reloadGroupManage();
  else if (S.user) await loadGroups();
  if (S.user?.role === "worker" && S.page === "home") await loadHomeActivity();
  if (S.user?.role === "worker") void refreshProposalBadge();
  if ((S.user?.role === "worker" || S.user?.role === "participant" && S.canBrowseExhibitions) && location.hash === "#exhibitions") {
    await search();
  }
  render();
  if (S.user && (S.pendingInvite || S.pendingQr) && S.user.role === "participant") await joinPendingInvite();
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost"))
    navigator.serviceWorker.register("/ut-sw.js").catch(() => {});
})();

app.addEventListener("change", (e) => {
  if (e.target?.id === "goruda-home-group") { S.groupId = e.target.value; void loadHomeActivity().then(() => { if (S.page === "home") render(); }); return; }
  const facilityFilters = e.target.closest(".gw-catalog-facilities");
  if (e.target.name === "facility" && facilityFilters) {
    const inputs = [...facilityFilters.querySelectorAll('input[name="facility"]')];
    S.facilities = inputs.filter(input => input.checked).map(input => input.value);
    for (const input of inputs) input.defaultChecked = input.checked;
    S.pageNum = 1;
    void search({ keepResults: true });
    return;
  }
  if (e.target?.name === "sort" && e.target.form?.id === "search-form") {
    S.searchSort = e.target.value;
    S.pageNum = 1;
    const menu = e.target.closest(".goruda-sort");
    menu.querySelector("[data-sort-label]").textContent = catalogSortLabel(S.searchSort);
    menu.open = false;
    menu.querySelector("summary").focus({ preventScroll: true });
    void search({ keepResults: true });
    return;
  }
  if (e.target?.id === "catalog-group") {
    S.catalogGroupId = e.target.value;
    S.proposalNoticeEvent = null;
    S.events = [];
    void search();
  }
  if (e.target?.id === "gw-duration") S.durationMinutes = Number(e.target.value) || 1440;
  const shared = e.target.form?.closest("[data-shared-device]");
  if (shared) {
    const { sessionId, clientId, mode } = Object.fromEntries(new FormData(shared));
    const group = S.groups.find((item) => item.id === shared.dataset.group);
    const member = group?.members.find((item) => item.guestClientId === clientId);
    const section = shared.closest("[data-shared-section]");
    section.querySelector(".gw-shared-go").disabled = !sessionId || !member;
    S.sharedDeviceDraft = { groupId: shared.dataset.group, sessionId, clientId, mode };
    section.querySelector('[role="alert"]').hidden = true;
  }
  if (e.target?.id === "gw-group") {
    S.groupId = e.target.value;
    S.recipientIds = [];
    render();
  }
  if (e.target?.name === "wire-recipient" || e.target?.name === "wire-recipient-all") {
    const sheet = e.target.closest(".wire-recipient-sheet");
    const all = sheet.querySelector('[name="wire-recipient-all"]');
    const recipients = [...sheet.querySelectorAll('[name="wire-recipient"]')];
    if (e.target === all) recipients.forEach((input) => { input.checked = all.checked; });
    S.recipientIds = recipients.filter((input) => input.checked).map((input) => input.value);
    all.checked = recipients.every((input) => input.checked);
    document.querySelector(".wire-send").disabled = S.creating || S.statusLoading || !S.recipientIds.length || S.selected.some((id) => !explanationState(id).text);
  }
});


// 사진 올리기 진행률 막대. anchor 바로 뒤에 붙였다가 끝나면 뗀다.
function uploadProgress(anchor) {
  let box = null;
  return {
    show(percent, label) {
      if (!box) {
        box = document.createElement("div");
        box.className = "gw-upload-progress";
        box.setAttribute("role", "status");
        box.innerHTML = '<span></span><progress max="100" value="0"></progress>';
        anchor?.after(box);
      }
      box.querySelector("span").textContent = `${label} (${percent}%)`;
      box.querySelector("progress").value = percent;
    },
    remove() { box?.remove(); },
  };
}

async function resizePhoto(file, maxCharacters = 1250000) {
  if (!file || !file.size) throw Error("빈 파일이에요. 다른 사진을 선택해 주세요.");
  const allowed = ["image/jpeg", "image/png", "image/webp"];
  const ext = (file.name || "").split(".").pop().toLowerCase();
  if (!allowed.includes(file.type) && !["jpg", "jpeg", "png", "webp"].includes(ext))
    throw Error("JPG, PNG, WEBP 파일을 선택해 주세요.");
  let picture,
    bitmap = false,
    objectUrl = "";
  try {
    if (typeof createImageBitmap === "function") {
      try {
        picture = await createImageBitmap(file);
        bitmap = true;
      } catch (e) {
        /* use img fallback */
      }
    }
    if (!picture) {
      objectUrl = URL.createObjectURL(file);
      picture = new Image();
      await new Promise((resolve, reject) => {
        picture.onload = resolve;
        picture.onerror = () =>
          reject(
            Error("이미지 내용을 해석하지 못했어요. 파일이 손상됐거나 브라우저에서 지원하지 않는 인코딩일 수 있어요."),
          );
        picture.src = objectUrl;
      });
    }
    const w = picture.width,
      h = picture.height;
    if (!w || !h) throw Error("사진의 가로·세로 크기를 읽지 못했어요.");
    const scale = Math.min(1, 1000 / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("브라우저에서 사진 변환 기능을 사용할 수 없어요.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
    let quality = 0.76,
      output = canvas.toDataURL("image/jpeg", quality);
    while (output.length > Math.min(1100000, maxCharacters) && quality > 0.35) {
      quality -= 0.1;
      output = canvas.toDataURL("image/jpeg", quality);
    }
    if (output.length > maxCharacters) throw Error("변환 후에도 사진 용량이 커요. 더 작은 사진을 선택해 주세요.");
    return output;
  } finally {
    if (bitmap && picture?.close) picture.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

document.addEventListener("click", (event) => {
  const menu = app.querySelector(".goruda-sort[open]");
  if (menu && !menu.contains(event.target)) menu.open = false;
});
app.addEventListener("keydown", (event) => {
  const menu = event.target.closest(".goruda-sort[open]");
  if (menu && event.key === "Escape") {
    menu.open = false;
    menu.querySelector("summary").focus({ preventScroll: true });
  }
});
