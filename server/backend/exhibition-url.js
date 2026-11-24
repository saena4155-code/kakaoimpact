"use strict";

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

module.exports = { exhibitionUrl };
