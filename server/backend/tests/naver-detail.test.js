const test = require("node:test");
const assert = require("node:assert/strict");
const network = require("../network");
const naver = require("../../../admin/backend/naver-search");
const { enrich, createRunner } = require("../../../admin/backend/naver-auto");
const { openDatabase } = require("../database");
const { fingerprint } = require("../../../admin/backend/naver-search");
const { createEvents } = require("../events");
const { cleanExhibitionDescription } = require("../exhibition-description");
const { extractExhibitionPhone } = require("../exhibition-phone");
const { portalCards, portalDetail, recordExternal, existingExternalId } = require("../seoul-portal");

test("공식 일정표의 항목과 연도 생략된 기간을 읽고 공식 값이 포털 값보다 우선한다", async t => {
  const db = openDatabase(":memory:");
  t.after(()=>db.close());
  const id = "culture:fixture-venue";
  const source = "https://www.uac.or.kr/mobile/performance_2_D.php?MAINCODE=123";
  const desktop = "https://www.uac.or.kr/newuac/performance/performance_04D.php?EXB_CODE=123";
  const title = "테스트 전시 소개";
  const fields = {title:{value:title},venue:{value:"같은 전시장"},start:{value:"2026-11-24"},end:{value:"2026-12-12"},
    hours:{value:"10:00 ~ 20:00",actor:"naver-auto",source:{priority:1}}};
  db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,'2026-11-24')",[id,id,JSON.stringify(fields)]);
  const html = `<h3>${title}</h3><ul><li><span class="box">전시장소</span>같은 전시장</li>
    <li><span class="box">전시기간</span>2026년 11월 24일(화) ~ 12월 12일(토)</li>
    <li><span class="box">전시시간</span>10:00 ~ 20:00 (월 휴무)</li>
    <li><span class="box">티켓정보</span>무료</li><li><span class="box">문의전화</span>031-850-5173</li>
    </ul>`;
  t.mock.method(network,"document",async url=>{
    assert.equal(url,source);
    return network.parseDocument(html,url,{includeDetails:true});
  });
  await enrich(db,id,fields,[{url:desktop,confirmedDetail:true}],{registeredOnly:true,stage:"official_website",refresh:true});
  assert.equal(fields.hours.value,"10:00 ~ 20:00 (월 휴무)");
  assert.equal(fields.hours.source.url,source);
  assert.equal(fields.price.value,"무료");
  assert.equal(fields.phone.value,"031-850-5173");
});

test("문체부 전시 상세의 관련 누리집 칸에서만 외부 링크를 가져온다", () => {
  const page = network.parseDocument(`<a href="https://unrelated.example/">바로가기</a>
    <dl><dt>관련 누리집</dt><dd><a href="https://gallery.example/exhibitions/1">바로가기</a></dd></dl>
    <footer><a href="https://footer.example/">바로가기</a></footer>`,
  "https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pSeq=1", { includeDetails:true });
  assert.deepEqual(page.relatedWebsiteLinks, ["https://gallery.example/exhibitions/1"]);
});

test("전시 원문에서 댓글·SNS 공유 영역은 빠진다", () => {
  const cheerio = require("cheerio");
  const intro = "이번 전시는 근대 서울의 골목 풍경을 사진과 회화로 다시 읽어 봅니다.";
  const html = `<body><h1>골목의 시간</h1>
    <div class="sns_share"><a href="#">페이스북</a><a href="#">트위터</a><a href="#">카카오톡</a></div>
    <div class="view_cont"><p>${intro}</p>
      <ul class="util"><li><a href="https://facebook.com/x">facebook</a> <a href="https://x.com/x">X</a></li></ul>
      <p><a href="#">URL 복사</a></p></div>
    <div id="comment-area"><h3>댓글 (3)</h3><p>너무 좋았어요! 꼭 다시 가고 싶네요.</p></div>
    <div class="related-list"><p>다른 전시도 둘러보세요.</p></div></body>`;
  assert.deepEqual(network.contentParagraphs(cheerio.load(html)), ["골목의 시간", intro]);

  assert.equal(cleanExhibitionDescription(intro + "\n페이스북 트위터 카카오톡\n공유하기"), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n댓글 3\n너무 좋았어요!"), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n댓글쓰기\n로그인 후 댓글을 남길 수 있습니다."), intro);
  assert.equal(cleanExhibitionDescription("페이스북 공유\n" + intro), intro);
  const mention = "작가는 페이스북과 트위터에 남긴 댓글을 작품으로 옮겼습니다.";
  assert.equal(cleanExhibitionDescription(mention), mention);
});

