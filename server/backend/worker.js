const crypto = require("node:crypto");
const { config, redact } = require("./config");
const { now, loads, ident } = require("./core");
const { SOURCE, fields, saveSnapshot } = require("./culture-api");
const network = require("./network");
const { TAXONOMY } = require("./recommend");
const venueIdentity = require("./venue-identity");
const { exhibitionRegions, isSupportedExhibition, regionKey } = require("./regions");
const { todayKST } = require("./http");
const { isActiveExhibition } = require("./events");
const { background, apiError, classify } = require("./api-policy");
const { createJobLease } = require("./job-lease");
const { saveCollection } = require("./collection-status");
const naver = require("../../admin/backend/naver-search");

// Detail and refresh each get an active-first turn and a FIFO turn.
const jobTurns = [
  ["sync"], ["detail", true], ["refresh_exhibition", true], ["sync"],
  ["sync_seoul_portal"], ["sync_official_venues"], ["detail"], ["refresh_exhibition"],
  ["features"], ["easy_description"], ["verify_detail"], ["korean_original"], [null],
];
const scheduledKinds = [...new Set(jobTurns.map(([kind]) => kind).filter(Boolean))];
const activeFirst = `CASE WHEN json_extract(e.fields,'$.exhibitionStatus.value') IS NOT 'cancelled'
  AND date(json_extract(e.fields,'$.start.value'),'+0 days') = json_extract(e.fields,'$.start.value')
  AND date(json_extract(e.fields,'$.end.value'),'+0 days') = json_extract(e.fields,'$.end.value')
  AND json_extract(e.fields,'$.start.value') <= json_extract(e.fields,'$.end.value')
  AND json_extract(e.fields,'$.end.value') >= ? THEN 0 ELSE 1 END,`;

