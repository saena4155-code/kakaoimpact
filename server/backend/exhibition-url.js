"use strict";
const unavailableLinks = require("./unavailable-exhibition-links.json");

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
  if (/^(?:www\.)?culture\.go\.kr$/iu.test(url.hostname) && /^\/cmmn\/error\.jsp$/iu.test(url.pathname)) return "";
  if (!/^(?:www\.)?archivist\.kr$/iu.test(url.hostname)) return href;
  if (url.pathname === "/exi" && url.searchParams.get("i") === "1793653275")
    return "https://www.mcst.go.kr/site/s_culture/culture/cultureView.jsp?pRo=462&pSeq=77547";
  return "";
}

function publicExhibitionDetailUrl(value) {
  const href = publicExhibitionUrl(value);
  if (!href) return "";
  const url = new URL(href);
  if (/^(?:www\.)?culture\.go\.kr$/iu.test(url.hostname) &&
      (!/^\d+$/u.test(url.searchParams.get("pblprfrSn") || "") || !/\/(?:oneCltInfoView|view)\.do$/iu.test(url.pathname))) return "";
  return href;
}

function unavailableExhibitionUrls(eventId) {
  return Object.hasOwn(unavailableLinks, eventId) ? unavailableLinks[eventId] : [];
}

module.exports = { exhibitionUrl, publicExhibitionUrl, publicExhibitionDetailUrl, unavailableExhibitionUrls };
