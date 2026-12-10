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
  artist: "작가명",
  hours: "관람 시간",
  phone: "문의처",
  description: "전시 설명",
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
  ["기본 정보", ["title", "artist", "genre", "region", "start", "end", "hours", "price", "phone", "description"]],
  ["장소", ["venue", "address"]],
  ["이미지 및 링크", ["image", "placeUrl", "poster", "thumbnail", "url"]],
];

// ========================================
// 2. 알림 메시지
// ========================================

// 알림은 성공·실패 상관없이 5초 뒤에 사라진다. 새 알림이 오면 5초를 다시 센다.
let noticeTimer = null;

function notice(message, error = false) {
  const element = $("notice");

  clearTimeout(noticeTimer);
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("error", error);
  if (message) {
    noticeTimer = setTimeout(() => {
      element.hidden = true;
      element.textContent = "";
    }, 5000);
  }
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

const qualityTime = value => value ? new Date(value).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"}) : "기록 없음";
const validationLabels = {verified:"정상 확인",unverified:"미검증",not_found:"페이지 없음",http_error:"HTTP·연결 오류",
  access_blocked:"접근 제한",authentication_required:"인증 필요",captcha:"캡차",timeout:"시간 초과",
  redirect_mismatch:"주소 불일치",content_mismatch:"전시 정보 불일치",empty_page:"빈 페이지",manual_review:"관리자 검토 필요"};
const permissionLabels = {confirmed:"이용 조건 확인됨",conditional:"조건부 이용 가능(AI)",needs_review:"추가 확인 필요(AI)",
  unconfirmed:"판단 전",review_required:"관리자 보류",restricted:"이용 제한"};
const judgmentLabels = {confirmed:"이용 조건 확인됨",conditional:"특정 조건을 지켜야 이용 가능",needs_review:"이용 조건 추가 확인 필요",restricted:"이용 제한 확인됨"};
const permissionSources = {admin:"관리자 기록",public_dataset:"공공데이터",ai:"AI 판단(MCP 기준 문서)",none:""};
function judgmentRows(judgment, prefix) {
  if (!judgment) return [[prefix,"AI 판단 기록 없음"]];
  const calls = judgment.mcp?.calls || [];
  return [
    [prefix,judgmentLabels[judgment.decision] || judgment.decision],
    [prefix+" 근거",(judgment.reasons || []).join("\n")],
    [prefix+" 조건",(judgment.conditions || []).join("\n") || "없음"],
    [prefix+" 확인 안 된 사항",(judgment.uncertainties || []).join("\n") || "없음"],
    [prefix+" 인용 조항",(judgment.citedSections || judgment.cited_sections || []).join(", ")],
    [prefix+" 기준 문서 버전",judgment.policy_version],
    [prefix+" MCP 호출",calls.length ? calls.map(call=>`${call.name} · ${call.ok ? "성공" : "실패"} · ${call.receipt || call.error || ""}`).join("\n") +
      (judgment.mcp?.server?.name ? " (" + judgment.mcp.server.name + ")" : "") : "기록 없음"],
    [prefix+" 원문",[judgment.source_language,judgment.source_channel,judgment.source_url].filter(Boolean).join(" · ")],
    [prefix+" 공공누리·관리자 기록",[judgment.kogl_type,judgment.admin_terms].filter(Boolean).join(" · ") || "없음"],
    [prefix+" 시각",qualityTime(judgment.judged_at)],
  ];
}
const originalChannels={website:"공식 홈페이지",blog:"공식 블로그",press:"공공기관 안내·보도자료",sns:"공식 SNS",translation:"AI 번역",other:"기타 출처"};
const qualityErrors = {HTTP_403:"HTTP 403 접근 차단",HTTP_404:"HTTP 404 페이지 없음",HTTP_410:"HTTP 410 삭제 응답",
  HTTP_429:"HTTP 429 호출 제한",NETWORK_ERROR:"네트워크 연결 실패",TIMEOUT:"시간 초과",IMAGE_LOAD_FAILED:"이미지 접근 실패",
  EXHIBITION_NOT_CONFIRMED:"전시 정보 불일치",EXHIBITION_EVIDENCE_INSUFFICIENT:"전시 일치 근거 부족",EMPTY_OR_ERROR_PAGE:"빈 페이지 또는 오류 안내",
  REDIRECT_REJECTED:"리다이렉트 실패",NOT_A_DETAIL_URL:"상세페이지 주소 아님"};
const ocrLabels = {pending_review:"추출 결과 검토 대기",reviewed:"검토 완료",no_evidence:"실행 완료 · 추출 근거 없음",
  ocr_failed:"OCR 실행 실패",image_fetch_failed:"이미지 다운로드 실패",image_invalid:"이미지 형식 오류",
  page_fetch_failed:"공식 상세페이지 접근 실패",source_unconfirmed:"포스터 출처 미확인"};

function qualityList(entries) {
  const list = document.createElement("dl");
  for (const [label,value] of entries) {
    const row = document.createElement("div"), term = document.createElement("dt"), detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value ?? "기록 없음";
    row.append(term,detail);
    list.append(row);
  }
  return list;
}

function renderQualitySummary(data) {
  const target = $("exhibitionQuality");
  if (!data) { target.replaceChildren(); return; }
  const {totals:t,validation:v,ocr:o,permission:p,korean:k} = data;
  const count = value => value.toLocaleString("ko-KR")+"건";
  const rate = value => `${count(value)} / ${count(t.all)} (${t.all ? (value/t.all*100).toFixed(1) : "0.0"}%)`;
  const card = (title,entries,note) => {
    const section = document.createElement("section"), heading = document.createElement("h3");
    section.className = "quality-summary";
    heading.textContent = title;
    section.append(heading,qualityList(entries));
    if (note) {
      const paragraph = document.createElement("p");
      paragraph.className = "muted";
      paragraph.textContent = note;
      section.append(paragraph);
    }
    return section;
  };
  const errors = Object.entries(v.errors).sort((a,b)=>b[1]-a[1]);
  target.replaceChildren(
    card("전체 전시", [["전체",count(t.all)],["서비스 노출 대상",count(t.exposed)],["진행 중",count(t.ongoing)],
      ["예정",count(t.upcoming)],["종료",count(t.ended)],["검증 원문",rate(t.official)],["소개글",rate(t.intro)],
      ["포스터",rate(t.poster)],["대표 이미지",rate(t.image)]],
    "확보율 분모는 전체 DB 전시입니다. 일정별 집계에는 유효한 일정이 있는 비취소 전시만 포함합니다."),
    card("상세페이지 검증", [["정상 확인",count(v.verified)],["오류 발생",count(v.error)],["미검증",count(v.unverified)],
      ["재검증 대기",count(v.waiting)],["관리자 검토 필요",count(v.review)],["마지막 검사",qualityTime(v.last)],
      ...errors.map(([code,n])=>[qualityErrors[code] || code,count(n)])],
    "전시별 최신 검사 기준입니다. 재검증 대기와 오류 유형은 다른 상태와 겹칠 수 있습니다."),
    card("포스터 OCR", [["실행 완료",count(o.complete)],["추출 근거 확보",count(o.extracted)],["처리 실패",count(o.failed)],
      ["이미지 다운로드 실패",count(o.downloadFailed)],["이미지 형식 오류",count(o.invalidImage)],
      ["OCR 실행 실패",count(o.executionFailed)],["항목 승인 대기",count(o.pending)],["승인 완료",count(o.approved)],
      ["반려",count(o.rejected)],["마지막 OCR 실행",qualityTime(o.last)]],
    "전시 단위 집계입니다. 실행 완료에는 추출 근거 없음이 포함되며 승인·반려 집계와는 별개입니다."),
    card("이용허락과 AI 캐시", [["이용 조건 확인됨",count(p.confirmed)],["조건부 이용 가능(AI)",count(p.conditional || 0)],
      ["추가 확인 필요(AI)",count(p.needs_review || 0)],["판단 전",count(p.unconfirmed)],
      ["관리자 보류",count(p.review_required)],["이용 제한",count(p.restricted)],["AI 판단 기록 있음",count(p.aiJudged || 0)],["AI 캐시 표시 중단",count(p.cacheBlocked)],
      ["허락 확인 후 재사용 가능",count(p.cacheReusable)],["현재 표시 가능",count(p.cacheVisible)],
      ["캐시·원문 버전 연결",count(p.cacheLinked)],["제한 판단이 연결된 캐시",count(p.cacheRestrictionLinked)],
      ["캐시 연결 근거 없음",count(p.cacheUnlinked)]],
    "현재 원문과 일치하는 AI 캐시 기준입니다. 기존 표시가 유지되는 미확인 캐시는 허락 확인 건수에 포함되지 않습니다."),
  );
  if (k) {
    const percent=(n,d)=>d ? `${count(n)} / ${count(d)} (${(n/d*100).toFixed(1)}%)` : "시도 기록 없음";
    target.append(card("한국어 전시 소개",[
      ["검증된 한국어 원문",percent(k.ko,k.total)],["영문 원문만",count(k.en)],["영문 비중이 높은 혼합 소개",count(k.mixed)],
      ["소개 미확보",count(k.missing)],["한국어 소개·검증 미확인",count(k.unverified)],["언어 미확인",count(k.unknown)],
      ["별도 탐색 성공률",percent(k.success,k.attempted)],["별도 탐색 검토 필요",count(k.review)],
      ...Object.entries(k.channels).map(([key,value])=>[originalChannels[key],count(value)]),
    ],"서울·경기 진행 중 및 예정 전시 기준입니다. 별도 탐색 성공률의 분모는 탐색 기록이 있는 전시이며 출처별 건수는 겹칠 수 있습니다."));
  }
  const filter = $("qualityFilter"), selection = filter.value;
  $("qualityErrorFilters").replaceChildren(...errors.map(([code])=>new Option(qualityErrors[code] || code,"error:"+code)));
  if ([...filter.options].some(option=>option.value===selection)) filter.value=selection;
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
    renderQualitySummary(data.quality);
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
      item(`이용허락 확인 필요 · 생성 전 ${c.permissionReview}건 · AI 추가 확인 필요 ${c.aiReview || 0}건 · 기존 AI 캐시 ${c.cachedPermissionReview}건`),
      item("오늘 API 사용량 · " + (data.apiMetrics.map(row =>
        `${row.provider}/${row.traffic} 요청 ${row.requests} · 성공 ${row.successes} · 실패 ${row.failures} · 한도 초과 ${row.rate_limited}`).join(" / ") || "기록 없음")),
    );
  } catch (error) {
    $("exhibitionQuality").replaceChildren();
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
    const target = withRo(accessibilityLabels[request.requested_status]);
    description.textContent = `${target} 수정 요청${request.body ? ` · ${request.body}` : ""}`;
    // 지원자가 올린 증빙 사진: 작게 보여 주고, 누르면 새 탭에서 원본을 연다.
    const photos = document.createElement("div");
    photos.className = "access-request-photos";
    (request.photos || []).forEach((src, index) => {
      const link = document.createElement("a");
      link.href = src;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.setAttribute("aria-label", `증빙 사진 ${index + 1} 크게 보기`);
      const image = document.createElement("img");
      image.src = src;
      image.alt = `증빙 사진 ${index + 1}`;
      image.loading = "lazy";
      link.append(image);
      photos.append(link);
    });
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
      if (!confirm(`${request.label}을(를) ${target} 수정할까요?`)) return;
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
    card.append(heading, description, ...(photos.childElementCount ? [photos] : []), actions);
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

    // 로그인 성공 후 비밀번호 입력창 초기화, 앞서 실패했을 때 띄운 문구도 지운다.
    $("password").value = "";
    notice("");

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
let mergeView = "";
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
    const quality = $("qualityFilter").value;
    const view = mergeView;
    const data = await api("events?" + new URLSearchParams({ q: query, page: String(page), status: view === "merged" ? "" : status, quality,
      ...(view ? {merge:view} : {}), ...(quality ? {scope:"all"} : {}) }));
    if (request !== listRequest) return;
    if (data.status !== (view === "merged" ? "" : status) || (data.merge || "") !== view || data.missingDescriptionFirst !== true) {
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
    $("results").classList.toggle("merged-view", view === "merged");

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
      if (item.validation) {
        const badge = document.createElement("small");
        badge.className = "quality-status";
        badge.dataset.tone = {verified:"ok",manual_review:"review",unverified:"neutral"}[item.validation] || "error";
        badge.textContent = [validationLabels[item.validation] || item.validation,
          item.validationError && (qualityErrors[item.validationError] || item.validationError),
          item.validationWaiting && "재검증 대기"].filter(Boolean).join(" · ");
        copy.append(badge);
      }
      if (!item.hasDescription) {
        const missing = document.createElement("small");
        missing.textContent = "소개 미확보";
        copy.append(missing);
      }
      const mergeKind = item.mergeKind === "manual" ? "직접 합침" : "자동으로 합쳐짐";
      if (item.mergedInto) {
        const merged = document.createElement("small");
        merged.className = "merge-badge";
        merged.textContent = "숨김 · " + mergeKind + " → " + (item.mergedIntoTitle || item.mergedInto);
        copy.append(merged);
        if (view === "merged") button.classList.add("merged-child");
      } else if (item.mergedCount) {
        const merged = document.createElement("small");
        merged.className = "merge-badge representative";
        merged.textContent = "대표 · 합친 전시 " + item.mergedCount + "개 · " + mergeKind;
        copy.append(merged);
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
  $("qualityFilter").value = "";

  query = "";
  page = 1;
  setEventStatus("");
  setMergeView("");

  listEvents();
};

$("qualityFilter").onchange = () => {
  query = $("search").value.trim();
  page = 1;
  setEventStatus("");
  listEvents();
};

function setMergeView(view) {
  mergeView = view;
  for (const button of $("mergeViewFilters").querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.merge === view));
  }
  // 합친 전시 보기는 진행 상태와 관계없이 묶음 전체를 보여 준다.
  $("eventStatusFilters").hidden = view === "merged";
  $("mergeViewHelp").hidden = view !== "merged";
}

