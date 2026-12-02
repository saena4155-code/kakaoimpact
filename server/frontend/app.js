"use strict";
const interests = new Set();
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
function safeUrl(v) {
  try {
    const u = new URL(v);
    if (
      !["https:", "http:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      !u.hostname.includes(".") ||
      u.hostname === "localhost"
    )
      return null;
    return u.href;
  } catch {
    return null;
  }
}
const v = (e, k) => e.fields?.[k]?.value || "";
const when = (s) => (s ? new Date(s).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "미확인");
let selectedRegion = "",
  page = 1,
  total = 0,
  items = [],
  savedOnly = false,
  listController,
  detailController,
  detailId = null;
let saved = [];
try {
  const a = JSON.parse(localStorage.getItem("museum-v3-saved") || "[]");
  if (Array.isArray(a)) saved = [...new Set(a.filter((x) => typeof x === "string"))];
} catch {}

function notice(s) {
  $("#searchstatus").textContent = s;
  $("#searchstatus").hidden = !s;
}

async function req(url, options = {}) {
  const r = await fetch(url, options);
  const d = await r.json();
  if (!r.ok) throw Error(d.error || "요청 실패");
  return d;
}

function image(e) {
  const u = safeUrl(v(e, "image"));
  return (
    '<div class="imagebox">' +
    (u
      ? '<img loading="lazy" referrerpolicy="no-referrer" src="' +
        esc(u) +
        '" alt="' +
        esc(v(e, "title")) +
        ' 전시 포스터"><span class="fallback" hidden>이미지 연결 실패<br>' +
        esc(v(e, "title")) +
        "</span>"
      : '<span class="fallback">' + esc(v(e, "title")) + "<br><small>제공된 이미지가 없습니다.</small></span>") +
    "</div>"
  );
}

function bindImages(parent) {
  parent.querySelectorAll("img").forEach((img) =>
    img.addEventListener(
      "error",
      () => {
        img.hidden = true;
        const f = img.nextElementSibling;
        if (f) f.hidden = false;
      },
      { once: true },
    ),
  );
}

// ── 배리어프리 표시 ────────────────────────────────────────────────────
// 서버 결과의 state: matched(찾음) / not_listed(데이터에 없음) / pending(확인 전)
// 항목 이름(label)과 순서는 서버(accessibility-api.js의 FIELDS)가 정한다.
const accessItems = (acc) => Object.values(acc?.items || {});
const NOT_LISTED = {
  ambiguous:
    "같은 이름의 시설이 여러 곳이라 이 장소가 어느 곳인지 판단하지 못했습니다. 방문 전 시설에 직접 확인해 주세요.",
  no_venue: "장소 정보가 없어 배리어프리 정보를 확인할 수 없습니다.",
  no_match: "한국문화정보원 배리어프리 데이터에 이 장소가 없습니다. 방문 전 시설에 직접 확인해 주세요.",
};
const PENDING_NOTE = "배리어프리 데이터를 아직 불러오지 못했습니다. 서버가 데이터를 받으면 자동으로 표시됩니다.";
const badge = (cls, text) => `<span class="badge ${cls}">${esc(text)}</span>`;

// 목록 카드에서는 배리어프리 정보를 간결하게 요약한다.
function renderAccessibilityBadges(acc) {
  const state = acc?.state || "pending";
  if (state === "pending")
    return '<div class="facility-summary is-unknown"><span>ⓘ 시설 및 길찾기</span><small>배리어프리 정보 확인 중</small></div>';
  if (state === "not_listed")
    return '<div class="facility-summary is-unknown"><span>ⓘ 시설 및 길찾기</span><small>배리어프리 정보 미확인</small></div>';
  const known = accessItems(acc).filter((item) => item.status === "AVAILABLE");
  return (
    '<div class="facility-summary"><span>♿ 시설 및 길찾기</span><small>배리어프리 이용 가능 ' +
    known.length +
    "개 항목</small></div>"
  );
}

function renderEasyDescription(e) {
  const aiSummary = e.easySummary || e.aiSummary || "";
  const original = v(e, "description");

  const summary = String(aiSummary || original)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // 배리어프리 공공데이터와 매칭된 장소인지 확인
  const hasAccessibility = e.accessibility?.state === "matched";

  const checkBadge = hasAccessibility
    ? `<span class="easy-access-check"
             title="배리어프리 시설 정보가 확인된 장소">
         ✓ 배리어프리 정보
       </span>`
    : "";

  return `
    <div class="easy-description ${summary ? "" : "is-empty"}">
      <div class="easy-description-title">
        <span>쉬운 전시 설명</span>
        ${checkBadge}
      </div>
      <p>
        ${summary ? esc(summary) : "전시 소개를 준비하고 있어요."}
      </p>
    </div>
  `;
}

function renderAccessibilityDetail(acc) {
  const state = acc?.state || "pending";
  if (state === "pending")
    return (
      '<div class="accessibility-detail"><h3>배리어프리 시설</h3><p class="access-note">' +
      esc(PENDING_NOTE) +
      "</p></div>"
    );
  if (state === "not_listed")
    return (
      '<div class="accessibility-detail"><h3>배리어프리 시설</h3><p class="access-note">' +
      esc(NOT_LISTED[acc.reason] || NOT_LISTED.no_match) +
      "</p></div>"
    );
  const icons = ["♿", "♿", "🚻", "Ⓟ", "🐕", "⠿", "♫"];
  const labels = { AVAILABLE: "이용 가능", UNAVAILABLE: "이용 불가", UNKNOWN: "정보 미등록" };
  const rows = accessItems(acc)
    .map((item, index) => {
      const status = item.status || "UNKNOWN";
      return (
        '<div class="facility-item ' +
        (status === "AVAILABLE" ? "available" : status === "UNAVAILABLE" ? "unavailable" : "unknown") +
        '"><span class="facility-icon" aria-hidden="true">' +
        (icons[index] || "ⓘ") +
        '</span><span class="facility-name">' +
        esc(item.label) +
        '</span><span class="facility-status">' +
        esc(labels[status] || labels.UNKNOWN) +
        "</span></div>"
      );
    })
    .join("");
  const f = acc.facility || {};
  const source = acc.adminUpdatedAt
    ? (acc.facility ? "관리자 설정 및 한국문화정보원 공공데이터" : "관리자 설정")
    : "한국문화정보원 전국 배리어프리 문화예술관광지";
  return (
    '<div class="accessibility-detail"><div class="facility-heading"><h3>배리어프리 시설</h3><span>접근성 확인 항목</span></div><div class="facility-grid">' +
    rows +
    '</div><p class="access-note">출처: ' +
    esc(source) +
    (f.name ? " · " + esc(f.name) : "") +
    (f.address ? " (" + esc(f.address) + ")" : "") +
    (acc.adminUpdatedAt || acc.checkedAt ? " · 확인 " + esc(when(acc.adminUpdatedAt || acc.checkedAt)) : "") +
    "</p></div>"
  );
}

function render() {
  $("#savecount").textContent = saved.length;
  $("#savednav").classList.toggle("active", savedOnly);
  $("#explore").classList.toggle("active", !savedOnly);
  $("#resulttitle").textContent = (savedOnly ? "나의 관심 전시" : "발견을 기다리는 전시·공연") + " · " + total + "건";
  $("#pageinfo").textContent = page + " / " + Math.max(1, Math.ceil(total / 24));
  $("#prev").disabled = page <= 1;
  $("#next").disabled = page * 24 >= total;
  $("#results").innerHTML = items.length
    ? items
        .map(
          (e) =>
            '<article class="card event-card"><button class="save ' +
            (saved.includes(e.id) ? "on" : "") +
            '" data-save="' +
            esc(e.id) +
            '" aria-pressed="' +
            saved.includes(e.id) +
            '" aria-label="' +
            esc(v(e, "title")) +
            ' 관심 저장">' +
            (saved.includes(e.id) ? "♥" : "♡") +
            "</button>" +
            '<div class="event-card-main"><div class="event-card-poster">' +
            image(e) +
            "</div>" +
            '<div class="cardbody"><div class="badges"><span class="badge">' +
            esc(regionLabel(v(e, "region")) || "지역 미확인") +
            "</span></div>" +
            "<h3>" +
            esc(v(e, "title")) +
            "</h3>" +
            '<div class="meta"><div class="meta-place">' +
            esc(v(e, "venue") || "장소 미확인") +
            '</div><div class="meta-date">' +
            esc(v(e, "start") || "미확인") +
            " — " +
            esc(v(e, "end") || "미확인") +
            "</div></div>" +
            renderEasyDescription(e) +
            '<div class="cardfoot">' +
            '<button class="details" data-detail="' +
            esc(e.id) +
            '">자세히 보기 ↗</button></div>' +
            "</div></div></article>",
        )
        .join("")
    : '<div class="empty"><h3>표시할 전시가 없습니다.</h3><p>검색 조건을 바꾸거나 공공 API에서 새로 찾아보세요.<br>첫 실행이라면 .env에 공공데이터 인증키를 설정해야 합니다.</p></div>';
  bindImages($("#results"));
}

async function load() {
  listController?.abort();
  const c = new AbortController();
  listController = c;
  const p = new URLSearchParams({
    interests: [...interests].join(","),
    q: $("#query").value.trim(),
    region: selectedRegion,
    date: $("#visitdate").value,
    ongoing: $("#ongoing").checked ? "1" : "0",
    sort: $("#sort").value,
    page: String(page),
  });
  if (savedOnly) p.set("ids", saved.join(","));
  try {
    const d = await req("/api/events?" + p, { signal: c.signal });
    if (c.signal.aborted) return;
    items = d.items;
    total = d.total;
    const regions = d.regions;
    $("#regions").innerHTML =
      '<button class="chip ' +
      (!selectedRegion ? "active" : "") +
      '" data-region="">전체 전시</button>' +
      regions
        .map(
          (r) =>
            '<button class="chip ' +
            (r === selectedRegion ? "active" : "") +
            '" data-region="' +
            esc(r) +
            '">' +
            esc(regionLabel(r)) +
            "</button>",
        )
        .join("");
    render();
  } catch (e) {
    if (e.name !== "AbortError") notice(e.message);
  }
}

function fact(e, key, label) {
  const value = v(e, key);
  return value ? "<dt>" + esc(label) + "</dt><dd>" + esc(value) + "</dd>" : "";
}

async function detail(id) {
  detailController?.abort();
  const c = new AbortController();
  detailController = c;
  detailId = id;
  try {
    const e = await req("/api/events/" + encodeURIComponent(id), {
      signal: c.signal,
    });
    if (c.signal.aborted || detailId !== id) return;
    const official = (e.institution?.status === "approved" ? safeUrl(e.publicInstitutionUrl) : null) || safeUrl(e.publicCatalogHomepageUrl);
    const exhibitionQuery = [v(e, "title"), v(e, "venue")].filter(Boolean).join(" ");
    const eventUrl = safeUrl(e.officialEventUrl) ||
      (exhibitionQuery ? "https://search.naver.com/search.naver?query=" + encodeURIComponent(exhibitionQuery) : "");
    const description = v(e, "description");
    const visit =
      fact(e, "address", "주소") +
      fact(e, "hours", "운영시간") +
      fact(e, "closed", "휴관일") +
      fact(e, "phone", "문의");
    const search =
      "https://search.naver.com/search.naver?query=" +
      encodeURIComponent(v(e, "venue") + " 공식 홈페이지 이용안내 오시는 길");

    const venue = v(e, "venue");
    const address = v(e, "address");
    const mapQuery = address || venue;
    const mapLink = "https://map.naver.com/p/search/" + encodeURIComponent(mapQuery);
    const transitSearch =
      "https://search.naver.com/search.naver?query=" +
      encodeURIComponent(mapQuery + " 가까운 지하철역 버스 정류장 대중교통");
    const officialGuideSearch =
      "https://search.naver.com/search.naver?query=" + encodeURIComponent(venue + " 공식 홈페이지 오시는 길 교통편");

    $("#modalbody").innerHTML = `
      <div class="gw-new-detail">

        <!-- 상단: 포스터와 전시 기본 정보 -->
        <section class="gw-new-hero">
          <div class="gw-new-poster">
            ${image(e)}
          </div>

          <div class="gw-new-intro">
            <span class="badge">
              ${esc(regionLabel(v(e, "region")) || "지역 미확인")}
            </span>

            <h2 id="detailtitle">${esc(v(e, "title"))}</h2>

            <div class="gw-new-facts">
              <div>
                <span>장소</span>
                <strong>${esc(venue || "정보 없음")}</strong>
              </div>
              <div>
                <span>기간</span>
                <strong>
                  ${esc(v(e, "start") || "미확인")}
                  ~
                  ${esc(v(e, "end") || "미확인")}
                </strong>
              </div>
              <div>
                <span>관람료</span>
                <strong>${esc(v(e, "price") || "정보 없음")}</strong>
              </div>
            </div>

            <div class="gw-new-actions">
              ${
                eventUrl
                  ? `<a href="${esc(eventUrl)}"
                       target="_blank"
                       rel="noopener noreferrer">
                       공연·전시 안내 ↗
                     </a>`
                  : ""
              }
              ${
                official
                  ? `<a href="${esc(official)}"
                       target="_blank"
                       rel="noopener noreferrer">
                       공식 홈페이지 ↗
                     </a>`
                  : ""
              }
            </div>
          </div>
        </section>

        <!-- 전시 소개 -->
        <section class="gw-new-section">
          <div class="gw-new-section-heading">
          <span class="gw-new-section-icon">✦</span>
          <h3>쉬운 전시 설명</h3>
          
          ${
            e.accessibility?.state === "matched"
              ? `<span class="gw-access-check">
                  ✓ 배리어프리 정보 확인
                </span>`
              : ""
          }
        </div>


          <p class="gw-new-description">
            ${description ? esc(description) : "등록된 전시·공연 소개가 없습니다."}
          </p>
        </section>

        <!-- 방문 정보 -->
        <section class="gw-new-section">
          <div class="gw-new-section-heading">
            <span class="gw-new-section-icon">◷</span>
            <h3>방문 정보</h3>
          </div>

          <dl class="gw-new-visit">
            ${visit || "<dt>안내</dt><dd>등록된 추가 방문 정보가 없습니다.</dd>"}
          </dl>
        </section>

        <!-- 배리어프리 시설 -->
        <section class="gw-new-section">
          ${renderAccessibilityDetail(e.accessibility)}
        </section>

        <!-- 오시는 길: 지도 버튼은 이곳에만 표시 -->
        <section class="gw-new-section">
          <div class="gw-new-section-heading">
            <span class="gw-new-section-icon">⌖</span>
            <h3>오시는 길</h3>
          </div>

          <p class="gw-new-address">
            ${esc(address || venue || "주소 정보 없음")}
          </p>

          ${
            mapQuery
              ? `<a class="gw-new-map-button"
                    href="${esc(mapLink)}"
                    target="_blank"
                    rel="noopener noreferrer">
                    지도에서 위치 확인 ↗
                  </a>`
              : ""
          }

          <div class="gw-new-transit">
            <h4>대중교통 · 가까운 역</h4>
            <p>
              주변 지하철역과 버스 정류장, 도보 이동 경로를
              확인할 수 있어요.
            </p>

            <div class="gw-new-transit-links">
              <a href="${esc(transitSearch)}"
                 target="_blank"
                 rel="noopener noreferrer">
                주변 교통 검색 ↗
              </a>
              <a href="${esc(officialGuideSearch)}"
                 target="_blank"
                 rel="noopener noreferrer">
                공식 오시는 길 검색 ↗
              </a>
            </div>
          </div>
        </section>

        <p class="gw-new-notice">
          관람료, 운영시간, 교통편 및 편의시설 이용 가능 여부는
          방문 전 공식 안내를 확인해 주세요.
        </p>
      </div>
    `;

    bindImages($("#modalbody"));
    if (!$("#detail").open) $("#detail").showModal();
  } catch (e) {
    if (e.name !== "AbortError") notice(e.message);
  }
}

async function refreshStatus() {
  try {
    const s = await req("/api/status");
    const active = (s.jobs.queued || 0) + (s.jobs.running || 0) + (s.jobs.retry || 0);
    const message = !s.apiConfigured ? "전시 정보를 준비하고 있습니다." : active > 0 ? "" : "";
    notice(message);
    $("#searchstatus").hidden = !message;
    await load();
  } catch (e) {
    notice("서버 연결 실패: " + e.message);
  }
}

$("#searchform").onsubmit = (e) => {
  e.preventDefault();
  page = 1;
  load();
};
["ongoing", "visitdate", "sort"].forEach(
  (id) =>
    ($("#" + id).onchange = () => {
      page = 1;
      load();
    }),
);

$("#online").onclick = async () => {
  const b = $("#online");
  b.disabled = true;
  try {
    const r = await req("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        q: $("#query").value.trim(),
        region: selectedRegion,
      }),
    });
    notice(r.message);
    await refreshStatus();
  } catch (e) {
    notice(e.message);
  } finally {
    b.disabled = false;
  }
};
$("#prev").onclick = () => {
  page--;
  load();
};
$("#next").onclick = () => {
  page++;
  load();
};
$("#savednav").onclick = () => {
  savedOnly = true;
  page = 1;
  load();
};
$("#explore").onclick = () => {
  savedOnly = false;
  page = 1;
  load();
};
$("#results").onclick = async (e) => {
  const b = e.target.closest("[data-save]");
  if (b) {
    const id = b.dataset.save;
    saved = saved.includes(id) ? saved.filter((x) => x !== id) : [...saved, id];
    try {
      localStorage.setItem("museum-v3-saved", JSON.stringify(saved));
    } catch {
      notice("관심 전시는 현재 화면에만 반영됩니다. 브라우저 저장 실패.");
    }
    if (savedOnly) await load();
    else render();
    $("#results")
      .querySelectorAll("[data-save]")
      .forEach((el) => {
        if (el.dataset.save === id) el.focus();
      });
    return;
  }
  const d = e.target.closest("[data-detail]");
  if (d) detail(d.dataset.detail);
};
$("#close").onclick = () => $("#detail").close();
$("#detail").addEventListener("close", () => {
  detailController?.abort();
  detailId = null;
});
$("#regions").onclick = (e) => {
  const b = e.target.closest("[data-region]");
  if (b) {
    selectedRegion = b.dataset.region;
    page = 1;
    load();
  }
};
document.querySelectorAll("[data-query]").forEach(
  (b) =>
    (b.onclick = () => {
      $("#query").value = b.dataset.query;
      page = 1;
      load();
    }),
);
$("#reset").onclick = () => {
  selectedRegion = "";
  $("#query").value = "";
  $("#visitdate").value = "";
  $("#ongoing").checked = false;
  $("#sort").value = "";
  page = 1;
  load();
};

