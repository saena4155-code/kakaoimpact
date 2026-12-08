// AI 쉬운 글: 쉬운 글 작성 가이드 검사 · 가이드 변경 시 캐시 1회 리셋 · 같은 원문은 Gemini를 다시 부르지 않음
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const network = require("../network");
const { config } = require("../config");
const { openDatabase } = require("../database");
const { followsEasyDescriptionRules } = require("../easy-description");
const { cleanExhibitionDescription } = require("../exhibition-description");

const GOOD = ["그림을 볼 수 있어요", "그림에는 바다가 있어요", "Overlap은 전시 이름이에요"].map((line) => line + ".");

test("기존 원문을 선별해 큐에 등록하고 변경된 원문·수동 저장·투표 스냅샷을 구분한다", async t => {
  const { createEasyDescription } = require("../easy-description");
  const { createEvents } = require("../events");
  const { createCore } = require("../core");
  const { createWorker } = require("../worker");
  const { todayKST } = require("../http");
  const { SOURCE } = require("../culture-api");
  const db = openDatabase(":memory:");
  const old = { aiKey:config.aiKey, model:config.model, backgroundAiDaily:config.backgroundAiDaily };
  Object.assign(config,{ aiKey:"fixture",model:"fixture",backgroundAiDaily:10 });
  t.after(() => { Object.assign(config,old); db.close(); });
  const core = createCore(db), today = todayKST();
  const original = "그림을 전시합니다. 작품에는 서로 다른 색과 모양이 담겨 있습니다.";
  const seed = (seq, description, patch = {}) => core.merge(seq,{
    title:"그림 전시 " + seq,region:"서울",genre:"전시",start:today,end:today,description,...patch,
  },SOURCE);
  const verified = (id, text, type) => db.run("INSERT OR REPLACE INTO gw_verified_sources VALUES(?,?,?,?,?)",
    [id,text,"https://example.org/exhibition",type,today]);
  const existing = seed("existing",original), review = seed("review",original);
  const missing = seed("missing",""), manual = seed("manual",original);
  const ended = seed("ended",original,{ start:"2000-01-01",end:"2000-01-01" });
  const outside = seed("outside",original,{ region:"부산" });
  for (const id of [existing,manual,ended,outside]) verified(id,original,"official_api");
  verified(review,original,"human_verified");
  db.run("INSERT INTO gw_worker_explanations VALUES(?,?,?,?)",[manual,"supporter","직접 저장한 설명이에요.",today]);
  db.run("INSERT INTO gw_session_explanations VALUES(?,?,?)",["vote",existing,"투표에 보낸 설명이에요."]);
  let calls=0;
  const { fakeJudge } = require("./source-judge-fixture");
  // 공공데이터 원문(existing)은 관리자 확인과 같다. 사람이 확인한 원문(review)은 AI가 "추가 확인 필요"로 판단한다고 둔다.
  const easy = createEasyDescription(core,createEvents(db),undefined,{
    easyDescription:async () => { calls++; return GOOD[0]; },
    judgeSourceUsage:fakeJudge(material => material.event.title.endsWith("review") ? "needs_review" : "conditional"),
  });
  const drain = async () => { let n=0; while (await worker.processOne()) n++; return n; };
  const worker = createWorker(core,{}, {},{ generateEasy:easy.generateAutomatic });
  const scan = (enqueue = false) => Object.fromEntries(easy.scanAutomatic({ enqueue }).map(r=>[r.id,r]));
  const planned = scan(true);
  assert.equal(planned[existing].queued,true);
  // 공공누리 유형이 없다는 이유로 보류하지 않는다. 판단 전 원문은 생성 작업에서 AI가 먼저 판단한다.
  assert.equal(planned[review].status,"eligible");
  assert.equal(planned[review].queued,true);
  assert.equal(planned[missing].status,"source_missing");
  assert.equal(planned[manual].status,"worker_explanation");
  assert.equal(planned[ended],undefined);
  assert.equal(planned[outside],undefined);
  assert.equal(scan(true)[existing].queued,false);
  assert.equal(await drain(),2);
  assert.equal(scan()[existing].status,"cached_result");
  // AI의 "추가 확인 필요"는 관리자 보류(source_review)와 따로 센다.
  assert.equal(scan()[review].status,"ai_review");
  assert.equal(scan(true)[review].queued,false);
  assert.equal(easy.cachedText(existing),GOOD[0]);
  assert.equal(calls,1);
  const edited = "새로운 그림을 전시합니다. 이번 작품에는 바다가 담겨 있습니다.";
  core.merge("existing",{description:edited},SOURCE);
  verified(existing,edited,"official_api");
  assert.equal(easy.cachedText(existing),"");
  assert.equal(scan(true)[existing].queued,true);
  assert.equal(await drain(),1);
  assert.equal(calls,2);
  assert.equal(db.get("SELECT count(*) AS n FROM gw_easy_ai_cache WHERE event_id=?",[existing]).n,2);
  assert.equal(db.get("SELECT explanation FROM gw_session_explanations").explanation,"투표에 보낸 설명이에요.");
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation,"직접 저장한 설명이에요.");
  easy.allowSource(review,"https://example.org/terms");
  assert.equal(scan()[review].status,"eligible");
  verified(review,edited,"human_verified");
  // 원문이 바뀌면 관리자 허락과 AI 판단 모두 새 원문에는 없으므로 다시 판단 대상이 된다.
  assert.equal(scan()[review].status,"eligible");
  assert.equal(scan()[review].permission.state,"unconfirmed");
  assert.equal((await easy.generate(missing))[0],422);
  assert.equal(calls,2);
});

