"use strict";

// ========================================
// 1. 기본 설정
// ========================================

// HTML 요소 가져오기
const $ = (id) => document.getElementById(id);
const officialSourceEditor = $("officialSourceEditor");

// 현재 선택한 전시 ID
let current = null;

// 전시정보 필드 이름
const names = {
  title: "전시 제목",
  venue: "전시 장소",
  address: "주소",
  start: "시작일",
  end: "종료일",
  price: "관람료",
  image: "대표 이미지 URL",
  poster: "포스터 URL",
  thumbnail: "썸네일 URL",
  url: "전시 홈페이지 URL",
  placeUrl: "장소 홈페이지 URL",
  genre: "분야",
  region: "지역",
};

const eventFieldGroups = [
  ["기본 정보", ["title", "genre", "region", "start", "end", "price"]],
  ["장소", ["venue", "address"]],
  ["이미지 및 링크", ["image", "placeUrl", "poster", "thumbnail", "url"]],
];

// ========================================
// 2. 알림 메시지
// ========================================

function notice(message, error = false) {
  const element = $("notice");

  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("error", error);
}

// ========================================
// 3. 관리자 API 요청
// ========================================

async function api(path, options = {}) {
  const response = await fetch("/api/super-admin/" + path, {
    credentials: "same-origin",
    ...options,

    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),

      ...(options.headers || {}),
    },
  });

  const data = await response.json();

  if (!response.ok) {
    throw Error(data.error || "요청 실패");
  }

  return data;
}

// ========================================
// 4. 관리자 로그인 상태 확인
// ========================================

async function refresh() {
  try {
    const me = await api("me");

    $("login").hidden = me.authenticated;
    $("panel").hidden = !me.authenticated;
    $("logoutBtn").hidden = !me.authenticated;
    $("organizationAdmin").hidden = !me.authenticated;
    if (me.authenticated) await Promise.all([loadAccessRequests(), loadRecheckStatus()]);
  } catch (error) {
    notice(error.message);
  }
}

async function loadOrganizations() {
  const data = await api("organizations");
  for (const id of ["organizationMember", "organizationGroup"]) {
    const form = $(id);
    form.elements.organizationId.replaceChildren(...data.items.map((org) => new Option(org.name, org.id)));
  }
  $("organizationMember").elements.userId.replaceChildren(...data.accounts.map((account) =>
    new Option(account.nickname + " (" + account.username + ")", account.id)));
  $("organizationGroup").elements.groupId.replaceChildren(...data.groups.map((group) =>
    new Option(group.name + (group.organization_id ? " · 기관 배정됨" : ""), group.id)));
}
$("organizationAdmin").addEventListener("toggle", async () => {
  if (!$("organizationAdmin").open) return;
  try { await loadOrganizations(); }
  catch (error) { $("organizationNotice").textContent = error.message; }
});
for (const [id, action] of Object.entries({ organizationCreate: "create", organizationMember: "member", organizationGroup: "group" })) {
  $(id).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    try {
      await api("organizations", { method: "POST", body: JSON.stringify({ ...values, action, active: !!values.active }) });
      await loadOrganizations();
      $("organizationNotice").textContent = "저장했어요.";
    } catch (error) { $("organizationNotice").textContent = error.message; }
  });
}

let recheckTimer;
function showRecheckStatus(state) {
  clearTimeout(recheckTimer);
  $("recheckExhibitions").disabled = state.running;
  $("recheckStatus").textContent = state.lastRun
    ? `${state.running ? "확인 중" : state.lastError ? "확인 중 오류" : "확인 완료"} · ${state.processed + state.skipped}/${state.total}건 · 관리자 편집 ${state.skipped}건 제외 · 공식 원문 ${state.found}건 · 확인 필요 ${state.review}건 · 네이버 호출 ${state.apiCalls}회`
    : "";
  if (state.running) recheckTimer = setTimeout(loadRecheckStatus, 2000);
}

async function loadRecheckStatus() {
  if ($("panel").hidden) return;
  try {
    showRecheckStatus(await api("naver/recheck"));
  } catch (error) {
    $("recheckExhibitions").disabled = false;
    $("recheckStatus").textContent = error.message;
  }
}

$("recheckExhibitions").onclick = async () => {
  $("recheckExhibitions").disabled = true;
  try {
    showRecheckStatus(await api("naver/recheck", { method: "POST" }));
  } catch (error) {
    $("recheckExhibitions").disabled = false;
    $("recheckStatus").textContent = error.message;
  }
};

