"use strict";
// 최소 MCP 클라이언트(stdio). 고루다 서버가 MCP 호스트가 되어 기준 문서 MCP 서버를 자식 프로세스로 실행하고,
// AI가 요청한 도구 호출을 MCP tools/call로 그대로 전달한다.
const { spawn } = require("node:child_process");
const path = require("node:path");
const readline = require("node:readline");

const PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_SERVER = path.join(__dirname, "source-policy-server.js");

function createMcpClient({ command = process.execPath, args = [DEFAULT_SERVER], timeout = 15000, onLog } = {}) {
  let child = null, ready = null, nextId = 1, serverInfo = null;
  const pending = new Map();

  function fail(error) {
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(error); }
    pending.clear();
    child = null;
    ready = null;
  }

  function send(method, params) {
    if (!child) return Promise.reject(Error("MCP_NOT_RUNNING"));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error("MCP_TIMEOUT")); }, timeout);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  function start() {
    if (ready) return ready;
    child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const current = child;
    // MCP 서버 프로세스가 고루다 서버(또는 테스트)의 종료를 막지 않게 한다. 대기 중인 요청은 타이머가 살려 둔다.
    current.unref();
    for (const stream of [current.stdin, current.stdout, current.stderr]) stream?.unref?.();
    readline.createInterface({ input: current.stdout }).on("line", (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(Object.assign(Error("MCP_ERROR: " + message.error.message), { mcpCode: message.error.code }));
      else entry.resolve(message.result);
    });
    readline.createInterface({ input: current.stderr }).on("line", (line) => onLog?.(line));
    current.on("error", (error) => { if (child === current) fail(error); });
    current.on("exit", (code) => { if (child === current) fail(Error("MCP_EXITED_" + code)); });
    current.stdin.on("error", () => {});
    ready = (async () => {
      const result = await send("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: "goruda-server", version: "1.3.2" } });
      serverInfo = { ...result.serverInfo, protocolVersion: result.protocolVersion };
      current.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      return serverInfo;
    })();
    ready.catch(() => { if (child === current) { current.kill(); fail(Error("MCP_INIT_FAILED")); } });
    return ready;
  }

  return {
    async info() { return start(); },
    async listTools() { await start(); return (await send("tools/list", {})).tools || []; },
    async callTool(name, args) { await start(); return send("tools/call", { name, arguments: args || {} }); },
    async readResource(uri) { await start(); return send("resources/read", { uri }); },
    close() { if (child) { const current = child; fail(Error("MCP_CLOSED")); current.kill(); } },
  };
}

let shared = null;
function sourcePolicyMcp() {
  if (!shared) {
    shared = createMcpClient({ onLog: (line) => console.info(line) });
    process.once("exit", () => shared?.close());
  }
  return shared;
}

module.exports = { createMcpClient, sourcePolicyMcp, PROTOCOL_VERSION };
