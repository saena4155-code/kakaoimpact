const { matchFacility, normalize } = require("../../server/backend/accessibility-api");
const { regionKey } = require("../../server/backend/regions");
const rows = require("./museum-websites.json");

const facilities = rows.map(([region, name, road, lot, url]) =>
  ({ region, 시설명: name, 도로명주소: road, 지번주소: lot, url }),
);

function museumWebsites(fields) {
  const region = regionKey(fields.region?.value);
  const venue = String(fields.venue?.value || "");
  const name = normalize(venue);
  if (region === "서울" && name === "국립중앙박물관") return [
    "https://www.museum.go.kr/MUSEUM/contents/M0202010000.do",
    "https://www.museum.go.kr/MUSEUM/contents/M0202020000.do?menuId=upcomming",
  ];
  if (["서울", "경기"].includes(region) && /^국립현대미술관(?:(?:서울|과천|덕수궁)(?:관)?)?$/u.test(name)) return [
    "https://www.mmca.go.kr/exhibitions/progressList.do?menuId=1010000000",
    "https://m.mmca.go.kr/exhibitions/pastProgressList.do",
  ];
  const facility = matchFacility(venue, fields.address?.value, facilities.filter((row) => row.region === region));
  return facility ? [facility.url] : [];
}

module.exports = { museumWebsites };