test("지원자 요청은 다른 전시의 백그라운드 생성을 기다리지 않고 같은 전시 요청만 공유한다", async t => {
  const { createEasyDescription } = require("../easy-description");
  const db = openDatabase(":memory:");
  const oldKey = config.aiKey;
  config.aiKey = "fixture";
  t.after(() => { config.aiKey = oldKey; db.close(); });
  const core = { db };
  const events = {
    exists: () => true,
    easySource: id => ({ descriptionText:"그림을 전시합니다.", fields:{ title:{ value:id } },
      verifiedSource:{original:"그림을 전시합니다.",source_url:"https://example.com/"+id} }),
  };
  for (const id of ["background", "direct"])
    db.run("INSERT INTO events(id,seq,fields,created) VALUES(?,?,'{}','t')", [id,id]);
  let release;
  const gate = new Promise(resolve => { release=resolve; });
  const calls = [];
  const ai = { easyDescription:async ({ title }) => {
    calls.push(title);
    if (title === "background") await gate;
    return GOOD.join("\n");
  }};
  const background = createEasyDescription(core, events, undefined, ai);
  const web = createEasyDescription(core, events, { requireUser:() => ({ id:"worker" }) }, ai);
  for (const id of ["background","direct"]) background.allowSource(id,"https://example.com/terms");
  const request = async id => {
    let status;
    await web.route({ req:{ method:"POST" }, u:{ pathname:"/api/easy-description/"+id }, send:(_, s) => { status=s; } });
    return status;
  };
  const running = background.generate("background");
  const same = request("background");
  try {
    assert.equal(await request("direct"), 200);
    assert.deepEqual(calls, ["background", "direct"]);
  } finally {
    release();
    await Promise.all([running,same]);
  }
  assert.equal(await same, 200);
});

test("페이지 전체가 한 줄에 저장된 경우 메뉴·일정·후원 정보를 제거한다", () => {
  const intro = "이 전시는 서로 다른 도시에서 살아온 작가들의 작품과 이야기를 소개합니다.";
  const original = "전시 제목 기관 소개 관람 안내 단체 관람 오시는 길 소장품 검색 회원가입 로그인 KR EN 전시 장소 전시실 일시 2026. 11. 5.—2027. 3. 28. 참여작가 작가 이름 " +
    intro + " 공동주최·주관 기관명 공식후원 후원사 개인정보처리방침";
  assert.equal(cleanExhibitionDescription(original), intro);
  assert.equal(cleanExhibitionDescription(intro), intro);
});

