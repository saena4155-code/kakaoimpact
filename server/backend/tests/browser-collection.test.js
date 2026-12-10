"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createBrowserCollector, classifyPage } = require("../../../admin/backend/browser-collection");
const { browserProxy } = require("../../../admin/backend/browser-proxy");
const { browserInput } = require("../../../admin/backend/naver-auto");
const { publicCardLinks } = require("../../../admin/backend/exhibition-site-profiles");

test("exhibition identity uses room and facility evidence and rejects explicit period conflicts", () => {
  const fields = {
    title:{value:"[마포구립서강도서관] 4분기/어린이갤러리 [단어수집가]"},
    venue:{value:"마포구립서강도서관 4층 어린이자료실"},
    start:{value:"2026-10-01"}, end:{value:"2026-12-31"},
  };
  const input = browserInput({get:() => null}, "test", fields);
  const page = { headings:["단어수집가"], exhibitionVenue:"4층 어린이자료실",
    text:"마포구립서강도서관 단어수집가 2026. 10. 1.(목) ~ 12. 31.(목)" };
  assert.equal(input.compare(page).score, 90);
  assert.equal(input.compare(page).state, "approval_candidate");
  const wrongDates = input.compare({...page, exhibitionPeriod:"2026-11-01 ~ 2026-12-31"});
  assert.equal(wrongDates.evidence.period.match, "mismatch");
  assert.equal(wrongDates.state, "review_candidate");
  assert.equal(input.compare({...page, exhibitionVenue:"동명이술관 박물관"}).evidence.venue.match, "mismatch");
});

test("a bracketed name followed only by a show-type word matches that name on the page", () => {
  const fields = { title:{value:"와이아트갤러리 기획전 <Latent> 그룹전"}, venue:{value:"와이아트갤러리"},
    start:{value:"2026-12-09"}, end:{value:"2026-12-16"} };
  const input = browserInput({get:() => null}, "test", fields);
  const page = { headings:["2016.12.09-12.16_Latent_그룹전"], paragraphs:["와이아트갤러리 기획전","Latent","그룹전"],
    text:"와이아트갤러리 기획전 Latent 그룹전 2026년 12월 09일(수)~12월 16일(수) 와이아트갤러리" };
  assert.equal(input.compare(page).evidence.title.match, "match");
  assert.notEqual(input.compare({...page, paragraphs:["다른 전시"]}).evidence.title.match, "match");
});

test("a page that gives only the road address confirms the venue by that address", () => {
  const fields = { title:{value:"한국국제교류재단 기획전 《바람은 열대의 호를 지나》"}, venue:{value:"KF갤러리"},
    address:{value:"서울특별시 중구 을지로5길 26 센터원 서관 2층(전시실)"}, start:{value:"2026-11-18"}, end:{value:"2027-02-27"} };
  const input = browserInput({get:() => null}, "test", fields);
  const page = { headings:["한국국제교류재단 기획전 《바람은 열대의 호를 지나》"],
    text:"기간 2026.11.18 - 2027.02.27 장소 서울 중구 을지로5길 26 미래에셋 센터원 2층" };
  assert.equal(input.compare(page).evidence.venue.match, "match");
  assert.equal(input.compare(page).state, "approval_candidate");
  for (const text of ["장소 서울 중구 을지로5길 261", "장소 서울 중구 을지로5길 26-1", "장소 서울 중구 을지로6길 26",
    "장소 부산 해운대구 좌동로 162\n[KF 글로벌센터] 04539 서울특별시 중구 을지로5길 26 전화 02-2151-6565"])
    assert.notEqual(input.compare({...page, text:"기간 2026.11.18 - 2027.02.27 " + text}).evidence.venue.match, "match");
});

test("a Korean title with an English subtitle matches a page that puts the two on separate lines", () => {
  const page = { headings:["사실의 말투 — 김주원, 심다은, 이연미 | 16아카이브", "사실의 말투"],
    paragraphs:["김주원, 심다은, 이연미", "사실의 말투", "According to", "2026.12.09 — 2026.12.27"],
    text:"김주원, 심다은, 이연미 사실의 말투 According to 2026.12.09 — 2026.12.27 16아카이브" };
  const fields = title => ({ title:{value:title}, venue:{value:"16아카이브"}, start:{value:"2026-12-09"}, end:{value:"2026-12-27"} });
  for (const title of ["《사실의 말투 According to》", "사실의 말투 According to", "사실의 말투: According to",
    "김주원, 심다은, 이연미 <사실의 말투 According to>"])
    assert.equal(browserInput({get:() => null}, "test", fields(title)).compare(page).evidence.title.match, "match", title);
  // 영어 부제가 페이지에 없거나, 한글 부분만 같은 다른 제목줄이면 인정하지 않는다.
  assert.notEqual(browserInput({get:() => null}, "test", fields("사실의 말투 Against Facts")).compare(page).evidence.title.match, "match");
  assert.notEqual(browserInput({get:() => null}, "test", fields("사실의 말투 According to"))
    .compare({...page, headings:["사실의 말투 2"], paragraphs:["사실의 말투 2", "According to"]}).evidence.title.match, "match");
});