load();
refreshStatus();
setInterval(refreshStatus, 5000);

const fontControl = document.querySelector("#fontSize");
try {
  const size = localStorage.getItem("gwittum-font");
  if (["normal", "large", "largest"].includes(size)) fontControl.value = size;
} catch {}
function applyFontSize() {
  document.documentElement.dataset.font = fontControl.value;
  try {
    localStorage.setItem("gwittum-font", fontControl.value);
  } catch {}
}
fontControl.addEventListener("change", applyFontSize);
applyFontSize();

function regionLabel(value) {
  return (
    {
      전북특별자치도: "전북",
      전라북도: "전북",
      강원특별자치도: "강원",
      제주특별자치도: "제주",
    }[value] || value
  );
}

const main = document.querySelector("main");
const intro = document.createElement("main");
intro.className = "wrap welcome-screen";
intro.innerHTML =
  '<section class="hero"><div class="herotext"><span class="eyebrow">고루다 · 관심 알아보기</span><h1 tabindex="-1">지금 어떤 경험이<br>마음에 드세요?</h1><p>하나를 고르면 전시·공연을 보여드려요.<br>정답은 없어요. 나중에 다시 고를 수 있어요.</p></div></section><section class="welcome-choices" aria-label="관심 선택"></section><button class="secondary welcome-skip">잘 모르겠어요 · 바로 둘러보기</button>';
