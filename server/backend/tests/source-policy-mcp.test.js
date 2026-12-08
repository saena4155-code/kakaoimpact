"use strict";
// 저작권·공공누리 기준 문서 MCP 서버와 AI 판단 구조
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMcpClient } = require("../mcp/client");
const { readPolicy } = require("../prompts/source-policy");
const { openDatabase } = require("../database");
const { createCore } = require("../core");
const { createEvents } = require("../events");
const { createAI } = require("../ai");
const { createEasyDescription, validateJudgment } = require("../easy-description");
const { config } = require("../config");
const { fakeJudge } = require("./source-judge-fixture");
const { todayKST } = require("../http");
const today = todayKST();

const original = "이번 전시는 나무와 흙으로 만든 조각 작품을 소개합니다. 작가는 숲에서 주운 재료를 씁니다.";

test("MCP 서버는 표준 initialize·tools/list·tools/call·resources/read로 기준 문서를 제공한다", async t => {
  const client = createMcpClient();
  t.after(() => client.close());
  const info = await client.info();
  assert.equal(info.name, "goruda-source-policy");
  assert.equal(info.protocolVersion, "2025-06-18");
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["get_source_usage_policy"]);
  const policy = readPolicy();
  const first = await client.callTool("get_source_usage_policy", {});
  const second = await client.callTool("get_source_usage_policy", { section: "S-2" });
  assert.equal(first.structuredContent.policy_version, policy.version);
  assert.equal(first.structuredContent.policy_sha256, policy.sha256);
  assert.notEqual(first.structuredContent.receipt, second.structuredContent.receipt);
  assert.ok(first.content[0].text.endsWith(policy.text));
  assert.match(second.content[0].text, /공공누리 유형/);
  assert.doesNotMatch(second.content[0].text, /\[S-5\]/);
  const resource = await client.readResource("policy://goruda/source-usage-policy");
  assert.equal(resource.contents[0].text, policy.text);
  await assert.rejects(client.callTool("unknown_tool", {}), /Unknown tool/);
});

test("기준 문서에는 공공누리 0~4유형과 법령 출처·확인일이 있고 조항 번호가 겹치지 않는다", () => {
  const policy = readPolicy();
  for (const id of ["S-2.0", "S-2.1", "S-2.2", "S-2.3", "S-2.4", "S-1.8", "S-1.12", "S-5.4", "S-5.7", "S-5.8"])
    assert.ok(policy.sections.includes(id), id);
  assert.match(policy.text, /law\.go\.kr/);
  assert.match(policy.text, /kogl\.or\.kr/);
  assert.match(policy.text, /확인일 2026-12-08/);
  assert.equal(new Set(policy.sections).size, policy.sections.length);
});

test("OpenAI 경로: AI가 요청한 도구 호출을 실제 MCP tools/call로 전달하고 결과를 돌려준다", async t => {
  const saved = { aiKey: config.aiKey, model: config.model, provider: config.aiProvider };
  Object.assign(config, { aiKey: "test", model: "gpt-test", aiProvider: "openai" });
  const db = openDatabase(":memory:");
  const client = createMcpClient();
  t.after(() => { Object.assign(config, saved); client.close(); db.close(); });
  const bodies = [];
  const transport = async (url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (bodies.length === 1)
      return { raw: Buffer.from(JSON.stringify({ status: "completed", output: [
        { type: "reasoning", id: "rs_1", encrypted_content: "x" },
        { type: "function_call", call_id: "call_1", name: "get_source_usage_policy", arguments: "{}" }] })) };
    const output = body.input.find(item => item.type === "function_call_output").output;
    const answer = { decision: "conditional", reasons: ["공식 홈페이지 전시 소개다(S-5.1)."], conditions: ["출처 링크 보존(S-3.4)."],
      uncertainties: ["저작권 고지 미확인(S-5.1)."], cited_sections: ["S-5.1", "S-3.4"],
      policy_version: /policy_version: (\S+)/u.exec(output)[1], policy_receipt: /receipt: (\S+)/u.exec(output)[1] };
    return { raw: Buffer.from(JSON.stringify({ status: "completed", output: [
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] }] })) };
  };
  const ai = createAI(createCore(db), transport, { mcp: client });
  const raw = await ai.judgeSourceUsage({ original_text: original });
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].tools.map(tool => [tool.type, tool.name]), [["function", "get_source_usage_policy"]]);
  assert.equal(bodies[0].tool_choice, "required");
  assert.doesNotMatch(bodies[0].input[0].content[0].text, /\[S-2\.3\]/, "기준 문서는 프롬프트에 붙이지 않는다");
  const relayed = bodies[1].input.find(item => item.type === "function_call_output");
  assert.equal(relayed.call_id, "call_1");
  assert.ok(relayed.output.includes(readPolicy().text), "MCP로 받은 기준 문서 전문이 AI에게 전달된다");
  assert.ok(bodies[1].input.some(item => item.type === "reasoning"), "이전 출력(추론 항목 포함)을 이어 보낸다");
  assert.equal(raw.mcp.calls.length, 1);
  assert.equal(raw.mcp.calls[0].receipt, raw.result.policy_receipt);
  assert.equal(validateJudgment(raw, readPolicy()).decision, "conditional");
  assert.equal(db.get("SELECT requests FROM gw_api_metrics WHERE provider='openai'").requests, 2);
});

