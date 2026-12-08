"use strict";
// GET /api/easy-description/:eventId
// 전시 상세 화면에 표시하는 정리된 소개로 쉬운 설명 초안을 만든다.
// 결과는 캐시에 저장하고, 지원자가 저장한 설명은 덮어쓰지 않는다(저장은 지원자가 직접 한다).
const crypto = require("node:crypto");
const { config } = require("./config");
const { createAI, EASY_GUIDE_VERSION, EASY_DESCRIPTION_RULES } = require("./ai");
const { httpError, nowIso, rateLimiter, todayKST } = require("./http");
const { classify, apiError } = require("./api-policy");
const { isActiveExhibition } = require("./events");
const { SOURCE } = require("./culture-api");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { publicExhibitionUrl } = require("./exhibition-url");
const { loads } = require("./core");
const pendingByDatabase = new WeakMap();
const restrictedTerms = ["restricted","kogl3","kogl4"];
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
  if (reason === "EASY_DESCRIPTION_FORMAT") return "생성된 글이 쉬운 글 작성 가이드(문장 수·길이·말투·문장부호)를 지키지 못했어요. 다시 시도하거나 직접 수정해 주세요.";
  if (/max_output_tokens/i.test(reason)) return "출력 토큰 한도에 도달했어요.";
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(reason)) return "사용량 한도에 도달했어요. 잠시 후 다시 시도해 주세요.";
  return "잠시 후 다시 시도하거나 쉬운 설명을 직접 작성해 주세요.";
}

function normalizeEasyDraft(text) {
  return participantEasyText(text).normalize("NFKC").split(/\r?\n/u).map(line => line.trim()
    .replace(/^[-*•]\s+/u, "").replace(/[《》〈〉「」『』‘’“”]/gu, "")
    .replace(/\s+/gu, " ").replace(/[。.!?]+$/u,".")).filter(Boolean).join("\n");
}

