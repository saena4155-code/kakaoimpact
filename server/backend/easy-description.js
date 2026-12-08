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
const { readPolicy } = require("./prompts/source-policy");
const pendingByDatabase = new WeakMap();
const restrictedTerms = ["restricted","kogl3","kogl4"];
const JUDGMENT_DECISIONS = ["confirmed","conditional","needs_review","restricted"];
// AI 판단이 "이용 가능"인 상태. 관리자 확인(confirmed)과 AI 조건부 판단(conditional)만 생성한다.
const usable = rights => ["confirmed","conditional"].includes(rights?.state);
const strings = value => Array.isArray(value) ? value.filter(item => typeof item === "string" && item.trim()).map(item => item.trim().slice(0,500)).slice(0,10) : [];

// AI 판단 검증: 실제로 MCP 도구를 불러 받은 영수증·버전·해시와 같은지, 인용한 조항이 기준 문서에 있는지 확인한다.
function validateJudgment(raw, policy) {
  const result = raw?.result || {};
  const calls = Array.isArray(raw?.mcp?.calls) ? raw.mcp.calls : [];
  if (!JUDGMENT_DECISIONS.includes(result.decision)) throw Error("SOURCE_JUDGMENT_INVALID");
  const reads = calls.filter(call => call.ok && call.name === "get_source_usage_policy" && call.receipt);
  if (!reads.length) throw Error("SOURCE_JUDGMENT_NO_MCP");
  const read = reads.find(call => call.receipt === result.policy_receipt);
  if (!read || read.policy_version !== policy.version || read.policy_sha256 !== policy.sha256 || result.policy_version !== policy.version)
    throw Error("SOURCE_JUDGMENT_RECEIPT");
  const cited = strings(result.cited_sections);
  const readAll = reads.some(call => call.section === "all");
  const readTops = new Set(reads.map(call => /^S-\d+/u.exec(call.section || "")?.[0]).filter(Boolean));
  if (!cited.length || !cited.every(id => policy.sections.includes(id) && (readAll || readTops.has(/^S-\d+/u.exec(id)[0]))))
    throw Error("SOURCE_JUDGMENT_CITATION");
  const reasons = strings(result.reasons);
  const conditions = strings(result.conditions);
  if (!reasons.length || (result.decision === "conditional" && !conditions.length)) throw Error("SOURCE_JUDGMENT_INVALID");
  return { decision:result.decision, reasons, conditions, uncertainties:strings(result.uncertainties), cited };
}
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
  // 원문 언어. 한국어가 아니어도 영어 원문이면 같은 판단·생성 과정을 거친다(번역 단계가 하나 더 있다).
  const languageOf = value => {
    if (korean(value)) return "ko";
    const text=String(value || "");
    return (text.match(/[A-Za-z]/gu) || []).length>=20 ? "en" : "unknown";
  };
  // 서버는 원문과 출처가 있는지만 확인한다. 이용 조건은 AI가 MCP 기준 문서로 판단한다.
  const hasSource = input => languageOf(input.facts.description)!=="unknown" && !!input.approvedSource?.source_url;

  function source(eventId) {
    const event = events.easySource(eventId);
    const { descriptionText: description, verifiedSource: verified } = event;
    const facts = { title: event.fields.title?.value || "", genre: event.fields.genre?.value || "", description };
    const key = cacheKey(JSON.stringify(["easy-description", EASY_GUIDE_VERSION, EASY_DESCRIPTION_RULES, eventId, facts]));
    const poster = event.fields.description;
    const approvedSource = verified?.original ? verified :
      poster?.actor === "poster-ocr" && poster.source?.kind === "approved_poster_ocr" && description ?
        { original:description, source_url:publicExhibitionUrl(poster.source.url), channel:"ocr" } : null;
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
    if (usable(rights)) return false;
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
        !usable(baseline)) return null;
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
    if (!hasSource(input)) return {text,status:"source_missing"};
    if (["restricted","review_required","needs_review"].includes(rights.state)) return {text,status:"permission_review"};
    const job=db.get("SELECT status FROM jobs WHERE dedupe=?",["easy_description:"+JSON.stringify({event:eventId})]);
    if (["queued","running","retry"].includes(job?.status)) return {text,status:"generation_pending"};
    return {text,status:"not_generated"};
  }

  function sourceHash({ approvedSource, fields, facts }) {
    const field = fields.description;
    return cacheKey(JSON.stringify(approvedSource?.source_url ? [approvedSource.source_url,approvedSource.original] :
      [publicExhibitionUrl(field?.source?.url),field?.value || facts.description]));
  }

  // 관리자 기록과 공공데이터 확인. AI 판단보다 우선하며 AI 판단이 이 기록을 바꾸지 않는다.
  function adminPermission(eventId, input) {
    const { fields, facts, verified, approvedSource } = input;
    const hash = sourceHash(input);
    const decision = db.get("SELECT terms,evidence_url FROM gw_easy_source_decisions WHERE event_id=? AND source_hash=?",[eventId,hash]);
    if (decision) {
      const restrictive = restrictedTerms.includes(decision.terms);
      const confirmed = ["explicit","kogl0"].includes(decision.terms) && !!approvedSource?.source_url;
      // kogl1·kogl2·unconfirmed는 관리자가 확인한 "유형 정보"로 AI 판단에 넘긴다(출처표시·비상업 조건 판단).
      // review_required는 관리자가 직접 건 보류라 AI 판단으로 풀지 않는다.
      return { state:restrictive ? "restricted" : confirmed ? "confirmed" :
        decision.terms === "review_required" ? "review_required" : "unconfirmed",
      terms:decision.terms,evidenceUrl:decision.evidence_url,source:"admin" };
    }
    const originalField = fields.description;
    const publicDataset = verified?.verification === "official_api" && originalField?.actor === "api" &&
      originalField.source?.provider === SOURCE.provider &&
      cleanExhibitionDescription(originalField.value).slice(0,10000) === facts.description;
    if (approvedSource?.source_url && publicDataset) return {state:"confirmed",terms:"public_dataset",evidenceUrl:SOURCE.catalog,source:"public_dataset"};
    const legacy = approvedSource?.source_url && db.get(
      "SELECT evidence_url FROM gw_easy_source_permissions WHERE event_id=? AND source_hash=?",[eventId,hash]);
    return legacy ? {state:"confirmed",terms:"explicit",evidenceUrl:legacy.evidence_url,source:"admin"} : {state:"unconfirmed",terms:null,source:"none"};
  }

  function judgmentFor(eventId, hash, adminTerms = "", version = readPolicy().version) {
    const row = db.get("SELECT * FROM gw_easy_source_judgments WHERE event_id=? AND source_hash=? AND policy_version=? AND admin_terms=?",
      [eventId,hash,version,adminTerms || ""]);
    if (!row) return null;
    const { reasons,conditions,uncertainties,cited_sections:cited,mcp,...rest } = row;
    return { ...rest, reasons:loads(reasons,[]), conditions:loads(conditions,[]), uncertainties:loads(uncertainties,[]),
      citedSections:loads(cited,[]), mcp:loads(mcp,{}) };
  }

  function permission(eventId, input) {
    const admin = adminPermission(eventId,input);
    const judgment = input.approvedSource?.source_url ? judgmentFor(eventId,sourceHash(input),admin.terms) : null;
    // 관리자 확인·제한·보류가 있으면 그대로 따른다. AI 판단은 참고 기록으로만 붙인다.
    // 공공데이터 원문 여부는 사람이 내린 결정이 아니라 수집 경로라서, AI 판단(예: 페이지의 변경금지 고지)이 있으면 그것을 따른다.
    if (admin.state !== "unconfirmed" && !(admin.source === "public_dataset" && judgment)) return {...admin,judgment};
    if (judgment) return {state:judgment.decision,terms:admin.terms,evidenceUrl:admin.evidenceUrl,source:"ai",judgment};
    return {...admin,judgment:null};
  }

  const judgmentSummary = judgment => judgment ? { decision:judgment.decision, reasons:judgment.reasons,
    conditions:judgment.conditions, uncertainties:judgment.uncertainties, citedSections:judgment.citedSections,
    policyVersion:judgment.policy_version, judgedAt:judgment.judged_at, sourceLanguage:judgment.source_language,
    mcpCalls:(judgment.mcp.calls || []).length, note:"AI의 1차 검토이며 법률 전문가의 최종 판단이 아니에요." } : null;

  // AI에 넘기는 원문과 출처 정보. 판단 자체는 하지 않는다.
  function material(eventId, input, admin, language) {
    const { facts, approvedSource, fields, verified } = input;
    const { channelOf } = require("./korean-originals");
    const url = publicExhibitionUrl(approvedSource?.source_url) || "";
    const original = url ? db.get(`SELECT channel,evidence FROM gw_exhibition_originals WHERE event_id=? AND source_url=?
      ORDER BY checked_at DESC LIMIT 1`,[eventId,url]) : null;
    const evidence = loads(original?.evidence,{});
    const channel = approvedSource?.channel === "ocr" ? "poster_ocr" : approvedSource?.channel || original?.channel || (url ? channelOf(url) : "");
    const inst = db.get("SELECT i.id,i.name,i.official_url FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=?",[eventId]);
    // 블로그·SNS는 기관에 등록·확인된 채널과 주소가 맞거나, 확인된 채널에서 자동 수집한 근거(evidence.trusted)가 있을 때만 공식 계정으로 본다.
    // 원문을 관리자가 승인했다는 사실(human_verified)만으로는 공식 계정이라고 넘기지 않는다.
    const social = inst ? db.get("SELECT * FROM facility_social_channels WHERE institution_id=?",[inst.id]) : null;
    const bare = value => String(value || "").toLowerCase().replace(/^https?:\/\/(?:www\.|m\.)?/u,"").replace(/\/+$/u,"");
    const registered = channel === "blog" ? !!(social?.blog_url && bare(url).startsWith(bare(social.blog_url))) :
      channel === "sns" ? !!(social?.instagram_username && bare(url).includes("instagram.com/" + social.instagram_username.toLowerCase())) : false;
    const registeredVerified = channel === "blog" ? registered && !!social?.blog_verification_source :
      channel === "sns" ? registered && !!social?.sns_verified : false;
    const kogl = /^kogl([0-4])$/u.exec(admin.terms || "")?.[1];
    return {
      event:{ title:facts.title, genre:facts.genre, venue:fields.venue?.value || "", institution:inst?.name || "",
        institution_official_url:inst?.official_url || "" },
      source:{ url, channel, language,
        verification: verified?.verification || (approvedSource?.channel === "ocr" ? "approved_poster_ocr" : original ? "admin_approved_original" : null),
        official_account_verified: ["blog","sns"].includes(channel) ? !!(evidence.trusted || registeredVerified) : null,
        account_evidence: ["blog","sns"].includes(channel) ? { url_matches_registered_institution_channel:registered,
          registered_channel_verified:registeredVerified, collected_by_verified_channel_discovery:!!evidence.trusted } : null,
        public_dataset: admin.terms === "public_dataset" },
      kogl_type: kogl ? `공공누리 제${kogl}유형` : null,
      admin_decision: admin.source === "admin" || admin.source === "public_dataset" ? { terms:admin.terms, evidence_url:admin.evidenceUrl || "" } : null,
      rights_notice: typeof evidence.rightsNote === "string" ? evidence.rightsNote.slice(0,1000) : "",
      original_text: String(facts.description).slice(0,4000),
    };
  }

  function saveJudgment(eventId, input, hash, sent, checked, raw) {
    const policy = readPolicy();
    db.run(`INSERT INTO gw_easy_source_judgments(event_id,source_hash,policy_version,policy_sha256,source_url,source_channel,
        source_language,kogl_type,admin_terms,decision,reasons,conditions,uncertainties,cited_sections,mcp,model,judged_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(event_id,source_hash,policy_version,admin_terms) DO NOTHING`,
    [eventId,hash,policy.version,policy.sha256,sent.source.url,sent.source.channel,sent.source.language,sent.kogl_type,
      sent.admin_decision?.terms || "",checked.decision,JSON.stringify(checked.reasons),JSON.stringify(checked.conditions),
      JSON.stringify(checked.uncertainties),JSON.stringify(checked.cited),
      JSON.stringify({server:raw.mcp.server,tools:raw.mcp.tools,calls:raw.mcp.calls}),config.model,nowIso()]);
  }

  function inspectAutomatic(eventId, today = todayKST()) {
    const input = source(eventId);
    const { fields, facts, key, verified } = input;
    const verifiedOriginal = !!(verified?.original || input.baseline?.verified?.original ||
      input.baseline && input.approvedSource.channel!=="ocr");
    const rights = permission(eventId,input);
    const allowed = usable(rights);
    const manual = !!db.get("SELECT 1 FROM gw_worker_explanations WHERE event_id=? AND length(trim(explanation))>0 LIMIT 1",[eventId]);
    const cached = !!cachedAt(key);
    const held = cached && cacheRestricted(input,rights);
    const legacyCache = !cached && !!db.get("SELECT 1 FROM gw_easy_ai_cache WHERE event_id=? LIMIT 1",[eventId]);
    // 공공누리 유형이 없다는 이유로 보류하지 않는다. 판단 전(unconfirmed)이면 생성 작업에서 AI가 먼저 판단한다.
    // AI가 "추가 확인 필요"라고 한 자료(ai_review)는 관리자 보류·이용 제한(source_review)과 따로 센다.
    const status = !isActiveExhibition(fields,today) ? "outside_catalog" : manual ? "worker_explanation" :
      held ? "source_review" : cached ? "cached_result" : languageOf(facts.description)==="unknown" ? "source_missing" :
        !input.approvedSource?.source_url || ["restricted","review_required"].includes(rights.state) ? "source_review" :
          rights.state === "needs_review" ? "ai_review" : "eligible";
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
        if (adminPermission(event_id,version).state === "restricted") linkRestriction(version,sourceHash(version));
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

  function blockedResponse(rights) {
    const usageJudgment = judgmentSummary(rights.judgment);
    if (rights.source === "ai" && rights.state === "needs_review")
      return [422,{code:"SOURCE_USAGE_REVIEW",usageJudgment,
        error:"AI가 전시 원문의 이용 조건을 확인하지 못했어요. 관리자가 확인한 뒤 만들 수 있어요. 쉬운 설명을 직접 작성할 수도 있어요."}];
    if (rights.source === "ai" && rights.state === "restricted")
      return [422,{code:"SOURCE_USAGE_RESTRICTED",usageJudgment,
        error:"전시 원문에 이용 제한이 있어 AI로 만들 수 없어요. 쉬운 설명을 직접 작성해 주세요."}];
    return [422,{code:"SOURCE_PERMISSION_REQUIRED",...(usageJudgment ? {usageJudgment} : {}),
      error:"전시 원문의 이용 범위를 확인한 뒤 AI로 생성할 수 있어요. 쉬운 설명을 직접 작성할 수도 있어요."}];
  }

  // 1단계: AI가 MCP로 기준 문서를 읽고 이용 조건을 판단한다. 같은 원문·같은 기준 버전이면 다시 묻지 않는다.
  async function ensureJudgment(eventId, input, hash, language) {
    const admin = adminPermission(eventId,input);
    const existing = judgmentFor(eventId,hash,admin.terms);
    if (existing) return existing;
    if (typeof ai.judgeSourceUsage !== "function") throw Error("SOURCE_JUDGMENT_UNAVAILABLE");
    const sent = material(eventId,input,admin,language);
    const raw = await ai.judgeSourceUsage(sent);
    const checked = validateJudgment(raw,readPolicy());
    db.tx(() => {
      const current = source(eventId);
      if (current.key !== input.key || sourceHash(current) !== hash) throw Error("EASY_SOURCE_CHANGED");
      saveJudgment(eventId,input,hash,sent,checked,raw);
    });
    return judgmentFor(eventId,hash,admin.terms);
  }

  async function generate(eventId, { automatic = false } = {}) {
    const input = source(eventId);
    const { facts, key } = input;
    const rights = permission(eventId,input);
    const hash = sourceHash(input);
    const denied=cacheRestricted(input,rights);
    const cached=denied || input.baseline && !usable(rights) ?
      (!automatic && visibleCache(eventId,input,rights)) : cachedAt(key);
    const usageJudgment = judgmentSummary(rights.judgment);
    if (cached)
      return [200, { text: cached.text, insufficientDetail: cached.text === "", source: cached.model.startsWith("gpt-") ? "openai" : "gemini", cached: true,
        ...(usageJudgment ? {usageJudgment} : {}) }];
    // 새로 고른 원문의 캐시를 숨기는 것(판단 전)과 생성을 막는 것은 다르다. 판단 전이면 AI 판단으로 넘어가고,
    // 이용 제한 판단이나 예전 제한 기록이 연결된 캐시만 바로 막는다.
    const restrictionLinked = !!db.get("SELECT 1 FROM gw_easy_cache_sources WHERE cache_key=? AND relation='restricted' LIMIT 1",[key]);
    if (denied && (rights.state !== "unconfirmed" || restrictionLinked)) return blockedResponse(rights);
    const language = languageOf(facts.description);
    if (language === "unknown")
      return [422,{error:"전시 소개 원문이 없어요. 지원자가 쉬운 설명을 직접 작성할 수 있어요.",code:"SOURCE_DESCRIPTION_MISSING"}];
    // 서버가 막는 것은 출처를 알 수 없는 원문, 관리자의 이용 제한·보류, AI의 기존 판단 결과뿐이다.
    // 공공누리 유형이 없다는 이유로는 막지 않는다.
    if (!input.approvedSource?.source_url || ["restricted","review_required","needs_review"].includes(rights.state))
      return blockedResponse(rights);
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
      if (current.key !== key || sourceHash(current) !== hash || !usable(permission(eventId,current)))
        throw Error("EASY_SOURCE_CHANGED");
    };
    try {
      if (!inflight.has(requestKey)) {
        const verifyGeneration = () => {
          verifyCurrentSource();
          if (automatic && ["outside_catalog","worker_explanation"].includes(inspectAutomatic(eventId).status))
            throw Error("EASY_SOURCE_CHANGED");
        };
        const job = (async () => {
          let judgment;
          try {
            judgment = await ensureJudgment(eventId,input,hash,language);
          } catch (error) {
            // 관리자가 이미 확인한 원문은 판단 기록이 실패해도 생성한다(관리자 기록이 우선).
            if (adminPermission(eventId,input).state !== "confirmed" || error.message === "EASY_SOURCE_CHANGED") throw error;
            console.error("[EASY_SOURCE_JUDGMENT]", String(error.message || error));
          }
          const current = permission(eventId,input);
          if (!usable(current)) return { blocked:current };
          // 2단계(영어 원문): 한국어 번역. 쉬운 말로 바꾸는 3단계와 나눠서 하고, 번역문은 판단 기록에 남긴다.
          let basis = facts;
          if (language === "en") {
            let translation = judgment?.translation;
            if (!translation) {
              if (typeof ai.translateOriginal !== "function") throw Error("AI_TRANSLATION_UNAVAILABLE");
              translation = await ai.translateOriginal(facts.description);
              if (judgment) db.run(`UPDATE gw_easy_source_judgments SET translation=? WHERE event_id=? AND source_hash=? AND policy_version=? AND admin_terms=?`,
                [translation,eventId,hash,judgment.policy_version,judgment.admin_terms]);
            }
            basis = { ...facts, description:translation };
          }
          // 3단계: 쉬운 설명 작성 규칙(EASY_DESCRIPTION_RULES)으로 생성한다.
          const draft = await ai.easyDescription(basis);
          let text = normalizeEasyDraft(draft);
          if (draft !== "" && !followsEasyDescriptionRules(text)) {
            verifyGeneration();
            const revised = await ai.easyDescription(basis,draft);
            text = normalizeEasyDraft(revised);
            if (revised !== "" && !followsEasyDescriptionRules(text)) throw Error("EASY_DESCRIPTION_FORMAT");
          }
          return db.tx(() => {
            verifyGeneration();
            const saved = cachedAt(key);
            if (saved) return { text:saved.text };
            db.run(
              `INSERT INTO gw_easy_ai_cache(cache_key,event_id,model,text,created_at) VALUES(?,?,?,?,?)
               ON CONFLICT(cache_key) DO UPDATE SET model=excluded.model,text=excluded.text,created_at=excluded.created_at`,
              [key,eventId,config.model,text,nowIso()],
            );
            db.run("INSERT OR IGNORE INTO gw_easy_cache_sources VALUES(?,?,'generated')",[key,hash]);
            if (judgment) db.run(`UPDATE gw_easy_source_judgments SET cache_key=? WHERE event_id=? AND source_hash=? AND policy_version=? AND admin_terms=?`,
              [key,eventId,hash,judgment.policy_version,judgment.admin_terms]);
            return { text };
          });
        })().finally(() => inflight.delete(requestKey));
        inflight.set(requestKey, job);
      }
      const outcome = await inflight.get(requestKey);
      if (outcome.blocked) return blockedResponse(outcome.blocked);
      const { text } = outcome;
      verifyCurrentSource();
      const sourceUrl = publicExhibitionUrl(input.approvedSource?.source_url);
      const judged = judgmentSummary(permission(eventId,input).judgment);
      return [200,{text,insufficientDetail:text === "",source:config.aiProvider,cached:false,...(sourceUrl ? {verifiedSourceUrl:sourceUrl} : {}),
        ...(judged ? {usageJudgment:judged} : {})}];
    } catch (err) {
      const reason = String(err.message || err);
      if (reason === "EASY_SOURCE_CHANGED") return [409,{code:reason,error:"전시 원문이 변경되었어요. 다시 시도해 주세요."}];
      const failure = classify(err);
      console.error("[EASY_AI]", failure.code, reason.startsWith("SOURCE_JUDGMENT") ? reason : "");
      if (reason.startsWith("SOURCE_JUDGMENT") || reason.startsWith("MCP_") || reason === "AI_TOOL_LOOP_UNFINISHED")
        return [502,{code:"SOURCE_JUDGMENT_FAILED",
          error:"쉬운 설명 생성 실패: 전시 원문의 이용 조건을 확인하지 못했어요. 잠시 후 다시 시도하거나 직접 작성해 주세요."},err];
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
      status === 409 ? "source_changed" : result.code === "SOURCE_USAGE_REVIEW" ? "ai_review" :
        ["SOURCE_PERMISSION_REQUIRED","SOURCE_USAGE_RESTRICTED"].includes(result.code) ? "source_review" : "source_missing";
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
    inspectAutomatic, judgmentFor, sourceHash, source,
    linkExistingRestrictions };
}

module.exports = { createEasyDescription, followsEasyDescriptionRules, participantEasyText, validateJudgment };
