"use strict";
const { normalize, addressAgrees } = require("./accessibility-api");
const { regionKey } = require("./regions");
const { loads } = require("./core");

function candidates(db) {
  return db.all(`SELECT i.*, coalesce(i.catalog_region, min(json_extract(e.fields,'$.region.value'))) AS region
    FROM institutions i LEFT JOIN links l ON l.institution_id=i.id LEFT JOIN events e ON e.id=l.event_id
    WHERE i.catalog_region IS NOT NULL OR i.status='approved' GROUP BY i.id`);
}

const room = /^(?:[\s,(/·-]+)?(?:전시\s*\d+\s*동|지하\s*\d+\s*층|B\s*\d+\b|\d+(?:\s*[,~]\s*\d+)*\s*(?:층|F)(?!\w)|(?:상설|기획|특별)\s*전시(?:관|실)|제?\s*\d+\s*전시실|전시실|대강당|로비|[A-Z]\s*전시실)/iu;
const branch = /(?:본관|분관|별관|본점|지점|\d+\s*관|파주|북서울|서서울|덕수궁관|과천관|서울관|청주관)/u;
const hours = /^(?:(?:관람|운영|전시)\s*시간\s*[:：]?\s*)?(?:(?:오전|오후)\s*)?\d{1,2}(?::\d{2}|\s*시)\s*(?:[~～–-]|부터|까지)/u;
const online = /^(?:온라인\s*(?:전시|관람)?|온라인으로\s*관람|온라인\s*전시\s*\([^)]*\))$/iu;
const weak = /^(?:기타\s*장소|교육동|전시장|전시관|전시\s*공간|장소\s*미정|미정|미확인|없음)(?:\s*[,/]\s*|$)/u;

function classify(name) {
  if (online.test(name)) return "online";
  if (!normalize(name) || hours.test(name) || (room.test(name) && !branch.test(name)) || weak.test(name)) return "unresolved";
  return "physical";
}

function resolveVenue(fields, venues) {
  const raw = String(fields.venue?.value || "").normalize("NFKC").trim();
  const region = regionKey(fields.region?.value);
  const address = String(fields.address?.value || "").trim();
  const kind = classify(raw);
  if (kind === "online") return {kind,raw};
  const names = (kind === "unresolved" ? [fields.venueOfficialName?.value] : [raw]).filter(Boolean);
  const eligible = venues.filter(v => regionKey(v.catalog_region || v.region) === region && region);
  const matches = [];
  const conflicts = new Set();
  for (const venue of eligible) {
    for (const alias of [venue.name,...loads(venue.catalog_aliases,[])]) {
      if (!alias || classify(alias) !== "physical") continue;
      for (const name of names) {
        const exact = normalize(name) === normalize(alias);
        const suffix = !exact && name.toLowerCase().startsWith(alias.toLowerCase()) ? name.slice(alias.length).trim() : "";
        if (!exact && (!suffix || !room.test(suffix) ||
            /(?:본관|분관|별관|본점|지점|제?\d+\s*관)(?!람)/u.test(suffix.replace(/^전시실/u,"")))) continue;
        if (address && venue.api_address && !addressAgrees(address,venue.api_address)) {
          conflicts.add(venue.id);
          continue;
        }
        const corroborated = address && venue.api_address && addressAgrees(address,venue.api_address);
        matches.push({venue,room:suffix,facilityName:branch.test(alias)&&!branch.test(venue.name)?alias:venue.name,
          evidence:exact?"시설명·별칭 일치":"시설명과 세부 전시장 분리",
          rank:(exact?2:0)+(corroborated?1:0),corroborated});
      }
    }
  }
  matches.sort((a,b)=>b.rank-a.rank);
  const best=matches[0];
  if (!best) {
    const roomLike = /(?:\d\s*(?:층|F)|전시실|로비|대강당)/iu.test(raw);
    return {kind:conflicts.size||roomLike?"review":kind,raw,
      reason:conflicts.size?"시설명과 주소 근거 충돌":kind==="unresolved"?"운영시간·세부 장소 등으로 시설을 확인할 수 없음":"검증된 기존 시설명·별칭 일치 없음"};
  }
  if (matches.some(match=>match.venue.id!==best.venue.id&&match.rank===best.rank))
    return {kind:"review",raw,reason:"동일 이름 또는 별칭을 가진 시설이 여럿"};
  if (!best.corroborated && (conflicts.size || (!best.venue.catalog_region && best.venue.status!=="approved")))
    return {kind:"review",raw,reason:"동일 시설임을 확인할 주소 근거 부족"};
  return {kind:"matched",raw,facility:best.venue,facilityName:best.facilityName,room:best.room,
    reason:best.evidence+(best.corroborated?" · 주소 일치":"")};
}

module.exports = { classify, resolveVenue, candidates };
