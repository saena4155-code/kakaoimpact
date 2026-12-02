const crypto = require("node:crypto");
const { config, redact } = require("./config");
const { now, loads, ident } = require("./core");
const { SOURCE, fields } = require("./culture-api");
const network = require("./network");
const { TAXONOMY } = require("./recommend");
const venueIdentity = require("./venue-identity");
const { exhibitionRegions, isSupportedExhibition, regionKey } = require("./regions");
const { todayKST } = require("./http");

// hooks.onEventSaved(eventId): 전시 상세가 저장된 직후 호출(서버는 여기서 배리어프리 결과를 바로 계산).
function createWorker(core, api, ai, hooks = {}) {
  const db = core.db;
  const refresh = (id) => {
    if (hooks.refreshExhibition)
      core.enqueue("refresh_exhibition", { event:id }, "refresh-exhibition:" + id, true);
  };
  const event = (id) => db.get("SELECT * FROM events WHERE id=?", [id]);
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
  function schedule(q = "", region = "") {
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
    return exhibitionRegions.filter((area) => !region || area === regionKey(region)).map((area) =>
      core.enqueue("sync", {
        realm: "D000",
        page: 1,
        q,
        region: area,
        from: format(-config.lookback),
        to: format(config.lookahead),
        run: crypto.randomUUID(),
      }),
    );
  }
  async function handle(kind, p) {
    if (kind === "sync") {
      if (p.realm !== "D000" || !exhibitionRegions.includes(p.region)) return;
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
          const id = core.merge(r.seq, incoming, {
            ...SOURCE,
            operation: "realm2",
            seq: r.seq,
          }, "api", existingId);
          institute(id,isNew);
          refresh(id);
          core.enqueue("detail", existingId ? { event: id, seq: r.seq } : { event: id }, null, true);
        }
      const page = p.page || 1,
        more = total !== null ? page * config.pageSize < total : items.length >= config.pageSize;
      if (more) {
        if (!items.length) throw Error("API_PAGINATION_EMPTY_BEFORE_TOTAL");
        if (page >= config.maxPages) throw Error("PARTIAL_SYNC_PAGE_LIMIT");
        core.enqueue("sync", { ...p, page: page + 1 });
      } else
        db.run("INSERT INTO meta VALUES('last_sync_complete',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [
          now(),
        ]);
    } else if (kind === "detail") {
      const row = event(p.event);
      if (!row) return; // 만료 정리로 삭제된 전시: 재시도할 이유가 없으므로 완료 처리
      const current = loads(row.fields, {});
      if (!isSupportedExhibition(current.region?.value, current.genre?.value, current.title?.value)) return;
      const seq = p.seq || row.seq;
      const r = await api.detail(seq);
      core.merge(seq, fields(r), {
        ...SOURCE,
        operation: "detail2",
        seq,
      }, "api", p.event);
      institute(p.event,false);
      refresh(p.event);
      try {
        hooks.onEventSaved?.(p.event);
      } catch (e) {
        console.error("전시 저장 후 처리 실패:", redact(e.message));
      }
      if (config.aiKey) core.enqueue("features", { event: p.event }, null, true);
    } else if (kind === "features") {
      const row = event(p.event);
      if (!row) return;
      const f = loads(row.fields, {}),
        info = Object.fromEntries(["title", "description", "genre"].map((k) => [k, f[k]?.value || ""]));
      const hash = ident(JSON.stringify(info));
      if (db.get("SELECT input_hash FROM features WHERE event_id=?", [p.event])?.input_hash === hash) return;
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
    } else if (kind === "sync_seoul_portal") {
      const report = await require("./seoul-portal").syncSeoulPortal(db);
      console.log("서울문화포털 전시:", report);
    } else if (kind === "sync_official_venues") {
      const report = await require("../../admin/backend/official-registration").syncOfficialListings(db);
      console.log("기관 공식 목록 전시:", report);
    } else if (kind === "refresh_exhibition") {
      const deferred = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='deferred_naver_search'",[p.event]);
      const resuming = deferred?.value && deferred.value < todayKST();
      if (resuming) console.info("[전시 수집] 네이버 검색 이월 작업 실행 %s %s",p.event,deferred.value);
      await hooks.refreshExhibition?.(p.event);
      if (resuming) {
        const row = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='automatic_refresh'",[p.event]);
        console.info("[전시 수집] 네이버 검색 이월 작업 결과 %s %s",p.event,loads(row?.value,{}).search || "검색 없이 처리");
      }
    }
    else if (kind === "discover") await discover(p.institution);
    else if (kind === "enrich" || kind === "official_refresh") return; // Earlier versions queued these jobs.
    else throw Error("UNKNOWN_JOB");
  }
  function recover() {
    db.run("UPDATE jobs SET status='retry',next_at=0 WHERE status='running' AND (updated IS NULL OR updated<?)",
      [new Date(Date.now()-15*60000).toISOString()]);
  }
  async function processOne() {
    const r = db.get(
      "SELECT * FROM jobs WHERE status IN ('queued','retry') AND next_at<=? ORDER BY CASE kind WHEN 'sync' THEN 0 WHEN 'detail' THEN 1 WHEN 'refresh_exhibition' THEN 2 ELSE 3 END, id LIMIT 1",
      [Date.now() / 1000],
    );
    if (!r) return false;
    // 상태가 아직 대기 중일 때만 가져간다(관리자 CLI와 동시에 돌아도 같은 작업을 두 번 처리하지 않음).
    const claimed = db.run(
      "UPDATE jobs SET status='running',attempts=attempts+1,updated=? WHERE id=? AND status IN ('queued','retry')",
      [now(), r.id],
    );
    if (!claimed.changes) return true;
    try {
      await handle(r.kind, loads(r.payload));
      db.run("UPDATE jobs SET status='done',last_error=NULL,updated=? WHERE id=?", [now(), r.id]);
    } catch (e) {
      const attempt = r.attempts + 1,
        msg = redact(e.message).slice(0, 350),
        delay = Math.min(3600, 30 * 2 ** attempt);
      db.run("UPDATE jobs SET status=?,next_at=?,last_error=?,updated=? WHERE id=?", [
        attempt >= config.attempts ? "failed" : "retry",
        Date.now() / 1000 + delay,
        msg,
        now(),
        r.id,
      ]);
    }
    return true;
  }
  let stopped = true,
    done = Promise.resolve();
  function start() {
    if (!stopped) return;
    stopped = false;
    recover();
    if (config.aiKey)
      for (const row of db.all("SELECT id FROM events")) core.enqueue("features", { event: row.id }, null, true);
    done = (async () => {
      let lastRecovery = Date.now();
      while (!stopped) {
        try {
          if (Date.now() - lastRecovery >= 60000) { recover(); lastRecovery = Date.now(); }
          const today = todayKST();
          if (db.get("SELECT value FROM meta WHERE key='last_seoul_schedule'")?.value !== today) {
            core.enqueue("sync_seoul_portal", { today }, "seoul-portal:" + today);
            core.enqueue("sync_official_venues", { today }, "official-venues:" + today);
            db.run("INSERT INTO meta VALUES('last_seoul_schedule',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [today]);
          }
          if (hooks.refreshExhibition && db.get("SELECT value FROM meta WHERE key='last_deferred_naver'")?.value !== today) {
            db.tx(() => {
              if (db.get("SELECT value FROM meta WHERE key='last_deferred_naver'")?.value === today) return;
              const deferred = db.all("SELECT event_id FROM gw_source_facts WHERE field='deferred_naver_search' AND value<?",[today]);
              for (const row of deferred) {
                refresh(row.event_id);
              }
              if (deferred.length) console.info("[전시 수집] 네이버 검색 재개 작업 등록 %s %d건", today, deferred.length);
              db.run("INSERT INTO meta(key,value) VALUES('last_deferred_naver',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[today]);
            });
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
                    refresh(row.id);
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
    processOne,
    recover,
    start,
    async stop() {
      stopped = true;
      await done;
    },
  };
}
module.exports = { createWorker };
