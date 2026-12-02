"use strict";
// GET /api/easy-description/:eventId
// 전시 상세 화면에 표시하는 정리된 소개로 쉬운 설명 초안을 만든다.
// 결과는 캐시에 저장하고, 지원자가 저장한 설명은 덮어쓰지 않는다(저장은 지원자가 직접 한다).
const crypto = require("node:crypto");
const { config } = require("./config");
const { createAI, EASY_GUIDE_VERSION, EASY_DESCRIPTION_RULES } = require("./ai");
const { httpError, nowIso } = require("./http");
const participantEasyText = (text) => String(text || "").replace(/(^|[.\n])([ \t]*)당신은[ \t]+/gu, "$1$2");

// 쉬운 글 작성 가이드 검사: 1~3문장, 한 줄에 한 문장(45자 이내), 해요체로 끝남,
// 문장부호는 각 문장 끝에 마침표 한 개만 허용한다.
function followsEasyDescriptionRules(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length >= 1 && lines.length <= 3 && lines.every((line) =>
    [...line].length <= 45 && /^[가-힣A-Za-z0-9 ]+\.$/u.test(line) && /[가-힣]요\.$/u.test(line),
  );
}

function failureHint(reason) {
  const provider = config.aiProvider === "openai" ? "OpenAI" : "Gemini";
  if (reason === "EASY_DESCRIPTION_FORMAT") return "생성된 글이 쉬운 글 작성 가이드(문장 수·길이·말투·문장부호)를 지키지 못했어요. 다시 시도하거나 직접 수정해 주세요.";
  if (/max_output_tokens/i.test(reason)) return "출력 토큰 한도에 도달했어요.";
  if (/404|NOT_FOUND|model/i.test(reason)) return `${provider} 모델 이름과 사용 권한을 확인해 주세요.`;
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(reason)) return `${provider} 사용량 제한을 확인해 주세요.`;
  if (/401|403|API_KEY|PERMISSION_DENIED/i.test(reason)) return `${provider} API 키와 권한을 확인해 주세요.`;
  return "서버 터미널의 [EASY_AI] 오류와 네트워크를 확인해 주세요.";
}

function normalizeEasyDraft(text) {
  return participantEasyText(text).normalize("NFKC").split(/\r?\n/u).map(line => line.trim()
    .replace(/^[-*•]\s+/u, "").replace(/[《》〈〉「」『』‘’“”]/gu, "")
    .replace(/\s+/gu, " ").replace(/[。.!?]+$/u,".")).filter(Boolean).join("\n");
}

function createEasyDescription(core, events, mobile, ai = createAI(core)) {
  const db = core.db;
  const inflight = new Map(); // 같은 요청이 동시에 오면 Gemini는 한 번만 부른다
  const cacheKey = (value) => crypto.createHash("sha256").update(value).digest("hex");

  function source(eventId) {
    const event = events.easySource(eventId);
    const { descriptionText: description, verifiedSource: verified } = event;
    const facts = { title: event.fields.title?.value || "", genre: event.fields.genre?.value || "", description };
    const key = cacheKey(JSON.stringify(["easy-description", EASY_GUIDE_VERSION, EASY_DESCRIPTION_RULES, eventId, facts]));
    const posterApproval=["title","description"].some(field=>event.fields[field]?.actor==="poster-ocr");
    return { facts, key, verified, posterApproval,posterIntroduction:event.fields.description?.actor==="poster-ocr"&&!verified?.original };
  }
  const cachedAt = (key) => {
    const record = db.get("SELECT text,model FROM gw_easy_ai_cache WHERE cache_key=?", [key]);
    return record && followsEasyDescriptionRules(record.text) ? record : null;
  };
  function cachedText(eventId) {
    const {key,posterApproval}=source(eventId);
    const prior=posterApproval?db.get("SELECT text FROM gw_easy_ai_cache WHERE event_id=? ORDER BY created_at DESC LIMIT 1",[eventId]):null;
    return cachedAt(key)?.text || (prior&&followsEasyDescriptionRules(prior.text)?prior.text:"");
  }

  async function generate(eventId) {
    const { facts, key, verified,posterApproval } = source(eventId);
    const description = facts.description;
    if (!description)
      return [
        422,
        {
          error:
            "전시 소개가 없어요. 관리자 화면에서 전시 소개를 입력하거나, 지원자가 쉬운 설명을 직접 작성해 주세요.",
          code: "SOURCE_DESCRIPTION_MISSING",
        },
      ];
    const cached = cachedAt(key);
    if (cached)
      return [200, { text: cached.text, source: cached.model.startsWith("gpt-") ? "openai" : "gemini", cached: true }];
    const oldPosterText=posterApproval&&cachedText(eventId);
    if(oldPosterText)return [200,{text:oldPosterText,cached:true}];
    if (!config.aiKey)
      return [
        503,
        {
          configured: false,
          error: `AI API 키가 설정되지 않았어요. server/.env의 ${config.aiProvider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY"}를 확인해 주세요.`,
        },
      ];
    try {
      if (!inflight.has(key)) {
        const job = ai
          .easyDescription(facts)
          .then(async (draft) => {
            let text = normalizeEasyDraft(draft);
            if (!followsEasyDescriptionRules(text)) text = normalizeEasyDraft(await ai.easyDescription(facts,draft));
            if (!followsEasyDescriptionRules(text)) throw Error("EASY_DESCRIPTION_FORMAT");
            db.run(
              "INSERT OR REPLACE INTO gw_easy_ai_cache(cache_key,event_id,model,text,created_at) VALUES(?,?,?,?,?)",
              [key, eventId, config.model, text, nowIso()],
            );
            return text;
          })
          .finally(() => inflight.delete(key));
        inflight.set(key, job);
      }
      const text = await inflight.get(key);
      return [200, { text, source: config.aiProvider, cached: false, ...(verified?.source_url ? { verifiedSourceUrl: verified.source_url } : {}) }];
    } catch (err) {
      const reason = String(err.message || err);
      console.error("[EASY_AI]", reason.slice(0, 200));
      return [502, { code:reason === "EASY_DESCRIPTION_FORMAT" ? reason : "EASY_GENERATION_FAILED", error: "쉬운 설명 생성 실패: " + failureHint(reason) }];
    }
  }

  async function route({ req, u, send }) {
    const prefix = "/api/easy-description/";
    if (!u.pathname.startsWith(prefix)) return false;
    const refresh = req.method === "POST";
    if (!refresh && req.method !== "GET") throw httpError(405, "METHOD_NOT_ALLOWED");
    mobile.requireUser(req, "worker", "지원자만 AI 쉬운 설명을 생성할 수 있어요.");
    const [status, body] = await generate(decodeURIComponent(u.pathname.slice(prefix.length)));
    send(body, status);
    return true;
  }

  async function generateApprovedPoster(eventId) {
    if(!source(eventId).posterIntroduction || db.get("SELECT 1 FROM gw_worker_explanations WHERE event_id=? LIMIT 1",[eventId]) ||
       db.get("SELECT 1 FROM gw_easy_ai_cache WHERE event_id=? LIMIT 1",[eventId]))return "preserved";
    const [status]=await generate(eventId);
    return status===200?"generated":"unavailable";
  }
  return { route, generate, cachedText, generateApprovedPoster };
}

module.exports = { createEasyDescription, followsEasyDescriptionRules, participantEasyText };
