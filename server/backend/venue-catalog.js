"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { matchFacility, normalize,addressAgrees } = require("./accessibility-api");
const { regionKey, isSupportedExhibition } = require("./regions");
const { exhibitionUrl } = require("./exhibition-url");
const social = require("./facility-social");
const DEFAULT_CSV = path.resolve(__dirname, "../../공식홈페이지.csv");
const ACCESS = {
  "장애인용 출입문": "disabledEntrance",
  "휠체어 대여": "wheelchairRental",
  "장애인 화장실": "accessibleRestroom",
  "장애인 전용 주차장": "accessibleParking",
};
const status = { 가능: "AVAILABLE", 불가능: "UNAVAILABLE", 불가: "UNAVAILABLE", "이용 가능": "AVAILABLE", "이용 불가": "UNAVAILABLE",
  "가능(공원 공용)": "AVAILABLE" };

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (quoted || !field)) {
      if (quoted && text[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === "," || ch === "\n" || ch === "\r")) {
      row.push(field.trim());
      field = "";
      if (ch !== ",") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
      }
    } else field += ch;
  }
  if (quoted) throw Error("전시장 CSV에 닫히지 않은 따옴표가 있습니다.");
  if (field || row.length) rows.push([...row, field.trim()]);
  return rows;
}

function catalogSocial(entry) {
  const primary=social.splitChannels(entry["공식 홈페이지 후보"]);
  const explicit=social.splitChannels(entry["공식 인스타그램"] || entry["인스타그램"]);
  const other=social.splitChannels([entry["공식 블로그"],entry["공식 페이스북"]].filter(Boolean).join(" "));
  const channels={...primary,...other,...explicit};
  if(entry["공식 블로그"]) {
    const listed=social.splitChannels(entry["공식 블로그"]);
    channels.blog=listed.blog||listed.website||channels.blog;
    channels.website=primary.website;
  }
  return {channels,evidence:entry["검증 상태"]==="검증"&&(explicit.instagram||primary.instagram&&!primary.website)?"catalog:verified":"",
    blogEvidence:entry["검증 상태"]==="검증"&&channels.blog?"catalog:verified":""};
}

function syncFacilitySocialCatalog(db,filename=DEFAULT_CSV) {
  const [header,...rows]=parseCsv(fs.readFileSync(filename,"utf8").replace(/^\uFEFF/u,""));
  if(!header?.includes("시설 ID"))throw Error("전시장 CSV에 시설 ID가 필요합니다.");
  return db.tx(()=>{
    let registered=0;
    for(const values of rows){
      const entry=Object.fromEntries(header.map((key,index)=>[key,values[index]||""]));
      const id="csv:"+entry["시설 ID"];
      if(!db.get("SELECT 1 FROM institutions WHERE id=?",[id]))continue;
      const {channels,evidence,blogEvidence}=catalogSocial(entry);
      if(social.register(db,id,channels,evidence,blogEvidence))registered++;
    }
    return registered;
  });
}

function catalogRows(db) {
  return db.all("SELECT id,name,api_address,catalog_region,catalog_aliases FROM institutions WHERE catalog_region IS NOT NULL");
}

function fillFacilityAddress(db, institutionId, region) {
  const row=db.get("SELECT name,catalog_region,api_address FROM institutions WHERE id=?",[institutionId]);
  if(!row || row.api_address) return "";
  const area=row.catalog_region||regionKey(region);
  if(!["서울","경기"].includes(area))return "";
  const candidates=db.all("SELECT record FROM accessibility_facilities WHERE name_key=?",[normalize(row.name)])
    .map(item=>JSON.parse(item.record)["도로명주소"]||"")
    .filter(address=>address.startsWith(area)&&/(?:대로|로|길)\s*\d/u.test(address));
  const distinct=new Map(candidates.map(address=>[normalize(address),address]));
  if(distinct.size!==1)return "";
  const address=distinct.values().next().value;
  const conflicting=db.all("SELECT name,api_address FROM institutions WHERE id<>? AND api_address<>''",[institutionId])
    .some(other=>normalize(other.name)===normalize(row.name)&&other.api_address.startsWith(area)&&
      !addressAgrees(address,other.api_address));
  if(conflicting)return "";
  db.run("UPDATE institutions SET api_address=? WHERE id=? AND (api_address IS NULL OR trim(api_address)='')",[address,institutionId]);
  return address;
}

