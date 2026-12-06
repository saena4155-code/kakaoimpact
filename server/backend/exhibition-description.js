"use strict";

const admissionLabels = String.raw`(?:관람|입장|이용)\s*(?:료|요금|비용)|티켓\s*가격|요금|비용|가격`;
const contactLabels = String.raw`(?:관람|전시|관련)\s*문의|문의(?:\s*처|\s*전화(?:\s*번호)?)?|전화(?:\s*번호)?|연락처|TEL|PHONE`;
const labels = String.raw`출처(?:\s*URL)?|자료\s*(?:제공|출처)|이미지\s*출처|${contactLabels}|대표\s*전화|전시\s*(?:제목|명|기간|장소)|(?:관람|운영|개관)\s*시간|${admissionLabels}|주소|홈페이지|오시는\s*길|주최|주관`;
const metadata = new RegExp(String.raw`(?:^|\s)(?:${labels})\s*[:：]\s*`, "iu");
const contact = /(?:^|\s)(?:(?:문의(?:처)?|전화(?:번호)?|연락처|대표\s*전화|TEL)\s*)?[（(]?(?:0\d{1,2}[-. )]\s*\d{3,4}[-. ]\d{4}|1[568]\d{2}-\d{4}|https?:\/\/\S+)(?=\s|$|[,.)])/iu;
const metadataLine = /^(?:출처|자료\s*제공|이미지\s*출처)(?=\s|[:：]|$)|^(?:관람\s*안내|전시\s*정보|오시는\s*길|목록|공유하기)\s*$/u;
const trailingCredit = /(?<=[.!?。])\s+(?:출처|자료\s*제공|이미지\s*출처)\s+/u;
const siteTail = /^(?:전체\s*댓글\s*(?:\(\s*\d+\s*\)|\d+)?\s*$|(?:댓글|comments?)\s*(?:\(\s*\d+\s*\)|\d+|쓰기|달기|작성(?:하기)?|목록|보기|남기기)?\s*$|댓글을\s*(?:입력|남겨|작성)|로그인\s*후\s*댓글|별점\s*평가\s*및\s*댓글\s*달기|©\s*(?:Ministry of Culture|문화체육관광부)|All rights reserved\.?\s*$)/iu;
const shareToken = String.raw`(?:페이스북|facebook|트위터|twitter|엑스|카카오\s*톡|카카오\s*스토리|kakao(?:talk|story)?|네이버\s*(?:블로그|밴드)?|밴드|band|인스타그램|instagram|유튜브|youtube|라인|line|핀터레스트|pinterest|(?:링크|URL|주소)\s*복사|공유(?:\s*하기)?|SNS\s*공유|스크랩|인쇄(?:\s*하기)?|프린트|좋아요|싫어요|추천|신고(?:\s*하기)?|닫기)`;
const shareLine = new RegExp(String.raw`^(?:${shareToken}[\s,|/·ㆍ]*)+$`, "iu");
const siteCopy = /^(?:(?:프로그램|공간)\s*소개\s*$|해당\s*공연\s*[·ㆍ/]\s*전시\s*프로그램은\s*주최자.*변경될\s*수\s*있습니다[.!]?\s*$|더\s*보기\s*$)/u;
const visitorNotice = /^(?:[※*•]\s*)?(?:(?:관람료|입장료|주차|예약)(?:는|은|를|을|\s*안내|\s*[:：])|(?:이동이나|이동\s*또는)\s*관람에\s*도움이\s*필요하시면)/u;
const navigation = /기관\s*소개\s+관람\s*안내\s+단체\s*관람\s+오시는\s*길|검색\s+회원\s*가입\s+로그인\s+(?:KR|EN)/iu;
const pageChrome = /뒤로\s*가기\s+메뉴\s+전시와\s*프로그램|URL\s*주소\s*복사\s+관심\s*있어요\s+바로\s*가기|조회\s*수\s*\d+\s+추가\s*입력\s+행사\s*기간|기부\s*심의\s+[^\n>]{2,30}\s*>\s*문화\s*사업/u;
const introHeading = /[■◆●]\s*전시\s*(?:소개|설명|내용)\s*[:：]?\s*|(?:^|\n)\s*전시\s*(?:소개|설명|내용)\s*[:：\n]\s*/u;
const guideWithTitle = /전시\s*안내\s+\*[^\n]{0,300}?(?=[《〈][^》〉\n]{2,150}[》〉]\s*(?:은|는)\s)/u;
const nextSection = /[■◆●]\s*(?:작품\s*소개|작가\s*소개|전시\s*개요|갤러리)\s*|[○●◆]\s*전시\s*연계\s*프로그램\s*안내|\s+더\s*보기\s+음성\s*안내|\s+주요\s*작품\s+슬라이드/u;
const introStart = /(?:^|\s)(?:이번\s*전시|이\s+전시|본\s+전시)(?:는|에서는|에서|가|를)(?=\s|$)/u;
const inlineTail = /(?:^|\s)(?:공동\s*주최\s*[·ㆍ/]\s*주관|공식\s*후원|개막식(?=\s+20\d{2}년)|전체\s*댓글\s*\(\s*\d+\s*\)|별점\s*평가\s*및\s*댓글\s*달기|개인정보\s*처리\s*방침|COPYRIGHT\s*©|All rights reserved)(?=\s|$|[:：.])/iu;
const licenseNotice = /(^|\n[ \t]*|[.!?。][ \t]+)(?:[\p{L}\p{N}· \t]{1,45}(?:이|가)\s*보유한\s*)?본\s*저작물은\s*[^\n]{0,60}?공공누리[^\n]{0,80}?조건에\s*따라\s*이용할\s*수\s*있습니다[.!。]?/gu;
const visitorSection = /(?:^|\n|[.!?。]\s+|\s+[▶◆■●]\s*)(?:[▶◆■●]\s*)?(?:예매\s*링크\s*바로\s*가기|입장권\s*예매\s*정보(?:를)?|입장권\s*예매(?=\s*[:：]|\s*\()|관람\s*(?:안내|정보)(?=\s*[:：\n]|\s*$)|전시\s*정보(?=\s*(?:[:：\n]|[-•]\s*전시\s*명)))(?=\s|[:：(.]|$)/u;
const calendarDate = String.raw`20\d{2}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?\s*\(\s*[월화수목금토일]\s*\)`;
const calendarRows = new RegExp(String.raw`(?:${calendarDate}\s*(?:\d{1,2}:\d{2}\s*|[~～–—-]\s*)?){3,}`, "u");
const logisticsHeading = /^(?:[▪■◆●•※-]\s*)?(?:행사\s*개요|전시\s*개요|안내\s*사항|유의\s*사항|문의\s*처|문의|하단\s*메뉴|관람\s*안내|전시\s*정보|오시는\s*길|목록)(?=\s*[:：]|\s*$)/u;
const footer = /^(?:kakao|facebook|youtube|instagram|naver\s*blog|당근마켓|개인정보\s*처리\s*방침)\s*$|^(?:사업자\s*등록\s*번호|대표\s*전화\s*번호)\s*[:：]|^COPYRIGHT\b/iu;
const inlineLogistics = /([.!?。])\s+(?:안내\s*사항\s+문의\s*처|하단\s*메뉴\s|COPYRIGHT\s)/iu;
const transportTail = /(?:^|\r?\n)[ \t]*(?:[▪■◆●•▶※-][ \t]*)?(?:위치\s*및\s*교통\s*안내|주변\s*관광지|교통편\s*안내|위치\s*안내)(?=[ \t]*(?:[:：]|\r?\n|$))|\s+(?:위치\s*및\s*교통\s*안내|주변\s*관광지|교통편\s*안내|위치\s*안내)(?=\s+(?:주변\s*관광지|위치\s*안내|관광\s*(?:명소|음식|쇼핑)|카카오\s*맵|스마트\s*서울\s*맵|지하철|버스(?:\s*정거장)?)(?:\s|$))/u;
const namedVisitorSection = /(?:^|\r?\n|(?<=[.!?。])[ \t]+)[ \t]*(?:[▪■◆●•▶※-][ \t]*)?[\p{L}\p{N}·() -]{1,36}?[ \t]+관람[ \t]*안내(?=[ \t]*(?:[:：]|\r?\n|$)|[ \t]+(?:오전|오후|매주|휴관|입장\s*마감|(?:관람|운영|개관)\s*시간|\d{1,2}:\d{2}))/u;
const homepageNotice = /(^|\n[ \t]*|[.!?。！？][ \t]*)(?:[※*•]\s*)?(?:해당\s*)?(?:행사|공연|전시)\s*(?:상세\s*(?:정보|내용)|자세한\s*(?:정보|내용))\s*(?:는|은)\s*상단\s*(?:의)?\s*['"‘’“”「」]?\s*홈페이지\s*바로\s*가기\s*['"‘’“”「」]?\s*(?:에서|를|을)?\s*(?:참고|확인)(?:해\s*주시기\s*바랍니다|해\s*주세요|\s*부탁\s*드립니다|\s*바랍니다)[.!。！？]*/gu;
const websiteDirection = /(^|\n[ \t]*|[.!?。！？][ \t]*)(?:[※*•]\s*)?(?:(?:해당\s*)?(?:행사|공연|전시|관람)\s*)?(?:자세한|상세한?|세부)\s*(?:정보|내용|사항)\s*(?:는|은)\s*(?:(?:상단|하단|아래|위)\s*(?:의)?\s*)?(?:(?:전시장|주최\s*기관|공식)\s*)?['"‘’“”「」]?\s*(?:홈페이지(?:\s*바로\s*가기)?|바로\s*가기)\s*['"‘’“”「」]?\s*(?:링크\s*)?(?:에서|를\s*통해|을\s*통해|를|을)?\s*(?:확인|참고|참조)\s*(?:해\s*주세요|하시기\s*바랍니다|하실\s*수\s*있습니다|하여\s*주시기\s*바랍니다|해\s*주시기\s*바랍니다|부탁\s*드립니다|바랍니다)[.!。！？]*/gu;
const programLinksNotice = /(^|\n[ \t]*|[.!?。！？][ \t]+)(?:※\s*)?프로그램\s*설명\s*및\s*오시는\s*길\s*등\s*세부\s*사항[은는]\s*(?:아래|상단)의?\s*홈페이지\s*및\s*인스타그램[을를]\s*참고(?:하여|해)\s*주시기\s*바랍니다[.!。！？]*/gu;
const appendixHeading = /(?:^|\n[ \t]*|[ \t]+(?=[■◆●▪▶]))(?:[■◆●▪▶][ \t]*)?(?:(?:전시|행사|관람|운영)[ \t]*일정|관련[ \t]*(?:사이트|홈페이지|링크)[ \t]*안내)(?=[ \t]*(?:[:：\n]|$)|[ \t]+(?:전[ \t]*시[ \t]*명|전시[ \t]*운영|전시[ \t]*기간|주최[ \t]*기관)[ \t]*[:：])/u;

function stripExhibitionHomepageNotices(value) {
  return String(value || "").replace(homepageNotice, "$1").replace(websiteDirection, "$1").replace(programLinksNotice, "$1");
}

function stripExhibitionAppendix(value) {
  const text = stripExhibitionHomepageNotices(value);
  const boundary = text.search(appendixHeading);
  return boundary > 0 && text.slice(0, boundary).trim() ? text.slice(0, boundary) : text;
}

function cleanExhibitionDescription(value) {
  let text = stripExhibitionAppendix(value).replace(licenseNotice, "$1");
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
  const tails = [inlineTail, visitorSection, calendarRows, transportTail, namedVisitorSection]
    .map((pattern) => text.search(pattern)).filter((index) => index >= 0);
  if (tails.length) {
    const end = Math.min(...tails);
    const prefix = text.slice(0, end);
    // A section marker can follow the full stop of the last sentence.
    text = /[.!?。]/u.test(text.charAt(end)) ? prefix + text.charAt(end) : prefix;
  }
  const description = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    const inline = inlineLogistics.exec(line);
    if (inline) {
      description.push(line.slice(0, inline.index + 1));
      break;
    }
    if (siteTail.test(line) || logisticsHeading.test(line) || footer.test(line)) break;
    if (metadataLine.test(line) || siteCopy.test(line) || visitorNotice.test(line) || shareLine.test(line)) continue;
    const cuts = [line.search(metadata), line.search(contact), line.search(trailingCredit)].filter((index) => index >= 0);
    description.push((cuts.length ? line.slice(0, Math.min(...cuts)) : line).trim());
  }
  return description.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

module.exports = { cleanExhibitionDescription, logisticsHeading, admissionLabels, contactLabels };
