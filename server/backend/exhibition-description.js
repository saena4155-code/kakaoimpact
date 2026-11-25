"use strict";

const labels = String.raw`출처(?:\s*URL)?|자료\s*제공|이미지\s*출처|문의(?:처|\s*전화(?:번호)?)?|전화(?:번호)?|연락처|대표\s*전화|TEL|PHONE|전시\s*기간|관람\s*시간|입장료|관람료|전시\s*장소|주소|홈페이지|오시는\s*길|주최|주관`;
const metadata = new RegExp(String.raw`(?:^|\s)(?:${labels})\s*[:：]\s*`, "iu");
const contact = /(?:^|\s)(?:(?:문의(?:처)?|전화(?:번호)?|연락처|대표\s*전화|TEL)\s*)?[（(]?(?:0\d{1,2}[-. )]\s*\d{3,4}[-. ]\d{4}|1[568]\d{2}-\d{4}|https?:\/\/\S+)(?=\s|$|[,.)])/iu;
const metadataLine = /^(?:출처|자료\s*제공|이미지\s*출처)(?=\s|[:：]|$)|^(?:관람\s*안내|전시\s*정보|오시는\s*길|목록|공유하기)\s*$/u;
const trailingCredit = /(?<=[.!?。])\s+(?:출처|자료\s*제공|이미지\s*출처)\s+/u;
const siteTail = /^(?:전체\s*댓글\s*(?:\(\s*\d+\s*\)|\d+)?\s*$|별점\s*평가\s*및\s*댓글\s*달기|©\s*(?:Ministry of Culture|문화체육관광부)|All rights reserved\.?\s*$)/iu;
const siteCopy = /^(?:(?:프로그램|공간)\s*소개\s*$|해당\s*공연\s*[·ㆍ/]\s*전시\s*프로그램은\s*주최자.*변경될\s*수\s*있습니다[.!]?\s*$|더\s*보기\s*$)/u;
const visitorNotice = /^(?:[※*•]\s*)?(?:(?:관람료|입장료|주차|예약)(?:는|은|를|을|\s*안내|\s*[:：])|(?:이동이나|이동\s*또는)\s*관람에\s*도움이\s*필요하시면)/u;
const navigation = /기관\s*소개\s+관람\s*안내\s+단체\s*관람\s+오시는\s*길|검색\s+회원\s*가입\s+로그인\s+(?:KR|EN)/iu;
const pageChrome = /뒤로\s*가기\s+메뉴\s+전시와\s*프로그램|URL\s*주소\s*복사\s+관심\s*있어요\s+바로\s*가기|조회\s*수\s*\d+\s+추가\s*입력\s+행사\s*기간|기부\s*심의\s+[^\n>]{2,30}\s*>\s*문화\s*사업/u;
const introHeading = /[■◆●]\s*전시\s*(?:소개|설명|내용)\s*[:：]?\s*|(?:^|\n)\s*전시\s*(?:소개|설명|내용)\s*[:：\n]\s*/u;
const guideWithTitle = /전시\s*안내\s+\*[^\n]{0,300}?(?=[《〈][^》〉\n]{2,150}[》〉]\s*(?:은|는)\s)/u;
const nextSection = /[■◆●]\s*(?:작품\s*소개|작가\s*소개|전시\s*개요|갤러리)\s*|[○●◆]\s*전시\s*연계\s*프로그램\s*안내|\s+더\s*보기\s+음성\s*안내|\s+주요\s*작품\s+슬라이드/u;
const introStart = /(?:^|\s)(?:이번\s*전시|이\s+전시|본\s+전시)(?:는|에서는|에서|가|를)(?=\s|$)/u;
const inlineTail = /(?:^|\s)(?:공동\s*주최\s*[·ㆍ/]\s*주관|공식\s*후원|개막식(?=\s+20\d{2}년)|전체\s*댓글\s*\(\s*\d+\s*\)|별점\s*평가\s*및\s*댓글\s*달기|개인정보\s*처리\s*방침|COPYRIGHT\s*©|All rights reserved)(?=\s|$|[:：.])/iu;
const visitorSection = /(?:^|\n|[.!?。]\s+|\s+[▶◆■●]\s*)(?:[▶◆■●]\s*)?(?:예매\s*링크\s*바로\s*가기|입장권\s*예매\s*정보(?:를)?|입장권\s*예매(?=\s*[:：]|\s*\()|관람\s*(?:안내|정보)(?=\s*[:：\n]|\s*$)|전시\s*정보(?=\s*(?:[:：\n]|[-•]\s*전시\s*명)))(?=\s|[:：(.]|$)/u;
const calendarDate = String.raw`20\d{2}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?\s*\(\s*[월화수목금토일]\s*\)`;
const calendarRows = new RegExp(String.raw`(?:${calendarDate}\s*(?:\d{1,2}:\d{2}\s*|[~～–—-]\s*)?){3,}`, "u");

function cleanExhibitionDescription(value) {
  let text = String(value || "");
  if (pageChrome.test(text)) {
    const start = introHeading.exec(text) || guideWithTitle.exec(text);
    if (!start) return "";
    text = text.slice(start.index + start[0].length);
    const end = nextSection.exec(text);
    if (end) text = text.slice(0, end.index);
    if (text.trim().length < 30 || pageChrome.test(text)) return "";
  }
  const menu = navigation.exec(text);
  if (menu) {
    const body = text.slice(menu.index + menu[0].length);
    const start = introStart.exec(body);
    if (!start) return "";
    text = body.slice(start.index);
  }
  const tails = [text.search(inlineTail), text.search(visitorSection), text.search(calendarRows)].filter((index) => index >= 0);
  if (tails.length) {
    const end = Math.min(...tails);
    const prefix = text.slice(0, end);
    // A section marker can follow the full stop of the last sentence.
    text = /[.!?。]/u.test(text.charAt(end)) ? prefix + text.charAt(end) : prefix;
  }
  const description = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (siteTail.test(line)) break;
    if (metadataLine.test(line) || siteCopy.test(line) || visitorNotice.test(line)) continue;
    const cuts = [line.search(metadata), line.search(contact), line.search(trailingCredit)].filter((index) => index >= 0);
    description.push((cuts.length ? line.slice(0, Math.min(...cuts)) : line).trim());
  }
  return description.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

module.exports = { cleanExhibitionDescription };