test("판단 검증: MCP를 부르지 않았거나 영수증·조항이 기준 문서와 다르면 받아들이지 않는다", async () => {
  const policy = readPolicy();
  const raw = await fakeJudge(() => "conditional")({});
  assert.equal(validateJudgment(raw, policy).decision, "conditional");
  const broken = (patch, mcp = raw.mcp) => ({ result: { ...raw.result, ...patch }, mcp });
  assert.throws(() => validateJudgment(broken({}, { calls: [] }), policy), /SOURCE_JUDGMENT_NO_MCP/);
  assert.throws(() => validateJudgment(broken({ policy_receipt: "made-up" }), policy), /SOURCE_JUDGMENT_RECEIPT/);
  assert.throws(() => validateJudgment(broken({ policy_version: "old" }), policy), /SOURCE_JUDGMENT_RECEIPT/);
  assert.throws(() => validateJudgment(broken({ cited_sections: ["저작권법 제999조"] }), policy), /SOURCE_JUDGMENT_CITATION/);
  assert.throws(() => validateJudgment(broken({ decision: "allowed" }), policy), /SOURCE_JUDGMENT_INVALID/);
  assert.throws(() => validateJudgment(broken({ conditions: [] }), policy), /SOURCE_JUDGMENT_INVALID/);
  const partial = { ...raw.mcp, calls: [{ ...raw.mcp.calls[0], section: "S-2" }] };
  assert.throws(() => validateJudgment(broken({}, partial), policy), /SOURCE_JUDGMENT_CITATION/, "읽지 않은 절은 인용할 수 없다");
});

function services(t, decide) {
  const db = openDatabase(":memory:");
  const saved = config.aiKey;
  config.aiKey = "fixture";
  t.after(() => { config.aiKey = saved; db.close(); });
  const core = createCore(db), events = createEvents(db), seen = [];
  let easyCalls = 0;
  const easy = createEasyDescription(core, events, undefined, {
    judgeSourceUsage: fakeJudge(decide, seen),
    easyDescription: async () => { easyCalls++; return "나무로 만든 조각을 볼 수 있어요."; },
  });
  const seed = (seq, url = "https://museum.example/exhibitions/" + seq) => {
    const id = core.merge(seq, { title: "숲 조각 " + seq, genre: "전시", venue: "숲미술관", region: "서울", start: today, end: today }, { provider: "fixture" });
    core.saveVerifiedOriginal(id, original, url, "human_verified");
    return id;
  };
  return { db, easy, seed, seen, calls: () => easyCalls };
}

test("공공누리 유형이 없어도 AI 판단으로 생성하고, 판단 결과·근거·기준 버전을 따로 저장한다", async t => {
  const { db, easy, seed, seen, calls } = services(t, () => "conditional");
  const id = seed("no-kogl");
  const [status, body] = await easy.generate(id);
  assert.equal(status, 200);
  assert.equal(body.usageJudgment.decision, "conditional");
  assert.match(body.usageJudgment.note, /최종 판단이 아니에요/);
  assert.equal(seen[0].kogl_type, null);
  assert.equal(seen[0].source.url, "https://museum.example/exhibitions/no-kogl");
  assert.equal(seen[0].original_text, original);
  const row = db.get("SELECT * FROM gw_easy_source_judgments WHERE event_id=?", [id]);
  assert.equal(row.policy_version, readPolicy().version);
  assert.equal(row.source_language, "ko");
  assert.equal(JSON.parse(row.mcp).calls[0].name, "get_source_usage_policy");
  assert.equal(db.get("SELECT text FROM gw_easy_ai_cache WHERE cache_key=?", [row.cache_key]).text, "나무로 만든 조각을 볼 수 있어요.");
  assert.equal(db.get("SELECT COUNT(*) n FROM gw_easy_source_decisions").n, 0, "AI 판단은 관리자 기록을 만들지 않는다");
  assert.equal((await easy.generate(id))[1].cached, true);
  assert.equal(seen.length, 1);
  assert.equal(calls(), 1);
});