test("웹사이트 메뉴가 포함된 자료는 소개 구간을 읽거나 빈 설명으로 둔다", () => {
  const intro = "《작품을 만나는 시간》은 그림을 보며 일상의 풍경을 새롭게 발견하도록 이끄는 전시입니다.";
  assert.equal(cleanExhibitionDescription("조회수 732 추가 입력 행사기간 2026.11.4 ■전시소개 " + intro + " ■작품소개 작품 목록"), intro);
  assert.equal(cleanExhibitionDescription("뒤로가기 메뉴 전시와 프로그램 전시 안내 *전시장 1층입니다. " + intro + " ○ 전시 연계 프로그램 안내"), intro);
  assert.equal(cleanExhibitionDescription("뒤로가기 메뉴 전시와 프로그램 도슨트안내 본 전시는 도슨트를 운영하지 않습니다."), "");
});

test("GPT-5.6 Luna uses Responses with a 4000-token cap for text and search", async () => {
  const { createAI } = require("../ai");
  const { aiProvider, aiKey, model } = config;
  const calls = [];
  const official = "https://gallery.example/exhibitions/42";
  try {
    Object.assign(config, { aiProvider: "openai", aiKey: "mock-key", model: "gpt-5.6-luna" });
    const ai = createAI({ usage() {} }, async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      const body = JSON.parse(options.body);
      calls.push(body);
      const result = body.tools
        ? { candidates: [{ url: official }, { url: "https://unverified.example/" }] }
        : { sentences: GOOD };
      const output = [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(result) }] }];
      if (body.tools) output.unshift({ type: "web_search_call", action: { sources: [{ url: official }] } });
      return { raw: Buffer.from(JSON.stringify({ status: "completed", output })) };
    });
    assert.equal(await ai.easyDescription({ description: "바다를 그린 그림" }), GOOD.join("\n"));
    assert.deepEqual(await ai.discover({ name: "갤러리" }), [{ url: official }]);
    assert(calls.every((request) => request.model === "gpt-5.6-luna" && request.max_output_tokens === 4000));
    assert.equal(calls[1].tools[0].type, "web_search");
  } finally {
    Object.assign(config, { aiProvider, aiKey, model });
  }
});

test("쉬운 글 작성 가이드 검사: 1~3문장·45자·해요체·문장 끝 마침표", () => {
  assert.equal(followsEasyDescriptionRules(""), false);
  assert.equal(followsEasyDescriptionRules(GOOD[0]), true);
  assert.equal(followsEasyDescriptionRules(GOOD.slice(0, 2).join("\n")), true);
  assert.equal(followsEasyDescriptionRules(GOOD.join("\n")), true);
  assert.equal(followsEasyDescriptionRules([...GOOD, "그림이 예뻐요."].join("\n")), false);
  assert.equal(followsEasyDescriptionRules("그림이 예뻐요"), false); // 마침표 누락
  assert.equal(followsEasyDescriptionRules("그림, 사진이 있어요."), false); // 쉼표
  assert.equal(followsEasyDescriptionRules("‘바다’를 볼 수 있어요."), false); // 따옴표
  assert.equal(followsEasyDescriptionRules("그림을 사용함."), false); // 명사형 끝맺음
  assert.equal(followsEasyDescriptionRules("가".repeat(43) + "요."), true); // 45자는 허용
  assert.equal(followsEasyDescriptionRules("가".repeat(44) + "요."), false); // 46자
});