async function loadAccessRequests() {
  const data = await api("accessibility-requests");
  if ($("panel").hidden) return;
  const count = $("accessRequestCount");
  count.hidden = !data.total;
  count.textContent = data.total || "";
  const list = $("accessRequestList");
  const visibleIds = data.items.map((request) => request.id).join(",");
  if (list.dataset.requestIds === visibleIds) return;
  list.dataset.requestIds = visibleIds;
  list.replaceChildren();
  if (!data.total) {
    list.textContent = "처리할 요청이 없습니다.";
    return;
  }
  for (const request of data.items) {
    const card = document.createElement("article");
    card.className = "source-candidate";
    const heading = document.createElement("strong");
    heading.textContent = `${request.title || request.event_id} · ${request.label}`;
    const description = document.createElement("p");
    description.textContent = `${accessibilityLabels[request.requested_status]}로 수정 요청 · ${request.body}`;
    const open = document.createElement("button");
    open.className = "btn secondary";
    open.type = "button";
    open.textContent = "전시 열기";
    open.onclick = () => openEvent(request.event_id);
    const apply = document.createElement("button");
    apply.className = "btn primary";
    apply.type = "button";
    apply.textContent = "요청대로 수정";
    apply.onclick = async () => {
      if (!confirm(`${request.label}을(를) ${accessibilityLabels[request.requested_status]}으로 수정할까요?`)) return;
      apply.disabled = true;
      try {
        const result = await api("accessibility/" + encodeURIComponent(request.event_id), {
          method: "PUT",
          body: JSON.stringify({ requestId: request.id, values: { [request.field]: request.requested_status } }),
        });
        if (current === request.event_id) renderAccessibilityEditor(result.accessibility);
        await loadAccessRequests();
        await listEvents();
      } catch (error) {
        notice(error.message, true);
      } finally {
        apply.disabled = false;
      }
    };
    const actions = document.createElement("div");
    actions.className = "actions";
    const reject = document.createElement("button");
    reject.className = "btn secondary";
    reject.type = "button";
    reject.textContent = "반려";
    reject.onclick = async () => {
      if (!confirm("이 요청을 반려할까요? 현재 접근성 정보는 유지됩니다.")) return;
      reject.disabled = true;
      apply.disabled = true;
      try {
        await api("accessibility-requests/" + encodeURIComponent(request.id) + "/reject", { method: "POST" });
        await loadAccessRequests();
        notice("요청을 반려했습니다.");
      } catch (error) {
        notice(error.message, true);
      } finally {
        reject.disabled = false;
        apply.disabled = false;
      }
    };
    actions.append(open, apply, reject);
    card.append(heading, description, actions);
    list.append(card);
  }
}

// ========================================
// 5. 관리자 로그인
// ========================================

$("loginBtn").onclick = async () => {
  try {
    await api("login", {
      method: "POST",

      body: JSON.stringify({
        username: $("username").value,
        password: $("password").value,
      }),
    });

    // 로그인 성공 후 비밀번호 입력창 초기화
    $("password").value = "";

    await refresh();
    await listEvents();
  } catch (error) {
    notice(error.message);
  }
};

// ========================================
// 6. 관리자 로그아웃
// ========================================

$("logoutBtn").onclick = async () => {
  try {
    await api("logout", {
      method: "POST",
      body: "{}",
    });

    current = null;

    $("editor").hidden = true;

    await refresh();

    notice("로그아웃되었습니다.");
  } catch (error) {
    notice(error.message);
  }
};

// ========================================
// 7. 전시 목록 상태 관리
// ========================================

let page = 1;
let total = 0;
let query = "";
let eventStatus = "ongoing";
let listRequest = 0;

// ========================================
// 8. 이미지 URL 유효성 검사
// ========================================

function safeImage(src) {
  try {
    const url = new URL(src, location.href);

    if (["http:", "https:"].includes(url.protocol)) {
      return url.href;
    }

    return "";
  } catch {
    return "";
  }
}

// ========================================
// 9. 전시 목록 불러오기
// ========================================