function linkCatalogVenue(db, eventId, fields, venues = catalogRows(db)) {
  const region = regionKey(fields.region?.value), venue = fields.venue?.value, address = fields.address?.value;
  if (!venue || !region) return null;
  const candidates = venues.filter((row) => row.catalog_region === region);
  const name = normalize(venue);
  const exact = candidates.filter((row) => [row.name, ...JSON.parse(row.catalog_aliases || "[]")].some((alias) => normalize(alias) === name));
  const branch = (value) => normalize(value).match(/(?:\d+관|본관|분관|별관|본점|지점)$/u)?.[0];
  const sameBranch = candidates.filter((row) => branch(venue) === branch(row.name));
  // Alias matches use the same address checks as canonical names.
  const source = (exact.length ? exact : sameBranch).map((row) => ({
    id: row.id, 시설명: exact.length ? venue : row.name, 도로명주소: row.api_address,
  }));
  const match = matchFacility(venue, address, source);
  if (!match) {
    db.run("DELETE FROM links WHERE event_id=? AND institution_id IN (SELECT id FROM institutions WHERE catalog_region IS NOT NULL)", [eventId]);
    return null;
  }
  db.run("INSERT INTO links(event_id,institution_id) VALUES(?,?) ON CONFLICT(event_id) DO UPDATE SET institution_id=excluded.institution_id",
    [eventId, match.id]);
  return match.id;
}

function importVenueCatalog(db, filename = DEFAULT_CSV, { linkExisting = true } = {}) {
  if (!fs.existsSync(filename)) return null;
  const [header, ...rows] = parseCsv(fs.readFileSync(filename, "utf8").replace(/^\uFEFF/u, ""));
  if (!header || !["시설 ID", "시설명", "지역", "시설 주소"].every((key) => header.includes(key)))
    throw Error("전시장 CSV에 시설 ID·시설명·지역·시설 주소 열이 필요합니다.");
  const seen = new Set();
  const report = { venues: 0, withAccessibility: 0, matched: 0, unmatched: 0 };
  db.tx(() => {
    for (const values of rows) {
      const entry = Object.fromEntries(header.map((key, idx) => [key, values[idx] || ""]));
      const id = "csv:" + entry["시설 ID"], region = regionKey(entry["지역"]);
      if (seen.has(id) || !entry["시설 ID"] || !entry["시설명"] || !region) throw Error("전시장 CSV에 중복 ID 또는 필수 값 누락이 있습니다.");
      seen.add(id);
      const old = JSON.parse(db.get("SELECT catalog_access FROM institutions WHERE id=?", [id])?.catalog_access || "{}");
      const items = { ...old.items };
      for (const [label, key] of Object.entries(ACCESS)) {
        if (status[entry[label]]) items[key] = status[entry[label]];
      }
      const sourceUrls = [...new Set((entry["배리어프리 출처 URL"] || "").split(/\s*\|\s*/u)
        .map(exhibitionUrl).filter(Boolean))];
      const extra = { ...old.extra };
      for (const label of ["장애인 접근 가능", "엘리베이터"])
        if (status[entry[label]]) extra[label] = entry[label];
      const access = {
        items,
        extra,
        sourceUrls: sourceUrls.length ? sourceUrls : old.sourceUrls || (old.sourceUrl ? [old.sourceUrl] : []),
        details: entry["배리어프리 상세정보"] || old.details || "",
        checkedAt: entry["배리어프리 확인일"] || old.checkedAt || null,
      };
      const unverified = entry["검증 상태"] === "미검증";
      const homepage = entry["공식 홈페이지 후보"];
      const {channels,evidence,blogEvidence} = catalogSocial(entry);
      db.run(`INSERT INTO institutions(id,name,api_address,catalog_region,catalog_url,catalog_list_url,catalog_aliases,catalog_access)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
        api_address=coalesce(nullif(excluded.api_address,''), institutions.api_address), catalog_region=excluded.catalog_region,
        catalog_url=CASE WHEN ? THEN NULL ELSE coalesce(nullif(excluded.catalog_url,''), institutions.catalog_url) END,
        catalog_list_url=coalesce(nullif(excluded.catalog_list_url,''), institutions.catalog_list_url),
        catalog_aliases=coalesce(excluded.catalog_aliases,institutions.catalog_aliases), catalog_access=excluded.catalog_access`,
      [id, entry["시설명"], entry["시설 주소"], region, unverified ? "" : exhibitionUrl(channels.website || ((channels.instagram||channels.blog||channels.facebook) ? "" : homepage)),
        exhibitionUrl(entry["전시 목록 URL"]), entry["별칭"] ? JSON.stringify(entry["별칭"].split(/[;|]/u).map(s=>s.trim())) : null, JSON.stringify(access), unverified ? 1 : 0]);
      report.venues++;
      social.register(db,id,channels,evidence,blogEvidence);
      if (Object.keys(items).length) report.withAccessibility++;
    }
    if (!linkExisting) return;
    const venues = catalogRows(db);
    for (const row of db.all("SELECT id,fields FROM events")) {
      const fields = JSON.parse(row.fields);
      if (!isSupportedExhibition(fields.region?.value,fields.genre?.value,fields.title?.value)) continue;
      const identity = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='venue_identity'",[row.id]);
      if (identity && !JSON.parse(identity.value).managedByWorker) {
        report[db.get("SELECT 1 FROM links WHERE event_id=?",[row.id]) ? "matched" : "unmatched"]++;
        continue;
      }
      report[linkCatalogVenue(db, row.id, fields, venues) ? "matched" : "unmatched"]++;
    }
  });
  return report;
}

module.exports = { importVenueCatalog, linkCatalogVenue, fillFacilityAddress, syncFacilitySocialCatalog };
