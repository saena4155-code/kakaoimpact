"use strict";
const naver = require("./naver-search");
const { enrich, collectDirect, collectionFingerprint } = require("./naver-auto");
const { config } = require("../../server/backend/config");
const { classify } = require("../../server/backend/api-policy");
const { loads } = require("../../server/backend/core");
const { isSupportedExhibition, exhibitionRegions, regionKey } = require("../../server/backend/regions");
const { mapAccessibility } = require("../../server/backend/accessibility-api");
const { publicUrl } = require("../../server/backend/media");
const { httpError, readJson, cookie, cookies, todayKST } = require("../../server/backend/http");
const { exhibitionSchedule } = require("../../server/backend/events");
const { unavailableExhibitionUrls,publicExhibitionUrl } = require("../../server/backend/exhibition-url");
const { cleanExhibitionDescription } = require("../../server/backend/exhibition-description");
const { normalizeExhibitionPhone } = require("../../server/backend/exhibition-phone");
const cleanSource = (source) => source ? { ...source, original: cleanExhibitionDescription(source.original) } : null;
// 관리자 전용 API(/api/super-admin/*). 일반 사용자 라우트와 분리.
// ctx는 server.js가 넘기는 요청 정보, superAdmin은 관리자 세션, db는 열린 DB.
async function handleAdminRoute({ req, u, send, secure, sameOrigin, ip, scheduleCollection, allowCollection, collectionStatus, eventDiagnostics, easy, events, runAdminSearch }, superAdmin, db, accessibility, naverAuto) {
  const action = u.pathname.slice("/api/super-admin/".length);
  const adminCookie = (value, age) => cookie("gw_super_admin", value, age, secure, "/");
  if (action === "login" && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "같은 사이트에서 로그인해 주세요.");
    if (!superAdmin.allowLogin(ip)) throw httpError(429, "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요.");
    const input = await readJson(req, 4096, "요청이 너무 큽니다.");
    const token = await superAdmin.login(input.username, input.password);
    if (!token) throw httpError(401, "관리자 계정 또는 비밀번호가 올바르지 않습니다.");
    return send({ ok: true }, 200, "application/json; charset=utf-8", { "Set-Cookie": adminCookie(token, 8 * 3600) });
  }
  if (action === "me" && req.method === "GET")
    return send({ authenticated: superAdmin.valid(cookies(req).gw_super_admin) });
  if (!superAdmin.valid(cookies(req).gw_super_admin)) throw httpError(401, "관리자 로그인이 필요합니다.");
  if (action === "collection/status" && req.method === "GET") {
    const today = todayKST();
    const policies = easy.scanAutomatic({today,includeOutside:true});
    const { coverage,exhibitionQuality } = require("../../server/backend/collection-status");
    return send({...collectionStatus(),coverage:coverage(policies.filter(row=>row.status!=="outside_catalog")),
      quality:exhibitionQuality(db,policies,today)});
  }
  if (action === "collection/easy-descriptions" && req.method === "GET") return send({ items:easy.scanAutomatic() });
  if (action === "collection/sync" && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "같은 서비스 주소에서 요청하세요.");
    if (!allowCollection()) throw httpError(429, "수집 요청이 너무 많습니다. 잠시 후 다시 시도하세요.");
    if (!config.apiKey) throw httpError(503, "공공데이터 API 설정을 확인해 주세요.");
    const input = await readJson(req, 2048);
    const q = typeof input.q === "string" ? input.q.trim() : "";
    const region = typeof input.region === "string" ? regionKey(input.region) : "";
    if ((input.q !== undefined && typeof input.q !== "string") ||
        (input.region !== undefined && typeof input.region !== "string") ||
        q.length > 100 || (region && !exhibitionRegions.includes(region)))
      throw httpError(400, "수집 검색어나 지역을 확인해 주세요.");
    const result = scheduleCollection(q, region, "super-admin");
    console.info("관리자 전시 수집 요청", JSON.stringify({
      at: new Date().toISOString(), actor: "super-admin", status: result.queued.length ? "queued" : "duplicate", ...result,
    }));
    if (!result.queued.length) return send({ ...result, error: "같은 조건의 수집 작업이 이미 진행 중이에요." }, 409);
    return send({ ...result, message: "전시 수집 작업을 등록했어요." }, 202);
  }
  if (action === "logout" && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    superAdmin.logout(cookies(req).gw_super_admin);
    return send({ ok: true }, 200, "application/json; charset=utf-8", { "Set-Cookie": adminCookie("", 0) });
  }
  if (action.startsWith("sns/approve/") && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const facility=decodeURIComponent(action.slice("sns/approve/".length));
    if (!db.get("SELECT 1 FROM institutions WHERE id=?",[facility])) throw httpError(404,"시설을 찾지 못했습니다.");
    const input=await readJson(req,4096,"요청이 너무 큽니다.");
    const social=require("../../server/backend/facility-social");
    const account=social.instagram(input.profileUrl);
    if (input.confirmed!==true || account?.kind!=="profile") throw httpError(400,"시설의 공식 계정을 확인한 뒤 프로필 주소를 입력해 주세요.");
    const existing=social.accountForFacility(db,facility);
    if(existing?.instagram_url) throw httpError(409,"이미 등록된 공식 계정이 있습니다.");
    if(social.register(db,facility,{instagram:account},"admin:manual")===false)
      throw httpError(409,"다른 시설에 연결된 계정입니다. 시설 ID를 확인해 주세요.");
    return send({ok:true,instagram_url:account.url,instagram_username:account.username});
  }
  const socialEvent=/^sns\/events\/([^/]+)(?:\/(approve))?$/u.exec(action);
  const posterImage=/^sns\/poster\/(\d+)$/u.exec(action);
  if (posterImage && req.method==="GET") {
    const image=db.get("SELECT mime,image FROM gw_poster_reviews WHERE id=?",[Number(posterImage[1])]);
    if (!image) throw httpError(404,"포스터를 찾지 못했습니다.");
    return send(Buffer.from(image.image),200,image.mime,{"Cache-Control":"private, no-store"});
  }
  if (posterImage && req.method==="POST") {
    if (!sameOrigin) throw httpError(403,"잘못된 요청입니다.");
    const input=await readJson(req,128000,"요청이 너무 큽니다.");
    if (input.decision) {
      const outcome=require("./poster-decisions").decidePosterField(db,Number(posterImage[1]),input,superAdmin.actor?.()||"super-admin");
      if(outcome.changed.includes("description")) outcome.easyQueued=easy.queueAutomatic(outcome.eventId);
      return send({ok:true,...outcome});
    }
    if (input.reviewed!==true) throw httpError(400,"검토 여부를 확인해 주세요.");
    const result=db.run("UPDATE gw_poster_reviews SET status='reviewed' WHERE id=? AND status='pending_review'",[Number(posterImage[1])]);
    if (!result.changes) throw httpError(409,"검토 대기 결과를 찾지 못했습니다.");
    return send({ok:true});
  }
  if (socialEvent) {
    const id=decodeURIComponent(socialEvent[1]);
    const posterReview=config.aiKey ? require("../../server/backend/poster-ocr").createPosterReview(require("../../server/backend/core").createCore(db)) : null;
    const ocr=posterReview ? (raw,format,source)=>posterReview(id,source,raw,format) : undefined;
    const review=require("./social-review").createSocialReview(db,{ocr});
    if (req.method==="GET" && !socialEvent[2]) return send(review.list(id));
    if (req.method==="POST") {
      if (!sameOrigin) throw httpError(403,"잘못된 요청입니다.");
      const input=await readJson(req,128000,"요청이 너무 큽니다.");
      return send(socialEvent[2]?review.approve(id,input):await review.register(id,input));
    }
  }
  if (action === "accessibility-requests" && req.method === "GET") {
    const labels = mapAccessibility(null);
    const total = db.get("SELECT count(*) AS n FROM gw_access_requests WHERE resolved_at IS NULL AND rejected_at IS NULL").n;
    const items = db.all(
      `SELECT r.*,json_extract(e.fields,'$.title.value') AS title
       FROM gw_access_requests r JOIN events e ON e.id=r.event_id
       WHERE r.resolved_at IS NULL AND r.rejected_at IS NULL ORDER BY r.id LIMIT 50`,
    ).map((row) => ({ ...row, label: labels[row.field]?.label || row.field,
      // 지원자가 올린 증빙 사진. "media:<id>"는 /media/<id> 주소로, 예전 data URL은 그대로 보낸다.
      photos: db.all("SELECT data FROM gw_access_request_photos WHERE request_id=? ORDER BY position", [row.id])
        .map(({ data }) => publicUrl(data)) }));
    return send({ items, total });
  }
  const rejection = /^accessibility-requests\/(\d+)\/reject$/u.exec(action);
  if (rejection && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = Number(rejection[1]);
    if (!Number.isSafeInteger(id)) throw httpError(400, "요청을 확인해 주세요.");
    const result = db.run("UPDATE gw_access_requests SET rejected_at=? WHERE id=? AND resolved_at IS NULL AND rejected_at IS NULL",
      [new Date().toISOString(), id]);
    if (!result.changes) throw httpError(409, "이미 처리됐거나 찾을 수 없는 요청입니다.");
    return send({ ok: true });
  }
  if (action === "naver/recheck" && ["GET", "POST"].includes(req.method)) {
    if (!naverAuto) throw httpError(503, "전시 재검색을 사용할 수 없습니다.");
    if (req.method === "POST") {
      if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
      if (!naverAuto.startRecheck()) throw httpError(409, "이미 전시 검색이 진행 중입니다.");
    }
    return send(naverAuto.recheck, req.method === "POST" ? 202 : 200);
  }
  if (action === "naver/status" && req.method === "GET") {
    const used = naver.usageToday(db);
    const counts = db.get("SELECT COUNT(*) AS n FROM gw_naver_search").n;
    const approved = db.get(
      "SELECT COUNT(*) AS n FROM gw_verified_sources WHERE verification IN ('human_verified','official_api','auto_matched_official_url')",
    ).n;
    const auto = db.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='gw_naver_auto'").n
      ? db.all("SELECT result,COUNT(*) AS n FROM gw_naver_auto GROUP BY result")
      : [];
    return send({
      configured: !!(config.naverId && config.naverSecret),
      used,
      dailyLimit: naver.dailyLimit,
      searched: counts,
      approved,
      auto,
      ...naver.cacheOverview(db,events),
    });
  }
  if (action.startsWith("naver/event/") && req.method === "GET") {
    const id = decodeURIComponent(action.slice("naver/event/".length));
    const event = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!event) throw httpError(404, "전시를 찾지 못했습니다.");
    const f = loads(event.fields, {});
    const cache = naver.cacheState(db,id,f);
    const row = cache.row;
    const approved = db.get("SELECT * FROM gw_verified_sources WHERE event_id=?", [id]);
    const draft = db.get(
      "SELECT value AS original,source_url FROM gw_source_facts WHERE event_id=? AND field='intro_draft'",
      [id],
    );
    return send({
      search: row
        ? {
            status: row.status,
            searchedAt: row.searched_at,
            stale: !cache.valid,
            expiresAt:Number.isFinite(cache.expiresAt) ? new Date(cache.expiresAt).toISOString() : null,
            candidates: loads(row.candidates, []).slice(0, naver.candidateLimit),
            error: row.error ? classify(Object.assign(Error(row.error),{provider:"naver"})).code : "",
          }
        : null,
      approved: cleanSource(approved),
      draft: cleanSource(draft),
    });
  }
  if (action.startsWith("naver/search/") && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = decodeURIComponent(action.slice("naver/search/".length));
    const event = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!event) throw httpError(404, "전시를 찾지 못했습니다.");
    const f = loads(event.fields, {});
    const input = await readJson(req, 1024, "요청이 너무 큽니다.");
    return runAdminSearch(id, async () => {
      const force = input.force === true;
      const before = { ...f };
      const seen = new Set();
      const finishSearch = (cached, candidates, status, collection) => {
        const matched = ["official_website", "public_api_detail", "seoul_culture_portal", "naver_search"].includes(collection);
        const filled = Object.fromEntries(Object.entries(f).filter(([key, field]) =>
          field.actor === "naver-auto" && before[key]?.value !== field.value)
          .map(([key, field]) => [key, field.value]));
        if (Object.hasOwn(filled, "description")) filled.description = cleanExhibitionDescription(filled.description);
        db.run(
          "INSERT INTO gw_naver_auto(event_id,fingerprint,checked_at,result,error) VALUES(?,?,?,?, '') ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,checked_at=excluded.checked_at,result=excluded.result,error=excluded.error",
          [id, collectionFingerprint(db, id, f), new Date().toISOString(), matched ? collection : "unavailable"],
        );
        return send({ cached, candidates, status, matched, filled, collection });
      };
      const direct = await collectDirect(db, id, f, { seen, refresh: force });
      if (direct !== "unavailable") return finishSearch(false, [], "ok", direct);
      const fromSearch = async (cached, candidates, status) => finishSearch(cached, candidates, status,
        candidates.length ? await enrich(db, id, f, candidates, { stage: "naver_search", seen, refresh: force }) : "unavailable");
      const title = String(f.title?.value || "").trim();
      if (!title) throw httpError(422, "전시 제목이 없습니다.");
      let search;
      try {
        search = await naver.searchEvent(db,id,f,{force});
      } catch (error) {
        const failure=classify(error);
        if (failure.type==="rate_limit") throw httpError(429,"네이버 검색 한도에 도달했습니다.");
        if (failure.type==="config_wait") throw httpError(503,"네이버 인증키 설정을 확인해 주세요.");
        if (failure.type==="admin_review") throw httpError(503,"네이버 인증과 권한을 관리자에게 확인해 주세요.");
        throw httpError(502,"네이버 검색 실패: "+failure.code);
      }
      return fromSearch(search.cached,search.candidates,search.status);
    });
  }
  if (action.startsWith("naver/approve/") && req.method === "POST") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = decodeURIComponent(action.slice("naver/approve/".length));
    if (!db.get("SELECT id FROM events WHERE id=?", [id])) throw httpError(404, "전시를 찾지 못했습니다.");
    const input = await readJson(req, 128000, "원문이 너무 큽니다.");
    const original = cleanExhibitionDescription(input.original);
    let source;
    if (original && (original.length < 30 || original.length > 20000))
      throw httpError(400, "공식 소개 원문을 입력할 경우 30~20,000자로 입력해 주세요.");
    const network = require("../../server/backend/network");
    try {
      source = network.urlcheck(String(input.url || "").trim(), { allowWarMemorialSourcePort: true });
    } catch {
      throw httpError(400, "올바른 공개 웹 URL을 입력해 주세요.");
    }
    if (input.confirmed !== true) throw httpError(400, "공식 출처를 직접 확인하고 승인해야 합니다.");
    const social = require("../../server/backend/facility-social");
    if (social.instagram(source)) throw httpError(400,"인스타그램 게시물은 시설 공식 인스타그램 영역에서 등록하고 승인해 주세요.");
    const previous=db.get("SELECT * FROM gw_verified_sources WHERE event_id=?",[id]);
    if (publicExhibitionUrl(source)!==publicExhibitionUrl(previous?.source_url)) {
      const {compare}=require("./naver-auto").browserInput(db,id,events.easySource(id).fields);
      const checked=await require("../../server/backend/detail-verification").inspectDetail(source,compare);
      if (checked.state!=="verified") throw httpError(422,"공식 상세 URL의 접근과 전시 일치를 확인하지 못했습니다.");
      source=checked.final;
    }
    db.tx(() => {
    db.run("INSERT INTO changes(event_id,field,old_value,new_value,source,actor,created) VALUES(?,?,?,?,?,?,?)",
      [id,"verified_source",JSON.stringify(previous || null),JSON.stringify({source_url:source,original}),
        "super-admin","super-admin",new Date().toISOString()]);
    db.run(
      "INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,source_url=excluded.source_url,verification=excluded.verification,verified_at=excluded.verified_at",
      [id, original, source, "human_verified", new Date().toISOString()],
    );
    social.recordApproval(db,id,source);
    });
    return send({ ok: true, original });
  }
  if (action === "events" && req.method === "GET") {
    const q = (u.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);
    const status = u.searchParams.get("status") || "";
    const quality = u.searchParams.get("quality") || "";
    const allEvents = u.searchParams.get("scope") === "all";
    // 중복 합치기 보기: visible=사용자 화면에 보이는 전시만, merged=합친 묶음(대표+숨은 전시), hidden=숨은 전시만
    const mergeView = u.searchParams.get("merge") || "";
    if (mergeView && !["visible","merged","hidden"].includes(mergeView)) throw httpError(400,"합치기 보기를 확인해 주세요.");
    if (quality && !/^(?:verified|error|unverified|waiting|manual_review|error:[A-Z0-9_]{1,48})$/u.test(quality))
      throw httpError(400,"검증 상태를 확인해 주세요.");
    if (status && !["ongoing", "upcoming", "ended"].includes(status)) throw httpError(400, "전시 상태를 확인해 주세요.");
    const today = todayKST();
    const page = Math.max(1, Math.min(100000, Number.parseInt(u.searchParams.get("page") || "1", 10) || 1));
    const pageSize = 30;
    const rows = db.all(`SELECT e.id,e.fields,s.original,c.state,c.error_code,j.status AS check_job FROM events e
      LEFT JOIN gw_verified_sources s ON s.event_id=e.id
        AND s.verification IN ('human_verified','official_api','auto_matched_official_url')
      LEFT JOIN gw_detail_checks c ON c.event_id=e.id
      LEFT JOIN jobs j ON j.dedupe='verify-detail:'||e.id
      ORDER BY e.created DESC`);
    const mergedInto = new Map(db.all("SELECT event_id,representative_id FROM gw_exhibition_duplicate_links")
      .map(row => [row.event_id,row.representative_id]));
    const mergedCount = new Map();
    for (const representative of mergedInto.values()) mergedCount.set(representative,(mergedCount.get(representative) || 0) + 1);
    const manualMerged = new Set(db.all("SELECT event_id,representative_id FROM gw_exhibition_manual_merges")
      .flatMap(row => [row.event_id,row.representative_id]));
    const titles = new Map(rows.map(r => [r.id,String(loads(r.fields,{}).title?.value || r.id)]));
    const filtered = rows
      .flatMap((r) => {
        const f = loads(r.fields, {});
        if (!allEvents && !isSupportedExhibition(f.region?.value, f.genre?.value, f.title?.value)) return [];
        if (mergeView === "visible" && mergedInto.has(r.id) || mergeView === "hidden" && !mergedInto.has(r.id) ||
          mergeView === "merged" && !mergedInto.has(r.id) && !mergedCount.has(r.id)) return [];
        if (status && mergeView !== "merged" && (exhibitionSchedule(f.start?.value, f.end?.value, today)?.status !== status ||
          (allEvents && f.exhibitionStatus?.value === "cancelled"))) return [];
        const validation = r.state || "unverified";
        const waiting = !!r.state && ["queued","retry"].includes(r.check_job);
        const matchesQuality = quality === "waiting" ? waiting : quality === "error" ?
          !!r.state && !["verified","manual_review"].includes(r.state) :
          quality.startsWith("error:") ? r.error_code === quality.slice(6) : quality === validation;
        if (quality && !matchesQuality) return [];
        return [{
          id: r.id,
          title: String(f.title?.value || r.id),
          image: String(f.image?.value || f.poster?.value || f.thumbnail?.value || ""),
          venue: String(f.venue?.value || ""), start: String(f.start?.value || ""), end: String(f.end?.value || ""),
          mergedInto: mergedInto.get(r.id) || null,
          mergedIntoTitle: mergedInto.has(r.id) ? titles.get(mergedInto.get(r.id)) || null : null,
          mergedCount: mergedCount.get(r.id) || 0,
          mergeKind: mergedInto.has(r.id) || mergedCount.has(r.id) ? (manualMerged.has(r.id) ? "manual" : "auto") : null,
          fields: f,
          original: r.original,
          validation, validationError:r.error_code, validationWaiting:waiting,
        }];
      })
      .filter((r) => !q || [r.id,r.title,r.fields.venue?.value,r.fields.region?.value].some(value=>String(value || "").toLowerCase().includes(q)))
      .map(({ original, ...item }) => ({
        ...item,
        hasDescription: Boolean(cleanExhibitionDescription(original) || cleanExhibitionDescription(item.fields.description?.value)),
      }))
      .sort((a, b) => mergeView === "merged"
        // 같은 묶음끼리 붙여서, 대표 전시 다음에 숨은 전시가 오게 한다.
        ? titles.get(a.mergedInto || a.id).localeCompare(titles.get(b.mergedInto || b.id),"ko") ||
          (a.mergedInto || a.id).localeCompare(b.mergedInto || b.id) || Number(!!a.mergedInto) - Number(!!b.mergedInto) ||
          a.id.localeCompare(b.id)
        : Number(a.hasDescription) - Number(b.hasDescription));
    return send({
      items: filtered.slice((page - 1) * pageSize, page * pageSize).map(({ fields, ...item }) => ({
        ...item,
        hasAccessibility: accessibility.forFields(fields, item.id).state === "matched",
      })),
      total: filtered.length,
      status,
      merge: mergeView,
      missingDescriptionFirst: true,
      page,
      pageSize,
    });
  }
  // 같은 전시 합치기: POST는 {otherId, keep:"this"|"other"}, DELETE는 직접 합친 기록 취소.
  const mergeRoute = /^event\/([^/]+)\/merge(?:\/([^/]+))?$/u.exec(action);
  if (mergeRoute && ["POST","DELETE"].includes(req.method)) {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const duplicates = require("../../server/backend/exhibition-duplicates");
    const id = decodeURIComponent(mergeRoute[1]);
    let result;
    if (req.method === "POST" && !mergeRoute[2]) {
      const input = await readJson(req, 2048, "요청이 너무 큽니다.");
      const otherId = typeof input.otherId === "string" ? input.otherId.trim() : "";
      if (!["this","other"].includes(input.keep)) throw httpError(400, "남길 전시를 골라 주세요.");
      result = input.keep === "this" ? duplicates.manualMerge(db, otherId, id, superAdmin.actor?.() || "super-admin")
        : duplicates.manualMerge(db, id, otherId, superAdmin.actor?.() || "super-admin");
    } else if (req.method === "DELETE" && mergeRoute[2]) {
      result = duplicates.cancelManualMerge(db, id, decodeURIComponent(mergeRoute[2]));
    } else throw httpError(404, "관리자 API를 찾을 수 없습니다.");
    if (result.error) throw httpError(result.status || 400, result.error);
    return send({ ok: true, merge: duplicates.mergeInfo(db, id) });
  }
  if (action.startsWith("event/") && req.method === "GET") {
    const id = decodeURIComponent(action.slice(6));
    const row = db.get(`SELECT e.id,e.fields,s.original FROM events e
      LEFT JOIN gw_verified_sources s ON s.event_id=e.id
        AND s.verification IN ('human_verified','official_api','auto_matched_official_url')
      WHERE e.id=?`, [id]);
    if (!row) throw httpError(404, "전시를 찾지 못했습니다.");
    const fields = loads(row.fields, {});
    if (fields.description?.value) fields.description.value = cleanExhibitionDescription(fields.description.value);
    if (fields.phone?.value) fields.phone.value = normalizeExhibitionPhone(fields.phone.value);
    const exhibition=events.detail(id);
    const descriptionText=exhibition.descriptionText;
    const {permission,cacheVisible,cacheLinked,cacheRestrictionLinked,cacheReview,cached,legacyCache,status:easyStatus,manual} = easy.inspectAutomatic(id);
    const quality = {
      snapshots:db.all("SELECT operation,external_id,fields,received_at FROM gw_public_api_snapshots WHERE event_id=? ORDER BY operation",[id])
        .map(item=>({...item,fields:loads(item.fields,{})})),
      detailUrl:exhibition.officialEventUrl || "",
      validation:db.get("SELECT * FROM gw_detail_checks WHERE event_id=?",[id]) || null,
      validationJob:db.get("SELECT status,next_at FROM jobs WHERE dedupe=?",["verify-detail:"+id]) || null,
      original:exhibition.verifiedSource?.original ? {...exhibition.verifiedSource,
        source_url:publicExhibitionUrl(exhibition.verifiedSource.source_url)} : null,
      ocr:loads(db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'",[id])?.value,{}).ocr || null,
      koreanOriginals:require("../../server/backend/korean-originals").originalsFor(db,id),
      permission, easy:{cacheVisible,cacheLinked,cacheRestrictionLinked,cacheReview,cached,legacyCache,status:easyStatus,manual},
      easyJob:db.get("SELECT status FROM jobs WHERE dedupe=?",["easy_description:"+JSON.stringify({event:id})])?.status || null,
      // AI 이용 조건 판단 기록(최근 5건). 관리자 기록과 따로 저장된다.
      usageJudgments:db.all(`SELECT source_hash,policy_version,source_url,source_channel,source_language,kogl_type,admin_terms,decision,
        reasons,conditions,uncertainties,cited_sections,mcp,model,translation IS NOT NULL AS translated,cache_key,judged_at
        FROM gw_easy_source_judgments WHERE event_id=? ORDER BY judged_at DESC LIMIT 5`,[id])
        .map(row=>({...row,reasons:loads(row.reasons,[]),conditions:loads(row.conditions,[]),uncertainties:loads(row.uncertainties,[]),
          cited_sections:loads(row.cited_sections,[]),mcp:loads(row.mcp,{}),
          easyText:row.cache_key ? db.get("SELECT text FROM gw_easy_ai_cache WHERE cache_key=?",[row.cache_key])?.text ?? null : null})),
    };
    return send({ id: row.id, fields, descriptionText, unavailableUrls: unavailableExhibitionUrls(id),
      accessibility: accessibility.forFields(fields, id), quality,
      merge: require("../../server/backend/exhibition-duplicates").mergeInfo(db, id), ...(eventDiagnostics?.(id) || {}) });
  }
  if (action.startsWith("accessibility/") && req.method === "PUT") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = decodeURIComponent(action.slice("accessibility/".length));
    const { values, requestId } = await readJson(req, 2048, "내용이 너무 큽니다.");
    const items = mapAccessibility(null);
    if (!values || typeof values !== "object" || Array.isArray(values))
      throw httpError(400, "접근성 항목을 확인해 주세요.");
    const entries = Object.entries(values);
    if (!entries.length || entries.some(([key, status]) =>
      !Object.hasOwn(items, key) || !["AVAILABLE", "UNAVAILABLE", "UNKNOWN"].includes(status)
    )) throw httpError(400, "접근성 항목 또는 상태가 올바르지 않습니다.");
    const updated = db.tx(() => {
      if (requestId !== undefined) {
        const request = Number.isSafeInteger(requestId) && db.get(
          "SELECT field,requested_status FROM gw_access_requests WHERE id=? AND event_id=? AND resolved_at IS NULL AND rejected_at IS NULL",
          [requestId, id],
        );
        if (!request || entries.length !== 1 || values[request.field] !== request.requested_status)
          throw httpError(409, "이미 처리됐거나 요청 내용이 일치하지 않습니다.");
      }
      const event = db.get("SELECT id FROM events WHERE id=?", [id]);
      if (!event) throw httpError(404, "전시를 찾지 못했습니다.");
      const previous = db.get("SELECT items FROM accessibility_event_overrides WHERE event_id=?", [id]);
      const timestamp = new Date().toISOString();
      db.run(
        "INSERT INTO accessibility_event_overrides(event_id,items,updated_at) VALUES(?,?,?) ON CONFLICT(event_id) DO UPDATE SET items=excluded.items,updated_at=excluded.updated_at",
        [id, JSON.stringify({ ...loads(previous?.items, {}), ...values }), timestamp],
      );
      for (const [key, status] of entries)
        db.run("UPDATE gw_access_requests SET resolved_at=? WHERE event_id=? AND field=? AND requested_status=? AND resolved_at IS NULL AND rejected_at IS NULL",
          [timestamp, id, key, status]);
      return accessibility.forEvent(id);
    });
    return send({ accessibility: updated });
  }
  const approveOriginal = /^event\/([^/]+)\/korean-original$/u.exec(action);
  if (approveOriginal && req.method === "PUT") {
    if (!sameOrigin) throw httpError(403,"잘못된 요청입니다.");
    const id=decodeURIComponent(approveOriginal[1]);
    const input=await readJson(req,4096);
    const { approveKoreanOriginal }=require("../../server/backend/korean-originals");
    return send(db.tx(()=>{
      if (!approveKoreanOriginal(db,id,events.easySource(id).fields,input))
        throw httpError(409,"이미 승인됐거나 현재 전시와 일치하는 검증 원문이 없습니다.");
      return {approved:true,queued:easy.queueAutomatic(id)};
    }));
  }
  if (action.startsWith("event/") && req.method === "PUT") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = decodeURIComponent(action.slice(6));
    const input = await readJson(req, 30000, "내용이 너무 큽니다.");
    const allowed = [
      "title",
      "description",
      "artist",
      "hours",
      "phone",
      "venue",
      "address",
      "start",
      "end",
      "price",
      "image",
      "poster",
      "thumbnail",
      "url",
      "placeUrl",
      "genre",
      "region",
    ];
    if (!input.values || typeof input.values !== "object" || Array.isArray(input.values))
      throw httpError(400, "수정 데이터가 올바르지 않습니다.");
    const keys = Object.keys(input.values);
    if (!keys.length || keys.some((k) => !allowed.includes(k))) throw httpError(400, "허용되지 않은 수정 항목입니다.");
    if (keys.some((k) => typeof input.values[k] !== "string" || input.values[k].length > 5000))
      throw httpError(400, "값은 5000자 이내 문자열이어야 합니다.");
    const snapshot = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!snapshot) throw httpError(404, "전시를 찾지 못했습니다.");
    const stored = loads(snapshot.fields, {});
    let verifiedUrl = "";
    if (Object.hasOwn(input.values,"url") && input.values.url.trim() &&
        (stored.url?.value || "") !== input.values.url.trim()) {
      const {publicExhibitionDetailUrl}=require("../../server/backend/exhibition-url");
      const candidate=publicExhibitionDetailUrl(input.values.url.trim());
      if (!candidate) throw httpError(400,"공개 전시 상세 URL을 입력해 주세요.");
      const proposed={...stored};
      for (const key of ["title","venue","start","end"]) if (Object.hasOwn(input.values,key))
        proposed[key]={value:input.values[key]};
      const {compare}=require("./naver-auto").browserInput(db,id,proposed);
      const checked=await require("../../server/backend/detail-verification").inspectDetail(candidate,compare);
      if (checked.state!=="verified") throw httpError(422,"공식 상세 URL의 접근과 전시 일치를 확인하지 못했습니다.");
      verifiedUrl=checked.final;
    }
    db.tx(() => {
      const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
      if (!row) throw httpError(404, "전시를 찾지 못했습니다.");
      if (row.fields!==snapshot.fields) throw httpError(409,"전시 정보가 변경됐습니다. 다시 조회해 주세요.");
      const fields = loads(row.fields, {});
      for (const k of keys) {
        const before = String(fields[k]?.value || "");
        const next = k === "description" ? cleanExhibitionDescription(input.values[k]) : input.values[k];
        if (before === next) continue;
        fields[k] = { ...(fields[k] && typeof fields[k] === "object" ? fields[k] : {}), value: next, actor:"super-admin" };
        db.run("INSERT INTO changes(event_id,field,old_value,new_value,source,actor,created) VALUES(?,?,?,?,?,?,?)", [
          id,
          k,
          before,
          next,
          "super-admin",
          "super-admin",
          new Date().toISOString(),
        ]);
      }
      db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(fields), id]);
      if (verifiedUrl) db.run(`INSERT INTO gw_source_facts VALUES(?,'administrator_detail',?,?,?)
        ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,source_url=excluded.source_url,checked_at=excluded.checked_at`,
        [id,verifiedUrl,input.values.url.trim(),new Date().toISOString()]);
      if (Object.hasOwn(input.values,"url") && !input.values.url.trim())
        db.run("DELETE FROM gw_source_facts WHERE event_id=? AND field='administrator_detail'",[id]);
    });
    return send({ ok: true });
  }
  throw httpError(404, "관리자 API를 찾을 수 없습니다.");
}
module.exports = { handleAdminRoute };
