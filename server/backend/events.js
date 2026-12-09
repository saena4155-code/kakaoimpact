"use strict";
// 전시 조회(목록·상세·상태). DB만 읽고 외부 API를 기다리지 않는다.
const { config } = require("./config");
const { loads, validDate } = require("./core");
const { exhibitionRegions, isSupportedExhibition, regionKey } = require("./regions");
const { rankEvents } = require("./recommend");
const { httpError, todayKST } = require("./http");
const { cleanExhibitionDescription } = require("./exhibition-description");
const { normalizeExhibitionPhone } = require("./exhibition-phone");
const { displayFields } = require("./exhibition-duplicates");
const { exhibitionUrl, publicExhibitionUrl, publicExhibitionDetailUrl, unavailableExhibitionUrls,
  confirmedPublisherDetail, isPublicExhibitionPortal } = require("./exhibition-url");

const APP_VERSION = require("../package.json").version;
const PAGE_SIZE = 24;
const STATUSES = new Set(["active", "ongoing", "upcoming", "ended"]);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);

function exhibitionSchedule(start, end, today) {
  if (!validDate(start) || !validDate(end) || start > end) return null;
  if (today < start) return { status: "upcoming", days: daysBetween(today, start) };
  if (today > end) return { status: "ended" };
  return { status: "ongoing", days: daysBetween(today, end), startsToday: start === today };
}

function isActiveExhibition(fields, today = todayKST()) {
  const value = key => fields[key]?.value;
  const schedule = exhibitionSchedule(value("start"), value("end"), today);
  return value("exhibitionStatus") !== "cancelled" &&
    isSupportedExhibition(value("region"),value("genre"),value("title")) && !!schedule && schedule.status !== "ended";
}

const publicUrlFields = new Set(["eventUrl","url","placeUrl","image","imageUrl","photo","poster","thumbnail","img"]);
function publicExhibitionFields(fields) {
  return Object.fromEntries(Object.entries(fields).flatMap(([key,field]) => {
    if (!field || !["string","number","boolean"].includes(typeof field.value)) return [];
    // /media/<id>는 우리 서버에 보관한 포스터 주소라 그대로 둔다(poster-cache.js).
    const keep = typeof field.value === "string" && /^\/media\/[A-Za-z0-9_-]{22}$/.test(field.value);
    return [[key,{value:publicUrlFields.has(key) && !keep ? publicExhibitionUrl(field.value) : field.value}]];
  }));
}
function publicExhibition(event) {
  const { fields,venueIdentity,verifiedSource,institution,...view } = event;
  return {
    ...view,
    fields:publicExhibitionFields(fields),
    ...(venueIdentity && { venueIdentity:{kind:venueIdentity.kind,facilityName:venueIdentity.facilityName,subVenue:venueIdentity.subVenue} }),
    ...(verifiedSource && { verifiedSource:{original:verifiedSource.original,source_url:publicExhibitionUrl(verifiedSource.source_url)} }),
    ...(institution && { institution:{name:institution.name,phone:institution.phone,
      ...(institution.status === "approved" ? {status:"approved"} : {}),
      official_url:publicExhibitionUrl(institution.official_url)} }),
  };
}