async function listEvents() {
  const request = ++listRequest;
  const status = eventStatus;
  try {
    const data = await api("events?" + new URLSearchParams({ q: query, page: String(page), status }));
    if (request !== listRequest) return;
    if (data.status !== status) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "서버에서 전시 상태 필터를 적용하지 않았습니다. 고루다 서버를 최신 코드로 다시 실행해 주세요.";
      $("results").replaceChildren(empty);
      $("resultCount").textContent = "";
      $("pageInfo").textContent = "";
      $("prevBtn").disabled = $("nextBtn").disabled = true;
      total = 0;
      return;
    }

    total = data.total;

    // 기존 검색 결과 초기화
    $("results").replaceChildren();

    // 전체 검색 결과 수
    $("resultCount").textContent = total + "건";

    // 페이지 정보
    $("pageInfo").textContent = page + " / " + Math.max(1, Math.ceil(total / data.pageSize));

    // 이전 / 다음 버튼 활성화
    $("prevBtn").disabled = page <= 1;
    $("nextBtn").disabled = page * data.pageSize >= total;

    // 전시 목록 생성
    for (const item of data.items) {
      const button = document.createElement("button");
      button.className = "event-item";
      button.classList.toggle("selected", current === item.id);

      // ----------------------------
      // 전시 대표 이미지
      // ----------------------------

      const image = document.createElement("img");

      image.className = "event-thumb";
      image.alt = "";
      image.loading = "lazy";

      const imageUrl = safeImage(item.image);

      const icon = document.createElement("span");
      icon.className = "event-icon";
      icon.textContent = "🖼️";

      if (imageUrl) {
        image.src = imageUrl;

        image.onerror = () => {
          image.replaceWith(document.createTextNode("🖼️"));
        };

        button.append(image);
      } else {
        button.append(icon);
      }

      // ----------------------------
      // 전시 제목 및 ID
      // ----------------------------

      const copy = document.createElement("span");
      copy.className = "event-copy";

      const name = document.createElement("strong");
      name.textContent = item.title;
      if (item.hasAccessibility) {
        const check = document.createElement("span");
        check.className = "event-accessibility-check";
        check.textContent = "✓";
        check.title = "배리어프리 정보 연결됨";
        check.setAttribute("role", "img");
        check.setAttribute("aria-label", check.title);
        name.append(" ", check);
      }

      const id = document.createElement("small");
      id.textContent = item.id;

      copy.append(name, id);
      button.append(copy);

      // ----------------------------
      // 전시 선택
      // ----------------------------

      button.onclick = () => {
        document.querySelectorAll(".event-item").forEach((element) => {
          element.classList.remove("selected");
        });

        button.classList.add("selected");

        openEvent(item.id);
      };

      $("results").append(button);
    }

    // 검색 결과가 없는 경우
    if (!data.items.length) {
      const empty = document.createElement("div");

      empty.className = "empty";
      empty.textContent = "표시할 전시가 없어요.";

      $("results").append(empty);
    }
  } catch (error) {
    if (request === listRequest) notice(error.message, true);
  }
}

// ========================================
// 10. 전시 검색
// ========================================

$("searchBtn").onclick = () => {
  query = $("search").value.trim();
  page = 1;

  listEvents();
};

// ========================================
// 11. 전체 전시 보기
// ========================================

$("allBtn").onclick = () => {
  $("search").value = "";

  query = "";
  page = 1;
  setEventStatus("");

  listEvents();
};

