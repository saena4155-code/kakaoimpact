"use strict";
// GET /api/easy-description/:eventId
// 사람이 승인한 공식 소개 원문(gw_verified_sources)만 Gemini에 보내 쉬운 설명 초안을 만든다.
// 결과는 캐시에 저장하고, 지원자가 저장한 설명은 덮어쓰지 않는다(저장은 지원자가 직접 한다).
const crypto = require("node:crypto");
const { config } = require("./config");
const { createAI, EASY_DESCRIPTION_RULES } = require("./ai");
const { httpError, nowIso } = require("./http");

const sentenceSegmenter = new Intl.Segmenter("ko", { granularity: "sentence" });

function followsEasyDescriptionRules(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length >= 3 && lines.length <= 5 && lines.every((line) =>
    [...line].length <= 45 && /[가-힣]요[.!?…。！？]*$/u.test(line) &&
    Array.from(sentenceSegmenter.segment(line)).length === 1,
  );
}

function failureHint(reason) {
  if (reason === "EASY_DESCRIPTION_FORMAT") return "생성된 글이 문장 길이 또는 말투 기준을 충족하지 못했어요. 다시 시도하거나 직접 수정해 주세요.";
  if (/404|NOT_FOUND|model/i.test(reason)) return "Gemini 모델 이름을 확인해 주세요.";
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(reason)) return "Gemini 사용량 제한을 확인해 주세요.";
  if (/401|403|API_KEY|PERMISSION_DENIED/i.test(reason)) return "Gemini API 키와 권한을 확인해 주세요.";
  return "서버 터미널의 [EASY_AI] 오류와 네트워크를 확인해 주세요.";
}

function createEasyDescription(core, events, mobile) {
  const db = core.db;
  const ai = createAI(core);
  const inflight = new Map(); // 같은 요청이 동시에 오면 Gemini는 한 번만 부른다
  const cacheKey = (value) => crypto.createHash("sha256").update(value).digest("hex");

  async function generate(eventId) {
    const event = events.detail(eventId);
    const verified = event.verifiedSource;
    if (!String(verified?.original || "").trim())
      return [
        422,
        {
          error:
            "검증된 공식 소개 원문이 없습니다. 지원자가 직접 쉬운 설명을 작성하거나, 원문 검토 후 승인·등록해 주세요.",
          code: "SOURCE_DESCRIPTION_MISSING",
        },
      ];
    const facts = {
      title: event.fields.title?.value || "",
      genre: event.fields.genre?.value || "",
      description: verified.original,
    };
    const factsJson = JSON.stringify(facts);
    const key = cacheKey(JSON.stringify(["easy-description", eventId, facts]));
    const current = db.get("SELECT text FROM gw_easy_ai_cache WHERE cache_key=?", [key]);
    const cached = current && followsEasyDescriptionRules(current.text) ? current :
      db.all("SELECT cache_key,model,text FROM gw_easy_ai_cache WHERE event_id=? ORDER BY created_at DESC", [eventId])
        .find((entry) => (
          entry.cache_key === cacheKey(entry.model + ":" + eventId + ":" + factsJson) ||
          entry.cache_key === cacheKey(JSON.stringify([entry.model, eventId, EASY_DESCRIPTION_RULES, facts]))
        ) && followsEasyDescriptionRules(entry.text));
    if (cached) return [200, { text: cached.text, source: "gemini", cached: true }];
    if (!config.aiKey)
      return [
        503,
        {
          configured: false,
          error: "Gemini API 키가 설정되지 않았어요. server/.env의 GEMINI_API_KEY를 확인해 주세요.",
        },
      ];
    try {
      if (!inflight.has(key)) {
        const job = ai
          .easyDescription(facts)
          .then((text) => {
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
      return [200, { text, source: "gemini", cached: false, verifiedSourceUrl: verified.source_url }];
    } catch (err) {
      const reason = String(err.message || err);
      console.error("[EASY_AI]", reason.slice(0, 200));
      return [502, { error: "쉬운 설명 생성 실패: " + failureHint(reason) }];
    }
  }

  async function route({ req, u, send }) {
    const prefix = "/api/easy-description/";
    if (!u.pathname.startsWith(prefix)) return false;
    if (req.method !== "GET") throw httpError(405, "METHOD_NOT_ALLOWED");
    mobile.requireUser(req);
    const [status, body] = await generate(decodeURIComponent(u.pathname.slice(prefix.length)));
    send(body, status);
    return true;
  }

  return { route };
}

module.exports = { createEasyDescription };
