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
    cachedPermissionReview: rows.filter(row => row.cached && !row.allowed).length,
  };
}

module.exports = { saveCollection, readCollection, coverage };