function setEventStatus(status) {
  eventStatus = status;
  for (const button of $("eventStatusFilters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.status === status));
  }
}

$("eventStatusFilters").onclick = (event) => {
  const button = event.target.closest("button[data-status]");
  if (!button) return;
  setEventStatus(button.dataset.status);
  query = $("search").value.trim();
  page = 1;
  listEvents();
};

// ========================================
// 12. 페이지 이동
// ========================================

// 이전 페이지
$("prevBtn").onclick = () => {
  if (page > 1) {
    page--;
    listEvents();
  }
};

// 다음 페이지
$("nextBtn").onclick = () => {
  if (page * 30 < total) {
    page++;
    listEvents();
  }
};

// ========================================
// 13. 전시정보 수정 화면 열기
// ========================================

let unavailableEventUrls = [];
let eventSearchUrl = "";

function navigationUrl(value) {
  try {
    const url = new URL(String(value || "").replace(/&(?:amp|#0*38|#x0*26);/giu, "&"));
    if (!["http:", "https:"].includes(url.protocol)) return "";
    const archivist = /^(?:www\.)?archivist\.kr$/iu.test(url.hostname);
    return archivist || unavailableEventUrls.includes(url.href) ? eventSearchUrl : url.href;
  } catch {
    return "";
  }
}

function addSearchFallback(input) {
  const link = document.createElement("a");
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "네이버에서 검색 ↗";
  const update = () => {
    link.hidden = !eventSearchUrl || navigationUrl(input.value) !== eventSearchUrl;
    if (!link.hidden) link.href = eventSearchUrl;
  };
  input.addEventListener("input", update);
  input.parentElement.append(link);
  update();
  return update;
}

const updateOfficialSearchFallback = addSearchFallback($("officialUrl"));

async function openEvent(id) {
  try {
    const data = await api("event/" + encodeURIComponent(id));

    current = id;
    unavailableEventUrls = data.unavailableUrls || [];
    const query = [data.fields.title?.value, data.fields.venue?.value].filter(Boolean).join(" ");
    eventSearchUrl = query ? "https://search.naver.com/search.naver?query=" + encodeURIComponent(query) : "";
    $("naverCandidates").replaceChildren();
    $("officialUrl").defaultValue = data.fields.eventUrl?.value || data.fields.url?.value || "";
    $("officialUrl").value = $("officialUrl").defaultValue;
    updateOfficialSearchFallback();
    $("officialText").defaultValue = data.fields.description?.value || "";
    $("officialText").value = $("officialText").defaultValue;
    renderAccessibilityEditor(data.accessibility);

    // 수정할 전시 제목
    $("selected").textContent = "수정: " + (data.fields.title?.value || id);

    $("fields").replaceChildren();
    renderEventFields(Object.fromEntries(Object.entries(data.fields).map(([key, field]) => [key, field?.value])));
    loadNaverStatus(id);

    // 수정 화면 표시
    $("editor").hidden = false;

    notice("전시정보를 불러왔습니다.");

    // 수정 화면으로 스크롤
    $("editor").scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  } catch (error) {
    notice(error.message);
  }
}

function renderEventFields(newValues = {}) {
  const container = $("fields");
  const existing = new Map([...container.querySelectorAll("[data-field]")].map((input) => [input.dataset.field, input]));
  const groups = [];
  for (const [heading, keys] of eventFieldGroups) {
    const group = document.createElement("fieldset");
    group.className = "event-field-group";
    const legend = document.createElement("legend");
    legend.textContent = heading;
    const grid = document.createElement("div");
    grid.className = "form-grid";
    for (const key of keys) {
      const previous = existing.get(key);
      if (previous && (previous.value.trim() || previous.value !== previous.defaultValue)) {
        grid.append(previous.parentElement);
        continue;
      }
      const value = String(newValues[key] ?? "");
      if (!value.trim()) continue;
      const label = document.createElement("label");
      label.className = ["title", "price"].includes(key) ? "field full" : "field";
      label.textContent = names[key];
      const input = document.createElement("input");
      input.dataset.field = key;
      if (key === "start" || key === "end") {
        input.type = "date";
        input.value = value;
        if (input.value !== value) input.type = "text";
      }
      input.defaultValue = value;
      input.value = value;
      label.append(input);
      if (key === "placeUrl" || key === "eventUrl" || key === "url") addSearchFallback(input);
      grid.append(label);
    }
    if (keys.includes("title")) grid.append(officialSourceEditor);
    if (grid.childElementCount) {
      group.append(legend, grid);
      groups.push(group);
    }
  }
  container.replaceChildren(...groups);
  updatePreview();
}

const accessibilityLabels = { AVAILABLE: "가능", UNAVAILABLE: "불가", UNKNOWN: "미확인" };
const accessibilityPreviewLabels = { AVAILABLE: "이용 가능", UNAVAILABLE: "이용 불가", UNKNOWN: "확인 필요" };

function updateAccessibilityPreview() {
  const rows = [...$("accessibilityFields").querySelectorAll("select")].map((select) => {
    const item = document.createElement("li");
    item.textContent = `${select.dataset.label} · ${accessibilityPreviewLabels[select.value]}`;
    return item;
  });
  $("accessibilityPreview").replaceChildren(...rows);
}

function renderAccessibilityEditor(accessibility) {
  const rows = Object.entries(accessibility.items).map(([key, item]) => {
    const label = document.createElement("label");
    const select = document.createElement("select");
    label.className = "field";
    select.name = key;
    select.dataset.label = item.label;
    for (const [value, text] of Object.entries(accessibilityLabels)) select.add(new Option(text, value));
    select.value = item.status;
    select.dataset.saved = select.value;
    const caption = document.createElement("span");
    caption.textContent = item.label;
    label.append(caption, select);
    return label;
  });
  $("accessibilityFields").replaceChildren(...rows);
  $("accessibilityStatus").textContent = "";
  updateAccessibilityPreview();
}

$("accessibilityForm").addEventListener("change", () => {
  updateAccessibilityPreview();
  $("accessibilityStatus").textContent = "저장 전 미리보기";
});

$("accessibilityForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!current) return;
  const id = current;
  const button = event.currentTarget.querySelector("button");
  const fields = [...$("accessibilityFields").querySelectorAll("select:not(:disabled)")];
  const values = Object.fromEntries(fields.filter((field) => field.value !== field.dataset.saved)
    .map((field) => [field.name, field.value]));
  if (!Object.keys(values).length) {
    $("accessibilityStatus").textContent = "변경된 항목이 없습니다.";
    return;
  }
  button.disabled = true;
  for (const field of fields) field.disabled = true;
  try {
    const data = await api("accessibility/" + encodeURIComponent(id), {
      method: "PUT",
      body: JSON.stringify({ values }),
    });
    if (current !== id || !fields[0].isConnected) return;
    renderAccessibilityEditor(data.accessibility);
    $("accessibilityStatus").textContent = "접근성 정보를 저장했습니다.";
    await loadAccessRequests();
    await listEvents();
  } catch (error) {
    if (current === id && fields[0].isConnected) $("accessibilityStatus").textContent = error.message;
  } finally {
    button.disabled = false;
    for (const field of fields) field.disabled = false;
  }
});

// ========================================
// 14. 전시 대표 사진 미리보기
// ========================================

function updatePreview() {
  const fields = $("fields");

  // 이미지 관련 필드에서 유효한 URL 찾기
  const source = ["image", "poster", "thumbnail"]
    .map((key) => {
      return fields.querySelector('[data-field="' + key + '"]')?.value;
    })
    .find((value) => safeImage(value));

  const image = $("previewImage");

  image.hidden = !source;
  $("previewEmpty").hidden = !!source;

  if (source) {
    image.src = safeImage(source);
  } else {
    image.removeAttribute("src");
  }
}

// ========================================
// 15. 이미지 URL 수정 시 미리보기 갱신
// ========================================

$("fields").addEventListener("input", (event) => {
  const field = event.target.dataset.field;

  if (["image", "poster", "thumbnail"].includes(field)) {
    updatePreview();
  }
});

// ========================================
// 16. 전시정보 저장
// ========================================

$("saveBtn").onclick = async () => {
  // 선택된 전시가 없으면 종료
  if (!current) {
    return;
  }

  const id = current;
  const edited = [...$("fields").querySelectorAll("[data-field]")].filter((input) => input.value !== input.defaultValue);
  const values = Object.fromEntries(edited.map((input) => [input.dataset.field, input.value]));
  if (!edited.length) return notice("변경된 항목이 없습니다.");
  if (!confirm("전시 기본정보를 수정하시겠습니까?")) return;

  try {
    await api("event/" + encodeURIComponent(id), {
      method: "PUT",
      body: JSON.stringify({ values }),
    });
    if (current !== id || !edited[0].isConnected) return;
    for (const input of edited) input.defaultValue = values[input.dataset.field];
    renderEventFields();

    notice("저장되었습니다. 일반 전시 화면을 새로고침하여 확인하세요.");

    // 목록 새로고침
    await listEvents();
  } catch (error) {
    notice(error.message);
  }
};

// ========================================
// 17. 전시 수정 화면 닫기
// ========================================

$("cancelBtn").onclick = () => {
  $("editor").hidden = true;
  current = null;
};

// ========================================
// 18. Enter 키 이벤트
// ========================================

// 검색창에서 Enter → 검색 실행
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    $("searchBtn").click();
  }
});