test("국립중앙박물관 원문은 주요전시품을 작품별 한 줄로 줄이고 전시품 목록은 뺀다", () => {
  const intro = "능호관 이인상은 조선시대 손꼽히는 문인화가입니다. 이번 전시로 그를 아는 사람들이 더 늘어났으면 합니다.";
  const body = [
    intro,
    "- 주요전시품- 도1. 작가모름, <이인상 초상李麟祥肖像>, 조선 18세기, 종이에 먹과 엷은 색, 동원2719, 1981년 이홍근 기증",
    "이인상의 상반신을 그린 초상화이다. 본관은 전주全州이다.",
    "도3. 이인상, <형이자 수재인 공목의 군입대를 맞이해 시를 지어 드리다兄秀才公穆入軍贈詩>, 《원령첩元靈帖》, 조선 18세기 중반, 종이에 먹, 덕수4017, 보물 중국 삼국시대 혜강이 지은 시를 소전체로 썼다. 붓놀림이 빠르다." +
      " 도4. 이인상, <눈 쌓인 소나무雪松圖>, 조선 18세기 중반, 종이에 먹, 덕수5539 ★이 계절의 명작(2026.11.27.-12.28.) 눈이 내려 어둑한 겨울, 소나무가 가로지른다. 바른 나무와 휘어진 나무가 교차한다. - 전시품 목록록-",
    "소장품 번호 명칭 수량 덕수5539 이인상 설송도 1",
  ].join("\n");
  assert.equal(network.museumExhibitionBody(body), [
    intro,
    "",
    "주요 전시품",
    "- 이인상 초상(작가 미상): 이인상의 상반신을 그린 초상화이다.",
    "- 형이자 수재인 공목의 군입대를 맞이해 시를 지어 드리다(이인상): 중국 삼국시대 혜강이 지은 시를 소전체로 썼다.",
    "- 눈 쌓인 소나무(이인상): 눈이 내려 어둑한 겨울, 소나무가 가로지른다.",
  ].join("\n"));
  assert.equal(network.museumExhibitionBody(intro), intro);
});

test("장소명이 붙은 관람 안내 뒤의 운영 시간과 예약 안내를 제거한다", () => {
  const intro = "100여 년 전 사람들의 만남과 이야기를 전시에서 살펴봅니다.";
  const lines = ["딜쿠샤 관람안내", "오전 9시부터 오후 6시까지 개관", "매주 월요일 휴관", "상설전시 해설 예약 가능"];
  for (const separator of ["\n", " "])
    assert.equal(cleanExhibitionDescription([intro, ...lines].join(separator)), intro);
  const prose = "이 전시는 오래된 딜쿠샤 관람 안내 책자에 담긴 이야기를 소개합니다.";
  assert.equal(cleanExhibitionDescription(prose), prose);
});

test("전시 소개 끝의 위치·교통·관광지 안내는 줄바꿈이 없어도 제거된다", () => {
  const intro = "일제강점기에 남겨진 기록과 작품을 함께 살펴보는 전시입니다.";
  const sections = ["위치 및 교통 안내", "주변관광지", "관광 명소", "카카오맵", "교통편 안내", "지하철", "독립문역 3번 출구", "버스", "7024, 7737"];
  for (const separator of ["\n", " "]) {
    assert.equal(cleanExhibitionDescription([intro, ...sections].join(separator)), intro);
  }
  assert.equal(cleanExhibitionDescription("주변 관광지와 지하철을 소재로 만든 그림을 전시합니다."), "주변 관광지와 지하철을 소재로 만든 그림을 전시합니다.");
});

