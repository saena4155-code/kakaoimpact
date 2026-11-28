// Canonical region keys; unknown values are preserved rather than guessed.
const groups = {
  서울: ["서울", "서울시", "서울특별시"],
  부산: ["부산", "부산시", "부산광역시"],
  대구: ["대구", "대구시", "대구광역시"],
  인천: ["인천", "인천시", "인천광역시"],
  광주: ["광주", "광주시", "광주광역시"],
  대전: ["대전", "대전시", "대전광역시"],
  울산: ["울산", "울산시", "울산광역시"],
  세종: ["세종", "세종시", "세종특별자치시"],
  경기: ["경기", "경기도"],
  강원: ["강원", "강원도", "강원특별자치도"],
  충북: ["충북", "충청북도"],
  충남: ["충남", "충청남도"],
  전북: ["전북", "전라북도", "전북특별자치도"],
  전남: ["전남", "전라남도"],
  경북: ["경북", "경상북도"],
  경남: ["경남", "경상남도"],
  제주: ["제주", "제주도", "제주특별자치도"],
};
function regionKey(value) {
  const s = String(value || "").trim();
  return Object.keys(groups).find((k) => groups[k].includes(s)) || s;
}
const exhibitionRegions = ["서울", "경기"];

function isSupportedExhibition(region, genre, title = "") {
  if (/^\s*(?:상세\s*보기|상세\s*정보|전시\s*안내)\s*$/u.test(String(title))) return false;
  if (/대관\s*(?:공고|모집|신청\s*안내)|대관\s*공간\s*모집/u.test(String(title))) return false;
  return exhibitionRegions.includes(regionKey(region)) && String(genre || "").trim() === "전시";
}

module.exports = { regionKey, exhibitionRegions, isSupportedExhibition };