// hooks.onEventSaved(eventId): 전시 상세가 저장된 직후 호출(서버는 여기서 배리어프리 결과를 바로 계산).
function createWorker(core, api, ai, hooks = {}, leaseOptions) {
  const db = core.db;
  const lease = createJobLease(db, leaseOptions);
  let turn = 0;
  let settings;
  const refresh = (id, fields, today = todayKST()) => {
    if (hooks.refreshExhibition && fields && fields.exhibitionStatus?.value !== "cancelled" &&
        !(fields.end?.value && fields.end.value < today))
      core.enqueue("refresh_exhibition", { event:id }, "refresh-exhibition:" + id, true);
  };
  const event = (id) => db.get("SELECT * FROM events WHERE id=?", [id]);

  const missingBasics=fields=>["hours","price","phone","address"].some(key=>
    /^(?:정보\s*미확인|미확인|미정|없음|null|[-–—])?$/iu.test(String(fields[key]?.value || "").trim()));
  function requestBasicRefresh(id,today=todayKST(),at=Date.now()) {
    if (!hooks.refreshExhibition) return false;
    return db.tx(()=>{
      const record=event(id);
      const fields=loads(record?.fields,{});
      if (!record || !isActiveExhibition(fields,today) || !missingBasics(fields)) return false;
      const key="refresh-basic-info:"+id;
      const job=db.get("SELECT status FROM jobs WHERE dedupe=?",[key]);
      if (["queued","running","retry"].includes(job?.status)) {
        if (job.status==="queued") db.run("UPDATE jobs SET payload=json_set(payload,'$.viewRequested',1),next_at=0 WHERE dedupe=?",[key]);
        return true;
      }
      const attempt=db.get("SELECT checked_at,value FROM gw_source_facts WHERE event_id=? AND field='basic_info_refresh'",[id]);
      if (loads(attempt?.value,{})?.version===2 && Date.parse(attempt.checked_at)>at-7*86400000) return false;
      if (job && !["done","failed"].includes(job.status)) return false;
      core.enqueue("refresh_exhibition",{event:id,basicsOnly:true,viewRequested:1},key,true);
      return true;
    });
  }

  function scheduleMissingBasics(today=todayKST(), at=Date.now()) {
    if (!hooks.refreshExhibition) return [];
    const dueSince=new Date(at-7*86400000).toISOString();
    return db.tx(()=>{
      const ids=[];
      const rows=db.all(`SELECT e.id,e.fields FROM events e
        LEFT JOIN jobs j ON j.dedupe='refresh-exhibition:'||e.id
        LEFT JOIN jobs b ON b.dedupe='refresh-basic-info:'||e.id
        LEFT JOIN gw_source_facts f ON f.event_id=e.id AND f.field='basic_info_refresh'
        WHERE (j.id IS NULL OR j.status IN ('done','failed'))
          AND (b.id IS NULL OR b.status IN ('done','failed'))
          AND (json_extract(f.value,'$.version') IS NOT 2 OR f.checked_at<=?)
        ORDER BY f.checked_at,e.id`,[dueSince]);
      for (const row of rows) {
        const fields=loads(row.fields,{});
        if (!isActiveExhibition(fields,today) || !missingBasics(fields)) continue;
        core.enqueue("refresh_exhibition",{event:row.id,basicsOnly:true},"refresh-basic-info:"+row.id,true,
          at/1000+ids.length*60);
        ids.push(row.id);
        if (ids.length>=10) break;
      }
      return ids;
    });
  }

  function scheduleNaver() {
    if (!hooks.naverCandidates || !config.naverId || !config.naverSecret) return [];
    const due = hooks.naverCandidates();
    return db.tx(() => {
      const at = Date.now();
      const used = naver.usageToday(db,at);
      const start = used>=naver.dailyLimit ? naver.nextReset(at) : at;
      const queued = [];
      for (const entry of due) {
        const dedupe = "refresh-exhibition:" + entry.id;
        const previous = db.get("SELECT status FROM jobs WHERE dedupe=?",[dedupe]);
        if (previous && (!["done","failed"].includes(previous.status) ||
            previous.status === "failed" && entry.cache.matches && entry.cache.row?.status === "error")) continue;
        core.enqueue("refresh_exhibition",{event:entry.id},dedupe,true,
          start/1000 + queued.length*config.naverBackgroundSpacingSeconds);
        queued.push(entry.id);
      }
      return queued;
    });
  }

  function featureInput(id, fields, today) {
    if (!fields) return { reason: "event_missing" };
    const value = (key) => fields[key]?.value || "";
    if (!isActiveExhibition(fields,today)) return { reason: "outside_catalog" };
    const info = { title: value("title"), description: value("description"), genre: value("genre") };
    const hash = ident(JSON.stringify(info));
    if (db.get("SELECT input_hash FROM features WHERE event_id=?", [id])?.input_hash === hash)
      return { reason: "cached_result" };
    return { info, hash };
  }

  function queueFeatures(id, fields, today = todayKST()) {
    if (!config.aiKey || !config.model || featureInput(id, fields, today).reason) return;
    core.enqueue("features", { event: id }, null, true);
  }
  function institute(id, isNew = true) {
    const registration = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='venue_identity'",[id]);
    if (registration ? !loads(registration.value,{})?.managedByWorker : !isNew) return;
    const row = event(id),
      f = loads(row.fields, {}),
      v = (k) => f[k]?.value || "";
    db.tx(() => {
      const match = venueIdentity.resolveVenue(f,venueIdentity.candidates(db));
      const existing = db.get("SELECT i.id,i.status FROM links l JOIN institutions i ON i.id=l.institution_id WHERE l.event_id=?",[id]);
      const approved = existing?.status === "approved" || db.get(
        "SELECT 1 FROM changes WHERE event_id=? AND field IN ('venue','address') AND actor IN ('administrator','super-admin') LIMIT 1",[id]);
      const identity = { managedByWorker:true,kind:match.kind, rawVenue:v("venue"), facilityName:match.facilityName || "",
        operatorName:v("venueOperatorName"), subVenue:match.room || "", reason:match.reason || "" };
      db.run(
        `INSERT INTO gw_source_facts(event_id,field,value,source_url,checked_at) VALUES(?,'venue_identity',?,'',?)
         ON CONFLICT(event_id,field) DO UPDATE SET value=excluded.value,checked_at=excluded.checked_at`,
        [id,JSON.stringify(identity),now()],
      );
      if (approved || (!match.facility && (match.kind!=="physical" || !v("address")))) return;
      if (existing && !match.facility) return;
      const iid = match.facility?.id || "venue:" + ident([v("venue"),v("region"),v("address")].join("|"));
      if (!match.facility) db.run(
        "INSERT OR IGNORE INTO institutions(id,name,api_place_url,api_address,api_phone,updated) VALUES(?,?,?,?,?,?)",
        [iid,v("venue"),v("placeUrl"),v("address"),v("phone"),now()],
      );
      db.run(
        "INSERT INTO links VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET institution_id=excluded.institution_id",
        [id, iid],
      );
    });
  }
  async function discover(iid) {
    const inst = db.get("SELECT * FROM institutions WHERE id=?", [iid]);
    if (!inst || inst.status === "approved") return;
    const candidates = inst.api_place_url
      ? [
          {
            url: inst.api_place_url,
            reason: "공공 API 기관 링크 — 공식성 확인 필요",
          },
        ]
      : [];
    if (config.aiKey) candidates.push(...(await ai.discover(inst)));
    if (!candidates.length) throw Error("공식 URL 없음 / Gemini 검색 설정 필요");
    let passed = 0;
    for (const candidate of candidates.slice(0, 4)) {
      try {
        const doc = await network.document(candidate.url);
        const name = network.normalize(inst.name),
          at = doc.text.indexOf(name);
        if (at < 0) continue;
        const evidence = {
          url: doc.url,
          requestedUrl: candidate.url,
          hosts: [...new Set([candidate.url, doc.url, ...doc.redirects].map((u) => new URL(u).hostname))],
          nameEvidence: doc.text.slice(Math.max(0, at - 80), at + 900),
          addressPhoneMatch: Object.fromEntries(
            ["api_address", "api_phone"].map((k) => [k, !!inst[k] && doc.text.includes(network.normalize(inst[k]))]),
          ),
          reason: candidate.reason,
          checkedAt: now(),
          warning: "기관명 일치만으로 공식성을 보장하지 않습니다. 운영주체·주소·연락처를 직접 확인 후 승인하세요.",
        };
        db.tx(() => {
          core.review("institution", iid, "officialUrl", null, { url: doc.url }, evidence);
          db.run("UPDATE institutions SET evidence=?,updated=? WHERE id=?", [JSON.stringify(evidence), now(), iid]);
        });
        passed++;
      } catch (e) {
        /* A failed candidate must not prevent other candidates. */
      }
    }
    if (!passed) throw Error("OFFICIAL_CANDIDATE_VERIFICATION_FAILED");
  }
  function schedule(q = "", region = "", requestedBy = "scheduler") {
    const date = new Date(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Seoul",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date()) + "T00:00:00Z",
    );
    const format = (offset) =>
      new Date(date.getTime() + offset * 86400000).toISOString().slice(0, 10).replaceAll("-", "");
    const queryKey = (value) => String(value || "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
    return db.tx(() => {
      const active = db.all("SELECT payload FROM jobs WHERE kind='sync' AND status IN ('queued','retry','running','config_wait','admin_review')")
        .map((row) => loads(row.payload));
      const queued = [], duplicates = [];
      const fullBatch = !region && !queryKey(q) ? crypto.randomUUID() : null;
      for (const area of exhibitionRegions.filter((value) => !region || value === regionKey(region))) {
        if (active.some((job) => job.region === area && queryKey(job.q) === queryKey(q))) {
          duplicates.push(area);
          continue;
        }
        const run = crypto.randomUUID();
        core.enqueue("sync", { realm: "D000", page: 1, q, region: area, from: format(-config.lookback),
          to: format(config.lookahead), run, requestedBy, ...(fullBatch ? { fullBatch } : {}) });
        queued.push({ region: area, run });
      }
      return { queued, duplicates };
    });
  }
  async function handle(kind, p) {
    if (kind === "sync") {
      if (p.realm !== "D000" || !exhibitionRegions.includes(p.region)) return "outside_catalog";
      const { items, total } = await api.listing(
        p.page || 1,
        p.q || "",
        p.region,
        p.from || "",
        p.to || "",
        p.realm,
      );
      for (const r of items)
        if (r.seq && r.title && regionKey(r.area) === p.region && isSupportedExhibition(r.area, r.realmName, r.title)) {
          const incoming = fields(r);
          const existingId = require("./seoul-portal").existingExternalId(db, r.seq, incoming);
          const isNew = !event(existingId || "culture:" + r.seq);
          const id = db.tx(() => {
            const id = core.merge(r.seq,incoming,{...SOURCE,operation:"realm2",seq:r.seq},"api",existingId);
            if (existingId) db.run("INSERT OR IGNORE INTO gw_external_event_links VALUES('culture_api',?,?)",[String(r.seq),id]);
            saveSnapshot(db,id,"realm2",r.seq,r);
            return id;
          });
          institute(id,isNew);
          refresh(id, loads(event(id)?.fields));
          core.enqueue("detail", existingId ? { event: id, seq: r.seq } : { event: id }, null, true);
        }
      require("./exhibition-duplicates").reconcile(db);
      const page = p.page || 1,
        received = (p.received || 0) + items.length,
        more = total !== null ? page * config.pageSize < total : items.length >= config.pageSize;
      if (more) {
        if (!items.length) throw Error("API_PAGINATION_EMPTY_BEFORE_TOTAL");
        if (page >= config.maxPages) throw Error("PARTIAL_SYNC_PAGE_LIMIT");
        core.enqueue("sync", { ...p, page: page + 1, received });
      } else {
        const state = total !== null && received < total ? "partial" : received ? "success" : "empty";
        return { outcome:"api_success", observations:[["culture_api",p.region,state,
          { pages:page, received, total }]] };
      }
      return "api_success";
    } else if (kind === "detail") {
      const row = event(p.event);
      if (!row) return "event_missing";
      const current = loads(row.fields, {});
      if (!isSupportedExhibition(current.region?.value, current.genre?.value, current.title?.value)) return "outside_catalog";
      const seq = p.seq || row.seq;
      const r = await api.detail(seq);
      db.tx(() => {
        core.merge(seq,fields(r),{...SOURCE,operation:"detail2",seq},"api",p.event);
        saveSnapshot(db,p.event,"detail2",seq,r);
      });
      institute(p.event,false);
      const savedFields = loads(event(p.event)?.fields);
      refresh(p.event, savedFields);
      try {
        hooks.onEventSaved?.(p.event);
      } catch (e) {
        console.error("전시 저장 후 처리 실패:", redact(e.message));
      }
      queueFeatures(p.event, savedFields);
      return "api_success";
    } else if (kind === "features") {
      const { info, hash, reason } = featureInput(p.event, loads(event(p.event)?.fields), todayKST());
      if (reason) return reason;
      if (!config.aiKey || !config.model) throw apiError("AI_NOT_CONFIGURED", config.aiProvider);
      const tags = (await ai.features(info))
        .filter(
          (t) =>
            TAXONOMY[t.id] &&
            typeof t.evidence === "string" &&
            t.evidence.trim().length >= 4 &&
            Object.values(info).some((v) => v.includes(t.evidence.trim())),
        )
        .map((t) => ({ id: t.id, evidence: t.evidence.trim() }));
      db.run(
        "INSERT INTO features VALUES(?,?,?,?) ON CONFLICT(event_id) DO UPDATE SET input_hash=excluded.input_hash,tags=excluded.tags,checked_at=excluded.checked_at",
        [p.event, hash, JSON.stringify(tags), now()],
      );
      return "api_success";
    } else if (kind === "sync_seoul_portal") {
      const report = await require("./seoul-portal").syncSeoulPortal(db,{ onOriginalChanged:hooks.queueAutomaticEasy });
      console.log("서울문화포털 전시:", report);
      if (report) return { outcome:"api_success", observations:[["seoul_portal","서울",report.failed || report.pageLimit ?
        (report.pages ? "partial" : "failed") : (report.candidates ? "success" : "empty"), report]] };
    } else if (kind === "sync_official_venues") {
      const report = await require("../../admin/backend/official-registration").syncOfficialListings(db,{ onOriginalChanged:hooks.queueAutomaticEasy });
      console.log("기관 공식 목록 전시:", report);
      if (report) return { outcome:"api_success", observations:Object.entries(report.regions).map(([region, detail]) =>
        ["official_venues",region,detail.failed ? (detail.read ? "partial" : "failed") :
          (detail.candidates ? "success" : "empty"),detail]) };
    } else if (kind === "easy_description") {
      return hooks.generateEasy(p.event);
    } else if (kind === "verify_detail") {
      return hooks.detailVerification.run(p.event);
    } else if (kind === "korean_original") {
      return hooks.koreanOriginals.run(p.event);
    } else if (kind === "refresh_exhibition") {
      if (p.basicsOnly) return hooks.refreshExhibition(p.event,{basicsOnly:true});
      const deferred = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='deferred_naver_search'",[p.event]);
      const resuming = deferred?.value && deferred.value < todayKST();
      if (resuming) console.info("[전시 수집] 네이버 검색 이월 작업 실행 %s %s",p.event,deferred.value);
      const result = await hooks.refreshExhibition(p.event);
      if (resuming) {
        const row = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'",[p.event]);
        console.info("[전시 수집] 네이버 검색 이월 작업 결과 %s %s",p.event,loads(row?.value,{}).search || "검색 없이 처리");
      }
      return result;
    }
    else if (kind === "discover") await discover(p.institution);
    else if (kind === "enrich" || kind === "official_refresh") return "obsolete_job";
    else throw Error("UNKNOWN_JOB");
  }
  function resumeConfiguredJobs() {
    const aiReady = !!(config.aiKey && config.model);
    const current = JSON.stringify([aiReady, !!config.apiKey, !!(config.naverId && config.naverSecret), !!config.backgroundAiDaily]);
    if (current === settings) return;
    db.run(`UPDATE jobs SET status='queued',next_at=0,updated=?,enqueued_at=?,started_at=NULL,finished_at=NULL,completion_reason=NULL WHERE status='config_wait' AND
      ((last_error='AI_NOT_CONFIGURED' AND ?) OR (last_error='AI_BACKGROUND_BUDGET_NOT_CONFIGURED' AND ?) OR
       (last_error='DATA_SERVICE_KEY_MISSING' AND ?) OR (last_error='NAVER_NOT_CONFIGURED' AND ?))`,
      [now(),now(),aiReady,aiReady && !!config.backgroundAiDaily,!!config.apiKey,!!(config.naverId && config.naverSecret)]);
    settings = current;
  }
  async function processOne() {
    resumeConfiguredJobs();
    const readyAt = Date.now() / 1000;
    let r, selectedTurn;
    for (let offset = 0; offset < jobTurns.length; offset++) {
      const index = (turn + offset) % jobTurns.length;
      const [kind, preferActive] = jobTurns[index];
      if (kind === "easy_description" && (!hooks.generateEasy || !lease.easyCapacity())) continue;
      if (kind === "refresh_exhibition" && !hooks.refreshExhibition) continue;
      if (kind === "verify_detail" && !hooks.detailVerification) continue;
      if (kind === "korean_original" && !hooks.koreanOriginals) continue;
      const condition = kind ? "j.kind=?" : `j.kind NOT IN (${scheduledKinds.map(() => "?").join(",")})`;
      const join = preferActive ? "LEFT JOIN events e ON e.id=json_extract(CASE WHEN json_valid(j.payload) THEN j.payload END,'$.event')" : "";
      r = db.get(
        `SELECT j.* FROM jobs j ${join} WHERE j.status IN ('queued','retry') AND j.next_at<=? AND ${condition}
         ORDER BY ${preferActive ? activeFirst : ""}${kind==="refresh_exhibition" && preferActive ? "COALESCE(json_extract(j.payload,'$.viewRequested'),0) DESC," : ""} j.id LIMIT 1`,
        [readyAt, ...(kind ? [kind] : scheduledKinds), ...(preferActive ? [todayKST()] : [])],
      );
      if (r) { selectedTurn = index; break; }
    }
    if (!r) return false;
    const run = lease.claim(r.id, readyAt);
    if (!run) return true;
    const stopHeartbeat = lease.heartbeat(run);
    turn = (selectedTurn + 1) % jobTurns.length;
    let payload;
    const audit = (status) => {
      if (r.kind === "sync" && payload?.requestedBy === "super-admin")
        console.info("관리자 전시 수집 작업", JSON.stringify({
          at: now(), run: payload.run, region: payload.region, page: payload.page, status,
        }));
    };
    try {
      payload = loads(r.payload);
      const result = await db.withWriteGuard(() => lease.assertOwner(run), () => background.run(true, () => handle(r.kind, payload)));
      const outcome = typeof result === "string" ? result : result?.outcome || "done";
      const finished = db.tx(() => {
        if (!lease.finish(run,{ status:"done",outcome,attempts:r.attempts+1 })) return false;
        for (const [source, region, state, detail] of result?.observations || [])
          saveCollection(db,source,region,payload,state,detail);
        return true;
      });
      if (!finished) return true;
      if (r.kind === "features" && result && result !== "api_success")
        console.info("추천 분류 건너뜀", JSON.stringify({ jobId: r.id, reason: result }));
      audit("done");
    } catch (e) {
      const failure = classify(e);
      const noCharge = ["config_wait","admin_review","rate_limit"].includes(failure.type);
      const attempts = r.attempts + (noCharge ? 0 : 1);
      const status = failure.type === "rate_limit" ? "retry" :
        failure.type === "transient" ? (attempts >= config.attempts ? "failed" : "retry") :
        failure.type === "permanent" ? "failed" : failure.type;
      const retryAt = status === "retry"
        ? Math.max(Date.now() + Math.min(3600,30*2**Math.max(attempts,1))*1000,failure.retryAt || 0)/1000 : 0;
      if (db.tx(() => {
        if (!lease.finish(run,{ status,outcome:failure.type,reason:failure.code,attempts,retryAt,provider:failure.provider,code:failure.code })) return false;
        const source = {sync:"culture_api",sync_seoul_portal:"seoul_portal",sync_official_venues:"official_venues"}[r.kind];
        const regions = r.kind === "sync_official_venues" ? Object.keys(e?.collectionRegions || {"전체":{}}) :
          [r.kind === "sync_seoul_portal" ? "서울" : payload?.region];
        if (source) for (const region of regions) {
          if (region) saveCollection(db,source,region,payload || {},status,{code:failure.code,page:payload?.page});
        }
        return true;
      }))
        audit(status);
    } finally {
      stopHeartbeat();
    }
    return true;
  }
  let stopped = true,
    done = Promise.resolve();
  function start() {
    if (!stopped) return;
    stopped = false;
    settings = undefined;
    lease.recover();
    if (config.aiKey && config.model) {
      const today = todayKST();
      for (const row of db.all("SELECT id,fields FROM events")) queueFeatures(row.id, loads(row.fields), today);
    }
    done = (async () => {
      let lastRecovery = Date.now();
      let lastNaverScan = -Infinity;
      let lastDetailScan = -Infinity;
      let lastKoreanScan = -Infinity;
      while (!stopped) {
        try {
          if (Date.now() - lastRecovery >= 60000) { lease.recover(); lastRecovery = Date.now(); }
          const today = todayKST();
          if (hooks.scanAutomaticEasy && config.aiKey && config.model && config.backgroundAiDaily && config.backgroundEasyConcurrency &&
              db.get("SELECT value FROM meta WHERE key='last_easy_schedule'")?.value !== today) {
            db.tx(() => {
              if (db.get("SELECT value FROM meta WHERE key='last_easy_schedule'")?.value === today) return;
              hooks.scanAutomaticEasy({ enqueue:true,today });
              db.run("INSERT OR REPLACE INTO meta(key,value) VALUES('last_easy_schedule',?)",[today]);
            });
          }
          if (db.get("SELECT value FROM meta WHERE key='last_seoul_schedule'")?.value !== today) {
            core.enqueue("sync_seoul_portal", { today }, "seoul-portal:" + today);
            core.enqueue("sync_official_venues", { today }, "official-venues:" + today);
            db.run("INSERT INTO meta VALUES('last_seoul_schedule',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [today]);
          }
          if (Date.now()-lastNaverScan>=3600000) {
            scheduleNaver();
            scheduleMissingBasics(today);
            lastNaverScan=Date.now();
          }
          if (hooks.detailVerification && Date.now()-lastDetailScan>=60000) {
            hooks.detailVerification.schedule();
            lastDetailScan=Date.now();
          }
          if (hooks.koreanOriginals && Date.now()-lastKoreanScan>=3600000) {
            hooks.koreanOriginals.schedule();
            lastKoreanScan=Date.now();
          }
          const last = Number(db.get("SELECT value FROM meta WHERE key='last_scheduled'")?.value || 0);
          if (config.apiKey && Date.now() / 1000 - last >= config.interval * 3600) {
            db.tx(() => {
              const scheduled = Number(db.get("SELECT value FROM meta WHERE key='last_scheduled'")?.value || 0);
              if (Date.now()/1000 - scheduled < config.interval*3600) return;
              schedule();
              if (hooks.refreshExhibition) {
                for (const row of db.all("SELECT id,fields FROM events")) {
                  const fields = loads(row.fields, {});
                  if (fields.exhibitionStatus?.value !== "cancelled" && fields.end?.value >= today &&
                      isSupportedExhibition(fields.region?.value,fields.genre?.value,fields.title?.value))
                    refresh(row.id, fields, today);
                }
              }
              db.run("INSERT INTO meta VALUES('last_scheduled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [
                String(Date.now() / 1000),
              ]);
            });
          }
          if (!(await processOne())) await new Promise((r) => setTimeout(r, 1000));
          // 작업 사이마다 이벤트 루프에 한 번 양보한다. 이게 없으면 네트워크 대기가 없는 작업
          // (키 미설정·삭제된 전시 등)이 연달아 처리되는 동안 웹 요청과 Ctrl+C가 처리되지 않는다.
          else await new Promise((r) => setImmediate(r));
        } catch (e) {
          console.error("작업 오류:", redact(e.message));
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    })();
  }
  return {
    institute,
    discover,
    schedule,
    scheduleNaver,
    scheduleMissingBasics,
    requestBasicRefresh,
    processOne,
    recover: lease.recover,
    start,
    async stop() {
      stopped = true;
      await done;
    },
  };
}
module.exports = { createWorker };