test("공식 목록, 공공 상세, 네이버 검색을 순서대로 쓰고 URL 중복 요청을 막는다", async (t) => {
  const db = openDatabase(":memory:");
  const runner = createRunner(db);
  t.after(() => { runner.stop(); db.close(); });
  const venue = "한빛 미술관";
  const list = "https://gallery.example/list";
  const intro = "한빛 미술관에서는 현대 작가들이 제작한 조각과 회화 작품을 함께 소개합니다.";
  const titles = new Map([["one", "기억의 그림자"], ["two", "바다의 그림자"], ["three", "바람의 그림자"], ["missing", "하늘의 그림자"]]);
  db.run("INSERT INTO institutions(id,name,catalog_region,catalog_list_url) VALUES('csv:TEST',?,?,?)", [venue, "서울", list]);
  for (const [id, title] of titles) {
    const fields = Object.fromEntries(Object.entries({
      title, venue, region: "서울", genre: "전시", start: "2026-11-01", end: "2026-11-30",
      eventUrl: id === "one" || id === "missing" ? list : "https://public.example/" + id,
    }).map(([key, value]) => [key, { value }]));
    db.run("INSERT INTO events(id,seq,fields) VALUES(?,?,?)", [id, id, JSON.stringify(fields)]);
    db.run("INSERT INTO links VALUES(?, 'csv:TEST')", [id]);
    if (id !== "three") {
      db.run("INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates) VALUES(?,?,?,'empty','[]')",
        [id, naver.cacheState(db,id,fields).identity.key, new Date().toISOString()]);
    } else {
      db.run("INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates) VALUES(?,?,?,'ok',?)",
        [id, naver.cacheState(db,id,fields).identity.key, new Date().toISOString(), JSON.stringify([{ url: "https://museum.go.kr/three" }])]);
    }
  }
  const lookup = t.mock.method(naver, "lookup", async () => { throw Error("Unexpected search"); });
  const reads = [];
  t.mock.method(network, "document", async (url) => {
    reads.push(url);
    if (url === list) return { url, text: "현재 전시 목록", labeledLinks: [{ label: titles.get("one"), url: "https://gallery.example/one" }] };
    const id = new URL(url).pathname.slice(1);
    if (url === "https://public.example/three") throw Error("HTTP_404");
    return { url, text: `${titles.get(id)} ${venue} 전시기간: 2026-11-01~2026-11-30`,
      headings: [titles.get(id)], exhibitionSummary: intro };
  });
  await runner.run(true);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(reads.filter((url) => url === list).length, 1);
  assert.deepEqual(Object.fromEntries(db.all("SELECT event_id,result FROM gw_naver_auto").map((r) => [r.event_id, r.result])),
    { one: "official_website", two: "public_api_detail", three: "naver_search", missing: "unavailable" });
  assert.equal(db.get("SELECT count(*) n FROM gw_verified_sources").n, 3);
});

