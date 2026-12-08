"use strict";
// 단위 테스트용 AI 이용 조건 판단. 실제 MCP 호출 결과와 같은 모양(영수증·버전·해시)을 기준 문서로 만든다.
// 실제 MCP 서버를 거치는 경로는 source-policy-mcp.test.js와 easy.test.js(Gemini 경로)에서 확인한다.
const { readPolicy } = require("../prompts/source-policy");

function fakeJudge(decide = () => "needs_review", seen = []) {
  let count = 0;
  return async (material) => {
    seen.push(material);
    const policy = readPolicy(), receipt = "fixture-" + (++count);
    const decision = decide(material);
    return {
      result: { decision, reasons:["테스트 판단(S-0.2)."], conditions: decision === "conditional" ? ["출처 링크 보존(S-3.4)."] : [],
        uncertainties: [], cited_sections: ["S-0.2", "S-3.4"], policy_version: policy.version, policy_receipt: receipt },
      mcp: { server:{ name:"fixture" }, tools:["get_source_usage_policy"], calls:[{ name:"get_source_usage_policy", ok:true,
        receipt, policy_version:policy.version, policy_sha256:policy.sha256, section:"all" }] },
    };
  };
}

module.exports = { fakeJudge };
