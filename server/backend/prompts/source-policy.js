"use strict";
// 저작권·공공누리 기준 문서(source-usage-policy.md)를 읽는다.
// MCP 서버가 이 문서를 AI에 제공하고, 서버는 AI가 인용한 조항 번호와 버전을 같은 문서로 검증한다.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const POLICY_FILE = path.join(__dirname, "source-usage-policy.md");
let cached = null;

function readPolicy(file = POLICY_FILE) {
  const stat = fs.statSync(file);
  if (cached?.file === file && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.policy;
  const text = fs.readFileSync(file, "utf8");
  const version = /^policy_version:\s*(\S+)\s*$/mu.exec(text)?.[1];
  if (!version) throw Error("SOURCE_POLICY_VERSION_MISSING");
  const sections = [...new Set([...text.matchAll(/\[(S-\d+(?:\.\d+)?)\]/gu)].map(match => match[1]))];
  const policy = Object.freeze({
    text, version, sections, file,
    sha256: crypto.createHash("sha256").update(text).digest("hex"),
  });
  cached = { file, mtimeMs: stat.mtimeMs, size: stat.size, policy };
  return policy;
}

// "## [S-5] ..." 같은 큰 절 하나만 잘라낸다.
function policySection(policy, id) {
  const top = /^S-\d+/u.exec(String(id || ""))?.[0];
  if (!top) return null;
  const lines = policy.text.split(/\r?\n/u);
  const start = lines.findIndex(line => line.startsWith(`## [${top}]`));
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

module.exports = { readPolicy, policySection, POLICY_FILE };