test("공식 소개는 본문 뒤의 안내사항, 문의처, SNS와 하단 메뉴를 제외한다", () => {
  const intro = "이번 전시는 한지가 지닌 다양한 가치를 살펴보기 위해 마련되었습니다.";
  assert.equal(cleanExhibitionDescription(
    intro + "\n안내사항\n문의처\nkakao\nswcf_official\nfacebook\n하단메뉴\nCOPYRIGHT SWCF.",
  ), intro);
  assert.equal(cleanExhibitionDescription(intro + " 안내사항 문의처 kakao facebook"), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n\n전시 제목: 김태연 개인전 《새는 아침을 기다린다》\n운영 시간: 화요일 – 토요일 11:00 – 18:00"), intro);
  assert.equal(cleanExhibitionDescription("전시 제목: 찬탁\n" + intro), intro);
  assert.equal(extractExhibitionPhone("전시 문의 031-324-9114~5"), "031-324-9114, 031-324-9115");
  assert.equal(extractExhibitionPhone("031-324-9119~2"), "");
});

test("홈페이지 바로가기 안내를 줄바꿈과 따옴표 표기에 관계없이 소개에서 제거한다", () => {
  const intro = "서울의 교통이 형성되는 과정을 공공기록과 시민기록을 통해 살펴봅니다.";
  const notice = "※ 해당 행사 상세 정보는 상단의 '홈페이지\n바로가기' 에서 참고 부탁드립니다.";
  const next = "기록에는 이들의 삶과 시대의 이야기가 담겨 있습니다.";
  assert.equal(cleanExhibitionDescription(intro + "\n\n" + notice), intro);
  assert.equal(cleanExhibitionDescription(intro + " " + notice.replace("\n", " ")), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n자세한 정보는 '바로가기' 링크를 통해 확인하시기 바랍니다."), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n※ 전시 세부 내용은 공식 홈페이지에서 확인하실 수 있습니다."), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n" + notice + "\n" + next), intro + "\n\n" + next);
  assert.equal(cleanExhibitionDescription("작품에 담긴 홈페이지 바로가기 이미지를 살펴봅니다."), "작품에 담긴 홈페이지 바로가기 이미지를 살펴봅니다.");
});

test("전시 일정과 관련 사이트 섹션만 잘라내고 본문의 작가·작품 소개는 유지한다", () => {
  const intro = "공공미술 작품을 통해 선유도의 시간과 풍경을 감상할 수 있습니다.";
  const appendix = "■ 전시 일정\n전 시 명 : 선유담담\n전시운영 : 2025.\n4.\n23.(\n수) ~\n주최기관 : 서울시\n■ 작가 및 작품 소개\n그림자 아카이브\n■ 관련 사이트 안내\n홈페이지 이동";
  assert.equal(cleanExhibitionDescription(intro + "\n\n" + appendix), intro);
  assert.equal(cleanExhibitionDescription(intro + " ■ 전시 일정 전 시 명 : 선유담담"), intro);
  assert.equal(cleanExhibitionDescription(intro + "\n■ 관련 사이트 안내\n인스타그램 이동"), intro);
  const artist = "■ 작가 및 작품 소개\n작가는 전시 일정표를 작품 소재로 사용했습니다.";
  assert.ok(cleanExhibitionDescription(intro + "\n" + artist).includes(artist));
});

test("서울문화포털은 전시 카드만 등록하고 같은 전시의 비어 있는 값만 채운다", () => {
  const db = openDatabase(":memory:");
  try {
    const title = "공간에 새겨진 기억";
    const venue = "한빛미술관";
    const details = "/culture/culture/cultureEvent/view.do?cultcode=42&menuNo=200009";
    const url = "https://culture.seoul.go.kr" + details;
    const cards = new Map();
    assert.deepEqual([...portalCards(
      `<a href="${details}"><span class="cate">전시/미술</span><p class="tit">${title}</p></a>
      <a href="/culture/culture/cultureEvent/view.do?cultcode=43"><span class="label">공연</span></a>`,
      cards,
    )], [["42",url]]);
    const data = portalDetail(`<h2>전시</h2><h3>상세보기</h3>
      <div class="type-th">장소</div><div class="type-td">${venue}</div>
      <div class="type-th">기간</div><div class="type-td">2026-11-01 ~ 2026-12-31</div>
      <div class="type-th">요금</div><div class="type-td">무료</div>
      <div class="type-th">문의</div><div class="type-td">02-970-4500</div>
      <div class="intro-section"><div class="culture-content">한빛미술관에서 지역의 기억을 현대작가가 제작한 회화와 조각으로 소개하는 전시입니다.</div></div>`, url, cards.get("42"));
    assert.equal(data.title, title);
    assert.equal(data.phone, "02-970-4500");
    assert.equal(recordExternal(db,"seoul:42",url,data,"seoul_culture_portal").status,"added");
    assert.equal(existingExternalId(db, "8042", data), "seoul:42");
    const same = recordExternal(db,"seoul:42",url,{ ...data, phone:"02-000-0000" },"seoul_culture_portal");
    assert.equal(same.status,"matched");
    assert.deepEqual(same.changed,[]);
    assert.equal(JSON.parse(db.get("SELECT fields FROM events").fields).phone.value,"02-970-4500");
    assert.equal(db.get("SELECT count(*) n FROM events").n,1);
  } finally { db.close(); }
});

test("전시 제목 아래의 표제 없는 소개와 문의 번호를 가져온다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const url = "https://museum.example/exhibitions/42";
  const title = "2026 국립농업박물관 테마전 <따스하게 달그락>";
  const venue = "국립농업박물관";
  const intro = [
    "우리 부엌의 오래된 가구 찬탁이 오늘날의 예술작품으로 다시 태어납니다.",
    "박물관은 찬탁을 중심으로 한식문화를 새롭게 조명하는 테마전을 개최합니다.",
    "작가의 작품을 통해 현대적으로 재해석한 찬탁을 만나보세요.",
  ];
  const fields = Object.fromEntries(Object.entries({
    title, venue, eventUrl: url, start: "2026-10-20", end: "2026-12-13", phone: "031-324-9114~5",
  }).map(([key, value]) => [key, { value }]));
  db.run("INSERT INTO events(id,seq,fields) VALUES('agri','agri',?)", [JSON.stringify(fields)]);
  t.mock.method(network, "document", async () => ({
    url, text: `${title} ${venue} 전시기간: 2026. 10. 20.(화) ~ 2026. 12. 13.(일)`, headings: [`행사정보 - ${title} | 재단`],
    paragraphs: [title, intro.join("\n"), "행사개요", "전시내용: 찬탁을 소개합니다.", "문의처"],
    exhibitionSummary: "전통 부엌 가구의 가치와 의미를 조명하고 현대적 감각으로 재해석한 작품 전시",
    exhibitionPhone: "031-324-9114~5",
  }));
  assert.equal(await enrich(db, "agri", fields, []), "auto_matched_official_url");
  const saved = createEvents(db, { forFields: () => ({}) }).detail("agri");
  assert.equal(saved.descriptionText, intro.join("\n"));
  assert.equal(saved.fields.phone.value, "031-324-9114, 031-324-9115");
  assert.equal(JSON.parse(db.get("SELECT fields FROM events WHERE id='agri'").fields).phone.value, saved.fields.phone.value);
});

