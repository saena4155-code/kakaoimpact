"use strict";
const unavailableLinks = require("./unavailable-exhibition-links.json");
const confirmedPublisherDetails = {
  // Exact href of the MCST related-website button for this exhibition.
  "409792": "https://www.sfac.or.kr/participation/artsnet/qenre.do?pageIndex=10&mode=VIEW&priceGubun=&eduMstSeq=38107&searchKey=&searchVal=&seoulCmpgnYn=&eduGubunSel=B&searchGubun=&returnUrl=%2Fparticipation%2Fartsnet%2Fqenre.do",
};

function confirmedPublisherDetail(eventId, eventUrl) {
  const url = publicExhibitionUrl(eventUrl);
  if (url && /^(?:www\.)?mcst\.go\.kr$/u.test(new URL(url).hostname) && new URL(url).searchParams.get("pSeq") === "79006")
    return confirmedPublisherDetails["409792"];
  return eventId === "culture:409792" ? confirmedPublisherDetails["409792"] : "";
}

function isPublicExhibitionPortal(value) {
  return /^(?:www\.)?(?:culture\.seoul\.go\.kr|mcst\.go\.kr|culture\.go\.kr)$/iu.test(new URL(value).hostname);
}

function exhibitionUrl(value) {
  try {
    const url = new URL(String(value || "").replace(/&(?:amp|#0*38|#x0*26);/giu, "&"));
    if (!["http:", "https:"].includes(url.protocol)) return "";
    if (/^(?:www\.)?archivist\.kr$/iu.test(url.hostname) && url.pathname === "/exi" &&
        url.searchParams.get("m") === "gov" && /^\d+$/u.test(url.searchParams.get("i") || "")) {
      url.searchParams.set("m", "web");
    }
    return url.href;
  } catch {
    return "";
  }
}

function publicExhibitionUrl(value) {
  const href = exhibitionUrl(value);
  if (!href) return "";
  const url = new URL(href);
  if (url.username || url.password) return "";
  for (const name of [...url.searchParams.keys()]) {
    const normalized = name.toLowerCase().replace(/[-_]/g,"");
    if (["servicekey","apikey","accesskey","clientsecret","accesstoken","refreshtoken","idtoken","authorization","password","token","sessionid","email"].includes(normalized))
      url.searchParams.delete(name);
  }
  if (/^(?:www\.)?culture\.go\.kr$/iu.test(url.hostname) && /^\/cmmn\/error\.jsp$/iu.test(url.pathname)) return "";
  if (!/^(?:www\.)?archivist\.kr$/iu.test(url.hostname)) return url.href;
  if (url.pathname === "/exi" && url.searchParams.get("i") === "1793653275")
    return "https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pRo=462&pSeq=77547";
  return "";
}

function publicExhibitionDetailUrl(value) {
  const href = publicExhibitionUrl(value);
  if (!href) return "";
  const url = new URL(href);
  if (/^(?:www\.)?instagram\.com$/iu.test(url.hostname))
    return /^\/(?:p|reel|tv)\/[\w-]+\/?$/u.test(url.pathname) ? href : "";
  if (/^(?:www\.)?uac\.or\.kr$/iu.test(url.hostname) &&
      url.pathname === "/newuac/performance/performance_04D.php" &&
      /^\d+$/u.test(url.searchParams.get("EXB_CODE") || "")) {
    return "https://www.uac.or.kr/mobile/performance_2_D.php?MAINCODE=" + url.searchParams.get("EXB_CODE");
  }
  if (/^(?:www\.)?culture\.seoul\.go\.kr$/iu.test(url.hostname))
    return /\/cultureEvent\/view\.do$/iu.test(url.pathname) && /^\d+$/u.test(url.searchParams.get("cultcode") || "") ? href : "";
  if (/^(?:www\.)?mcst\.go\.kr$/iu.test(url.hostname))
    return /\/culture\/cultureView\.jsp$/iu.test(url.pathname) && /^\d+$/u.test(url.searchParams.get("pSeq") || "") ? href : "";
  if (/\/(?:login|signin|sso|auth)(?:[./_\-]|$)/iu.test(url.pathname) ||
      /(?:^|\.)(?:login|sso|auth)\./iu.test(url.hostname)) return "";
  if (/\/(?:boardList|exhibitList|lists?|index|main|home|landing)(?:\.[^/]+)?\/?$/iu.test(url.pathname) ||
      url.pathname === "/" || /(?:_lists?|BoardList)\.[^/]+$/iu.test(url.pathname)) return "";
  if (/^(?:www\.)?culture\.go\.kr$/iu.test(url.hostname) &&
      (!/^\d+$/u.test(url.searchParams.get("pblprfrSn") || "") || !/\/(?:oneCltInfoView|view)\.do$/iu.test(url.pathname))) return "";
  return href;
}

function unavailableExhibitionUrls(eventId) {
  return Object.hasOwn(unavailableLinks, eventId) ? unavailableLinks[eventId] : [];
}

module.exports = { exhibitionUrl, publicExhibitionUrl, publicExhibitionDetailUrl, unavailableExhibitionUrls,
  confirmedPublisherDetail, isPublicExhibitionPortal };
