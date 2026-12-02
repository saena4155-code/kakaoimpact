"use strict";
const naver = require("./naver-search");
const { enrich, collectDirect, collectionFingerprint } = require("./naver-auto");
const { config } = require("../../server/backend/config");
const { loads } = require("../../server/backend/core");
const { isSupportedExhibition } = require("../../server/backend/regions");
const { mapAccessibility } = require("../../server/backend/accessibility-api");
const { httpError, readJson, cookie, cookies, todayKST } = require("../../server/backend/http");
const { exhibitionSchedule } = require("../../server/backend/events");
const { unavailableExhibitionUrls } = require("../../server/backend/exhibition-url");
const { cleanExhibitionDescription } = require("../../server/backend/exhibition-description");
const { normalizeExhibitionPhone } = require("../../server/backend/exhibition-phone");
const cleanSource = (source) => source ? { ...source, original: cleanExhibitionDescription(source.original) } : null;
// 관리자 전용 API(/api/super-admin/*). 일반 사용자 라우트와 분리.
// ctx는 server.js가 넘기는 요청 정보, superAdmin은 관리자 세션, db는 열린 DB.
async function handleAdminRoute({ req, u, send, secure, sameOrigin, ip }, superAdmin, db, accessibility, naverAuto) {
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
      if(outcome.generate) {
        const core=require("../../server/backend/core").createCore(db);
        const events=require("../../server/backend/events").createEvents(db,accessibility);
        const easy=require("../../server/backend/easy-description").createEasyDescription(core,events);
        outcome.easy=await easy.generateApprovedPoster(outcome.eventId);
      }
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
    ).map((row) => ({ ...row, label: labels[row.field]?.label || row.field }));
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
    });
  }
  if (action.startsWith("naver/event/") && req.method === "GET") {
    const id = decodeURIComponent(action.slice("naver/event/".length));
    const event = db.get("SELECT fields FROM events WHERE id=?", [id]);
    if (!event) throw httpError(404, "전시를 찾지 못했습니다.");
    const f = loads(event.fields, {}),
      row = db.get("SELECT * FROM gw_naver_search WHERE event_id=?", [id]);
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
            stale: row.fingerprint !== naver.fingerprint(f),
            candidates: loads(row.candidates, []).slice(0, naver.candidateLimit),
            error: row.error,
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
    const f = loads(event.fields, {}),
      fp = naver.fingerprint(f);
    const prev = db.get("SELECT * FROM gw_naver_search WHERE event_id=?", [id]);
    const input = await readJson(req, 1024, "요청이 너무 큽니다.");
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
    if (prev && prev.fingerprint === fp && prev.status !== "error" && !force)
      return fromSearch(true, loads(prev.candidates, []).slice(0, naver.candidateLimit), prev.status);
    if (!config.naverId || !config.naverSecret) throw httpError(503, "네이버 인증키를 server/.env에 설정해 주세요.");
    const title = String(f.title?.value || "").trim();
    if (!title) throw httpError(422, "전시 제목이 없습니다.");
    // 요청 전에 사용량을 기록하여 실패 및 재검색도 실제 호출로 계산합니다.
    if (!naver.reserve(db, id)) throw httpError(429, "오늘의 네이버 검색 한도에 도달했습니다.");
    // 실패도 기록하여 자동 반복 요청을 방지합니다.
    let candidates = [],
      status = "ok",
      error = "";
    try {
      candidates = await naver.lookup(title, String(f.venue?.value || ""), String(f.start?.value || "").slice(0, 4));
      status = candidates.length ? "ok" : "empty";
    } catch (e) {
      status = "error";
      error = String(e.message || e).slice(0, 200);
    }
    db.run(
      "INSERT INTO gw_naver_search(event_id,fingerprint,searched_at,status,candidates,error) VALUES(?,?,?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET fingerprint=excluded.fingerprint,searched_at=excluded.searched_at,status=excluded.status,candidates=excluded.candidates,error=excluded.error",
      [id, fp, new Date().toISOString(), status, JSON.stringify(candidates), error],
    );
    if (error === "HTTP_429") throw httpError(429, "네이버 API의 요청 한도에 도달했습니다.");
    if (status === "error") throw httpError(502, "네이버 검색 실패: " + error);
    return fromSearch(false, candidates, status);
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
    db.tx(() => {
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
    if (status && !["ongoing", "upcoming", "ended"].includes(status)) throw httpError(400, "전시 상태를 확인해 주세요.");
    const today = todayKST();
    const page = Math.max(1, Math.min(100000, Number.parseInt(u.searchParams.get("page") || "1", 10) || 1));
    const pageSize = 30;
    const rows = db.all(`SELECT e.id,e.fields,s.original FROM events e
      LEFT JOIN gw_verified_sources s ON s.event_id=e.id
        AND s.verification IN ('human_verified','official_api','auto_matched_official_url')
      ORDER BY e.created DESC`);
    const filtered = rows
      .flatMap((r) => {
        const f = loads(r.fields, {});
        if (!isSupportedExhibition(f.region?.value, f.genre?.value, f.title?.value)) return [];
        if (status && exhibitionSchedule(f.start?.value, f.end?.value, today)?.status !== status) return [];
        return [{
          id: r.id,
          title: String(f.title?.value || r.id),
          image: String(f.image?.value || f.poster?.value || f.thumbnail?.value || ""),
          fields: f,
          original: r.original,
        }];
      })
      .filter((r) => !q || r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q))
      .map(({ original, ...item }) => ({
        ...item,
        hasDescription: Boolean(cleanExhibitionDescription(original) || cleanExhibitionDescription(item.fields.description?.value)),
      }))
      .sort((a, b) => Number(a.hasDescription) - Number(b.hasDescription));
    return send({
      items: filtered.slice((page - 1) * pageSize, page * pageSize).map(({ fields, ...item }) => ({
        ...item,
        hasAccessibility: accessibility.forFields(fields, item.id).state === "matched",
      })),
      total: filtered.length,
      status,
      missingDescriptionFirst: true,
      page,
      pageSize,
    });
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
    const descriptionText = cleanExhibitionDescription(row.original) || fields.description?.value || "";
    return send({ id: row.id, fields, descriptionText, unavailableUrls: unavailableExhibitionUrls(id), accessibility: accessibility.forFields(fields, id) });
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
  if (action.startsWith("event/") && req.method === "PUT") {
    if (!sameOrigin) throw httpError(403, "잘못된 요청입니다.");
    const id = decodeURIComponent(action.slice(6));
    const input = await readJson(req, 30000, "내용이 너무 큽니다.");
    const allowed = [
      "title",
      "description",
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
    db.tx(() => {
      const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
      if (!row) throw httpError(404, "전시를 찾지 못했습니다.");
      const fields = loads(row.fields, {});
      for (const k of keys) {
        const before = String(fields[k]?.value || "");
        const next = k === "description" ? cleanExhibitionDescription(input.values[k]) : input.values[k];
        if (before === next) continue;
        fields[k] = { ...(fields[k] && typeof fields[k] === "object" ? fields[k] : {}), value: next };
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
    });
    return send({ ok: true });
  }
  throw httpError(404, "관리자 API를 찾을 수 없습니다.");
}
module.exports = { handleAdminRoute };