test("AI가 이용 제한 또는 추가 확인 필요로 판단하면 만들지 않고, 보류 상태를 구분한다", async t => {
  const { easy, seed, calls } = services(t, material => material.event.title.endsWith("ban") ? "restricted" : "needs_review");
  const banned = seed("ban"), unclear = seed("unclear");
  const [status, body] = await easy.generate(banned);
  assert.deepEqual([status, body.code, body.usageJudgment.decision], [422, "SOURCE_USAGE_RESTRICTED", "restricted"]);
  assert.equal((await easy.generate(unclear))[1].code, "SOURCE_USAGE_REVIEW");
  assert.equal(calls(), 0);
  const status2 = Object.fromEntries(easy.scanAutomatic().map(row => [row.id, row.status]));
  assert.equal(status2[banned], "source_review");
  assert.equal(status2[unclear], "ai_review");
  assert.equal(easy.participantExplanation(unclear).status, "permission_review");
});

test("관리자 기록이 AI 판단보다 우선하고, AI 판단이 관리자 기록·지원자 설명을 바꾸지 않는다", async t => {
  const { db, easy, seed, seen, calls } = services(t, () => "needs_review");
  const allowed = seed("admin-ok"), restricted = seed("admin-no"), kogl1 = seed("admin-kogl1");
  easy.allowSource(allowed, "https://museum.example/permission");
  easy.recordPermission(restricted, "kogl4", "https://museum.example/kogl");
  easy.recordPermission(kogl1, "kogl1", "https://museum.example/kogl");
  db.run("INSERT INTO gw_worker_explanations VALUES(?,?,?,?)", [allowed, "supporter", "지원자가 쓴 설명이에요.", "t"]);
  const before = db.all("SELECT * FROM gw_easy_source_decisions ORDER BY event_id");
  assert.equal((await easy.generate(allowed))[0], 200, "관리자 허락이 있으면 AI가 추가 확인 필요라고 해도 만든다");
  assert.equal((await easy.generate(restricted))[1].code, "SOURCE_PERMISSION_REQUIRED");
  assert.equal(seen.length, 1, "관리자 이용 제한 원문은 AI에 보내지 않는다");
  assert.equal(seen[0].admin_decision.terms, "explicit");
  assert.equal((await easy.generate(kogl1))[1].code, "SOURCE_USAGE_REVIEW");
  assert.equal(seen[1].kogl_type, "공공누리 제1유형");
  assert.deepEqual(db.all("SELECT * FROM gw_easy_source_decisions ORDER BY event_id"), before);
  assert.equal(db.get("SELECT explanation FROM gw_worker_explanations").explanation, "지원자가 쓴 설명이에요.");
  assert.equal(calls(), 1);
});

test("공공데이터 원문이어도 AI가 이용 제한(예: 페이지의 변경금지 고지)으로 판단하면 만들지 않는다", async t => {
  const db = openDatabase(":memory:");
  const saved = config.aiKey;
  config.aiKey = "fixture";
  t.after(() => { config.aiKey = saved; db.close(); });
  const { SOURCE } = require("../culture-api");
  const core = createCore(db), events = createEvents(db), seen = [];
  let easyCalls = 0;
  const easy = createEasyDescription(core, events, undefined, {
    judgeSourceUsage: fakeJudge(() => "restricted", seen),
    easyDescription: async () => { easyCalls++; return "조각을 볼 수 있어요."; },
  });
  const id = core.merge("dataset", { title: "공공데이터 전시", genre: "전시", description: original }, SOURCE);
  db.run("INSERT INTO gw_verified_sources VALUES(?,?,?,?,?)", [id, original, "https://museum.example/dataset", "official_api", "t"]);
  assert.equal(easy.inspectAutomatic(id).permission.state, "confirmed");
  const [status, body] = await easy.generate(id);
  assert.deepEqual([status, body.code], [422, "SOURCE_USAGE_RESTRICTED"]);
  assert.equal(seen[0].admin_decision.terms, "public_dataset");
  assert.equal(easyCalls, 0);
});
