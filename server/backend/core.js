const crypto = require("node:crypto");
const { config } = require("./config");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { normalizeExhibitionPhone } = require("./exhibition-phone");
const now = () => new Date().toISOString();
const loads = (v, fallback = null) => (v ? JSON.parse(v) : fallback);
const ident = (v) => crypto.createHash("sha256").update(v).digest("hex").slice(0, 24);
const CRITICAL = new Set(["title", "start", "end", "venue", "price", "address", "hours", "closed"]);
const FIELDS = new Set([
  "artist",
  ...CRITICAL,
  "genre",
  "description",
  "phone",
  "region",
  "image",
  "eventUrl",
  "placeUrl",
  "placeSeq",
  "venueOfficialName",
  "venueOperatorName",
  "longitude",
  "latitude",
  "exhibitionStatus",
]);
function validDate(v) {
  return (
    typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v
  );
}
function validPeriod(f) {
  const a = f.start?.value,
    b = f.end?.value;
  if ((a && !validDate(a)) || (b && !validDate(b)) || (a && b && a > b))
    throw Error("잘못된 전시 기간입니다. 기간 변경은 함께 승인하세요.");
}
function createCore(db) {
  const approvedField = (id,key,field) => ["administrator","super-admin","poster-ocr"].includes(field?.actor) || !!db.get(
    "SELECT 1 FROM changes WHERE event_id=? AND field=? AND actor IN ('administrator','super-admin') LIMIT 1", [id,key]);
  function review(kind, target, field, base, proposed, evidence) {
    const pending = db.all("SELECT base,proposed FROM reviews WHERE kind=? AND target=? AND field=? AND status='pending'", [
      kind,
      target,
      field,
    ]);
    if (
      pending.some((r) => {
        const p = loads(r.proposed, {});
        return (loads(r.base)?.value ?? null) === (base?.value ?? null) &&
          p.value === proposed.value && (p.url || p.source?.url) === (proposed.url || proposed.source?.url);
      })
    )
      return;
    db.run("INSERT INTO reviews(kind,target,field,base,proposed,evidence,created) VALUES(?,?,?,?,?,?,?)", [
      kind,
      target,
      field,
      JSON.stringify(base),
      JSON.stringify(proposed),
      JSON.stringify(evidence),
      now(),
    ]);
  }
  function change(eid, key, old, next, source, actor) {
    db.run("INSERT INTO changes(event_id,field,old_value,new_value,source,actor,created) VALUES(?,?,?,?,?,?,?)", [
      eid,
      key,
      JSON.stringify(old ?? null),
      JSON.stringify(next),
      JSON.stringify(source),
      actor,
      now(),
    ]);
  }
  function saveVerifiedOriginal(id, text, url, verification) {
    db.run(`INSERT INTO gw_verified_sources(event_id,original,source_url,verification,verified_at) VALUES(?,?,?,?,?)
      ON CONFLICT(event_id) DO UPDATE SET original=excluded.original,source_url=excluded.source_url,
      verification=excluded.verification,verified_at=excluded.verified_at`, [id,text,url,verification,now()]);
  }
  function merge(seq, values, source, actor = "api", existingId) {
    return db.tx(() => {
      const id = existingId || "culture:" + seq,
        row = db.get("SELECT * FROM events WHERE id=?", [id]),
        f = loads(row?.fields, {});
      if (!row)
        db.run("INSERT INTO events(id,seq,fields,created,last_seen) VALUES(?,?,?,?,?)", [
          id,
          String(seq),
          "{}",
          now(),
          now(),
        ]);
      const start = (!approvedField(id,"start",f.start) && values.start) || f.start?.value,
        end = (!approvedField(id,"end",f.end) && values.end) || f.end?.value;
      const bad = (start && !validDate(start)) || (end && !validDate(end)) || (start && end && start > end);
      for (const [k, input] of Object.entries(values)) {
        let value = input;
        if (typeof value === "string") {
          if (k === "description") value = cleanExhibitionDescription(value);
          if (k === "phone") value = normalizeExhibitionPhone(value);
        }
        if (
          !FIELDS.has(k) ||
          value === null ||
          value === undefined ||
          value === "" ||
          (["start", "end"].includes(k) && bad)
        )
          continue;
        const old = f[k],
          next = { value, source, checkedAt: now(), actor };
        if (old && approvedField(id,k,old)) continue;
        if (actor === "api" && (old?.source?.officialListing || ["official_website","seoul_culture_portal"].includes(old?.actor))) {
          if (old.value !== value) review("field",id,k,old,next,source);
          continue;
        }
        const publicUpdate = actor === "api" && old?.actor === "api" &&
          ["start","end","price","phone","hours","description","eventUrl","exhibitionStatus"].includes(k);
        if (existingId && !publicUpdate && old?.value && !/^(?:정보 미확인|미확인|미정|없음|-|null)$/iu.test(String(old.value).trim())) continue;
        if (actor === "api" && old?.actor === "naver-auto" && ["price","phone","hours","description"].includes(k)) continue;
        if (actor === "official" && old) {
          if (old.value !== value && CRITICAL.has(k)) review("field", id, k, old, next, source);
          else if (old.value === value) old.officialCorroboration = next;
          continue;
        }
        if (old && old.value !== value && CRITICAL.has(k) && !publicUpdate) {
          review("field", id, k, old, next, source);
          continue;
        }
        if (!old || old.value !== value) change(id, k, old, next, source, actor);
        f[k] = next;
      }
      db.run(
        "UPDATE events SET fields=?,last_seen=?,api_checked=CASE WHEN ?='api' THEN ? ELSE api_checked END,official_checked=CASE WHEN ?='official' THEN ? ELSE official_checked END WHERE id=?",
        [JSON.stringify(f), now(), actor, now(), actor, now(), id],
      );
      return id;
    });
  }
  function enqueue(kind, payload, dedupe = null, force = false, nextAt = 0) {
    const stable = Object.fromEntries(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b)));
    const key = dedupe || kind + ":" + JSON.stringify(stable);
    db.tx(() => {
      const row = db.get("SELECT * FROM jobs WHERE dedupe=?", [key]);
      const queuedAt = now();
      if (!row)
        db.run("INSERT INTO jobs(kind,payload,dedupe,updated,created_at,enqueued_at,next_at) VALUES(?,?,?,?,?,?,?)", [
          kind,
          JSON.stringify(payload),
          key,
          queuedAt, queuedAt, queuedAt,nextAt,
        ]);
      else if (force && ["done", "failed"].includes(row.status))
        db.run(`UPDATE jobs SET payload=?,status='queued',attempts=0,next_at=?,last_error=NULL,updated=?,enqueued_at=?,
          started_at=NULL,finished_at=NULL,completion_reason=NULL,recovery_count=0 WHERE id=?`, [
          JSON.stringify(payload),nextAt,
          queuedAt, queuedAt,
          row.id,
        ]);
    });
    return key;
  }
  function approveMany(ids) {
    db.tx(() => {
      const rs = ids.map((id) => db.get("SELECT * FROM reviews WHERE id=? AND status='pending'", [id]));
      if (!rs.length || rs.some((r) => !r || r.kind !== "field"))
        throw Error("일괄 승인은 검토 대기 field 항목만 가능합니다.");
      if (new Set(rs.map((r) => r.target + "|" + r.field)).size !== rs.length) throw Error("동일 필드 중복 승인 불가");
      const events = new Map();
      for (const r of rs) {
        if (!events.has(r.target))
          events.set(r.target, loads(db.get("SELECT fields FROM events WHERE id=?", [r.target])?.fields, {}));
        const f = events.get(r.target);
        if ((f[r.field]?.value ?? null) !== (loads(r.base)?.value ?? null))
          throw Error("기준 값이 바뀌었습니다. 재검토하세요.");
        f[r.field] = loads(r.proposed);
      }
      for (const [id, f] of events) {
        validPeriod(f);
        db.run("UPDATE events SET fields=? WHERE id=?", [JSON.stringify(f), id]);
      }
      for (const r of rs) {
        db.run("UPDATE reviews SET status='approved',decided=? WHERE id=?", [now(), r.id]);
        const proposed = loads(r.proposed);
        const evidence = loads(r.evidence);
        if (r.field === "description" && evidence?.officialListing && proposed?.source?.url)
          saveVerifiedOriginal(r.target,proposed.value,proposed.source.url,"human_verified");
        change(r.target, r.field, loads(r.base), proposed, evidence, "administrator");
      }
    });
  }
  function decide(id, approve) {
    const r = db.get("SELECT * FROM reviews WHERE id=? AND status='pending'", [id]);
    if (!r) throw Error("검토 대기 항목이 없습니다.");
    if (approve && r.kind === "field") return approveMany([id]);
    db.tx(() => {
      if (approve && r.kind === "institution") {
        const p = loads(r.proposed),
          e = loads(r.evidence);
        if (!e.hosts?.length) throw Error("검증 호스트가 없습니다.");
        const inst = db.get("SELECT * FROM institutions WHERE id=?", [r.target]);
        if (inst.status === "approved") throw Error("이미 승인된 기관입니다.");
        db.run(
          "UPDATE institutions SET official_url=?,approved_hosts=?,status='approved',evidence=?,updated=? WHERE id=?",
          [p.url, JSON.stringify(e.hosts), r.evidence, now(), r.target],
        );
        const social = require("./facility-social");
        social.register(db,r.target,social.splitChannels(p.url),"admin:institution");
        db.run(
          "UPDATE reviews SET status='superseded',decided=? WHERE kind='institution' AND target=? AND status='pending' AND id<>?",
          [now(), r.target, id],
        );
      }
      db.run("UPDATE reviews SET status=?,decided=? WHERE id=?", [approve ? "approved" : "rejected", now(), id]);
    });
  }
  function usage(kind) {
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    db.run("INSERT INTO usage VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE SET count=count+1", [day, kind]);
  }
  return { db, merge, enqueue, review, change, approvedField, saveVerifiedOriginal, approveMany, decide, usage };
}
module.exports = { createCore, now, loads, ident, validDate };
