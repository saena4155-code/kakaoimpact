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

async function loadCollectionStatus() {
  const list = $("collectionStatus");
  const time = value => value ? new Date(value).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : "확인 기록 없음";
  const source = {culture_api:"공공 문화 API",seoul_portal:"서울문화포털",official_venues:"기관 공식 목록"};
  const state = {success:"성공",partial:"일부 수집",empty:"빈 결과",failed:"실패",retry:"재시도 대기",config_wait:"설정 대기",admin_review:"관리자 확인"};
  const count = (value,total) => `${value}/${total}건 (${total ? (value/total*100).toFixed(1) : "0.0"}%)`;
  const item = value => {
    const li = document.createElement("li");
    li.textContent = value;
    return li;
  };
  try {
    const data = await api("collection/status");
    const c = data.coverage;
    const jobs = {queued:"대기",running:"진행",done:"완료",retry:"재시도",failed:"실패",config_wait:"설정 대기",admin_review:"관리자 확인"};
    const expected = [["culture_api","서울"],["culture_api","경기"],["seoul_portal","서울"],["official_venues","서울"],["official_venues","경기"]];
    const rows = new Map(expected.map(([key,region]) => [key+"/"+region,{source:key,region}]));
    for (const row of data.collection) rows.set(row.source+"/"+row.region,row);
    list.replaceChildren(
      item("공공 API 서울·경기 전체 수집 완료 " + time(data.lastCompleteSync)),
      ...Array.from(rows.values(),row => item(`${source[row.source]} · ${row.region} · ${state[row.state] || "확인 기록 없음"}` +
        (row.observed_at ? ` · 최근 시도 ${time(row.observed_at)} · 마지막 성공 ${time(row.last_success)}` : "") +
        (row.detail?.code ? ` · ${row.detail.code}` : ""))),
      item("작업 큐 · "+Object.entries(jobs).map(([key,label]) => `${label} ${data.jobs[key] || 0}건`).join(" · ")),
      item(`노출 전시 · 원문 ${count(c.original,c.total)} · 검증 원문 ${count(c.verified,c.total)} · 쉬운 설명 ${count(c.easy,c.total)}`),
      item(`이용허락 확인 필요 · 생성 전 ${c.permissionReview}건 · 기존 AI 캐시 ${c.cachedPermissionReview}건`),
      item("오늘 API 사용량 · " + (data.apiMetrics.map(row =>
        `${row.provider}/${row.traffic} 요청 ${row.requests} · 성공 ${row.successes} · 실패 ${row.failures} · 한도 초과 ${row.rate_limited}`).join(" / ") || "기록 없음")),
    );
  } catch (error) {
    list.replaceChildren(item("수집 현황을 불러오지 못했어요. " + error.message));
  }
}