test("a title with a Korean subtitle matches a page that puts the title and subtitle on separate lines", () => {
  const page = { headings:["2026.12.9 _ 2027.1.3"],
    paragraphs:["조촐한 지문 | Modest Fingerprints", "남겨둠과 비워둠 사이 | Between Keeping and Leaving Empty", "한수임 개인전 12.9(수) — 2027.1.3(일)"],
    text:"조촐한 지문 | Modest Fingerprints 남겨둠과 비워둠 사이 | Between Keeping and Leaving Empty 한수임 개인전 2026.12.9 _ 2027.1.3 마리나 갤러리" };
  const fields = title => ({ title:{value:title}, venue:{value:"마리나갤러리"}, start:{value:"2026-12-09"}, end:{value:"2027-01-03"} });
  for (const title of ["한수임 개인전 <조촐한 지문 - 남겨둠과 비워둠 사이>", "조촐한 지문: 남겨둠과 비워둠 사이"])
    assert.equal(browserInput({get:() => null}, "test", fields(title)).compare(page).evidence.title.match, "match", title);
  // 부제가 페이지에 없으면 인정하지 않는다.
  assert.notEqual(browserInput({get:() => null}, "test", fields("한수임 개인전 <조촐한 지문 - 채워둠과 버려둠 사이>"))
    .compare(page).evidence.title.match, "match");
});

test("site adapters only use matching public display cards and validated detail paths", () => {
  const matches = title => title === "확산의 물결";
  const sema = `<div class="viewLink" data-whatson-menu-div="EX" data-idx="42"><span>확산의 물결</span></div>`;
  assert.deepEqual(publicCardLinks("https://sema.seoul.go.kr/kr/whatson/landing", sema, matches),
    ["https://sema.seoul.go.kr/kr/whatson/exhibition/detail?acadmyEeNo=0&evtNo=0&exNo=42"]);
  const suma = `<a onclick="goUrl('/exhi/current_view.do?ge_idx=42')">확산의 물결</a>
    <a onclick="goUrl('/admin/detail?x=1')">확산의 물결</a>`;
  assert.deepEqual(publicCardLinks("https://suma.suwon.go.kr/exhi/current_list.do", suma, matches),
    ["https://suma.suwon.go.kr/exhi/current_view.do?ge_idx=42"]);
});

test("distinguishes authentication, access restrictions and unavailable pages", () => {
  assert.equal(classifyPage("https://sso.seoul.go.kr/", 0, "", "", false), "authentication_required");
  assert.equal(classifyPage("https://museum.example/detail", 200, "", "", true), "authentication_required");
  assert.equal(classifyPage("https://museum.example/detail", 403, "", "", false), "access_blocked");
  assert.equal(classifyPage("https://museum.example/detail", 200, "CAPTCHA", "", false), "captcha");
  assert.equal(classifyPage("https://museum.example/detail", 404, "", "", false), "not_found");
  assert.equal(classifyPage("https://museum.example/detail", 503, "", "", false), "server_error");
});

test("the browser proxy denies loopback destinations even when listed", async () => {
  const proxy = await browserProxy(new Set(["127.0.0.1"]));
  try {
    const status = await new Promise((resolve, reject) => {
      const endpoint = new URL(proxy.url);
      http.get({ hostname:endpoint.hostname, port:endpoint.port, path:"http://127.0.0.1/private" }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 403);
  } finally {
    await proxy.close();
  }
});

test("browser follows a JavaScript POST and verifies the URL in a fresh context", async (t) => {
  if (!process.env.GORUDA_TEST_BROWSER) return t.skip("set GORUDA_TEST_BROWSER=1 to run Edge or Chromium");
  const { chromium } = require("playwright-core");
  const home = "https://museum.example/";
  const listing = home + "current_list.do";
  const detail = home + "exhibition/42";
  const methods = [];
  let contexts = 0;
  const collector = createBrowserCollector({
    launchBrowser: async options => {
      const browser = await chromium.launch(options);
      return {
        close: () => browser.close(),
        async newContext(options) {
          const context = await browser.newContext(options);
          contexts++;
          await context.route("**/museum.example/**", route => {
            const url = route.request().url();
            if (url === listing) return route.fulfill({ contentType:"text/html; charset=utf-8",
              body:`<form action="${detail}" method="post"><button type="button" onclick="this.form.submit()">봄날의 전시</button></form>` });
            if (url === detail) {
              methods.push(route.request().method());
              return route.fulfill({ contentType:"text/html; charset=utf-8",
                body:"<main><h1>봄날의 전시</h1><p>작가가 봄에 관찰한 식물의 모습을 여러 가지 재료로 표현한 작품을 소개합니다.</p></main>" });
            }
            return route.fulfill({ contentType:"text/html; charset=utf-8", body:"<main>박물관 홈페이지</main>" });
          });
          const route = context.route.bind(context);
          context.route = (url, handler) => route(url, request => handler({
            request: () => request.request(),
            abort: () => request.abort(),
            continue: () => request.fallback(),
          }));
          return context;
        },
      };
    },
  });
  try {
    const matchesTitle = title => title === "봄날의 전시";
    const result = await collector.collect({
      roots:[home], listUrls:[listing], titleMatches:matchesTitle,
      matches: doc => doc.headings.some(matchesTitle),
      introduction: doc => doc.paragraphs.join("\n"),
    });
    assert.equal(result.status, "body_collected");
    assert.equal(result.detailUrl, detail);
    assert.equal(result.direct, "verified");
    assert.equal(result.usedPost, true);
    assert.equal(contexts, 2);
    assert.deepEqual(methods, ["POST", "GET"]);
  } finally {
    await collector.close();
  }
});