main.before(intro);

for (const [id, label] of [
  ["nature", "자연과 풍경을 만나고 싶어요"],
  ["life", "사람들의 삶이 궁금해요"],
  ["history", "역사를 만나고 싶어요"],
  ["music", "음악을 듣고 싶어요"],
  ["story", "이야기를 보고 싶어요"],
]) {
  const button = document.createElement("button");
  button.className = "interest-choice";
  button.textContent = label;
  button.onclick = () => {
    interests.clear();
    interests.add(id);
    page = 1;
    savedOnly = false;
    location.hash = "results";
  };
  intro.querySelector(".welcome-choices").append(button);
}

intro.querySelector(".welcome-skip").onclick = () => {
  interests.clear();
  page = 1;
  savedOnly = false;
  location.hash = "results";
};

const change = document.createElement("button");
change.className = "secondary";
change.textContent = "관심 다시 고르기";
change.onclick = () => {
  location.hash = "start";
};
document.querySelector(".resulthead").before(change);

function route() {
  const results = location.hash === "#results";
  intro.hidden = results;
  main.hidden = !results;
  document.documentElement.classList.toggle("interest-start", !results);
  if (results) {
    load();
    document.querySelector("#resulttitle").setAttribute("tabindex", "-1");
    document.querySelector("#resulttitle").focus();
  } else intro.querySelector("h1").focus();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
document.querySelector("#explore").addEventListener("click", () => {
  location.hash = "results";
});
document.querySelector("#savednav").addEventListener("click", () => {
  location.hash = "results";
});
route();

// 모바일 하단 탐색과 접근성 바로가기
const mobileSaved = document.querySelector("#mobileSaved");
mobileSaved?.addEventListener("click", () => {
  savedOnly = true;
  page = 1;
  location.hash = "results";
  load();
});
document.querySelector("#mobileFont")?.addEventListener("click", () => {
  const options = ["normal", "large", "largest"];
  fontControl.value = options[(options.indexOf(fontControl.value) + 1) % options.length];
  applyFontSize();
});

// 로그인 상태 표시: 쿠키 세션으로 /api/auth/me를 확인해 헤더 링크에 닉네임을 보여준다.
// (로그인하지 않아도 둘러보기는 그대로 가능)
fetch("/api/auth/me", { credentials: "same-origin" })
  .then((r) => (r.ok ? r.json() : null))
  .then((d) => {
    if (!d?.user) return;
    const link = document.querySelector(".auth-link");
    if (link) link.textContent = d.user.nickname + "님 · 내 계정";
  })
  .catch(() => {});
