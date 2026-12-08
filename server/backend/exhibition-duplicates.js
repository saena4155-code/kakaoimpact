"use strict";
const { regionKey, isSupportedExhibition } = require("./regions");
const { addressAgrees } = require("./accessibility-api");
const { publicExhibitionDetailUrl } = require("./exhibition-url");

const normalize = value => String(value ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const val = (fields, key) => fields[key]?.value || "";
const validDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const urlKey = value => {
  if (!URL.canParse(value)) return "";
  const url = new URL(value);
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) if (/^utm_/i.test(name)) url.searchParams.delete(name);
  url.searchParams.sort();
  return url.href;
};

function identity(fields, facility, venue = {}) {
  return {
    title: normalize(val(fields, "title")), region: regionKey(val(fields, "region")),
    venue: normalize(val(fields, "venue")), facility, room: normalize(venue.subVenue),
    unresolved: /^(?:미정|미확인|정보미확인|전시장|전시실|온라인|기타장소)$/.test(normalize(val(fields, "venue"))) ||
      ["unresolved", "online"].includes(venue.kind),
    needsVenueEvidence: venue.kind === "review",
    start: val(fields, "start"), end: val(fields, "end"), address: val(fields, "address"),
    url: urlKey(publicExhibitionDetailUrl(val(fields, "eventUrl")) || ""),
    image: urlKey(val(fields, "image")), organizer: normalize(val(fields, "venueOperatorName")),
    cancelled: val(fields, "exhibitionStatus") === "cancelled",
    supported: isSupportedExhibition(val(fields, "region"),val(fields, "genre"),val(fields, "title")),
  };
}

function compare(a, b) {
  if (!a.title || a.title !== b.title) return "";
  if (a.region && b.region && a.region !== b.region ||
      a.facility && b.facility && a.facility !== b.facility ||
      a.room && b.room && a.room !== b.room ||
      a.address && b.address && !addressAgrees(a.address, b.address)) return "";
  if ([a.start, a.end, b.start, b.end].every(validDay) &&
      (a.start !== b.start || a.end !== b.end)) return "";
  if (![a.start, a.end, b.start, b.end].every(validDay) || a.start > a.end || !a.region ||
      !b.region || a.unresolved || b.unresolved) return "review";
  const roomAgrees = a.room === b.room || a.url && a.url === b.url;
  const sameFacility = a.facility && a.facility === b.facility;
  const sameVenue = a.venue && a.venue === b.venue;
  const corroborated = a.url && a.url === b.url || a.image && a.image === b.image ||
    a.organizer && a.organizer === b.organizer || a.address && b.address;
  if ((a.needsVenueEvidence || b.needsVenueEvidence) && !(sameVenue && corroborated)) return "review";
  return roomAgrees && (sameFacility || sameVenue && (a.venue.length >= 4 || corroborated)) ? "confirmed" : "review";
}

function quality(field) {
  if (["administrator","super-admin","poster-ocr"].includes(field?.actor)) return 5;
  if (field?.actor === "official_website" || field?.actor === "official") return 4;
  if (field?.source?.officialListing || field?.actor === "seoul_culture_portal") return 3;
  if (field?.actor === "api" || field?.actor === "official_api") return 2;
  return 1;
}

function readCandidates(db) {
  return db.all(`SELECT e.id,e.fields,e.created,l.institution_id,v.value AS venue,
    o.verification, EXISTS(SELECT 1 FROM accessibility_event_overrides a WHERE a.event_id=e.id) AS access_override,
    EXISTS(SELECT 1 FROM gw_worker_explanations w WHERE w.event_id=e.id) AS saved_explanation,
    EXISTS(SELECT 1 FROM gw_easy_ai_cache c WHERE c.event_id=e.id) AS easy_cache
    FROM events e LEFT JOIN links l ON l.event_id=e.id LEFT JOIN gw_verified_sources o ON o.event_id=e.id
    LEFT JOIN gw_source_facts v ON v.event_id=e.id AND v.field='venue_identity'`).map(row => {
    const fields = JSON.parse(row.fields);
    return { ...row, fields, identity: identity(fields,row.institution_id,JSON.parse(row.venue || "{}")) };
  });
}