test("전시 제목 표기가 달라도 공식 상세의 비용과 문의를 읽는다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const url = "https://museum.example/exhibition";
  const title = "서울시립과학관 특별기획전 '겉은 바삭하게, 속은 과학으로'";
  const fields = Object.fromEntries(Object.entries({
    title, venue: "서울시립과학관", start: "2026-11-27", end: "2027-05-30",
  }).map(([key, value]) => [key, { value }]));
  db.run("INSERT INTO events(id,seq,fields) VALUES('science','science',?)", [JSON.stringify(fields)]);
  t.mock.method(network, "document", async () => ({
    url, text: "겉은 바삭하게, 속은 과학으로 전시기간: 2026-11-27~2027-05-30 서울시립과학관",
    headings: ["기획전시 안내", "[특별기획전] '겉은 바삭하게, 속은 과학으로'"],
    paragraphs: ["비용 : 무료", "문의 : 02-970-4500", "관람 시간: 평일 10:00~18:00"],
  }));
  assert.equal(await enrich(db, "science", fields, [{ url, title }], { admissionOnly: true }), "admission_contact_filled");
  const saved = JSON.parse(db.get("SELECT fields FROM events WHERE id='science'").fields);
  assert.equal(saved.price.value, "무료");
  assert.equal(saved.phone.value, "02-970-4500");
  assert.equal(saved.hours, undefined);
});

test("지원자 공식 안내는 빈 화면이 보고된 Archivist 링크를 검증된 전시 상세로 대체한다", () => {
  const db = openDatabase(":memory:");
  try {
    const fields = {
      eventUrl: { value: "https://archivist.kr/exi?m=gov&amp;i=1793653275" },
      placeUrl: { value: "https://archivist.kr/exi?m=gov&i=1778555809" },
    };
    db.run("INSERT INTO events(id,seq,fields,created) VALUES('culture:405885','405885',?,'2026-11-06')", [JSON.stringify(fields)]);
    const events = createEvents(db, { forFields: () => ({}) });
    const event = events.detail("culture:405885");
    assert.equal(event.officialEventUrl, "https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pRo=462&pSeq=77547");
    assert.equal(event.publicPlaceUrl, "");
  } finally { db.close(); }
});

