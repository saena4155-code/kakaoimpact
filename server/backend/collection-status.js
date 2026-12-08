function saveCollection(db, source, region, payload, state, detail = {}) {
  db.run("INSERT INTO gw_collection_observations(source,region,batch,state,observed_at,detail) VALUES(?,?,?,?,?,?)",
    [source, region, payload.fullBatch || null, state, new Date().toISOString(), JSON.stringify(detail)]);
}

function readCollection(db) {
  const lastCompleteSync = db.get(`
    SELECT MAX(completed) AS complete FROM (
      SELECT batch,MAX(observed_at) AS completed FROM gw_collection_observations
      WHERE source='culture_api' AND batch IS NOT NULL AND state='success' AND region IN ('서울','경기')
      GROUP BY batch HAVING COUNT(DISTINCT region)=2
    )
  `).complete;
  const latest = db.all(`
    SELECT o.source,o.region,o.state,o.observed_at,o.detail,
      (SELECT MAX(s.observed_at) FROM gw_collection_observations s
        WHERE s.source=o.source AND s.region=o.region AND s.state='success') AS last_success
    FROM gw_collection_observations o
    WHERE o.id=(SELECT MAX(r.id) FROM gw_collection_observations r WHERE r.source=o.source AND r.region=o.region)
    ORDER BY o.source,o.region
  `).map(row => ({...row, detail: JSON.parse(row.detail)}));
  return { lastCompleteSync, collection: latest };
}

function coverage(rows) {
  return {
    total: rows.length,
    original: rows.filter(row => row.hasOriginal).length,
    verified: rows.filter(row => row.verifiedOriginal).length,
    easy: rows.filter(row => row.cached || row.manual).length,
    permissionReview: rows.filter(row => row.status === "source_review").length,
    aiReview: rows.filter(row => row.status === "ai_review").length,
    cachedPermissionReview: rows.filter(row => row.cached && !row.allowed).length,
  };
}