test("가이드 마이그레이션은 예전 AI 캐시와 지원자가 저장한 설명을 보존한다", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-easy-"));
  const file = path.join(dir, "t.sqlite3");
  try {
    let db = openDatabase(file);
    // 예전 가이드로 만든 캐시가 남아 있던 DB를 흉내 낸다
    db.run("DELETE FROM gw_auto_migrations WHERE name LIKE 'easy-ai-cache-reset%'");
    db.run("INSERT INTO gw_easy_ai_cache(cache_key,event_id,model,text,created_at) VALUES('old','ev','m','예전 글이에요.','t')");
    db.run("INSERT INTO gw_worker_explanations(event_id,worker_id,explanation,updated_at) VALUES('ev','w','지원자 글','t')");
    db.close();
    db = openDatabase(file);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_easy_ai_cache").n, 1);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_worker_explanations").n, 1);
    // 리셋은 한 번만: 새 가이드로 만든 캐시는 다시 열어도 남는다
    db.run("INSERT INTO gw_easy_ai_cache(cache_key,event_id,model,text,created_at) VALUES('new','ev','m','새 글','t')");
    db.close();
    db = openDatabase(file);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_easy_ai_cache").n, 2);

    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("새 가이드 프롬프트로 만들고, 같은 원문은 캐시를 다시 써서 Gemini를 한 번만 부른다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gwittum-easy-"));
  const db = openDatabase(path.join(dir, "t.sqlite3"));
  const saved = { request: network.request, aiKey: config.aiKey, model: config.model, provider: config.aiProvider,
    backgroundAiDaily: config.backgroundAiDaily };
  const prompts = [];
  let reply = { sentences: ["당신은 바다 그림을 볼 수 있어요.", "그림은 파란색이에요!", "당신은 큰 그림도 볼 수 있어요"] };
  // 이용 조건 판단 요청(도구 포함)은 MCP 기준 문서를 실제로 읽은 뒤 영수증을 돌려준다. prompts에는 쉬운 설명 요청만 쌓는다.
  const judged = [];
  const judgeDecision = "needs_review";
  network.request = async (url, opts) => {
    if (!url.includes("generativelanguage")) throw Error("unexpected " + url);
    const body = JSON.parse(opts.body);
    if (body.tools?.[0]?.functionDeclarations) {
      const answer = body.contents.at(-1).parts.find(part => part.functionResponse);
      const read = answer?.functionResponse.response.content;
      const parts = answer ? [{ text: JSON.stringify({ decision: judgeDecision, reasons: ["관리자 기록과 기준 문서를 확인했다(S-6.1)."],
        conditions: [], uncertainties: [], cited_sections: ["S-6.1", "S-3.4"],
        policy_version: /policy_version: (\S+)/.exec(read)[1], policy_receipt: /receipt: (\S+)/.exec(read)[1] }) }]
        : [{ functionCall: { name: body.tools[0].functionDeclarations[0].name, args: {} } }];
      if (read) judged.push(read);
      return { raw: Buffer.from(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { role: "model", parts } }] })) };
    }
    prompts.push(body.contents[0].parts[0].text);
    const text = JSON.stringify(reply);
    return { raw: Buffer.from(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }] })) };
  };
  Object.assign(config, { aiKey: "test-key", model: "test-model", aiProvider: "gemini", backgroundAiDaily:10 });
  // server.js는 network.request를 쓰는 AI를 만들 때 읽으므로 스텁을 넣은 뒤에 불러온다
  const { createCore } = require("../core");
  const { createEvents } = require("../events");
  const { createEasyDescription } = require("../easy-description");
  const { background } = require("../api-policy");
  const { handler } = require("../server");
  const core = createCore(db);
  const server = http.createServer(handler(core, { schedule() {} }, { diagnostics: () => ({}) }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const call = (method, p, { token, body } = {}) =>
    new Promise((resolve, reject) => {
      const headers = { Host: "localhost:" + config.port, Origin: "http://localhost:" + config.port };
      if (token) headers.Authorization = "Bearer " + token;
      if (body) headers["Content-Type"] = "application/json";
      const r = http.request({ port: server.address().port, method, path: p, headers }, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(data || "null") }));
      });
      r.on("error", reject);
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  try {
    db.run("INSERT INTO events(id,seq,fields,created) VALUES('ev-sea','s1',?,?)", [
      JSON.stringify({ title: { value: "바다 전시" }, genre: { value: "전시" }, region:{ value:"서울" },
        start: { value: "2020-01-01" }, end: { value: "2099-12-31" } }),
      new Date().toISOString(),
    ]);
    db.run(
      "INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES('ev-sea','바다를 그린 그림을 전시합니다.','https://example.com','human_verified','t')",
    );
    const reg = await call("POST", "/api/mobile/register", {
      body: { username: "worker1", password: "River123!Stone", nickname: "지원자1", role: "worker" },
    });
    const token = reg.json.token;
    assert.equal((await call("GET", "/api/easy-description/ev-sea")).status, 401);

    const automatic = createEasyDescription(core,createEvents(db));
    automatic.allowSource("ev-sea","https://example.com/terms");
    assert.equal(await background.run(true,()=>automatic.generateAutomatic("ev-sea")),"api_success");
    const workerPath = "/api/worker/explanations/ev-sea";
    const workerDetail = await call("GET","/api/events/ev-sea",{ token });
    assert.equal(workerDetail.json.descriptionText,"바다를 그린 그림을 전시합니다.");
    assert.equal(workerDetail.json.easyExplanation,undefined);
    assert.deepEqual((await call("GET",workerPath,{ token })).json,{ text:"",updatedAt:null });
    assert.match(prompts[0], /한자어, 약어, 속어, 은어, 외국어는 쓰지 않는다/);
    assert.match(prompts[0], /특수문자와 문장부호/);
    assert.match(prompts[0], /관람객을 직접 부르지 않는다/);
    assert.match(prompts[0], /모든 문장을.*끝내지 않는다/);
    assert.match(prompts[0], /서술어 하나와 정보 하나만/);

    const group = (await call("POST", "/api/ut/groups", { token, body: { name: "쉬운 소개" } })).json;
    const participant = (await call("POST", "/api/mobile/register", {
      body: { username: "easyreader", password: "River123!Stone", nickname: "읽는 사람", role: "participant" },
    })).json;
    assert.equal((await call("POST", "/api/ut/join", { token: participant.token, body: { code: group.code } })).status, 200);
    assert.equal((await call("POST", "/api/ut/groups/" + group.id + "/catalog-access", { token, body: { enabled: true } })).status, 200);
    const participantPath = "/api/ut/catalog/events/ev-sea";
    assert.equal((await call("GET", "/api/easy-description/ev-sea", { token: participant.token })).status, 403);
    const cachedCard = await call("GET", participantPath, { token: participant.token });
    assert.equal(cachedCard.json.easyExplanation, "바다 그림을 볼 수 있어요.\n그림은 파란색이에요.\n큰 그림도 볼 수 있어요.");
    assert.equal(cachedCard.json.fields.description, undefined);
    assert.equal(cachedCard.json.descriptionText,undefined);
    assert.equal(cachedCard.json.easyExplanationStatus,"available");

    const fields=JSON.parse(db.get("SELECT fields FROM events WHERE id='ev-sea'").fields);
    db.run("INSERT INTO events(id,seq,fields,created) VALUES('ev-archive','archive',?,'t')",[JSON.stringify(fields)]);
    core.saveVerifiedOriginal("ev-archive","An exhibition of paintings.","https://example.com/english","human_verified");
    const archivePath="/api/ut/catalog/events/ev-archive";
    const reader={token:participant.token};
    // 영어 원문도 출처가 확인되면 같은 판단·생성 과정을 거친다(예전에는 한국어가 아니면 원문 없음으로 처리).
    assert.equal((await call("GET",archivePath,reader)).json.easyExplanationStatus,"not_generated");
    const { fingerprint }=require("../../../admin/backend/naver-search");
    const { approveKoreanOriginal }=require("../korean-originals");
    const selected={channel:"website",sourceUrl:"https://example.com/korean",bodyHash:"1".repeat(64)};
    db.run("INSERT INTO gw_exhibition_originals VALUES(?,?,?,?,?,?,?,?,?)",
      ["ev-archive",selected.sourceUrl,selected.bodyHash,selected.channel,"ko",
        "미술관이 모은 그림을 소개하는 전시입니다.","verified",JSON.stringify({eventKey:fingerprint(fields)}),"t"]);
    assert.equal(approveKoreanOriginal(db,"ev-archive",fields,selected),true);
    // 공공누리 유형이 없다는 이유로 보류하지 않는다. AI 판단 전에는 생성 전 상태다.
    assert.equal((await call("GET",archivePath,reader)).json.easyExplanationStatus,"not_generated");
    const archiveService=createEasyDescription(core,createEvents(db),null,{easyDescription:async()=>"그림을 볼 수 있어요."});
    archiveService.allowSource("ev-archive","https://example.com/terms");
    assert.equal(archiveService.queueAutomatic("ev-archive"),true);
    assert.equal((await call("GET",archivePath,reader)).json.easyExplanationStatus,"generation_pending");
    assert.equal(await archiveService.generateAutomatic("ev-archive"),"api_success");
    const ready=(await call("GET",archivePath,reader)).json;
    assert.equal(ready.easyExplanation,"그림을 볼 수 있어요.");
    assert.equal(ready.easyExplanationStatus,"available");
    assert.equal(ready.descriptionText,undefined);
    assert.equal((await call("GET","/api/events/ev-archive",{token})).json.descriptionText,"An exhibition of paintings.");

    const first = await call("POST","/api/easy-description/ev-sea",{ token,body:{} });
    assert.equal(first.status,200);
    assert.equal(first.json.cached,true);
    assert.equal(first.json.text,cachedCard.json.easyExplanation);
    automatic.recordPermission("ev-sea","unconfirmed","https://example.com/review");
    const review = automatic.scanAutomatic().find(row=>row.id==="ev-sea");
    assert.equal(review.verifiedOriginal,true);
    assert.equal(review.cacheReview,"review_required");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation,first.json.text);
    automatic.recordPermission("ev-sea","kogl2","https://example.com/terms");
    // 공공누리 제2유형은 관리자 기록을 AI 판단에 넘긴다. 관리자 기록이 바뀌었으므로 예전 판단을 쓰지 않는다.
    const kogl2=automatic.scanAutomatic().find(row=>row.id==="ev-sea").permission;
    assert.deepEqual([kogl2.state,kogl2.terms,kogl2.judgment],["unconfirmed","kogl2",null]);
    automatic.recordPermission("ev-sea","kogl4","https://example.com/terms");
    assert.equal(automatic.scanAutomatic().find(row=>row.id==="ev-sea").cacheReview,"restricted");
    assert.equal((await call("POST","/api/easy-description/ev-sea",{token})).json.code,"SOURCE_PERMISSION_REQUIRED");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation,"");
    assert.equal(db.get("SELECT count(*) AS n FROM gw_easy_ai_cache WHERE event_id='ev-sea'").n,1);
    db.run("UPDATE gw_verified_sources SET source_url='https://example.com/replacement' WHERE event_id='ev-sea'");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation,"");
    automatic.allowSource("ev-sea","https://example.com/explicit-permission");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation,first.json.text);
    assert.deepEqual((await call("GET",workerPath,{ token })).json,{ text:"",updatedAt:null });
    assert.equal((await call("POST", workerPath, {
      token, body: { text: "당신은 큰 그림을 봐요." },
    })).status, 200);
    assert.equal((await call("GET",workerPath,{ token })).json.text,"당신은 큰 그림을 봐요.");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation, "큰 그림을 봐요.");
    assert.equal(prompts.length, 1);

    // 같은 원문: 모델을 바꿔도 캐시를 다시 쓰고 Gemini는 부르지 않는다
    config.model = "other-model";
    const again = await call("GET", "/api/easy-description/ev-sea", { token });
    assert.equal(again.json.cached, true);
    assert.equal(again.json.text, first.json.text);
    assert.equal(prompts.length, 1);

    const refreshed = await call("POST", "/api/easy-description/ev-sea", { token, body: {} });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.cached, true);
    assert.equal(refreshed.json.text, first.json.text);
    assert.equal(prompts.length, 1);
    assert.equal((await call("GET", "/api/easy-description/ev-sea", { token })).json.cached, true);
    assert.equal(prompts.length, 1);

    // 원문이 바뀌면 새로 만들고, 가이드를 지키지 못한 글은 저장하지 않는다
    db.run("UPDATE gw_verified_sources SET original='산을 그린 그림을 전시합니다.' WHERE event_id='ev-sea'");
    db.run("DELETE FROM gw_worker_explanations WHERE event_id='ev-sea'");
    assert.equal((await call("GET", participantPath, { token: participant.token })).json.easyExplanation, "");
    assert.equal(prompts.length, 1);
    // 바뀐 원문은 관리자 기록이 없으므로 AI가 MCP 기준 문서로 판단한다. "추가 확인 필요"면 만들지 않는다.
    const held = (await call("POST", "/api/easy-description/ev-sea", {token})).json;
    assert.equal(held.code,"SOURCE_USAGE_REVIEW");
    assert.equal(held.usageJudgment.decision,"needs_review");
    assert.match(judged.at(-1), /## \[S-4\] 판단 결과 4가지/);
    assert.equal(prompts.length, 1);
    automatic.allowSource("ev-sea","https://example.com/terms");
    reply = { sentences: ["산, 나무가 있어요", "그림이에요", "크고 넓어요"] };
    const bad = await call("GET", "/api/easy-description/ev-sea", { token });
    assert.equal(bad.status, 502);
    assert.equal(bad.json.code, "EASY_DESCRIPTION_FORMAT");
    assert.equal(prompts.length, 3);
    assert.match(prompts.at(-1), /이전 답변이 형식 검사를 통과하지 못했어요/);
    assert.match(bad.json.error, /쉬운 글 작성 가이드/);
    assert.equal(db.get("SELECT count(*) AS n FROM gw_easy_ai_cache WHERE event_id='ev-sea'").n, 1);

    const description = [
      "걸음의 꼴로 걸음을 보여준다.",
      "─ 이하림 「가시거리보다 멀리」 中 발췌",
      "※ 관람료는 무료이며, 예약 없이 방문하실 수 있습니다.",
      "※ 주차는 인근 유료 주차장을 이용해 주시기 바랍니다.",
      "※ 이동이나 관람에 도움이 필요하시면 현장 스태프에게 말씀해 주세요.",
      "프로그램 소개",
      "공간 소개",
      "해당 공연·전시 프로그램은 주최자·공연자 등의 사정에 따라 변경될 수 있습니다.",
      "전체댓글 (0)",
      "별점 평가 및 댓글 달기를 하시려면 들어가기(로그인) 해 주세요.",
      "0/1000자",
      "30119 세종특별자치시 갈매로 388 정부세종청사 15동",
      "© Ministry of Culture, Sports and Tourism. All rights reserved.",
    ];
    db.run("INSERT INTO events(id,seq,fields,created) VALUES('ev-walk','s2',?,?)", [
      JSON.stringify({ title: { value: "걷기 전시" }, description: { value: description.join("\n") } }),
      new Date().toISOString(),
    ]);
    const detail = await call("GET", "/api/events/ev-walk", { token });
    assert.equal(detail.json.descriptionText, description.slice(0, 2).join("\n"));
    db.run("INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES('ev-walk',?,'https://example.com/walk','human_verified','t')",
      [detail.json.descriptionText]);
    automatic.allowSource("ev-walk","https://example.com/terms");
    reply = { sentences: GOOD };
    const fallback = await call("GET", "/api/easy-description/ev-walk", { token });
    assert.equal(fallback.status, 200);
    assert.match(prompts.at(-1), /걸음의 꼴로 걸음을 보여준다/);
    assert.doesNotMatch(prompts.at(-1), /유료 주차장|전체댓글|정부세종청사/);
    assert.equal((await call("GET", "/api/easy-description/ev-walk", { token })).json.cached, true);
    assert.equal((await call("GET", "/api/easy-description/ev-walk", { token })).status, 200);
    assert.equal((await call("POST", "/api/easy-description/ev-walk", { token, body: {} })).status, 429);
    assert.equal(prompts.length, 4);

    db.run("DELETE FROM gw_easy_ai_cache WHERE event_id='ev-walk'");
    reply = { sentences: [] };
    const callCount = prompts.length;
    const [status, insufficient] = await automatic.generate("ev-walk");
    assert.equal(status, 200);
    assert.equal(insufficient.insufficientDetail, true);
    assert.equal(insufficient.text, "");
    const [cachedStatus, cachedInsufficient] = await automatic.generate("ev-walk");
    assert.equal(cachedStatus, 200);
    assert.equal(cachedInsufficient.cached, true);
    assert.equal(cachedInsufficient.insufficientDetail, true);
    assert.equal(prompts.length, callCount + 1);
  } finally {
    Object.assign(network, { request: saved.request });
    Object.assign(config, { aiKey: saved.aiKey, model: saved.model, aiProvider: saved.provider, backgroundAiDaily:saved.backgroundAiDaily });
    await new Promise((r) => server.close(r));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