// 비밀번호 입력창에서 Enter → 로그인 실행
$("password").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    $("loginBtn").click();
  }
});

// ========================================
// 19. 페이지 최초 실행
// ========================================

refresh().then(() => {
  // 이미 로그인된 관리자라면 목록 불러오기
  if (!$("panel").hidden) {
    listEvents();
  }
});
setInterval(() => {
  if (!$("panel").hidden) loadAccessRequests().catch(() => {});
}, 15000);

// 네이버 검색 후보와 사람이 검증한 공식 원문을 별도로 보관합니다.
async function loadNaverStatus(id) {
  try {
    const [status, detail] = await Promise.all([api("naver/status"), api("naver/event/" + encodeURIComponent(id))]);
    if (current !== id) return;
    $("naverStatus").textContent =
      `API ${status.configured ? "설정됨" : "미설정"} · 오늘 네이버 검색 ${status.used}회 · 공식 원문 승인 ${status.approved}건` +
      (detail.search
        ? ` · 이 전시: ${detail.search.status}${detail.search.stale ? " (정보 변경됨)" : ""}`
        : " · 이 전시: 미검색");
    showCandidates(detail.search?.candidates || []);
    const source = detail.approved || detail.draft;
    if (source) {
      for (const [key, value] of [["officialUrl", source.source_url], ["officialText", source.original]]) {
        const input = $(key);
        if (input.value !== input.defaultValue) continue;
        input.defaultValue = value || "";
        input.value = input.defaultValue;
      }
      updateOfficialSearchFallback();
      if (!detail.approved) $("naverStatus").textContent += " · 추출한 원문 승인 대기";
    }
  } catch (e) {
    notice(e.message, true);
  }
}
function showCandidates(candidates) {
  const container = $("naverCandidates");
  container.replaceChildren();
  if (!candidates.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "저장된 검색 후보가 없습니다.";
    container.append(p);
    return;
  }
  for (const candidate of candidates) {
    const item = document.createElement("div");
    item.className = "source-candidate";
    const a = document.createElement("a");
    const href = navigationUrl(candidate.url);
    if (href) a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = href && href === eventSearchUrl ? "네이버에서 검색 ↗" : candidate.title || candidate.url;
    const p = document.createElement("p");
    p.textContent = candidate.snippet || "";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "btn secondary";
    b.textContent = "출처 URL 선택";
    b.onclick = () => {
      $("officialUrl").value = candidate.url;
      updateOfficialSearchFallback();
      $("officialUrl").focus();
    };
    item.append(a, p, b);
    container.append(item);
  }
}
async function runNaver(force) {
  if (!current) return;
  const id = current,
    btn = $(force ? "naverRefreshBtn" : "naverSearchBtn");
  if (force && !confirm("네이버 API를 다시 호출합니다. 계속할까요?")) return;
  btn.disabled = true;
  try {
    const result = await api("naver/search/" + encodeURIComponent(id), {
      method: "POST",
      body: JSON.stringify({ force }),
    });
    if (current !== id) return;
    showCandidates(result.candidates);
    for (const input of $("fields").querySelectorAll("[data-field]")) {
      const value = result.filled?.[input.dataset.field];
      if (value && input.value === input.defaultValue) {
        input.defaultValue = value;
        input.value = value;
      }
    }
    renderEventFields(result.filled);
    const original = $("officialText");
    if (result.filled?.description && original.value === original.defaultValue) {
      original.defaultValue = result.filled.description;
      original.value = original.defaultValue;
    }
    const filledCount = Object.keys(result.filled || {}).length;
    notice(filledCount ? `후보에서 전시 정보 ${filledCount}개 항목을 채웠습니다.` :
      result.matched ? "전시와 일치하는 후보를 확인했습니다." : "후보에서 확인할 수 있는 전시 정보를 찾지 못했습니다.");
    await loadNaverStatus(id);
  } catch (e) {
    notice(e.message, true);
  } finally {
    btn.disabled = false;
  }
}
$("naverSearchBtn").onclick = () => runNaver(false);
$("naverRefreshBtn").onclick = () => runNaver(true);
$("officialApproveBtn").onclick = async () => {
  if (!current) return;
  const id = current;
  const url = $("officialUrl").value.trim();
  const original = $("officialText").value.trim();
  if (!url) return notice("공식 출처 URL을 입력해 주세요.", true);
  if (!confirm(original ? "전시 제목과 공식 출처가 일치하는지 확인하셨나요? 원문을 승인·저장할까요?" : "전시 제목과 공식 출처가 일치하는지 확인하셨나요? 소개 원문을 비워 두고 출처를 저장할까요?")) return;
  $("officialApproveBtn").disabled = true;
  try {
    await api("naver/approve/" + encodeURIComponent(id), {
      method: "POST",
      body: JSON.stringify({ url, original, confirmed: true }),
    });
    if (current !== id) return;
    for (const [key, value] of [["officialUrl", url], ["officialText", original]]) {
      const input = $(key);
      if (input.value.trim() === value) input.value = value;
      input.defaultValue = value;
    }
    notice(original ? "공식 원문을 승인·저장했습니다." : "공식 출처를 저장했습니다.");
    await loadNaverStatus(id);
  } catch (e) {
    if (current === id) notice(e.message, true);
  } finally {
    $("officialApproveBtn").disabled = false;
  }
};
