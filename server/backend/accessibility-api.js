"use strict";
// 한국문화정보원 전국 배리어프리 문화예술관광지 (odcloud.kr)
// - createAccessibilityAPI: 외부 API에서 시설 목록 전체를 받는다(24시간 갱신 루프에서만 호출).
// - createAccessibilityStore: 받은 시설 목록을 DB에 보관하고, 장소별 판정 결과를 DB 안에서 계산·저장한다.
const ENDPOINT = "https://api.odcloud.kr/api/15111386/v1/uddi:c23c2f46-bd0d-4679-bb4f-818da7c5f160";
const PAGE_SIZE = 500;
const MAX_PAGES = 100;

// [응답 키, 화면 라벨, 원본 데이터 필드명]
const FIELDS = [
  ["disabledEntrance", "장애인용 출입문", "장애인용 출입문"],
  ["wheelchairRental", "휠체어 대여", "휠체어 대여 가능 여부"],
  ["accessibleRestroom", "장애인 화장실", "장애인 화장실 유무"],
  ["accessibleParking", "장애인 전용 주차장", "장애인 전용 주차장 여부"],
];
const YES = ["Y", "YES", "O", "가능"];
const NO = ["N", "NO", "X", "불가"];

// 시설 원본 → 항목별 { label, status: AVAILABLE | UNAVAILABLE | UNKNOWN(데이터에 값 없음) }
function mapAccessibility(record) {
  return Object.fromEntries(
    FIELDS.map(([key, label, source]) => {
      const value = String(record?.[source] ?? "")
        .trim()
        .toUpperCase();
      const status = YES.includes(value) ? "AVAILABLE" : NO.includes(value) ? "UNAVAILABLE" : "UNKNOWN";
      return [key, { label, status }];
    }),
  );
}