$("mergeViewFilters").onclick = (event) => {
  const button = event.target.closest("button[data-merge]");
  if (!button) return;
  setMergeView(button.dataset.merge);
  query = $("search").value.trim();
  page = 1;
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

function renderQualityDetail(data) {
  const target=$("qualityDetail");
  if (!data) { target.textContent="수집·검증 기록이 없습니다."; return; }
  const v=data.validation, original=data.original;
  target.replaceChildren(qualityList([
    ["현재 상세 URL",data.detailUrl || "미확인"],
    ["검사한 URL",v?.source_url],["최종 접속 URL",v?.final_url],["확인된 대체 URL",v?.verified_replacement],
    ["상세 검증",validationLabels[v?.state || "unverified"]],["HTTP 코드",v?.http_status],
    ["오류 유형",v?.error_code && (qualityErrors[v.error_code] || v.error_code)],
    ["제목·장소·기간 일치",v && [v.title_match,v.venue_match,v.period_match].map(value=>({match:"일치",mismatch:"불일치",unknown:"미확인"})[value] || value).join(" · ")],
    ["이미지 접근",v && ({available:"정상",failed:"실패",not_present:"이미지 없음",not_checked:"미확인"})[v.image_state]],
    ["마지막 검증",qualityTime(v?.checked_at)],["다음 검사 예정",qualityTime(v?.next_at)],
    ["검사 횟수",v?.checks],["검증 작업",data.validationJob?.status],["최근 포스터 보완",ocrLabels[data.ocr]],
    ["원문 출처",original?.source_url],["검증된 원문",original?.original],
    ["이용허락",[permissionLabels[data.permission.state],permissionSources[data.permission.source],data.permission.terms].filter(Boolean).join(" · ")],
    ["이용허락 근거",data.permission.evidenceUrl],
    ["AI 설명",[data.easy.manual && "지원자 저장 설명 있음",
      data.easy.cacheReview === "restricted" ? "AI 캐시 표시 중단" : data.easy.cacheVisible ? "현재 AI 캐시 표시 가능" :
        data.easy.legacyCache ? "이전 입력의 캐시만 있음" : "현재 AI 캐시 없음",
      data.easy.cached && (data.easy.cacheLinked ? "원문 버전 연결됨" : "연결 근거 없음"),
      data.easy.cacheRestrictionLinked && "이용 제한 판단 연결됨",
      data.easy.cacheReview === "review_required" && "이용허락 검토 필요"].filter(Boolean).join(" · ")],
    ["AI 생성 작업",({queued:"대기",running:"진행",retry:"재시도",failed:"실패",config_wait:"설정 대기",
      admin_review:"관리자 검토 필요",done:"작업 종료"})[data.easyJob]],
    // AI 판단은 법률 전문가의 최종 판단이 아니며 관리자 기록을 바꾸지 않는다.
    ...judgmentRows(data.permission.judgment,"현재 원문 AI 판단"),
    ...(data.usageJudgments || []).filter(item=>!data.permission.judgment || item.judged_at!==data.permission.judgment.judged_at)
      .flatMap((item,index)=>judgmentRows(item,`이전 AI 판단 ${index+1}`)),
  ]));
  if (!data.snapshots.length) {
    const missing=document.createElement("p");
    missing.textContent="공공 API 수신 원본 기록 없음";
    target.append(missing);
  }
  const names={title:"전시명",place:"장소",area:"지역",realmName:"장르",startDate:"시작일",endDate:"종료일",contents1:"수신 소개",
    imgUrl:"이미지 URL",thumbnail:"썸네일 URL",url:"상세 URL",price:"관람료",time:"시간",useTime:"이용 시간",viewTime:"관람 시간"};
  for (const item of data.snapshots) {
    const fold=document.createElement("details"), summary=document.createElement("summary");
    summary.textContent=`공공 API 수신값 ${item.operation} · ${qualityTime(item.received_at)}`;
    fold.append(summary,qualityList([["외부 전시 ID",item.external_id],
      ...Object.entries(item.fields).map(([key,value])=>[names[key] || key,value])]));
    target.append(fold);
  }
  for (const item of data.koreanOriginals || []) {
    const fold=document.createElement("details"), summary=document.createElement("summary");
    const decision={verified:"동일 전시 확인",manual_review:"관리자 검토 필요",existing:"기존 원문 보존"};
    const type={exhibition_intro:"전시 소개",artist_profile:"작가 일반 소개",artwork_description:"작품 설명",
      press_release:"보도자료",curatorial_essay:"전시 서문"}[item.evidence?.contentType] || "유형 미검토";
    const usable=!["artist_profile","artwork_description"].includes(item.evidence?.contentType);
    const channel=item.evidence?.kind==="official_image_ocr" ? "공식 상세 이미지 OCR" : originalChannels[item.channel];
    summary.textContent=`${channel} · ${type} · ${item.approved_at ? "원문 승인" : decision[item.status] || item.status}`;
    const match=item.evidence?.match || {};
    fold.append(summary,qualityList([
      ["출처 URL",item.source_url],["공식 상세",item.evidence?.pageUrl],["OCR 원본 해시",item.evidence?.imageHash],["기관",item.evidence?.institution],
      ["제목·장소·기간",["title","venue","period"].map(key=>({match:"일치",mismatch:"불일치"})[match[key]?.match] || "미확인").join(" · ")],
      ["언어",({ko:"한국어",en:"영어",mixed:"혼합",unknown:"미확인"})[item.language]],["원문 유형",type],["전시 연관성",item.evidence?.qualityNote || "미검토"],
      ["이용허락 검토",item.evidence?.rightsNote || "자료별 이용 조건 미검토"],["수집 원문",item.body],
    ]));
    if (usable && item.status==="verified" && item.language==="ko" && !item.approved_at && item.channel!=="translation") {
      const button=document.createElement("button");
      button.type="button";
      button.className="btn secondary";
      button.textContent="한국어 원문 승인";
      button.onclick=async()=>{
        const id=current;
        if (!confirm("이 전시의 한국어 원문으로 승인할까요? 이용허락은 별도로 확인합니다.")) return;
        button.disabled=true;
        try {
          await api("event/"+encodeURIComponent(id)+"/korean-original",{method:"PUT",
            body:JSON.stringify({sourceUrl:item.source_url,bodyHash:item.body_hash,channel:item.channel})});
          if (id===current) await openEvent(id);
        } catch(error) { notice(error.message,true); }
        finally { button.disabled=false; }
      };
      fold.append(button);
    }
    target.append(fold);
  }
}

// ========================================
// 같은 전시 합치기
// ========================================

let mergeGroup = new Set();

function mergeCard(item, ...buttons) {
  const card = document.createElement("div");
  card.className = "merge-card";
  const src = safeImage(item?.image || "");
  if (src) {
    const image = document.createElement("img");
    image.className = "merge-thumb";
    image.alt = "";
    image.loading = "lazy";
    image.src = src;
    image.onerror = () => image.remove();
    card.append(image);
  }
  const copy = document.createElement("div");
  copy.className = "merge-copy";
  const title = document.createElement("strong");
  title.textContent = item?.title || "(찾을 수 없는 전시)";
  const meta = document.createElement("small");
  meta.textContent = [item?.venue, [item?.start, item?.end].filter(Boolean).join(" ~ "), item?.id].filter(Boolean).join(" · ");
  copy.append(title, meta);
  card.append(copy);
  if (buttons.length) {
    const actions = document.createElement("div");
    actions.className = "merge-actions";
    actions.append(...buttons);
    card.append(actions);
  }
  return card;
}

function mergeButton(label, kind, onclick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "btn " + kind;
  button.textContent = label;
  button.onclick = async () => {
    button.disabled = true;
    try { await onclick(); } catch (error) { notice(error.message, true); } finally { button.disabled = false; }
  };
  return button;
}

function openButton(id) {
  return mergeButton("열기", "secondary", () => openEvent(id));
}

function renderMerge(merge) {
  const target = $("mergeState");
  target.replaceChildren();
  if (!merge) return;
  const id = current;
  mergeGroup = new Set([merge.representative?.id, ...merge.hidden.map(item => item?.id)].filter(Boolean));
  const heading = text => {
    const h = document.createElement("h4");
    h.textContent = text;
    return h;
  };
  if (!merge.shown) {
    const note = document.createElement("p");
    note.className = "merge-note";
    note.textContent = "이 전시는 아래 전시에 합쳐져서 사용자 화면에 보이지 않아요.";
    target.append(note, mergeCard(merge.representative, openButton(merge.representative.id)));
  } else if (merge.hidden.length) {
    target.append(heading("이 전시에 합쳐져 숨은 전시"),
      ...merge.hidden.map(item => mergeCard(item, openButton(item.id))));
  }
  if (merge.manual.length) {
    target.append(heading("관리자가 직접 합친 기록"));
    for (const record of merge.manual) {
      const other = record.hidden?.id === id ? record.kept : record.hidden;
      const card = mergeCard(record.hidden, mergeButton("합치기 취소", "secondary", async () => {
        if (!confirm("이 합치기를 취소할까요? 두 전시가 다시 따로 보여요.")) return;
        const result = await api("event/" + encodeURIComponent(id) + "/merge/" + encodeURIComponent(other.id), { method: "DELETE" });
        renderMerge(result.merge);
        notice("합치기를 취소했어요.");
        listEvents();
      }));
      const note = document.createElement("small");
      note.className = "merge-record";
      note.textContent = "숨김 → 남김: " + (record.kept?.title || record.kept?.id || "") + " (" + qualityTime(record.created_at) + ")";
      card.querySelector(".merge-copy").append(note);
      target.append(card);
    }
  } else if (merge.hidden.length || !merge.shown) {
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "자동으로 같은 전시로 판단해 합쳐진 거라 여기서 취소할 수 없어요.";
    target.append(note);
  }
}

async function searchMergeCandidates() {
  const target = $("mergeCandidates");
  const q = $("mergeSearch").value.trim();
  if (!q) return notice("합칠 전시의 제목이나 장소를 입력해 주세요.", true);
  const id = current;
  const data = await api("events?" + new URLSearchParams({ q, page: "1", scope: "all" }));
  if (id !== current) return;
  const items = data.items.filter(item => item.id !== id && !mergeGroup.has(item.id));
  target.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "합칠 수 있는 다른 전시를 찾지 못했어요.";
    target.append(empty);
    return;
  }
  const merge = keep => async item => {
    const kept = keep === "this" ? $("selected").textContent.replace(/^수정: /u, "") : item.title;
    if (!confirm("두 전시를 합칠까요?\n\n남길 전시: " + kept + "\n\n나머지 전시는 사용자 화면에서 숨어요.")) return;
    const result = await api("event/" + encodeURIComponent(id) + "/merge", {
      method: "POST", body: JSON.stringify({ otherId: item.id, keep }),
    });
    target.replaceChildren();
    $("mergeSearch").value = "";
    renderMerge(result.merge);
    notice("두 전시를 합쳤어요.");
    listEvents();
  };
  for (const item of items) {
    target.append(mergeCard(item,
      mergeButton("이 전시 남기고 합치기", "primary", () => merge("this")(item)),
      mergeButton("상대 전시 남기고 합치기", "secondary", () => merge("other")(item))));
    if (item.mergedInto) target.lastChild.querySelector("small").append(" · 이미 " + item.mergedInto + "에 합쳐짐");
  }
}