test("공식 목록에서 전시 제목 링크를 따라가 상세 페이지의 소개와 URL을 저장한다", async (t) => {
  const home = "https://gallery.example/exhibitions";
  const detail = "https://gallery.example/exhibitions/42";
  const title = "걷기와 기억 사이";
  const description = "골목을 걸으며 마주한 풍경과 사람들의 기억을 그림으로 들려주는 전시입니다.";
  const fields = {
    title: { value: title },
    venue: { value: "한빛 갤러리" },
    start: { value: "2026-11-01" },
    end: { value: "2026-11-30" },
    eventUrl: { value: home },
  };
  const text = `${title} 한빛 갤러리 전시 기간 2026-11-01 ~ 2026-11-30`;
  t.mock.method(network, "document", async (url) => ({
    url,
    text,
    headings: [url === home ? "전시 목록" : title],
    paragraphs: url === home
      ? ["이번 전시는 목록에 섞여 있는 다른 전시의 소개입니다."]
      : ["전시 내용", description, "관람 안내", "별도 예약이 필요합니다."],
    labeledLinks: url === home ? [{ url: detail, label: title }, { url: "https://other.example/42", label: title }] : [],
  }));
  let source;
  const db = {
    get(sql) {
      if (sql.startsWith("SELECT fields")) return { fields: JSON.stringify(fields) };
      if (sql.startsWith("SELECT verification")) return source;
    },
    run(sql, args) {
      if (sql.startsWith("INSERT INTO gw_verified_sources"))
        source = { original: args[1], url: args[2], verification: args[3] };
    },
    tx: (callback) => callback(),
  };
  assert.equal(await enrich(db, "example:42", fields, []), "auto_matched_official_url");
  assert.deepEqual(source, { original: description, url: detail, verification: "auto_matched_official_url" });
  assert.equal(network.document.mock.callCount(), 2);
});

test("서울문화포털 홈페이지 바로가기는 같은 전시의 소개를 우선 사용한다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const portal = "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=42";
  const wrong = "https://gallery.example/other";
  const official = "https://gallery.example/exhibition/42";
  const title = "걷기와 기억 사이";
  const description = "골목을 걸으며 마주한 풍경과 사람들의 기억을 그림으로 들려주는 전시입니다.";
  const fields = Object.fromEntries(Object.entries({
    title, venue: "한빛 미술관", start: "2026-11-01", end: "2026-11-30", eventUrl: portal,
  }).map(([key, value]) => [key, { value }]));
  db.run("INSERT INTO events(id,seq,fields,created) VALUES('seoul:42','seoul:42',?,'2026-11-01')", [JSON.stringify(fields)]);
  t.mock.method(network, "document", async (url) => ({
    url,
    text: url === official ? `${title} 2026. 11. 1.(일) ~ 11. 30.(월)` :
      `${title} 한빛 미술관 전시 기간 2026-11-01 ~ ${url === wrong ? "2026-11-29" : "2026-11-30"}`,
    headings: [title],
    paragraphs: ["전시 소개", url === official ? description : "이 페이지에는 걷기와 기억 사이 전시를 소개하는 별도의 안내 문장이 있습니다."],
    labeledLinks: url === portal ? [wrong, official].map((url) => ({url,label:"홈페이지 바로가기 홈페이지 바로가기 새창열림"})) : [],
  }));
  assert.equal(await enrich(db, "seoul:42", fields, [], { stage: "seoul_culture_portal" }), "seoul_culture_portal");
  const source = db.get("SELECT original,source_url FROM gw_verified_sources WHERE event_id='seoul:42'");
  assert.equal(source.original, description);
  assert.equal(source.source_url, official);
  assert.equal(db.get("SELECT source_url FROM gw_source_facts WHERE event_id='seoul:42' AND field='linked_exhibition_detail'").source_url, official);
  const accessibility = { forFields: () => ({}) };
  assert.equal(createEvents(db, accessibility).detail("seoul:42").officialEventUrl, official);
  db.run("DELETE FROM gw_verified_sources WHERE event_id='seoul:42'");
  db.run("DELETE FROM gw_source_facts WHERE event_id='seoul:42' AND field='linked_exhibition_detail'");
  assert.equal(createEvents(db, accessibility).detail("seoul:42").officialEventUrl, portal);
});

