#!/usr/bin/env node
"use strict";
// 고루다 저작권·공공누리 기준 MCP 서버 (Model Context Protocol, stdio 전송).
// 표준 MCP 클라이언트(고루다 서버, Claude Desktop, MCP Inspector 등)가 이 프로세스를 실행하고
// JSON-RPC 2.0 메시지를 한 줄에 하나씩 주고받는다.
//   node backend/mcp/source-policy-server.js
// 제공하는 것
//   tools/call get_source_usage_policy : 기준 문서 전문(또는 한 절)과 버전·해시·영수증(receipt)
//   resources/read policy://goruda/source-usage-policy : 기준 문서 전문
// 영수증은 호출마다 새로 만든다. AI가 최종 판단에 같은 영수증을 적어야 서버가 판단을 받아들인다.
const crypto = require("node:crypto");
const readline = require("node:readline");
const { readPolicy, policySection } = require("../prompts/source-policy");

const SERVER_INFO = { name: "goruda-source-policy", version: "1.0.0" };
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];
const RESOURCE_URI = "policy://goruda/source-usage-policy";
const TOOL = {
  name: "get_source_usage_policy",
  title: "고루다 전시 원문 이용 기준 읽기",
  description: "전시 원문의 저작권·공공누리 이용 조건을 판단하기 전에 반드시 호출한다. " +
    "고루다 전시 원문 이용 기준 문서(Markdown)와 policy_version, receipt를 돌려준다. " +
    "section을 비우면 문서 전체, 'S-5'처럼 주면 그 절만 돌려준다.",
  inputSchema: {
    type: "object",
    properties: { section: { type: "string", description: "선택. 읽을 절 번호(예: S-2, S-5). 비우면 전체 문서." } },
    additionalProperties: false,
  },
};

function log(...parts) { process.stderr.write("[source-policy-mcp] " + parts.join(" ") + "\n"); }

function callTool(name, args = {}) {
  if (name !== TOOL.name) throw Object.assign(Error("Unknown tool: " + name), { code: -32602 });
  const policy = readPolicy();
  const section = typeof args.section === "string" && args.section.trim() ? args.section.trim() : "";
  const body = section ? policySection(policy, section) : policy.text;
  if (body == null) return { isError: true, content: [{ type: "text", text: `절 ${section}을(를) 찾지 못했어요. 절 번호 예: S-2, S-5` }] };
  const receipt = "pol-" + crypto.randomBytes(9).toString("hex");
  log("tools/call", name, "section=" + (section || "all"), "version=" + policy.version, "receipt=" + receipt);
  const meta = { policy_version: policy.version, policy_sha256: policy.sha256, receipt, section: section || "all" };
  return {
    content: [{ type: "text", text:
      `policy_version: ${policy.version}\npolicy_sha256: ${policy.sha256}\nreceipt: ${receipt}\n` +
      "판단 결과의 policy_version과 policy_receipt에 위 값을 그대로 적는다.\n\n" + body }],
    structuredContent: meta,
  };
}

function handle(message) {
  const { method, params = {} } = message;
  switch (method) {
    case "initialize": {
      const version = SUPPORTED.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED[0];
      return { protocolVersion: version, capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "전시 원문 이용 조건을 판단하기 전에 get_source_usage_policy를 호출해 기준 문서를 읽는다." };
    }
    case "ping": return {};
    case "tools/list": return { tools: [TOOL] };
    case "tools/call": return callTool(params.name, params.arguments || {});
    case "resources/list": {
      const policy = readPolicy();
      return { resources: [{ uri: RESOURCE_URI, name: "source-usage-policy.md", title: "고루다 전시 원문 이용 기준",
        mimeType: "text/markdown", description: "policy_version " + policy.version }] };
    }
    case "resources/read": {
      if (params.uri !== RESOURCE_URI) throw Object.assign(Error("Resource not found"), { code: -32002 });
      const policy = readPolicy();
      log("resources/read", RESOURCE_URI, "version=" + policy.version);
      return { contents: [{ uri: RESOURCE_URI, mimeType: "text/markdown", text: policy.text }] };
    }
    default: throw Object.assign(Error("Method not found: " + method), { code: -32601 });
  }
}

function reply(payload) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...payload }) + "\n"); }

function onLine(line) {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return reply({ id: null, error: { code: -32700, message: "Parse error" } }); }
  for (const item of Array.isArray(message) ? message : [message]) {
    const notification = item.id === undefined || item.id === null;
    if (item.jsonrpc !== "2.0" || typeof item.method !== "string") {
      if (!notification) reply({ id: item.id, error: { code: -32600, message: "Invalid Request" } });
      continue;
    }
    if (notification) continue; // notifications/initialized 등은 응답하지 않는다.
    try { reply({ id: item.id, result: handle(item) }); }
    catch (error) { reply({ id: item.id, error: { code: error.code || -32603, message: String(error.message || error) } }); }
  }
}

if (require.main === module) {
  readline.createInterface({ input: process.stdin }).on("line", onLine).on("close", () => process.exit(0));
  log("ready", "policy_version=" + readPolicy().version);
}

module.exports = { handle, TOOL, RESOURCE_URI, SERVER_INFO };
