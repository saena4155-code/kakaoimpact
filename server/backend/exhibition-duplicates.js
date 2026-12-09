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
  for (const name of [...url.searchParams.keys()])
    if (/^utm_/i.test(name) || url.hostname === "culture.seoul.go.kr" && name === "menuNo") url.searchParams.delete(name);
  url.searchParams.sort();
  return url.href;
};

// Official detail pages confirm the title, date range, and specific room listed by the portal.
const verifiedPortalListings = [
  ["권병준내마음속에너는","2026-06-11","2027-05-16","158044","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1538201"],
  ["보편타당한당신","2026-06-25","2027-04-11","158239","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1549929"],
  ["린허쉬만리슨나의나들","2026-10-21","2027-02-21","159756","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1559068"],
  ["탈피하지못하는뱀은","2026-11-05","2027-02-28","159988","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1604602"],
  ["기계적시선접촉하여보기","2026-10-28","2026-12-20","159987","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1597041"],
  ["나무의비밀","2026-11-03","2027-09-19","160085","https://craftmuseum.seoul.go.kr/exhibit/plan/view/199"],
  ["육아가족의성장","2026-11-06","2027-03-28","160144","https://museum.seoul.go.kr/sulm/board/NR_boardView.do?bbsCd=1002&seq=20261104133629673"],
  ["요모조모이슬기","2026-11-26","2027-02-28","160261","https://sema.seoul.go.kr/kr/whatson/exhibition/detail?exNo=1596752"],
];