function exhibitionQuality(db,policies,today) {
  const { exhibitionSchedule,isActiveExhibition } = require("./events");
  const { loads } = require("./core");
  const { publicExhibitionUrl } = require("./exhibition-url");
  const { cleanExhibitionDescription } = require("./exhibition-description");
  const { languageOf,channelOf,attemptField } = require("./korean-originals");
  const { fingerprint } = require("../../admin/backend/naver-search");
  const rights = new Map(policies.map(row=>[row.id,row]));
  const rows = db.all(`SELECT e.id,e.fields,c.state,c.error_code,c.checked_at,j.status AS job,
    a.value AS attempt, p.status AS poster_status, p.result AS poster_result,
    s.original,s.source_url,k.value AS korean_attempt,
    EXISTS(SELECT 1 FROM gw_poster_reviews pr WHERE pr.event_id=e.id) AS poster_saved
    FROM events e LEFT JOIN gw_detail_checks c ON c.event_id=e.id
    LEFT JOIN gw_verified_sources s ON s.event_id=e.id AND s.verification IN ('human_verified','official_api','auto_matched_official_url')
    LEFT JOIN gw_source_facts k ON k.event_id=e.id AND k.field=?
    LEFT JOIN jobs j ON j.dedupe='verify-detail:'||e.id
    LEFT JOIN gw_source_facts a ON a.event_id=e.id AND a.field='automatic_refresh'
    LEFT JOIN gw_poster_reviews p ON p.id=(SELECT pr.id FROM gw_poster_reviews pr WHERE pr.event_id=e.id
      ORDER BY pr.checked_at DESC,pr.id DESC LIMIT 1)`,[attemptField]);
  const koreanChannels=new Map();
  for(const row of db.all(`SELECT DISTINCT event_id,channel,json_extract(evidence,'$.eventKey') AS event_key FROM gw_exhibition_originals
    WHERE language='ko' AND status='verified' AND channel<>'translation'`)){
    if (!koreanChannels.has(row.event_id)) koreanChannels.set(row.event_id,[]);
    koreanChannels.get(row.event_id).push(row);
  }
  const latestDecisions = db.all(`SELECT d.event_id,d.review_id,d.field,d.decision FROM gw_poster_decisions d
    WHERE d.id IN (SELECT MAX(id) FROM gw_poster_decisions GROUP BY review_id,field)`);
  const approved = new Set(latestDecisions.filter(row=>row.decision === "approve").map(row=>row.event_id));
  const rejected = new Set(latestDecisions.filter(row=>row.decision === "reject").map(row=>row.event_id));
  const pending = db.get(`SELECT COUNT(DISTINCT p.event_id) AS n FROM gw_poster_reviews p
    JOIN json_each(p.result,'$.fields') f WHERE p.status='pending_review' AND f.type='object' AND
    COALESCE((SELECT d.decision FROM gw_poster_decisions d WHERE d.review_id=p.id AND d.field=f.key ORDER BY d.id DESC LIMIT 1),'')
      NOT IN ('approve','reject')`).n;
  const totals = {all:rows.length,exposed:0,ongoing:0,upcoming:0,ended:0,official:0,intro:0,poster:0,image:0};
  const validation = {verified:0,error:0,unverified:0,waiting:0,review:0,last:null,errors:{}};
  const ocr = {complete:0,extracted:0,failed:0,downloadFailed:0,invalidImage:0,executionFailed:0,
    pending,approved:approved.size,rejected:rejected.size,
    last:db.get("SELECT MAX(checked_at) AS at FROM gw_poster_reviews").at};
  const permission = {confirmed:0,conditional:0,needs_review:0,unconfirmed:0,review_required:0,restricted:0,aiJudged:0,cacheBlocked:0,
    cacheReusable:0,cacheVisible:0,cacheLinked:0,cacheRestrictionLinked:0,cacheUnlinked:0};
  const korean = {total:0,ko:0,en:0,mixed:0,missing:0,unverified:0,unknown:0,attempted:0,success:0,review:0,
    channels:{website:0,blog:0,press:0,sns:0,other:0}};
  for (const row of rows) {
    const f=loads(row.fields,{}), policy=rights.get(row.id);
    if (isActiveExhibition(f,today)) {
      totals.exposed++;
      korean.total++;
      const verified=cleanExhibitionDescription(row.original);
      const language=languageOf(verified || cleanExhibitionDescription(f.description?.value));
      const archive=(koreanChannels.get(row.id)||[]).filter(source=>source.event_key===fingerprint(f));
      const channels=new Set(archive.map(source=>source.channel));
      if (verified && language==="ko") channels.add(channelOf(publicExhibitionUrl(row.source_url)));
      if (channels.size) {
        korean.ko++;
        for (const channel of channels) korean.channels[channel]++;
      } else korean[language==="ko"?"unverified":language]++;
      const attempt=loads(row.korean_attempt,{});
      if (attempt.status) korean.attempted++;
      if (attempt.status==="verified" && archive.length) korean.success++;
      if (attempt.status==="manual_review") korean.review++;
    }
    const schedule=exhibitionSchedule(f.start?.value,f.end?.value,today)?.status;
    if (schedule && f.exhibitionStatus?.value !== "cancelled") totals[schedule]++;
    if (policy.verifiedOriginal) totals.official++;
    if (policy.hasOriginal) totals.intro++;
    if (row.poster_saved || publicExhibitionUrl(f.poster?.value)) totals.poster++;
    if (publicExhibitionUrl(f.image?.value || f.thumbnail?.value)) totals.image++;
    if (row.state === "verified") validation.verified++;
    else if (row.state === "manual_review") validation.review++;
    else if (row.state) validation.error++;
    else validation.unverified++;
    if (["queued","retry"].includes(row.job) && row.state) validation.waiting++;
    if (row.checked_at && (!validation.last || row.checked_at > validation.last)) validation.last=row.checked_at;
    if (row.error_code) validation.errors[row.error_code]=(validation.errors[row.error_code] || 0)+1;
    const attempt=loads(row.attempt,{}).ocr;
    if (attempt === "image_fetch_failed") ocr.downloadFailed++;
    if (attempt === "image_invalid") ocr.invalidImage++;
    if (row.poster_status === "ocr_failed") ocr.executionFailed++;
    if (row.poster_status === "ocr_failed" || ["image_fetch_failed","image_invalid"].includes(attempt)) ocr.failed++;
    if (row.poster_status && row.poster_status !== "ocr_failed") {
      ocr.complete++;
      if (Object.values(loads(row.poster_result,{}).fields || {}).some(Boolean)) ocr.extracted++;
    }
    permission[policy.permission.state]++;
    if (policy.permission.judgment) permission.aiJudged++;
    if (policy.cacheReview === "restricted") permission.cacheBlocked++;
    if (policy.cacheVisible) permission.cacheVisible++;
    if (policy.cached && policy.allowed) permission.cacheReusable++;
    if (policy.cached) permission[policy.cacheLinked?"cacheLinked":"cacheUnlinked"]++;
    if (policy.cacheRestrictionLinked) permission.cacheRestrictionLinked++;
  }
  return {totals,validation,ocr,permission,korean};
}

module.exports = { saveCollection, readCollection, coverage, exhibitionQuality };
