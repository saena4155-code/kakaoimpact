"use strict";

const labels = String.raw`출처(?:\s*URL)?|자료\s*제공|이미지\s*출처|문의(?:처|\s*전화(?:번호)?)?|전화(?:번호)?|연락처|대표\s*전화|TEL|PHONE|전시\s*기간|관람\s*시간|입장료|관람료|전시\s*장소|주소|홈페이지|오시는\s*길|주최|주관`;
const metadata = new RegExp(String.raw`(?:^|\s)(?:${labels})\s*[:：]\s*`, "iu");
const contact = /(?:^|\s)(?:(?:문의(?:처)?|전화(?:번호)?|연락처|대표\s*전화|TEL)\s*)?[（(]?(?:0\d{1,2}[-. )]\s*\d{3,4}[-. ]\d{4}|1[568]\d{2}-\d{4}|https?:\/\/\S+)(?=\s|$|[,.)])/iu;
const metadataLine = /^(?:출처|자료\s*제공|이미지\s*출처)(?=\s|[:：]|$)|^(?:관람\s*안내|전시\s*정보|오시는\s*길|목록|공유하기)\s*$/u;
const trailingCredit = /(?<=[.!?。])\s+(?:출처|자료\s*제공|이미지\s*출처)\s+/u;

function cleanExhibitionDescription(value) {
  return String(value || "").split(/\r?\n/u).map((line) => {
    if (metadataLine.test(line.trim())) return "";
    const cuts = [line.search(metadata), line.search(contact), line.search(trailingCredit)].filter((index) => index >= 0);
    return (cuts.length ? line.slice(0, Math.min(...cuts)) : line).trim();
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

module.exports = { cleanExhibitionDescription };