test("기존 전시 다시 확인에서 관리자 편집과 승인 기록을 제외하고 검색 캐시를 재사용한다", async (t) => {
  const db = openDatabase(":memory:");
  const runner = createRunner(db);
  t.after(() => { runner.stop(); db.close(); });
  const fields = {
    title: { value: "걷기와 기억 사이" }, venue: { value: "한빛 갤러리" },
    start: { value: "2026-11-01" }, end: { value: "2026-11-30" },
    eventUrl: { value: "https://gallery.example/detail" }, region: { value: "서울" }, genre: { value: "전시" },
  };
  for (const id of ["untouched", "edited", "approved", "access"]) {
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,?,?)", [id, id, JSON.stringify(fields), "2026-11-01"]);
    db.run("INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates) VALUES(?,?,'2026-11-01','empty','[]')",
      [id, fingerprint(fields)]);
  }
  db.run("INSERT INTO changes(event_id,actor) VALUES('edited','super-admin')");
  db.run("INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES('approved','보존할 원문','https://gallery.example/manual','human_verified','2026-11-01')");
  db.run("INSERT INTO accessibility_event_overrides(event_id,items,updated_at) VALUES('access','{}','2026-11-01')");
  const document = t.mock.method(network, "document", async (url) => ({
    url, text: "걷기와 기억 사이 한빛 갤러리 전시 기간 2026-11-01 ~ 2026-11-30",
    headings: ["걷기와 기억 사이"],
    paragraphs: ["전시 내용", "골목을 걸으며 마주한 풍경과 사람들의 기억을 그림으로 들려주는 전시입니다."],
  }));
  await runner.run(true);
  assert.equal(runner.recheck.skipped, 3);
  assert.equal(runner.recheck.processed, 1);
  assert.equal(runner.recheck.apiCalls, 0);
  assert.equal(document.mock.callCount(), 1);
  assert.equal(db.get("SELECT original FROM gw_verified_sources WHERE event_id='approved'").original, "보존할 원문");
  assert.equal(db.get("SELECT verification FROM gw_verified_sources WHERE event_id='untouched'").verification, "auto_matched_official_url");
});

test("등록된 박물관 전시 목록에서 제목과 기간이 맞는 상세 링크를 저장한다", async (t) => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const title = "천년의 봉인을 열다";
  const detail = "https://www.museum.go.kr/MUSEUM/contents/M0202010000.do?exhiSpThemId=3832496&schM=view";
  const fields = Object.fromEntries(Object.entries({
    title, venue: "국립중앙박물관", region: "서울", start: "2026-10-23", end: "2027-01-24",
  }).map(([key, value]) => [key, { value }]));
  db.run("INSERT INTO events(id,seq,fields) VALUES('museum','museum',?)", [JSON.stringify(fields)]);
  let period = "2026-10-23~2027-01-23";
  t.mock.method(network, "document", async (url) => ({
    url,
    text: url === detail ? `전시기간 ${period}` : "현재 전시",
    exhibitionNames: url === detail ? [title] : [],
    labeledLinks: url === detail ? [] : [{ url: detail, label: title }],
  }));
  const check = () => enrich(db, "museum", fields, [], { protectEdits: true, registeredOnly: true });
  assert.equal(await check(), "needs_review");
  assert.equal(db.get("SELECT source_url FROM gw_source_facts WHERE event_id='museum'"), undefined);
  period = "2026-10-23~2027-01-24";
  assert.equal(await check(), "official_detail_matched");
  const view = createEvents(db, { forFields: () => ({}) });
  assert.equal(view.detail("museum").officialEventUrl, detail);
});

test("Jeongok keeps exhibition admission and museum visitor information separate",()=>{
  const {parseDocument}=require("../network");
  const guide=parseDocument(`<main><span class="guide_title">관람시간</span><span class="guide_text">화~일 10:00~18:00</span></main>
    <footer><ul><li>Tel. 대표전화:031-830-5600 Fax. 031-830-5632</li></ul></footer>`,
    "https://jgpm.ggcf.kr/",{includeDetails:true});
  const detail=parseDocument(`<main><ul><li><ul class="like-mark-b"><li>0</li></ul></li><li><div class="free">무료</div></li></ul></main>`,
    "https://jgpm.ggcf.kr/exhibitions/115",{includeDetails:true});
  require("node:assert/strict").deepEqual(guide.venueGuide,{hours:"화~일 10:00~18:00",phone:"031-830-5600"});
  require("node:assert/strict").equal(guide.exhibitionPrice,"");
  require("node:assert/strict").equal(detail.exhibitionPrice,"무료");
});