$("mergeSearchBtn").onclick = () => searchMergeCandidates().catch(error => notice(error.message, true));
$("mergeSearch").addEventListener("keydown", event => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  $("mergeSearchBtn").click();
});

async function openEvent(id) {
  try {
    const data = await api("event/" + encodeURIComponent(id));

    current = id;
    $("mergeSearch").value = "";
    $("mergeCandidates").replaceChildren();
    renderMerge(data.merge);
    unavailableEventUrls = data.unavailableUrls || [];
    const query = [data.fields.title?.value, data.fields.venue?.value].filter(Boolean).join(" ");
    eventSearchUrl = query ? "https://search.naver.com/search.naver?query=" + encodeURIComponent(query) : "";
    $("naverCandidates").replaceChildren();
    const externalUrl=data.quality?.detailUrl || data.fields.url?.value || data.fields.eventUrl?.value || "";
    $("officialUrl").defaultValue = instagramSourceKind(externalUrl) ? "" : externalUrl;
    $("officialUrl").value = $("officialUrl").defaultValue;
    updateOfficialSearchFallback();
    $("officialText").defaultValue = data.descriptionText || "";
    $("officialText").value = $("officialText").defaultValue;
    renderAccessibilityEditor(data.accessibility);
    renderQualityDetail(data.quality);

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
      const label = document.createElement("label");
      label.className = ["title", "price"].includes(key) ? "field full" : "field";
      label.textContent = names[key];
      const input = document.createElement(key === "description" ? "textarea" : "input");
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
// 받침에 맞춰 '으로/로'를 붙인다(가능으로, 불가로, 미확인으로). ㄹ 받침은 '로'.
function withRo(word = "") {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const final = code >= 0 && code < 11172 ? code % 28 : 0;
  return word + (final && final !== 8 ? "으로" : "로");
}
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
    if (item.source_url) box.append(document.createTextNode(" · "),socialLink(item.source_url));
    if (item.result.imageUrl) box.append(document.createTextNode(" · "),socialLink(item.result.imageUrl));
    if (item.result.fullText) {
      const raw=document.createElement("details"),title=document.createElement("summary"),text=document.createElement("pre");
      title.textContent="OCR 전체 추출 결과";
      text.style.whiteSpace="pre-wrap";
      text.textContent=item.result.fullText;
      raw.append(title,text);
      box.append(raw);
    }
    const labels={title:"전시명",artist:"작가명",period:"전시 기간",venue:"전시장",fee:"관람 요금",hours:"관람 시간",
      phone:"문의처",introduction:"포스터 전시 소개",artworkDescription:"포스터 작품 설명"};
    const paragraphs=(item.result.paragraphs||[]).map(value=>[value.id,value]);
    for(const [key,value] of [...Object.entries(item.result.fields||{}),...paragraphs]){
      const paragraph=key.startsWith("paragraph:");
      const group=document.createElement("div"),row=document.createElement("p");
      row.textContent=(paragraph ? value.label : labels[key])+" · "+(value ? value.text+" · 신뢰도 "+({high:"높음",medium:"보통",low:"낮음"})[value.confidence]+
        " · 이미지 근거 «"+value.quote+"» · 위치 "+value.box.join(", ") : "확인되지 않음");
      group.append(row);
      box.append(group);
      if(!value)continue;
      const history=(item.decisions||[]).filter(entry=>entry.field===key),last=history.at(-1);
      const current=data.currentFields||{}, mapped={fee:"price",introduction:"description"};
      const fields=paragraph?[]:key==="period"?["start","end"]:[mapped[key]||key];
      const previous=fields.map(field=>current[field]||"").join(" ~ ");
      const label=document.createElement("label"),entry=document.createElement(
        paragraph || ["introduction","artworkDescription"].includes(key)?"textarea":"input");
      label.className="field";label.append("승인할 "+(paragraph ? value.label : labels[key]),entry);
      entry.value=last?.decision==="approve"?last.approved_value:value.text;
      if(key==="period")entry.placeholder="YYYY-MM-DD ~ YYYY-MM-DD";
      entry.readOnly=last?.decision==="approve";
      const existing=document.createElement("p");existing.textContent="현재 값 · "+(previous||"없음");
      if (paragraph) existing.textContent="OCR 검토 기록에 저장돼요. 전시 원문 승인과 이용허락은 별도예요.";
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
