"use strict";

// Public list entry points. Individual titles and detail URLs are discovered at runtime.
const profiles = {
  "museum.seoul.go.kr": ["/www/board/NR_boardList.do?bbsCd=1002"],
  "botanicpark.seoul.go.kr": [],
  "sema.seoul.go.kr": ["/kr/whatson/landing?whatsonMenuDivList=EX"],
  "sfac.or.kr": [],
  "nowonarts.kr": ["/channels/exhibition/programs"],
  "kf.or.kr": ["/kf/ru/list.do?ongoingAt=Y&mi=1659", "/archives/event/event_list.do?p_classification1=74"],
  "suma.suwon.go.kr": ["/exhi/current_list.do"],
};

function siteLists(roots) {
  return roots.flatMap(root => {
    const url = new URL(root);
    const paths = profiles[url.hostname.replace(/^www\./i, "")] || [];
    return paths.map(path => new URL(path, url.origin).href);
  });
}

function publicCardLinks(url, html, matches) {
  const base = new URL(url);
  const host = base.hostname.replace(/^www\./i, "");
  if (!["sema.seoul.go.kr","suma.suwon.go.kr"].includes(host)) return [];
  const $ = require("../../server/node_modules/cheerio").load(html);
  const paths = [];
  if (host === "sema.seoul.go.kr" && base.pathname === "/kr/whatson/landing") {
    $(".viewLink[data-whatson-menu-div=EX][data-idx]").each((_, card) => {
      const id = $(card).attr("data-idx");
      const labels = $(card).find("a,figcaption,h2,h3,h4,strong,p,span,em,b").toArray()
        .flatMap(el => [$(el).text().trim().replace(/\s+/gu, " "), ...$(el).text().split(/\n/u).map(line => line.trim())]);
      if (/^\d+$/u.test(id) && labels.some(matches))
        paths.push("/kr/whatson/exhibition/detail?acadmyEeNo=0&evtNo=0&exNo=" + id);
    });
  }
  if (host === "suma.suwon.go.kr" && /\/exhi\/[^/]*list\.do$/u.test(base.pathname)) {
    $("a[onclick]").each((_, anchor) => {
      if (!matches($(anchor).text().trim())) return;
      const path = $(anchor).attr("onclick").match(/^goUrl\(['"](\/exhi\/(?:current|schedule|past)_view\.do\?[\w=&%-]+)['"]\)/u)?.[1];
      if (path) paths.push(path);
    });
  }
  return [...new Set(paths)].slice(0, 2).map(path => new URL(path, base.origin).href);
}

module.exports = { siteLists, publicCardLinks };