const normalize = (s) =>
  String(s || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
const sameName = (venue, facilities) => facilities.filter((f) => normalize(f["시설명"]) === normalize(venue));

// 시설명이 정확히 같은 시설만 후보. 여러 곳이면 주소로 하나를 고르고, 그래도 안 되면 매칭하지 않는다(추측 금지).
// 시설명 동일 우선, 이름 표기 차이는 주소로 교차 검증하여 오매칭 방지.
const addressKey = (s) =>
  normalize(s).replace(
    /대한민국|서울특별시|부산광역시|대구광역시|인천광역시|광주광역시|대전광역시|울산광역시|세종특별자치시|경기도|충청남도|충청북도|전라남도|전라북도|경상남도|경상북도|강원특별자치도|제주특별자치도/g,
    "",
  );
function addressAgrees(a, b) {
  const x = addressKey(a),
    y = addressKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  // 도로명+건물번호가 동일한 경우에만 주소 보조 확인
  const road = (s) => String(s || "").match(/([가-힣0-9]+(?:로|길))\s*(\d+(?:-\d+)?)/);
  const ra = road(a),
    rb = road(b);
  if (ra && rb) {
    const district = value => String(value).match(/(?:^|\s)([가-힣]+(?:시|군|구))(?=\s)/gu)?.at(-1)?.trim();
    const da=district(a), db=district(b);
    return (!da || !db || da === db) && normalize(ra[1]) === normalize(rb[1]) && ra[2] === rb[2];
  }
  const prefix = (long, short) => long.startsWith(short) && !(/\d$/u.test(short) && /^\d/u.test(long.slice(short.length)));
  return prefix(x, y) || prefix(y, x);
}
function matchFacility(venue, address, facilities) {
  const key = normalize(venue);
  if (!key) return null;
  const exact = facilities.filter((f) => normalize(f["시설명"]) === key);
  const sameAddress = f => [f["도로명주소"],f["지번주소"]].some(value=>addressAgrees(address,value));
  if (exact.length === 1) {
    const f = exact[0],
      fa = f["도로명주소"] || f["지번주소"];
    return address && fa && !sameAddress(f) ? null : f;
  }
  if (exact.length > 1) {
    const matches = exact.filter(sameAddress);
    return matches.length === 1 ? matches[0] : null;
  }
  if (!address) return null;
  const close = facilities.filter((f) => {
    const name = normalize(f["시설명"]);
    return (
      name.length >= 6 &&
      key.length >= 6 &&
      (name.includes(key) || key.includes(name)) &&
      sameAddress(f)
    );
  });
  return close.length === 1 ? close[0] : null;
}

// 판정 상태
//   matched    : 장소를 찾음 → items에 항목별 상태, facility에 출처 시설
//   not_listed : 시설 목록에 이 장소가 없음 (reason: no_match | ambiguous 동명 시설 구분 불가 | no_venue)
//   pending    : 시설 목록을 아직 한 번도 받지 못함(키 미설정·첫 수집 전·수집 실패)
function evaluate(venue, address, candidates, listLoaded) {
  const result = { state: "pending", reason: "list_not_loaded", facility: null, items: mapAccessibility(null) };
  if (!listLoaded) return result;
  if (!String(venue || "").trim()) return { ...result, state: "not_listed", reason: "no_venue" };
  const match = matchFacility(venue, address, candidates);
  if (!match) {
    const reason = sameName(venue, candidates).length > 1 ? "ambiguous" : "no_match";
    return { ...result, state: "not_listed", reason };
  }
  return {
    state: "matched",
    reason: null,
    facility: { name: match["시설명"] || "", address: match["도로명주소"] || match["지번주소"] || "" },
    items: mapAccessibility(match),
  };
}

// 전시 필드 → 장소(이름, 주소). 같은 이름이라도 주소가 다르면 다른 장소로 본다.
const placeOf = (fields) => ({
  venue: String(fields?.venue?.value || "").trim(),
  address: String(fields?.address?.value || "").trim(),
});
const placeKey = (venue, address) => normalize(venue) + "|" + normalize(address);

function createAccessibilityAPI(apiKey) {
  const diagnostics = { status: "not_checked", lastError: null, lastChecked: null, total: 0 };
  // 공공데이터포털 Encoding 키(%2B 등)도 받도록 한 번 풀어 둔다. URLSearchParams가 다시 인코딩한다.
  let serviceKey = apiKey;
  try {
    serviceKey = decodeURIComponent(apiKey);
  } catch {}

  async function fetchPage(page) {
    const u = new URL(ENDPOINT);
    u.searchParams.set("page", String(page));
    u.searchParams.set("perPage", String(PAGE_SIZE));
    u.searchParams.set("serviceKey", serviceKey);
    const res = await fetch(u, { signal: AbortSignal.timeout(20000), headers: { accept: "application/json" } });
    if (!res.ok) throw Error("ACCESSIBILITY_HTTP_" + res.status);
    const json = await res.json();
    if (!Array.isArray(json.data)) throw Error("ACCESSIBILITY_INVALID_RESPONSE");
    return json;
  }

  return {
    diagnostics: () => ({ ...diagnostics, configured: !!apiKey }),
    async probe() {
      if (!apiKey) throw Error("ACCESSIBILITY_SERVICE_KEY_NOT_CONFIGURED");
      const json = await fetchPage(1);
      return {
        httpStatus: 200,
        returnedRows: json.data.length,
        totalCount: Number(json.totalCount ?? json.matchCount ?? 0),
        checkedAt: new Date().toISOString(),
      };
    },
    async fetchAllFacilities() {
      if (!apiKey) throw Error("ACCESSIBILITY_SERVICE_KEY_NOT_CONFIGURED");
      const all = [];
      let total = null;
      for (let page = 1; ; page++) {
        if (page > MAX_PAGES) throw Error("ACCESSIBILITY_PAGE_LIMIT");
        const json = await fetchPage(page);
        if (total === null) total = Number(json.totalCount ?? json.matchCount);
        all.push(...json.data);
        if (!json.data.length || (Number.isFinite(total) && total >= 0 && all.length >= total)) break;
      }
      Object.assign(diagnostics, {
        status: "ok",
        lastError: null,
        lastChecked: new Date().toISOString(),
        total: all.length,
      });
      return all;
    },
    recordError(e) {
      const timeout = e.name === "AbortError" || e.name === "TimeoutError";
      Object.assign(diagnostics, {
        status: "error",
        lastError: timeout ? "TIMEOUT" : String(e.message).replace(apiKey, "[REDACTED]"),
        lastChecked: new Date().toISOString(),
      });
    },
  };
}

function createAccessibilityStore(db) {
  const now = () => new Date().toISOString();
  const listLoaded = () => !!db.get("SELECT 1 AS ok FROM accessibility_facilities LIMIT 1");
  const candidatesFor = (venue, address) => {
    const key = normalize(venue);
    const exact = db
      .all("SELECT record FROM accessibility_facilities WHERE name_key=?", [key])
      .map((r) => JSON.parse(r.record));
    if (exact.length || !address || key.length < 6) return exact;
    // 공백·관/센터 등의 표기 차이: 후보 시설명을 제한적으로 검색하고 주소까지 검증.
    const short = key.slice(0, Math.min(7, key.length));
    const rows = db.all("SELECT record FROM accessibility_facilities WHERE name_key LIKE ? LIMIT 200", [
      "%" + short + "%",
    ]);
    return rows.map((r) => JSON.parse(r.record));
  };

  // 판정 후 저장. 확인 전(pending)은 저장하지 않는다 → 시설 목록이 들어오면 다음 조회에서 바로 계산된다.
  function compute(venue, address) {
    const result = evaluate(venue, address, candidatesFor(venue, address), listLoaded());
    if (result.state === "pending") return { ...result, checkedAt: null };
    const checkedAt = now();
    db.run(
      `INSERT INTO accessibility_results(place_key,venue,address,result,checked_at) VALUES(?,?,?,?,?)
       ON CONFLICT(place_key) DO UPDATE SET venue=excluded.venue,address=excluded.address,result=excluded.result,checked_at=excluded.checked_at`,
      [placeKey(venue, address), venue, address, JSON.stringify(result), checkedAt],
    );
    return { ...result, checkedAt };
  }

  // 저장된 결과가 있으면 그대로, 없으면 즉시 계산(DB만 사용, 외부 호출 없음).
  function lookup(venue, address) {
    venue = String(venue || "").trim();
    address = String(address || "").trim();
    const row = db.get("SELECT result,checked_at FROM accessibility_results WHERE place_key=?", [
      placeKey(venue, address),
    ]);
    if (row) {
      const result = JSON.parse(row.result);
      if (result.state === "matched") return { ...result, checkedAt: row.checked_at };
    }
    return compute(venue, address);
  }
  const forFields = (fields, eventId) => {
    const place = placeOf(fields);
    const catalog = eventId && db.get(
      "SELECT i.id,i.name,i.api_address,i.catalog_access,i.catalog_aliases FROM institutions i JOIN links l ON l.institution_id=i.id WHERE l.event_id=? AND i.catalog_region IS NOT NULL",
      [eventId],
    );
    let result;
    const matchingAddress = catalog && addressAgrees(place.address,catalog.api_address);
    const conflictingAddress = catalog && place.address && catalog.api_address && !matchingAddress;
    const matchingName = catalog && [catalog.name,...JSON.parse(catalog.catalog_aliases || "[]")]
      .some(name => normalize(name) === normalize(place.venue));
    const branch = name => normalize(name).match(/(?:\d+관|본관|분관|별관|본점|지점)$/u)?.[0];
    if (catalog && !conflictingAddress && (matchingName || (matchingAddress && branch(place.venue) === branch(catalog.name) &&
      matchFacility(place.venue,place.address,[{id:catalog.id,시설명:catalog.name,도로명주소:catalog.api_address}])))) {
      const access = JSON.parse(catalog.catalog_access || "{}");
      const primary = lookup(place.venue, place.address || catalog.api_address);
      const fallback = primary.state !== "matched" && catalog.api_address && normalize(place.venue)!==normalize(catalog.name)
        ? lookup(catalog.name, place.address || catalog.api_address) : primary;
      const items = fallback.state === "matched" ? { ...fallback.items } : mapAccessibility(null);
      for (const [key, status] of Object.entries(access.items || {}))
        if (Object.hasOwn(items, key)) items[key] = { ...items[key], status, source: "csv" };
      const known = fallback.state === "matched" || Object.values(items).some((item) => item.source === "csv");
      result = {
        state: known ? "matched" : "not_listed", reason: known ? null : "no_facility_data",
        facility: { id: catalog.id, name: catalog.name, address: catalog.api_address },
        items, sourceUrls: access.sourceUrls || (access.sourceUrl ? [access.sourceUrl] : []),
        details: access.details, checkedAt: access.checkedAt, extra: access.extra,
      };
    } else {
      result = lookup(place.venue, place.address);
    }
    const override = eventId && db.get("SELECT items,updated_at FROM accessibility_event_overrides WHERE event_id=?", [
      eventId,
    ]);
    if (!override) return result;
    const items = { ...result.items };
    let applied = false;
    for (const [key, status] of Object.entries(JSON.parse(override.items))) {
      if (!Object.hasOwn(items, key)) continue;
      items[key] = { ...items[key], status, source: "admin" };
      applied = true;
    }
    return applied ? { ...result, state: "matched", reason: null, items, adminUpdatedAt: override.updated_at } : result;
  };
  // 작업 큐가 전시 상세를 저장한 직후 호출
  const forEvent = (id) => {
    const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
    return row ? forFields(JSON.parse(row.fields), id) : null;
  };

  // 24시간 갱신: 시설 목록 교체 → 현재 장소 전부 재계산(사라진 장소 결과는 삭제) → 갱신 시각 기록
  function replaceFacilities(facilities, places) {
    const counts = { matched: 0, not_listed: 0 };
    db.tx(() => {
      db.run("DELETE FROM accessibility_facilities");
      for (const f of facilities) {
        const key = normalize(f["시설명"]);
        if (!key) continue;
        const { "시각장애인 안내견 동반 가능 여부": guideDog, "오디오 가이드(한국어)": audioGuide, "점자 가이드 여부": brailleGuide, ...record } = f;
        db.run("INSERT INTO accessibility_facilities(name_key,record) VALUES(?,?)", [key, JSON.stringify(record)]);
      }
      db.run("DELETE FROM accessibility_results");
      for (const { venue, address } of places) {
        const { state } = compute(venue, address);
        if (state in counts) counts[state]++;
      }
      db.run(
        "INSERT INTO app_metadata(key,value) VALUES('accessibility_last_sync',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [now()],
      );
    });
    return counts;
  }

  function stats() {
    const places = { matched: 0, not_listed: 0 };
    for (const r of db.all(
      "SELECT json_extract(result,'$.state') AS state, count(*) AS n FROM accessibility_results GROUP BY state",
    ))
      if (r.state in places) places[r.state] = r.n;
    return {
      facilities: db.get("SELECT count(*) AS n FROM accessibility_facilities").n,
      lastSync: db.get("SELECT value FROM app_metadata WHERE key='accessibility_last_sync'")?.value || null,
      places,
    };
  }

  return { lookup, forFields, forEvent, replaceFacilities, stats, listLoaded };
}

module.exports = {
  createAccessibilityAPI,
  createAccessibilityStore,
  mapAccessibility,
  matchFacility,
  evaluate,
  placeOf,
  placeKey,
  normalize,
  addressAgrees,
};