$("refreshCollectionStatus").onclick = loadCollectionStatus;
$("collectionSync").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const result = await api("collection/sync", { method: "POST", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    $("collectionMessage").textContent = result.message;
    await loadCollectionStatus();
  } catch (error) {
    $("collectionMessage").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
};

// ========================================
// 4. 관리자 로그인 상태 확인
// ========================================

async function refresh() {
  try {
    const me = await api("me");

    $("login").hidden = me.authenticated;
    $("panel").hidden = !me.authenticated;
    $("logoutBtn").hidden = !me.authenticated;
    if (me.authenticated) await Promise.all([loadAccessRequests(), loadRecheckStatus(), loadCollectionStatus()]);
  } catch (error) {
    notice(error.message);
  }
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
    if (data.status !== status || data.missingDescriptionFirst !== true) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "현재 접속한 서버에 최신 전시 목록 정렬이 적용되지 않았습니다. 고루다 서버를 최신 코드로 다시 실행해 주세요.";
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
      if (!item.hasDescription) {
        const missing = document.createElement("small");
        missing.textContent = "소개 미확보";
        copy.append(missing);
      }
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
function instagramSourceKind(value) {
  try {
    const url=new URL(value);
    if (!/^https?:$/u.test(url.protocol)||!/^(?:www\.)?instagram\.com$/iu.test(url.hostname))return "";
    return /^\/(?:p|reel|tv)\/[\w-]+\/?$/u.test(url.pathname)?"post":"profile";
  } catch {return "";}
}

async function openEvent(id) {
  try {
    const data = await api("event/" + encodeURIComponent(id));

    current = id;
    unavailableEventUrls = data.unavailableUrls || [];
    const query = [data.fields.title?.value, data.fields.venue?.value].filter(Boolean).join(" ");
    eventSearchUrl = query ? "https://search.naver.com/search.naver?query=" + encodeURIComponent(query) : "";
    $("naverCandidates").replaceChildren();
    const externalUrl=data.fields.eventUrl?.value || data.fields.url?.value || "";
    $("officialUrl").defaultValue = instagramSourceKind(externalUrl) ? "" : externalUrl;
    $("officialUrl").value = $("officialUrl").defaultValue;
    updateOfficialSearchFallback();
    $("officialText").defaultValue = data.descriptionText || "";
    $("officialText").value = $("officialText").defaultValue;
    renderAccessibilityEditor(data.accessibility);

    // 수정할 전시 제목
    $("selected").textContent = "수정: " + (data.fields.title?.value || id);

    $("fields").replaceChildren();
    renderEventFields(Object.fromEntries(Object.entries(data.fields).map(([key, field]) => [key, field?.value])));
    loadNaverStatus(id);
    $("socialAuthor").value = $("socialOriginal").value = "";
    $("socialPost").value = instagramSourceKind(externalUrl)==="post"?externalUrl:"";
    $("socialProfile").value = "";
    $("socialAccountLink").replaceChildren();
    $("socialAccountLink").hidden=true;
    $("socialAccountRegistration").hidden=true;
    $("socialDrafts").replaceChildren();
    $("posterReviews").replaceChildren();
    $("socialApproved").replaceChildren();
    $("socialStatus").textContent = "공식 계정을 확인하고 있어요.";
    loadSocial(id);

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
      `API ${status.configured ? "설정됨" : "미설정"} · 오늘 네이버 검색 ${status.used}/${status.dailyLimit}회 · 만료 ${status.expired}건 · 재검색 대기 ${status.pending}건 · 공식 원문 승인 ${status.approved}건` +
      (detail.search
        ? ` · 이 전시: ${detail.search.status}${detail.search.stale ? " (캐시 만료 또는 정보 변경)" : ""}`
        : " · 이 전시: 미검색");
    showCandidates(detail.search?.candidates || []);
    const source = detail.approved || detail.draft;
    if (source) {
      const kind=instagramSourceKind(source.source_url);
      if(kind==="post"&&!$("socialPost").value)$("socialPost").value=source.source_url;
      for (const [key, value] of [["officialUrl", kind?"":source.source_url], ["officialText", source.original]]) {
        const input = $(key);
        if (input.value !== input.defaultValue ||
            (key === "officialText" && (!value || (!detail.approved && input.value)))) continue;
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
      const kind=instagramSourceKind(candidate.url);
      if(kind==="post"){
        $("socialPost").value=candidate.url;
        $("socialPost").focus();
        return;
      }
      if(kind==="profile"){
        $("socialProfile").scrollIntoView({block:"nearest"});
        notice("인스타그램 프로필은 시설 계정입니다. 개별 게시물 주소를 선택해 주세요.");
        return;
      }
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
const socialLabel = status => ({
  collection_success:"공개 정보 수집 및 전시 일치 확인", manual_confirmation:"관리자 직접 확인",
  published_from_official_account:"공식 계정 소개 반영",
  published_from_admin_registration:"관리자 등록으로 소개 반영",
  login_required:"로그인 필요", access_blocked:"접근 제한", profile_no_post_links:"공개 프로필에 게시물 링크 없음",
  transport_failed:"연결 실패", metadata_unavailable:"공개 메타데이터 부족", private_account:"비공개 계정",
  rate_limited:"요청 제한", post_not_found:"게시물 없음", post_deleted:"삭제 응답",
  inspection_pending:"공개 정보 확인 중", inspection_failed:"검사 실패", upstream_error:"인스타그램 서버 오류",
  pending_review:"관리자 검토 대기", reviewed:"검토 완료", no_evidence:"확인 가능한 글자 근거 없음",
  author_mismatch:"공식 계정과 작성 계정 불일치", exhibition_mismatch:"전시 정보 불일치 또는 근거 부족",
  image_unavailable:"포스터 이미지 접근 실패", ocr_failed:"OCR 실패", review_candidate:"OCR 관리자 검토 필요",
})[status] || status || "확인 기록 없음";
const socialPath = id => "sns/events/" + encodeURIComponent(id);
function socialLink(url) {
  const link=document.createElement("a");
  const href=navigationUrl(url);
  if(href)link.href=href;
  link.textContent=url;
  link.target="_blank";
  link.rel="noopener noreferrer";
  return link;
}
function renderSocial(id,data) {
  if(current!==id)return;
  const profile=data.account.instagram_url;
  $("socialAccountLink").replaceChildren(...(profile?[socialLink(profile)]:[]));
  $("socialAccountLink").hidden=!profile;
  $("socialAccountRegistration").hidden=Boolean(profile)||!data.account.facility_id;
  if(!$("socialPost").value&&data.sourcePost)$("socialPost").value=data.sourcePost;
  $("socialAccountApprove").disabled=!data.account.facility_id;
  $("socialRegister").disabled=!data.account.facility_id;
  $("socialAccountApprove").dataset.facility=data.account.facility_id||"";
  $("socialStatus").textContent=[data.account.facility||"연결된 시설 없음",
    data.account.sns_verified?"공식 계정 검증 완료":profile?"공식 계정 검토 필요":"등록된 공식 계정 없음",
    "마지막 자동 수집 "+socialLabel(data.attempt?.status),
    data.attempt?.checked_at||data.account.sns_last_checked_at].filter(Boolean).join(" · ");
  $("socialApproved").replaceChildren(...data.approved.map(item=>{
    const row=document.createElement("li");
    row.append(document.createTextNode([item.title,item.username&&"@"+item.username,item.approved_at||item.checked_at,socialLabel(item.status)].filter(Boolean).join(" · ")+" "),socialLink(item.url));
    return row;
  }));
  $("posterReviews").replaceChildren(...(data.posters||[]).map(item=>{
    const box=document.createElement("details"), heading=document.createElement("summary"), image=document.createElement("a");
    box.dataset.posterId=String(item.id);
    box.open=Boolean($("posterReviews").querySelector(`details[data-poster-id="${item.id}"][open]`));
    heading.textContent=socialLabel(item.status);
    image.href="/api/super-admin/sns/poster/"+item.id;
    image.target="_blank"; image.rel="noopener noreferrer"; image.textContent="원본 포스터 보기";
    box.append(heading,image);
    const labels={title:"전시명",artist:"작가명",period:"전시 기간",fee:"관람 요금",hours:"관람 시간",phone:"문의처",introduction:"전시 소개"};
    for(const [key,value] of Object.entries(item.result.fields||{})){
      const group=document.createElement("div"),row=document.createElement("p");
      row.textContent=labels[key]+" · "+(value ? value.text+" · 신뢰도 "+({high:"높음",medium:"보통",low:"낮음"})[value.confidence]+
        " · 이미지 근거 «"+value.quote+"» · 위치 "+value.box.join(", ") : "확인되지 않음");
      group.append(row);
      box.append(group);
      if(!value)continue;
      const history=(item.decisions||[]).filter(entry=>entry.field===key),last=history.at(-1);
      const current=data.currentFields||{}, mapped={fee:"price",introduction:"description"};
      const fields=key==="period"?["start","end"]:[mapped[key]||key];
      const previous=fields.map(field=>current[field]||"").join(" ~ ");
      const label=document.createElement("label"),entry=document.createElement(key==="introduction"?"textarea":"input");
      label.className="field";label.append("승인할 "+labels[key],entry);
      entry.value=last?.decision==="approve"?last.approved_value:value.text;
      if(key==="period")entry.placeholder="YYYY-MM-DD ~ YYYY-MM-DD";
      entry.readOnly=last?.decision==="approve";
      const existing=document.createElement("p");existing.textContent="현재 값 · "+(previous||"없음");
      group.append(existing,label);
      const actions=last?.decision==="approve"?[["cancel","승인 취소"]]:
        [["approve","항목 승인"],...(last?.decision==="reject"?[]:[["reject","반려"]])];
      for(const [decision,text] of actions){
        const button=document.createElement("button");button.type="button";button.className="btn secondary";button.textContent=text;
        button.onclick=()=>{
          const changed=decision==="approve"&&previous.replace(/[~\s]/gu,"")&&previous!==entry.value.trim();
          if(changed&&!confirm("현재 값과 다릅니다. 원본과 기존 정보를 비교하고 변경을 승인할까요?"))return;
          if(decision==="cancel"&&!confirm("이 항목의 승인을 취소하고 이전 값으로 되돌릴까요?"))return;
          const expected=Object.fromEntries(fields.map(field=>[field,current[field]]));
          submitSocial(button,id,"sns/poster/"+item.id,{field:key,decision,value:entry.value,confirmConflict:Boolean(changed),expected});
        };
        group.append(button);
      }
      if(history.length){
        const log=document.createElement("ul");
        for(const event of history){
          const line=document.createElement("li");
          line.textContent=[({approve:"승인",reject:"반려",cancel:"취소"})[event.decision],event.approved_value,event.actor,event.decided_at].filter(Boolean).join(" · ");
          log.append(line);
        }
        group.append(log);
      }
    }
    if(item.status==="pending_review"){
      const button=document.createElement("button");
      button.type="button";button.className="btn secondary";button.textContent="검토 완료로 표시";
      button.onclick=()=>submitSocial(button,id,"sns/poster/"+item.id,{reviewed:true});
      box.append(button);
    }
    return box;
  }));
  $("socialDrafts").replaceChildren(...data.drafts.map(item=>{
    const box=document.createElement("details"), header=document.createElement("summary");
    const check=item.inspection||{};
    header.textContent=[item.approved_at?"전시 소개 반영 완료":"미반영 게시물",!item.approved_at&&socialLabel(check.status),check.ocrStatus&&socialLabel(check.ocrStatus)].filter(Boolean).join(" · ");
    box.append(header,socialLink(item.url));
    for(const text of [check.author&&"작성 계정 @"+check.author,check.hasPoster&&"공개 포스터 메타데이터 있음",
      Object.keys(check.match||{}).length&&"검증 결과 "+Object.entries(check.match).map(([key,value])=>
        ({title:"제목",venue:"시설",period:"기간",artist:"작가"})[key]+" "+({match:"일치",unknown:"미확인",mismatch:"불일치"})[value.match]).join(" · "),
      item.manual_original,check.original,check.ocr&&"OCR 검토 초안\n"+check.ocr].filter(Boolean)){
      const p=document.createElement("p");p.textContent=text;box.append(p);
    }
    return box;
  }));
}
async function loadSocial(id) {
  try {renderSocial(id,await api(socialPath(id)));}
  catch(e){if(current===id)$("socialStatus").textContent=e.message;}
}
async function submitSocial(button,id,path,body) {
  button.disabled=true;
  try {
    const result=await api(path,{method:"POST",body:JSON.stringify(body)});
    if(current===id){
      if(result.account)renderSocial(id,result);else await loadSocial(id);
      if(result.published){
        notice("인스타그램 전시 소개를 지원자 화면에 반영했어요.");
        await loadNaverStatus(id);
      } else if(result.publishError)notice(result.publishError,true);
      if(path.endsWith("/approve"))await loadNaverStatus(id);
    }
  } catch(e){if(current===id)notice(e.message,true);}
  finally{button.disabled=false;}
}
$("socialAccountApprove").onclick=()=>{
  if(current&&confirm("시설의 공식 인스타그램 계정임을 직접 확인하셨나요?"))
    submitSocial($("socialAccountApprove"),current,"sns/approve/"+encodeURIComponent($("socialAccountApprove").dataset.facility),
      {profileUrl:$("socialProfile").value.trim(),confirmed:true});
};
$("socialRegister").onclick=()=>{
  if(current)submitSocial($("socialRegister"),current,socialPath(current),
    {url:$("socialPost").value.trim(),author:$("socialAuthor").value,original:$("socialOriginal").value});
};
$("naverRefreshBtn").onclick = () => runNaver(true);
$("officialApproveBtn").onclick = async () => {
  if (!current) return;
  const id = current;
  const url = $("officialUrl").value.trim();
  const original = $("officialText").value.trim();
  if (!url && instagramSourceKind($("socialPost").value)==="post") return $("socialRegister").click();
  if (!url) return notice("전시 웹페이지 URL을 입력해 주세요.", true);
  if (instagramSourceKind(url)) return notice("인스타그램 출처는 아래 개별 게시물에서 등록해 주세요.",true);
  if (!confirm(original ? "전시 제목과 공식 출처가 일치하는지 확인하셨나요? 원문을 승인·저장할까요?" : "전시 제목과 공식 출처가 일치하는지 확인하셨나요? 소개 원문을 비워 두고 출처를 저장할까요?")) return;
  $("officialApproveBtn").disabled = true;
  try {
    const result = await api("naver/approve/" + encodeURIComponent(id), {
      method: "POST",
      body: JSON.stringify({ url, original, confirmed: true }),
    });
    if (current !== id) return;
    for (const [key, value, submitted] of [["officialUrl", url, url], ["officialText", result.original, original]]) {
      const input = $(key);
      if (input.value.trim() === submitted) input.value = value;
      input.defaultValue = value;
    }
    notice(result.original ? "공식 원문을 승인·저장했습니다." : "공식 출처를 저장했습니다.");
    await Promise.all([loadNaverStatus(id), listEvents()]);
  } catch (e) {
    if (current === id) notice(e.message, true);
  } finally {
    $("officialApproveBtn").disabled = false;
  }
};