function createEvents(db, accessibility) {
  const attachVenueIdentity = (event) => {
    const fact = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='venue_identity'",[event.id]);
    if (fact) event.venueIdentity = loads(fact.value,{});
  };
  const publicEvent = (r, full = false) => {
    const fields = displayFields(loads(r.fields, {}),r.display_fields);
    if (fields.phone?.value) fields.phone.value = normalizeExhibitionPhone(fields.phone.value);
    if (!full) delete fields.description;
    for (const key of ["eventUrl", "url", "placeUrl"]) {
      if (fields[key]?.value) fields[key].value = exhibitionUrl(fields[key].value);
    }
    return {
      id: r.id,
      fields,
    };
  };

  const exists = (id) => !!db.get("SELECT 1 AS x FROM events WHERE id=?", [id]);
  const isCancelled = (id) => db.get(
    "SELECT json_extract(fields,'$.exhibitionStatus.value') AS status FROM events WHERE id=?", [id],
  )?.status === "cancelled";

  // GET /api/events: 검색·필터 → 정렬 → 추천 순위 → 24건 페이지
  // first(e): 참이면 페이지를 나누기 전에 앞으로 보낸다(같은 쪽 안에서는 원래 순서 유지).
  function list(q, { first } = {}) {
    const keyword = (q.get("q") || "").trim().toLowerCase();
    const region = q.get("region") || "";
    const visit = q.get("date") || "";
    const sort = q.get("sort") || "";
    const supportedFacilities = new Set(["disabledEntrance","wheelchairRental","accessibleRestroom","accessibleParking"]);
    const facilities = [...new Set((q.get("facilities") || "").split(",").filter(Boolean))];
    if (facilities.some((item) => !supportedFacilities.has(item))) throw httpError(400, "필요한 시설을 확인해 주세요.");
    const ids = q.has("ids") ? new Set(q.get("ids").split(",")) : null;
    const status = q.get("status") || (ids ? "" : "active");
    if (status && !STATUSES.has(status)) throw httpError(400, "전시 상태를 확인하세요.");
    const visitStart = q.get("visitStart") || "", visitEnd = q.get("visitEnd") || "";
    if ((visitStart && !validDate(visitStart)) || (visitEnd && !validDate(visitEnd)) ||
        (visitStart && visitEnd && visitStart > visitEnd))
      throw httpError(400, "시작 날짜와 마지막 날짜를 확인해 주세요.");
    const page = Math.max(1, parseInt(q.get("page") || "1") || 1);
    if (keyword.length > 100 || (visit && !validDate(visit))) throw httpError(400, "검색어 또는 날짜를 확인하세요.");
    const today = todayKST();
    const date = visit || (q.get("ongoing") === "1" ? today : "");
    const tags = new Map(db.all("SELECT event_id,tags FROM features").map((f) => [f.event_id, loads(f.tags, [])]));

    const items = [];
    const rows = ids ? db.all("SELECT * FROM events ORDER BY created DESC") : db.all(`
      SELECT e.*, p.display_fields FROM events e
      LEFT JOIN gw_exhibition_duplicate_links d ON d.event_id=e.id
      LEFT JOIN gw_exhibition_duplicate_links p ON p.event_id=(
        SELECT min(a.event_id) FROM gw_exhibition_duplicate_links a
        WHERE a.representative_id=e.id AND a.display_fields IS NOT NULL)
      WHERE d.event_id IS NULL ORDER BY e.created DESC`);
    for (const row of rows) {
      const e = publicEvent(row);
      const v = (k) => e.fields[k]?.value || "";
      const eventRegion = regionKey(v("region"));
      if (!isSupportedExhibition(eventRegion, v("genre"), v("title"))) continue;
      if (v("exhibitionStatus") === "cancelled" && !ids) continue;
      e.fields.region = { ...e.fields.region, value: eventRegion };
      if (ids && !ids.has(e.id)) continue;
      if (keyword && !["title", "venue", "region", "address"].map(v).join(" ").toLowerCase().includes(keyword))
        continue;
      if (region && regionKey(region) !== eventRegion) continue;
      if (date && !(v("start") && v("end") && v("start") <= date && date <= v("end"))) continue;
      if (status || date || visitStart || visitEnd) {
        e.schedule = exhibitionSchedule(v("start"), v("end"), today);
        if (!e.schedule || (status === "active" && e.schedule.status === "ended") ||
            (status && status !== "active" && e.schedule.status !== status) ||
            (visitStart && v("end") < visitStart) || (visitEnd && v("start") > visitEnd)) continue;
      }
      if (facilities.length) {
        attachVenueIdentity(e);
        if (e.venueIdentity?.kind === "online") continue;
        const fields = e.venueIdentity?.facilityName ? {...e.fields,venue:{value:e.venueIdentity.facilityName}} : e.fields;
        const access = accessibility.forFields(fields, e.id);
        if (!facilities.every((key) => access?.items?.[key]?.status === "AVAILABLE")) continue;
      }
      if (tags.has(e.id)) e.features = tags.get(e.id);
      items.push(e);
    }
    const value = (e, k, fallback) => e.fields[k]?.value || fallback;
    if (sort === "ending") items.sort((a, b) => value(a, "end", "9999").localeCompare(value(b, "end", "9999")));
    if (sort === "new") items.sort((a, b) => value(b, "start", "").localeCompare(value(a, "start", "")));

    const interests = (q.get("interests") || "").split(",").filter(Boolean);
    let ranked = rankEvents(items, interests, sort);
    if (first) {
      const front = [], rest = [];
      for (const item of ranked) (first(item) ? front : rest).push(item);
      ranked = front.concat(rest);
    }
    const paged = ranked.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    for (const item of paged) attachVenueIdentity(item);
    if (q.get("includeAccessibility") !== "0") {
      for (const item of paged) item.accessibility = accessibility.forFields(item.fields, item.id);
    }
    return { items: paged, total: items.length, page, regions: exhibitionRegions };
  }

  // GET /api/events/:id
  function easySource(id) {
    const row = db.get("SELECT * FROM events WHERE id=?", [id]);
    if (!row) throw httpError(404, "전시를 찾지 못했습니다.");
    const out = publicEvent(row, true);
    out.verifiedSource = db.get(
      "SELECT original,source_url,verification FROM gw_verified_sources WHERE event_id=? AND verification IN ('human_verified','official_api','auto_matched_official_url')",
      [id],
    ) || null;
    if (out.verifiedSource) {
      out.verifiedSource.source_url = exhibitionUrl(out.verifiedSource.source_url);
      out.verifiedSource.original = cleanExhibitionDescription(out.verifiedSource.original);
    }
    if (out.fields.description)
      out.fields.description.value = cleanExhibitionDescription(out.fields.description.value);
    out.descriptionText = out.verifiedSource?.original || out.fields.description?.value || "";
    return out;
  }

  function approvedEasyOriginal(id, fields) {
    return require("./korean-originals").approvedKoreanOriginal(db,id,fields);
  }

  function detail(id) {
    const out = easySource(id);
    displayFields(out.fields,db.get(`SELECT display_fields FROM gw_exhibition_duplicate_links
      WHERE representative_id=? AND display_fields IS NOT NULL LIMIT 1`,[id])?.display_fields);
    if (["administrator","super-admin"].includes(out.fields.description?.actor))
      out.descriptionText=out.fields.description.value;
    const social = require("./facility-social");
    if (!["administrator","super-admin"].includes(out.fields.description?.actor) && social.instagram(out.verifiedSource?.source_url)?.kind==="post")
      out.descriptionText=social.cleanInstagramIntroduction(out.descriptionText);
    attachVenueIdentity(out);
    if (out.venueIdentity?.kind === "online") delete out.fields.address;
    const inst = db.get("SELECT i.* FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=?", [id]);
    const address = String(out.fields.address?.value || "").trim();
    if (out.venueIdentity?.kind !== "online" && (!address || /^(?:정보\s*미확인|미확인|미정|[-–—])$/u.test(address))) {
      const coso = id === "culture:409792" && /^코소\s*갤러리$/u.test(out.fields.venue?.value || "");
      const venueAddress = inst?.api_address?.trim() || (coso ? "서울 중구 창경궁로5길 32 3층(산림동)" : "");
      if (venueAddress) out.fields.address = { value:venueAddress, source:coso && !inst?.api_address ? "venue_official" : "venue_catalog" };
    }
    out.institution = inst
      ? { name: inst.name, status: inst.status, official_url: inst.official_url, updated: inst.updated, phone: normalizeExhibitionPhone(inst.api_phone) }
      : null;
    const approvedUrl = out.verifiedSource?.verification !== "official_api" ? out.verifiedSource?.source_url : "";
    const detailSources = db.all(`SELECT field,source_url,value FROM gw_source_facts WHERE event_id=?
      AND field IN ('linked_exhibition_detail','official_detail','browser_verified_detail','social_verified_detail','blog_verified_detail','seoul_culture_portal','revalidated_detail','administrator_detail')`, [id]);
    const sourceDetail = (field) => detailSources.find(row => row.field === field);
    const manualUrl = out.verifiedSource?.verification === "human_verified" ? approvedUrl : "";
    const unavailable = unavailableExhibitionUrls(id);
    const nondetail = [inst?.catalog_url, inst?.catalog_list_url, inst?.official_url, out.fields.placeUrl?.value].map(publicExhibitionUrl);
    const detailUrls = [
      sourceDetail("administrator_detail")?.value, manualUrl, confirmedPublisherDetail(id, out.fields.eventUrl?.value), sourceDetail("browser_verified_detail")?.value,
      sourceDetail("linked_exhibition_detail")?.source_url, sourceDetail("official_detail")?.source_url,sourceDetail("social_verified_detail")?.value,
      sourceDetail("blog_verified_detail")?.value,
      approvedUrl, sourceDetail("seoul_culture_portal")?.source_url, out.fields.eventUrl?.value,
    ].map(publicExhibitionDetailUrl).filter(url => url && !unavailable.includes(url) && !nondetail.includes(url));
    const source = sourceDetail("revalidated_detail");
    const replacement = publicExhibitionDetailUrl(source?.value);
    const preferred = detailUrls.find(url => !isPublicExhibitionPortal(url)) || detailUrls[0];
    if (replacement && preferred === source.source_url && !unavailable.includes(replacement) && !nondetail.includes(replacement) &&
        (!isPublicExhibitionPortal(replacement) || isPublicExhibitionPortal(preferred))) {
      detailUrls.splice(detailUrls.indexOf(preferred),1,replacement);
    }
    const administratorUrl=publicExhibitionDetailUrl(sourceDetail("administrator_detail")?.value);
    out.publisherEventUrl = (detailUrls.includes(administratorUrl) && administratorUrl) ||
      detailUrls.find(url => !isPublicExhibitionPortal(url)) || "";
    out.officialEventUrl = out.publisherEventUrl || detailUrls[0] || "";
    const portalHomepage = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='portal_homepage'", [id])?.value;
    out.portalHomepageUrl = publicExhibitionUrl(portalHomepage);
    if (out.institution) {
      const channels=require("./facility-social").accountForFacility(db,inst.id);
      if(channels) {
        const {instagram_url,blog_url,facebook_url,sns_verified}=channels;
        out.institution.social={instagram_url,blog_url,facebook_url,sns_verified};
      }
      const url = publicExhibitionUrl(out.institution.official_url);
      out.publicInstitutionUrl = unavailable.includes(url) ? "" : url;
      const catalogUrl = publicExhibitionUrl(inst.catalog_url);
      out.publicCatalogHomepageUrl = unavailable.includes(catalogUrl) ? "" : catalogUrl;
    }
    if (out.fields.placeUrl) {
      const url = publicExhibitionUrl(out.fields.placeUrl.value);
      out.publicPlaceUrl = unavailable.includes(url) ? "" : url;
    }
    const savedMap = db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field='naver_place_url'", [id])?.value;
    const venueName = String(out.fields.venue?.value || "").replace(/\s+/gu, "");
    const venueAddress = String(out.fields.address?.value || "");
    const grimson = venueName === "갤러리그림손" && /인사동\s*10길\s*22(?!\d)/u.test(venueAddress);
    out.naverMapUrl = [savedMap, out.publicPlaceUrl, grimson ? "https://map.naver.com/p/entry/place/12913724" : ""]
      .map(publicExhibitionUrl).find(url => {
        if (!url) return false;
        const {hostname, pathname} = new URL(url);
        return (hostname === "map.naver.com" && /^\/p\/entry\/place\/\d+\/?$/u.test(pathname)) ||
          (/^(?:m\.)?place\.naver\.com$/u.test(hostname) && /^\/(?:place|restaurant|hospital)\/\d+(?:\/home)?\/?$/u.test(pathname));
      }) || "";
    const physicalFields = out.venueIdentity?.facilityName ? {...out.fields,venue:{value:out.venueIdentity.facilityName}} : out.fields;
    out.accessibility = out.venueIdentity?.kind === "online" ? {state:"not_applicable",items:{}} : accessibility.forFields(physicalFields, id);
    return out;
  }

  function diagnostics(id) {
    const timestamps = db.get(
      "SELECT created AS firstSeen,last_seen AS lastSeen,api_checked AS apiCheckedAt,official_checked AS officialCheckedAt FROM events WHERE id=?",
      [id],
    );
    const history = db.all(
      "SELECT field,old_value,new_value,actor,created FROM changes WHERE event_id=? ORDER BY id DESC LIMIT 100",
      [id],
    );
    const pendingChanges = db.get("SELECT count(*) AS n FROM reviews WHERE target=? AND status='pending'", [id]).n;
    const jobs = db.all(
      "SELECT kind,status,attempts,updated FROM jobs WHERE json_extract(payload,'$.event')=? ORDER BY id DESC LIMIT 5",
      [id],
    );
    return { ...timestamps, history, pendingChanges, jobs };
  }

  // 카드·결과 화면에서 쓰는 가벼운 조회(관련 이력·작업은 읽지 않는다)
  function brief(id) {
    const row = db.get("SELECT * FROM events WHERE id=?", [id]);
    if (!row) return { id, fields: {} };
    return publicEvent(row, true);
  }

  function status(accessibilityAPI) {
    return {
      version: APP_VERSION,
      recommender: "recommend-2",
      apiConfigured: !!config.apiKey,
      aiConfigured: !!config.aiKey,
      accessibility: { ...accessibilityAPI.diagnostics(), ...accessibility.stats() },
      jobs: Object.fromEntries(
        db.all("SELECT status,count(*) AS n FROM jobs GROUP BY status").map((r) => [r.status, r.n]),
      ),
      pendingReviews: db.get("SELECT count(*) AS n FROM reviews WHERE status='pending'").n,
      ...require("./collection-status").readCollection(db),
      apiMetrics: db.all("SELECT * FROM gw_api_metrics WHERE day=? ORDER BY provider,traffic", [todayKST()]),
      apiHolds: db.all("SELECT provider,reason,retry_at FROM gw_api_holds WHERE retry_at IS NULL OR retry_at>?", [Date.now()]),
      backgroundAiDaily: config.backgroundAiDaily,
      contentPolicy: {
        allowed: ["D000", "F000", "G000", "A000", "B000"],
        defaultPriority: ["D000", "F000", "G000", "A000", "B000"],
      },
      apiCheckGuide:
        "apiConfigured는 키 설정 여부이며 실시간 API 연결 성공 여부가 아닙니다. jobs 및 lastCompleteSync를 함께 확인하세요.",
    };
  }

  return { list, detail, diagnostics, easySource, approvedEasyOriginal, brief, exists, isCancelled, status, publicEvent };
}

module.exports = { createEvents, PAGE_SIZE, exhibitionSchedule, isActiveExhibition, publicExhibition, publicExhibitionFields };
