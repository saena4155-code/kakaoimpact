"use strict";
const { createAccessibilityStore, placeOf } = require("./accessibility-api");
const DAY = 24 * 60 * 60 * 1000;
const RETRY = 60 * 60 * 1000;

// 현재 DB에 있는 전시 장소(이름+주소) 목록, 중복 제거
function currentPlaces(db) {
  const places = new Map();
  for (const row of db.all("SELECT fields FROM events")) {
    try {
      const place = placeOf(JSON.parse(row.fields));
      if (place.venue) places.set(place.venue + "\n" + place.address, place);
    } catch {
      /* 깨진 JSON은 건너뜀 */
    }
  }
  return [...places.values()];
}

// 24시간마다 시설 목록을 받아 DB에 저장하고 현재 장소를 모두 다시 판정한다(실패 시 1시간 후 재시도).
// 새 전시는 이 루프를 기다리지 않는다: 저장된 시설 목록으로 수집 직후·첫 조회 때 바로 판정된다.
function startAccessibilityRefresh(db, api, store = createAccessibilityStore(db)) {
  let stopped = false,
    timer = null,
    wake = null;
  const wait = (ms) =>
    new Promise((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, ms);
    });
  const task = (async () => {
    while (!stopped) {
      const last = Date.parse(store.stats().lastSync);
      const elapsed = Number.isFinite(last) ? Date.now() - last : DAY;
      // 시설 목록이 비어 있으면(이전 버전 DB 등) 기다리지 않고 바로 받는다.
      if (store.listLoaded() && elapsed < DAY) {
        await wait(Math.max(60000, DAY - elapsed));
        continue;
      }
      try {
        const facilities = await api.fetchAllFacilities();
        if (stopped) break;
        const places = currentPlaces(db);
        const c = store.replaceFacilities(facilities, places);
        console.log(
          `배리어프리 갱신: 시설 ${facilities.length}건, 장소 ${places.length}곳(찾음 ${c.matched}, 데이터에 없음 ${c.not_listed})`,
        );
      } catch (e) {
        api.recordError(e);
        console.error("배리어프리 갱신 실패:", api.diagnostics().lastError);
        await wait(RETRY);
      }
    }
  })();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    wake?.();
    await task;
  };
}
module.exports = { startAccessibilityRefresh };