function rank(a, b) {
  const score = row => Object.values(row.fields).filter(field => quality(field) === 5).length * 16 +
    (row.verification === "human_verified" ? 8 : row.verification ? 4 : 0) +
    Number(row.saved_explanation) * 4 + Number(row.access_override) * 2 + Number(row.easy_cache);
  return score(b) - score(a) || String(a.created || "").localeCompare(String(b.created || "")) || a.id.localeCompare(b.id);
}

function plan(db) {
  const groups = new Map(), reviews = [], byTitle = new Map();
  for (const row of readCandidates(db).sort(rank)) {
    const peers = byTitle.get(row.identity.title) || [];
    const matching = peers.filter(group => group.every(member => member.identity.cancelled === row.identity.cancelled &&
      member.identity.supported === row.identity.supported &&
      compare(member.identity,row.identity) === "confirmed"));
    if (matching.length === 1) matching[0].push(row);
    else {
      for (const group of peers)
        if (group.some(member => compare(member.identity,row.identity))) reviews.push([group[0].id,row.id]);
      const group = [row];
      peers.push(group);
      groups.set(row.id,group);
      byTitle.set(row.identity.title,peers);
    }
  }
  return {groups,reviews};
}

function reconcile(db) {
  return db.tx(() => {
    const {groups,reviews} = plan(db);
    db.run("DELETE FROM gw_exhibition_duplicate_links");
    for (const [id, group] of groups) {
      for (const row of group.slice(1))
        db.run("INSERT INTO gw_exhibition_duplicate_links(event_id,representative_id) VALUES(?,?)",[row.id,id]);
      if (group.length === 1) continue;
      const fields = {};
      // Editorial text and rights stay bound to their source event and body hash.
      for (const key of ["address","image","price","hours","closed","phone","eventUrl"]) {
        const usable = group.map(row => row.fields[key]).filter(field => field?.value &&
          !/^(?:정보 미확인|미확인|미정|-|null)$/iu.test(String(field.value).trim()));
        usable.sort((a,b) => quality(b) - quality(a) || String(b.checkedAt || "").localeCompare(String(a.checkedAt || "")));
        const next = usable[0];
        const current = group[0].fields[key];
        if (!next || next === current || quality(current) === 5 ||
            current?.value && !/^(?:정보 미확인|미확인|미정|-|null)$/iu.test(String(current.value).trim()) &&
            (quality(current) >= quality(next) || String(current.checkedAt || "") > String(next.checkedAt || ""))) continue;
        if (key === "eventUrl" && !publicExhibitionDetailUrl(next.value)) continue;
        fields[key] = next;
      }
      // Only store the projected fields, so a later identity correction restores both originals.
      db.run("UPDATE gw_exhibition_duplicate_links SET display_fields=? WHERE event_id=?",
        [JSON.stringify(fields),group[1].id]);
    }
    for (const [a,b] of reviews) {
      const [first,second] = [a,b].sort();
      db.run("INSERT OR IGNORE INTO gw_exhibition_duplicate_reviews(event_id,other_id) VALUES(?,?)",[first,second]);
    }
    return {confirmed:[...groups.values()].reduce((sum,rows)=>sum+rows.length-1,0), reviewPairs:reviews.length};
  });
}

function displayFields(fields, projection) {
  for (const [key,next] of Object.entries(JSON.parse(projection || "{}"))) {
    const current = fields[key];
    if (quality(current) < 5 && (!current?.value ||
        /^(?:정보 미확인|미확인|미정|-|null)$/iu.test(String(current.value).trim()) ||
        quality(current) < quality(next) && String(current.checkedAt || "") <= String(next.checkedAt || ""))) fields[key] = next;
  }
  return fields;
}

function matchIncoming(db, values) {
  const fields = Object.fromEntries(Object.entries(values).map(([key,value]) => [key,{value}]));
  const venueIdentity = require("./venue-identity");
  const match = venueIdentity.resolveVenue(fields,venueIdentity.candidates(db));
  const incoming = identity(fields,match.facility?.id,{kind:match.kind,subVenue:match.room});
  const matches = readCandidates(db).filter(row => compare(row.identity,incoming) === "confirmed");
  if (!matches.length) return { id:null, ambiguous:false };
  if (!matches.every(a => matches.every(b => a === b || compare(a.identity,b.identity) === "confirmed")))
    return {id:null, ambiguous:true};
  return {id:matches.sort(rank)[0].id, ambiguous:false};
}

module.exports = {compare, identity, matchIncoming, reconcile, displayFields};