function createEasyDescription(core, events, mobile, ai = createAI(core)) {
  const db = core.db;
  if (!pendingByDatabase.has(db)) pendingByDatabase.set(db, new Map());
  const inflight = pendingByDatabase.get(db);
  const allowWorker = rateLimiter(10, 15 * 60 * 1000);
  const allowInteractive = rateLimiter(60, 60 * 1000);
  const cacheKey = (value) => crypto.createHash("sha256").update(value).digest("hex");
  const korean = value => {
    const text=String(value || "");
    const count=(text.match(/[가-힣]/gu) || []).length;
    return count>0 && (text.match(/[A-Za-z]/gu) || []).length<=count*2;
  };

  function source(eventId) {
    const event = events.easySource(eventId);
    const { descriptionText: description, verifiedSource: verified } = event;
    const facts = { title: event.fields.title?.value || "", genre: event.fields.genre?.value || "", description };
    const key = cacheKey(JSON.stringify(["easy-description", EASY_GUIDE_VERSION, EASY_DESCRIPTION_RULES, eventId, facts]));
    const poster = event.fields.description;
    const approvedSource = verified?.original ? verified :
      poster?.actor === "poster-ocr" && poster.source?.kind === "approved_poster_ocr" && description ?
        { original:description, source_url:publicExhibitionUrl(poster.source.url) } : null;
    const baseline={facts,key,verified,approvedSource,fields:event.fields};
    const {channelOf,sourcePriority}=require("./korean-originals");
    const candidate=events.approvedEasyOriginal?.(eventId,event.fields);
    const baselineChannel=verified?.source_url ? channelOf(publicExhibitionUrl(verified.source_url)) : "";
    const keepBaseline=verified?.verification==="human_verified" && korean(description) &&
      (sourcePriority[baselineChannel] || 4)<(sourcePriority[candidate?.channel] || 4);
    const ocr=poster?.actor==="poster-ocr" && poster.source?.kind==="approved_poster_ocr" && korean(poster.value) ?
      {original:poster.value,source_url:publicExhibitionUrl(poster.source.url),channel:"ocr"} : null;
    const alternative=!keepBaseline && (candidate || (!korean(description) && ocr));
    if (!alternative?.source_url) return baseline;
    const chosen={...facts,description:alternative.original};
    const alternativeKey=cacheKey(JSON.stringify(["easy-description",EASY_GUIDE_VERSION,EASY_DESCRIPTION_RULES,
      eventId,chosen,alternative.source_url]));
    return {...baseline,facts:chosen,key:alternativeKey,approvedSource:alternative,verified:null,baseline};
  }
  const cachedAt = (key) => {
    const record = db.get("SELECT text,model FROM gw_easy_ai_cache WHERE cache_key=?", [key]);
    return record && (record.text === "" || followsEasyDescriptionRules(record.text)) ? record : null;
  };
  function cacheRestricted(input, rights) {
    if (rights.state === "restricted") return true;
    if (rights.state === "confirmed") return false;
    if (input.baseline) return true;
    // A record that was restricted stays held across URL changes and incomplete reviews.
    return !!db.get("SELECT 1 FROM gw_easy_cache_sources WHERE cache_key=? AND relation='restricted' LIMIT 1",[input.key]);
  }

  function visibleCache(eventId,input,rights) {
    if (!cacheRestricted(input,rights)) {
      const result=cachedAt(input.key);
      if (result) return result;
    }
    if (!input.baseline) return null;
    const baseline=permission(eventId,input.baseline);
    if (rights.state==="restricted" && input.facts.description===input.baseline.facts.description &&
        baseline.state!=="confirmed") return null;
    return cacheRestricted(input.baseline,baseline) ? null : cachedAt(input.baseline.key);
  }

  function cachedText(eventId) {
    const input=source(eventId);
    return visibleCache(eventId,input,permission(eventId,input))?.text || "";
  }

  function participantExplanation(eventId) {
    const input=source(eventId), rights=permission(eventId,input);
    const text=visibleCache(eventId,input,rights)?.text || "";
    if (text) return {text,status:"available"};
    if (!korean(input.facts.description) || !input.approvedSource?.source_url) return {text,status:"source_missing"};
    if (rights.state!=="confirmed") return {text,status:"permission_review"};
    const job=db.get("SELECT status FROM jobs WHERE dedupe=?",["easy_description:"+JSON.stringify({event:eventId})]);
    if (["queued","running","retry"].includes(job?.status)) return {text,status:"generation_pending"};
    return {text,status:"not_generated"};
  }

  function sourceHash({ approvedSource, fields, facts }) {
    const field = fields.description;
    return cacheKey(JSON.stringify(approvedSource?.source_url ? [approvedSource.source_url,approvedSource.original] :
      [publicExhibitionUrl(field?.source?.url),field?.value || facts.description]));
  }

  function permission(eventId, input) {
    const { fields, facts, verified, approvedSource } = input;
    const hash = sourceHash(input);
    const decision = db.get("SELECT terms,evidence_url FROM gw_easy_source_decisions WHERE event_id=? AND source_hash=?",[eventId,hash]);
    if (decision) {
      const restrictive = restrictedTerms.includes(decision.terms);
      // 유형 2는 비상업 조건과 출처표시 요건을 별도 확인해야 한다.
      // 유형 1도 출처표시까지 포함한 별도 사용 승인 전에는 생성하지 않는다.
      const confirmed = ["explicit","kogl0"].includes(decision.terms) && !!approvedSource?.source_url;
      return { state:restrictive ? "restricted" : confirmed ? "confirmed" :
        decision.terms === "unconfirmed" ? "unconfirmed" : "review_required", terms:decision.terms,evidenceUrl:decision.evidence_url };
    }
    const originalField = fields.description;
    const publicDataset = verified?.verification === "official_api" && originalField?.actor === "api" &&
      originalField.source?.provider === SOURCE.provider &&
      cleanExhibitionDescription(originalField.value).slice(0,10000) === facts.description;
    if (approvedSource?.source_url && publicDataset) return {state:"confirmed",terms:"public_dataset",evidenceUrl:SOURCE.catalog};
    const legacy = approvedSource?.source_url && db.get(
      "SELECT evidence_url FROM gw_easy_source_permissions WHERE event_id=? AND source_hash=?",[eventId,hash]);
    return legacy ? {state:"confirmed",terms:"explicit",evidenceUrl:legacy.evidence_url} : {state:"unconfirmed",terms:null};
  }

  function inspectAutomatic(eventId, today = todayKST()) {
    const input = source(eventId);
    const { fields, facts, key, verified } = input;
    const verifiedOriginal = !!(verified?.original || input.baseline?.verified?.original ||
      input.baseline && input.approvedSource.channel!=="ocr");
    const rights = permission(eventId,input);
    const allowed = rights.state === "confirmed";
    const manual = !!db.get("SELECT 1 FROM gw_worker_explanations WHERE event_id=? AND length(trim(explanation))>0 LIMIT 1",[eventId]);
    const cached = !!cachedAt(key);
    const held = cached && cacheRestricted(input,rights);
    const legacyCache = !cached && !!db.get("SELECT 1 FROM gw_easy_ai_cache WHERE event_id=? LIMIT 1",[eventId]);
    const status = !isActiveExhibition(fields,today) ? "outside_catalog" : manual ? "worker_explanation" :
      held ? "source_review" : cached ? "cached_result" : !korean(facts.description) ? "source_missing" : !allowed ? "source_review" : "eligible";
    const relations = cached ? db.all("SELECT DISTINCT relation FROM gw_easy_cache_sources WHERE cache_key=?",[key]) : [];
    return { status, key, hasOriginal:!!facts.description, verifiedOriginal, allowed, manual, cached, legacyCache,
      cacheLinked:relations.length>0,cacheRestrictionLinked:relations.some(row=>row.relation==="restricted"),cacheVisible:cached && !held,
      permission:rights, cacheReview:cached && !allowed ? (held ? "restricted" : "review_required") : null,
      sourceChars:[...(facts.description || "")].length };
  }

  function recordPermission(eventId, terms, evidence) {
    const input = source(eventId);
    const url = new URL(evidence);
    if (!events.exists(eventId) || url.protocol !== "https:" || url.username || url.password)
      throw Error("전시와 HTTPS 이용허락 근거가 필요합니다.");
    if (["explicit","kogl0","kogl1"].includes(terms) && !input.approvedSource?.source_url)
      throw Error("이용허락을 적용할 검증 원문이 필요합니다.");
    const hash = sourceHash(input);
    url.hash = "";
    url.search = "";
    db.tx(() => {
      db.run(`INSERT INTO gw_easy_source_decisions(event_id,source_hash,terms,evidence_url,decided_at) VALUES(?,?,?,?,?)
        ON CONFLICT(event_id,source_hash) DO UPDATE SET terms=excluded.terms,evidence_url=excluded.evidence_url,decided_at=excluded.decided_at`,
        [eventId,hash,terms,url.href,nowIso()]);
      if (restrictedTerms.includes(terms)) linkRestriction(input,hash);
    });
  }
  const allowSource = (eventId,evidence) => recordPermission(eventId,"explicit",evidence);

  function linkRestriction(input, hash) {
    db.run(`INSERT OR IGNORE INTO gw_easy_cache_sources(cache_key,source_hash,relation)
      SELECT cache_key,?,'restricted' FROM gw_easy_ai_cache WHERE cache_key=?`,[hash,input.key]);
  }

  function linkExistingRestrictions() {
    for (const {event_id} of db.all(`SELECT DISTINCT d.event_id FROM gw_easy_source_decisions d
      JOIN events e ON e.id=d.event_id WHERE d.terms IN ('restricted','kogl3','kogl4')`)) {
      const input = source(event_id);
      for (const version of [input,input.baseline].filter(Boolean))
        if (permission(event_id,version).state === "restricted") linkRestriction(version,sourceHash(version));
    }
  }

  function queueAutomatic(eventId, today = todayKST()) {
    if (!config.aiKey || !config.model || !config.backgroundAiDaily || !config.backgroundEasyConcurrency) return false;
    return db.tx(() => {
      const input = inspectAutomatic(eventId,today);
      if (input.status !== "eligible") return false;
      const dedupe = "easy_description:" + JSON.stringify({ event:eventId });
      const job = db.get("SELECT status,payload FROM jobs WHERE dedupe=?",[dedupe]);
      if (job && (!["done","failed"].includes(job.status) ||
          (job.status === "failed" && loads(job.payload)?.inputKey === input.key))) return false;
      core.enqueue("easy_description",{ event:eventId,inputKey:input.key },dedupe,true);
      return true;
    });
  }

  function scanAutomatic({ enqueue = false, today = todayKST(), includeOutside = false } = {}) {
    const rows = [];
    for (const row of db.all("SELECT id,fields FROM events ORDER BY json_extract(fields,'$.start.value'),id")) {
      const fields = loads(row.fields,{});
      if (!includeOutside && !isActiveExhibition(fields,today)) continue;
      const input = inspectAutomatic(row.id,today);
      const dedupe = "easy_description:" + JSON.stringify({ event:row.id });
      const job = db.get("SELECT status,last_error,completion_reason FROM jobs WHERE dedupe=?",[dedupe]);
      const queued = enqueue && input.status === "eligible" && queueAutomatic(row.id,today);
      const { key,...report } = input;
      const jobStates = { queued:"pending", running:"pending", retry:"pending", failed:"failed",
        config_wait:"config_wait", admin_review:"admin_review" };
      const generationStatus = input.cacheReview === "restricted" ? "source_review" :
        input.cached ? "available" : input.status !== "eligible" ? input.status :
        queued ? "pending" : jobStates[job?.status] || "ready";
      rows.push({ id:row.id,...report,generationStatus,queued,job:job || null });
    }
    return rows;
  }

  async function generate(eventId, { automatic = false } = {}) {
    const input = source(eventId);
    const { facts, key } = input;
    const rights = permission(eventId,input);
    const hash = sourceHash(input);
    const blocked = () => [422,{code:"SOURCE_PERMISSION_REQUIRED",
      error:"전시 원문의 이용 범위를 확인한 뒤 AI로 생성할 수 있어요. 쉬운 설명을 직접 작성할 수도 있어요."}];
    const denied=cacheRestricted(input,rights);
    const cached=denied || input.baseline && rights.state!=="confirmed" ?
      (!automatic && visibleCache(eventId,input,rights)) : cachedAt(key);
    if (cached)
      return [200, { text: cached.text, insufficientDetail: cached.text === "", source: cached.model.startsWith("gpt-") ? "openai" : "gemini", cached: true }];
    if (denied) return blocked();
    const description = facts.description;
    if (!korean(description))
      return [
        422,
        {
          error:
            "한국어 전시 소개가 없어요. 지원자가 쉬운 설명을 직접 작성할 수 있어요.",
          code: "SOURCE_DESCRIPTION_MISSING",
        },
      ];
    if (rights.state !== "confirmed") return blocked();
    if (!config.aiKey)
      return [
        503,
        {
          configured: false,
          error: "지금은 AI로 생성할 수 없어요. 잠시 후 다시 시도하거나 쉬운 설명을 직접 작성해 주세요.",
        },
        apiError("AI_NOT_CONFIGURED", config.aiProvider),
      ];
    const requestKey = key + ":" + hash;
    const verifyCurrentSource = () => {
      const current = source(eventId);
      if (current.key !== key || sourceHash(current) !== hash || permission(eventId,current).state !== "confirmed")
        throw Error("EASY_SOURCE_CHANGED");
    };
    try {
      if (!inflight.has(requestKey)) {
        const verifyGeneration = () => {
          verifyCurrentSource();
          if (automatic && ["outside_catalog","worker_explanation"].includes(inspectAutomatic(eventId).status))
            throw Error("EASY_SOURCE_CHANGED");
        };
        const job = ai
          .easyDescription(facts)
          .then(async (draft) => {
            let text = normalizeEasyDraft(draft);
            if (draft !== "" && !followsEasyDescriptionRules(text)) {
              verifyGeneration();
              const revised = await ai.easyDescription(facts,draft);
              text = normalizeEasyDraft(revised);
              if (revised !== "" && !followsEasyDescriptionRules(text)) throw Error("EASY_DESCRIPTION_FORMAT");
            }
            return db.tx(() => {
              verifyGeneration();
              const current = cachedAt(key);
              if (current) return current.text;
              db.run(
                `INSERT INTO gw_easy_ai_cache(cache_key,event_id,model,text,created_at) VALUES(?,?,?,?,?)
                 ON CONFLICT(cache_key) DO UPDATE SET model=excluded.model,text=excluded.text,created_at=excluded.created_at`,
                [key,eventId,config.model,text,nowIso()],
              );
              db.run("INSERT OR IGNORE INTO gw_easy_cache_sources VALUES(?,?,'generated')",[key,hash]);
              return text;
            });
          })
          .finally(() => inflight.delete(requestKey));
        inflight.set(requestKey, job);
      }
      const text = await inflight.get(requestKey);
      verifyCurrentSource();
      const sourceUrl = publicExhibitionUrl(input.approvedSource?.source_url);
      return [200,{text,insufficientDetail:text === "",source:config.aiProvider,cached:false,...(sourceUrl ? {verifiedSourceUrl:sourceUrl} : {})}];
    } catch (err) {
      const reason = String(err.message || err);
      if (reason === "EASY_SOURCE_CHANGED") return [409,{code:reason,error:"전시 원문이 변경되었어요. 다시 시도해 주세요."}];
      const failure = classify(err);
      console.error("[EASY_AI]", failure.code);
      return [502, {
        code: reason === "EASY_DESCRIPTION_FORMAT" ? reason : "EASY_GENERATION_FAILED",
        error: "쉬운 설명 생성 실패: " + failureHint(reason),
      }, err];
    }
  }

  async function generateAutomatic(eventId) {
    if (!events.exists(eventId)) return "event_missing";
    const input = inspectAutomatic(eventId);
    if (input.status !== "eligible") return input.status;
    const [status,result,error] = await generate(eventId,{ automatic:true });
    if (status >= 500) throw error || Error("EASY_DESCRIPTION_TEMPORARY");
    return status === 200 ? (result.cached ? "cached_result" : "api_success") :
      status === 409 ? "source_changed" : result.code === "SOURCE_PERMISSION_REQUIRED" ? "source_review" : "source_missing";
  }

  async function route({ req, u, send }) {
    const prefix = "/api/easy-description/";
    if (!u.pathname.startsWith(prefix)) return false;
    const refresh = req.method === "POST";
    if (!refresh && req.method !== "GET") throw httpError(405, "METHOD_NOT_ALLOWED");
    const worker = mobile.requireUser(req, "worker", "지원자만 AI 쉬운 설명을 생성할 수 있어요.");
    if (!allowWorker(worker.id) || !allowInteractive("interactive"))
      throw httpError(429, "쉬운 설명 요청이 많아요. 잠시 후 다시 시도해 주세요.");
    const [status, body] = await generate(decodeURIComponent(u.pathname.slice(prefix.length)));
    send(body, status);
    return true;
  }

  return { route, generate, cachedText, participantExplanation, scanAutomatic, queueAutomatic, allowSource, recordPermission, generateAutomatic,
    inspectAutomatic,
    linkExistingRestrictions };
}

module.exports = { createEasyDescription, followsEasyDescriptionRules, participantEasyText };