function titleVariants(value) {
  const raw = String(value || "").normalize("NFKC");
  const withoutPrefix = raw.replace(/^(?:\s*\[[^\]]+\])+\s*(?=\S)/u,"");
  const quoted = [...raw.matchAll(/[《〈「『“]([^》〉」』”]+)[》〉」』”]/gu)].map(match => match[1]);
  // '이미리 개인전 [찰나의 공명]'처럼 앞머리가 아닌 대괄호 안이 전시 제목인 경우. 앞머리 대괄호는 '[기관 기획전]' 같은 분류라 뺀다.
  const bracketed = [...withoutPrefix.matchAll(/\[([^\]]+)\]/gu)].map(match => match[1]);
  // 짧은 제목('찰나의 공명')도 후보로 둔다. 제목이 다르면 compare가 같은 기간·같은 장소에 상세 주소나 사진까지 맞아야 통합한다.
  return [...new Set([withoutPrefix,...quoted,...bracketed].flatMap(text => [
    normalize(text), normalize(text.replace(/(?<=\p{Script=Hangul})[\s:–—-]+[A-Za-z][A-Za-z\s:,.!?'-]*$/u,"")),
  ]).filter(key => key.length >= 4))];
}

// detailUrls: 자동·수동으로 이 전시와 맞춘 상세 글 주소(블로그·SNS·관리자 지정). 다른 목록의 eventUrl과 같으면 같은 전시 근거가 된다.
function identity(fields, facility, venue = {}, detailUrls = []) {
  const title = normalize(val(fields, "title"));
  const location = normalize(val(fields, "venue"));
  const url = urlKey(publicExhibitionDetailUrl(val(fields, "eventUrl")) || "");
  const urls = [...new Set([url,...detailUrls.map(value => urlKey(publicExhibitionDetailUrl(value) || ""))].filter(Boolean))];
  // The organizer confirms that these two listings refer to the same DDP gallery.
  // Scope the correction to these dated detail URLs, not other DDP exhibitions.
  const verifiedDdpListing = val(fields, "start") === "2026-11-20" && val(fields, "end") === "2027-01-29" &&
    title.includes("가장긴시작thelongestbeginning") &&
    (url === "https://science.seoul.go.kr/special/special/read?menuId=67&progMstId=2422" && location === "ddp동대문디자인플라자" ||
     url === "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=160197" &&
     location === "동대문디자인플라자ddp뮤지엄3층둘레길갤러리");
  // https://soma.kspo.or.kr/dspy/display/240 lists the dates and the second gallery.
  const verifiedSomaListing = val(fields,"start") === "2026-10-09" && val(fields,"end") === "2027-05-30" &&
    title.includes("군락여섯개의뜰") && (
      url === "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=160194" && location === "소마미술관" ||
      location === "소마미술관2관" && val(fields,"eventUrl") === "https://soma.kspo.or.kr/main" ||
      url === "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=159729" && location === "소마미술관2관기획전시실");
  const verifiedPortal = verifiedPortalListings.find(([name,start,end,code,official]) =>
    val(fields,"start") === start && val(fields,"end") === end && title.includes(name) &&
    (url === urlKey(official) || url === "https://culture.seoul.go.kr/culture/culture/cultureEvent/view.do?cultcode=" + code));
  return {
    verifiedPortal: verifiedPortal?.[3],
    title: verifiedDdpListing ? "가장긴시작thelongestbeginning" : verifiedSomaListing ? "군락여섯개의뜰" : title,
    variants: titleVariants(val(fields,"title")),
    region: regionKey(val(fields, "region")),
    venue: location, facility: verifiedDdpListing ? "csv:F004" : verifiedSomaListing ? "csv:F145" : facility,
    room: verifiedDdpListing ? "뮤지엄3층둘레길갤러리" : verifiedSomaListing ? "2관기획전시실" : normalize(venue.subVenue),
    unresolved: /^(?:미정|미확인|정보미확인|전시장|전시실|온라인|기타장소)$/.test(normalize(val(fields, "venue"))) ||
      ["unresolved", "online"].includes(venue.kind),
    needsVenueEvidence: venue.kind === "review",
    start: val(fields, "start"), end: val(fields, "end"), address: val(fields, "address"),
    url, urls,
    image: urlKey(val(fields, "image")), organizer: normalize(val(fields, "venueOperatorName")),
    cancelled: val(fields, "exhibitionStatus") === "cancelled",
    supported: isSupportedExhibition(val(fields, "region"),val(fields, "genre"),val(fields, "title")),
  };
}

function compare(a, b) {
  if (a.verifiedPortal && a.verifiedPortal === b.verifiedPortal && a.region === "서울" && b.region === "서울")
    return "confirmed";
  const exactTitle = a.title && a.title === b.title;
  const variant = !exactTitle && a.start === b.start && a.end === b.end &&
    [a.start,a.end].every(validDay) && a.variants.some(key => b.variants.includes(key));
  if (!exactTitle && !variant) return "";
  const sameFacility = a.facility && a.facility === b.facility;
  const sameVenue = a.venue && a.venue === b.venue;
  const sameDetail = a.url && a.url === b.url || (a.urls || []).some(url => (b.urls || []).includes(url));
  const sameImage = a.image && a.image === b.image;
  const relatedVenue = a.venue && b.venue && Math.min(a.venue.length,b.venue.length) >= 4 &&
    (a.venue.startsWith(b.venue) || b.venue.startsWith(a.venue));
  if (variant && !(sameFacility || sameVenue || sameDetail || relatedVenue)) return "";
  if (a.region && b.region && a.region !== b.region ||
      a.facility && b.facility && a.facility !== b.facility && !relatedVenue ||
      a.room && b.room && a.room !== b.room ||
      a.address && b.address && !addressAgrees(a.address, b.address)) return "";
  if ([a.start, a.end, b.start, b.end].every(validDay) &&
      (a.start !== b.start || a.end !== b.end)) return "";
  if (![a.start, a.end, b.start, b.end].every(validDay) || a.start > a.end || !a.region ||
      !b.region || a.unresolved || b.unresolved) return "review";
  if (a.facility && b.facility && a.facility !== b.facility) return "review";
  if (variant && !(sameDetail || sameImage && (sameFacility || sameVenue))) return "review";
  const roomAgrees = a.room === b.room || sameDetail;
  const corroborated = sameDetail || sameImage ||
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
    EXISTS(SELECT 1 FROM gw_easy_ai_cache c WHERE c.event_id=e.id) AS easy_cache,
    (SELECT json_group_array(d.value) FROM gw_source_facts d WHERE d.event_id=e.id
      AND d.field IN ('blog_verified_detail','social_verified_detail','administrator_detail')) AS detail_urls
    FROM events e LEFT JOIN links l ON l.event_id=e.id LEFT JOIN gw_verified_sources o ON o.event_id=e.id
    LEFT JOIN gw_source_facts v ON v.event_id=e.id AND v.field='venue_identity'`).map(row => {
    const fields = JSON.parse(row.fields);
    return { ...row, fields, identity: identity(fields,row.institution_id,JSON.parse(row.venue || "{}"),
      JSON.parse(row.detail_urls || "[]").filter(value => typeof value === "string")) };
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
    const keys = new Set([row.identity.title,...row.identity.variants]);
    if (row.identity.verifiedPortal) keys.add("verified-portal:" + row.identity.verifiedPortal);
    const peers = [...new Set([...keys].flatMap(key => byTitle.get(key) || []))];
    const matching = peers.filter(group => group.every(member => member.identity.cancelled === row.identity.cancelled &&
      member.identity.supported === row.identity.supported &&
      compare(member.identity,row.identity) === "confirmed"));
    if (matching.length === 1) matching[0].push(row);
    else {
      for (const group of peers)
        if (group.some(member => compare(member.identity,row.identity))) reviews.push([group[0].id,row.id]);
      const group = [row];
      groups.set(row.id,group);
    }
    const group = matching.length === 1 ? matching[0] : groups.get(row.id);
    for (const key of keys) byTitle.set(key,[...(byTitle.get(key) || []),group]);
  }
  return {groups,reviews};
}

// 자동 통합 결과 위에 관리자가 직접 묶은 기록을 얹는다. 나중에 묶은 기록이 이기고,
// 관리자가 남기기로 고른 전시가 그 묶음의 대표가 된다. 숨긴 전시에 이미 붙어 있던 전시도 함께 따라간다.
function withManualMerges(db, {groups,reviews}) {
  const merges = db.all("SELECT event_id,representative_id FROM gw_exhibition_manual_merges ORDER BY created_at,rowid");
  if (!merges.length) return {groups,reviews};
  const parent = new Map(), rows = [];
  for (const [id,group] of groups) for (const row of group) { parent.set(row.id,id); rows.push(row); }
  const find = id => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  for (const {event_id:hidden,representative_id:kept} of merges) {
    if (!parent.has(hidden) || !parent.has(kept) || hidden === kept) continue;
    const from = find(hidden), to = find(kept);
    if (from !== to) parent.set(from,to);
    if (to !== kept) { parent.set(kept,kept); parent.set(to,kept); }
  }
  const merged = new Map();
  for (const row of rows) {
    const root = find(row.id);
    if (!merged.has(root)) merged.set(root,[]);
    if (row.id === root) merged.get(root).unshift(row); else merged.get(root).push(row);
  }
  return {groups:merged, reviews:reviews.filter(([a,b]) => find(a) !== find(b))};
}

function reconcile(db) {
  return db.tx(() => {
    const {groups,reviews} = withManualMerges(db,plan(db));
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

const shownAs = (db, id) =>
  db.get("SELECT representative_id FROM gw_exhibition_duplicate_links WHERE event_id=?",[id])?.representative_id || id;

function summary(db, id) {
  const row = db.get("SELECT id,fields FROM events WHERE id=?",[id]);
  if (!row) return null;
  const fields = JSON.parse(row.fields);
  return {id, title:val(fields,"title") || id, venue:val(fields,"venue"), start:val(fields,"start"), end:val(fields,"end"),
    image:val(fields,"image") || val(fields,"poster") || val(fields,"thumbnail")};
}

// 관리자 화면용: 이 전시가 어느 묶음에 들어 있는지와 관리자가 직접 묶은 기록.
function mergeInfo(db, id) {
  const representative = shownAs(db,id);
  return {
    shown: representative === id,
    representative: summary(db,representative),
    hidden: db.all("SELECT event_id FROM gw_exhibition_duplicate_links WHERE representative_id=? ORDER BY event_id",[representative])
      .map(row => summary(db,row.event_id)),
    manual: db.all(`SELECT event_id,representative_id,actor,created_at FROM gw_exhibition_manual_merges
      WHERE event_id=? OR representative_id=? ORDER BY created_at DESC`,[id,id])
      .map(row => ({hidden:summary(db,row.event_id), kept:summary(db,row.representative_id), actor:row.actor, created_at:row.created_at})),
  };
}

// hiddenId를 사용자 화면에서 숨기고 keptId 하나만 보이게 한다. 원래 전시 데이터는 지우지 않는다.
function manualMerge(db, hiddenId, keptId, actor = "super-admin") {
  return db.tx(() => {
    if (!hiddenId || !keptId || hiddenId === keptId) return {error:"서로 다른 두 전시를 골라 주세요."};
    if (!db.get("SELECT 1 FROM events WHERE id=?",[hiddenId]) || !db.get("SELECT 1 FROM events WHERE id=?",[keptId]))
      return {error:"전시를 찾지 못했습니다.", status:404};
    if (shownAs(db,keptId) === keptId && shownAs(db,hiddenId) === keptId)
      return {error:"이미 이 전시로 합쳐져 있어요.", status:409};
    db.run("DELETE FROM gw_exhibition_manual_merges WHERE event_id=? AND representative_id=?",[keptId,hiddenId]);
    db.run(`INSERT INTO gw_exhibition_manual_merges(event_id,representative_id,actor,created_at) VALUES(?,?,?,?)
      ON CONFLICT(event_id) DO UPDATE SET representative_id=excluded.representative_id,actor=excluded.actor,created_at=excluded.created_at`,
      [hiddenId,keptId,actor,new Date().toISOString()]);
    reconcile(db);
    return {ok:true};
  });
}

// 관리자가 직접 묶은 기록만 취소한다. 자동으로 같은 전시로 판단된 묶음은 그대로 남는다.
function cancelManualMerge(db, firstId, secondId) {
  return db.tx(() => {
    const removed = db.run(`DELETE FROM gw_exhibition_manual_merges
      WHERE event_id=? AND representative_id=? OR event_id=? AND representative_id=?`,[firstId,secondId,secondId,firstId]).changes;
    if (!removed) return {error:"관리자가 직접 합친 기록이 없어요.", status:409};
    reconcile(db);
    return {ok:true};
  });
}

module.exports = {compare, identity, matchIncoming, reconcile, displayFields, mergeInfo, manualMerge, cancelManualMerge};
