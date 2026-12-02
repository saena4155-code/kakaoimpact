"use strict";
const network = require("./network");
const { publicExhibitionUrl } = require("./exhibition-url");

const labels = {
  current:/^(?:현재|진행\s*중인?|진행)\s*전시$/u,
  upcoming:/^(?:예정|앞으로\s*열릴)\s*전시$/u,
  past:/^(?:지난|종료|과거)\s*전시$/u,
  exhibitions:/^(?:전시(?:\s*(?:안내|목록|프로그램))?|기획전시|특별전시|전체\s*전시)$/u,
  notices:/^(?:공지사항|공지\s*사항)$/u,
  facility:/^(?:시설\s*안내|관람\s*안내)$/u,
  directions:/^(?:찾아)?오시는\s*길$|^위치\s*안내$/u,
  accessibility:/^(?:배리어\s*프리|장애인\s*편의시설|접근성\s*안내|편의시설\s*안내)$/u,
  social:/^(?:공식\s*)?(?:인스타그램|instagram|블로그|네이버\s*블로그)$/iu,
};
const lists = ["current","upcoming","past","exhibitions"];
const key = id => "verified_facility_pages:" + id;

function read(db,id) {
  try { return JSON.parse(db.get("SELECT value FROM meta WHERE key=?",[key(id)])?.value || "{}"); }
  catch { return {}; }
}

function listUrls(pages) {
  return [...new Set(lists.flatMap(kind => pages[kind]?.url || []))];
}

async function discover(db, facility, fetchDocument) {
  const previous = read(db,facility.id);
  const home = publicExhibitionUrl(facility.catalog_url || facility.official_url);
  if (!home) return previous;
  const host = new URL(home).hostname;
  if (/(?:^|\.)(?:instagram\.com|naver\.com|facebook\.com)$/iu.test(host)) return previous;
  const allowed = [host, host.startsWith("www.") ? host.slice(4) : "www." + host];
  const next = previous.homepage?.configuredUrl === home ? {...previous} : {};
  const load = url => fetchDocument(url,allowed);
  const root = await load(home);
  next.homepage = {url:root.url, configuredUrl:home, verifiedAt:new Date().toISOString()};
  const candidates = [...(root.labeledLinks || [])];
  if (host === "soma.kspo.or.kr")
    candidates.unshift({url:new URL("/dspy/display/curr/list",home).href,label:"현재 전시"});
  if (facility.catalog_list_url) candidates.unshift({url:facility.catalog_list_url,label:"전시 목록"});
  const checked = new Set();
  for (const [kind, pattern] of Object.entries(labels)) {
    if (next[kind]) continue;
    for (const link of candidates.filter(link => pattern.test(link.label)).slice(0,2)) {
      const url = publicExhibitionUrl(link.url);
      if (!url || url === root.url || checked.size >= 10) continue;
      const hostname = new URL(url).hostname;
      const social = kind === "social" && /^(?:www\.instagram\.com|instagram\.com|blog\.naver\.com)$/iu.test(hostname);
      if (!allowed.includes(hostname) && !social) continue;
      checked.add(url);
      try {
        const page = social ? await fetchDocument(url,[hostname]) : await load(url);
        if (!page || /로그인|접근\s*제한|페이지를 찾을 수 없/u.test((page.headings || [])[0] || "")) continue;
        if (page.url === root.url) continue;
        if (lists.includes(kind)) {
          const linked = new Set((page.labeledLinks || []).filter(item => item.label.length >= 5 &&
            allowed.includes(new URL(item.url).hostname) && /(?:detail|view|\/display\/\d+(?:$|[?#])|[?&](?:idx|id|exNo|seq)=)/iu.test(item.url)).map(item => item.url));
          if (linked.size < 2) continue;
        } else if (!social && !(page.headings || []).some(heading => pattern.test(heading.trim()))) continue;
        else if (social && !page.socialCaption && !(page.headings || []).length) continue;
        next[kind] = {url:page.url, verifiedAt:new Date().toISOString()};
        break;
      } catch {}
    }
  }
  db.run("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key(facility.id),JSON.stringify(next)]);
  return next;
}

module.exports = { discover, read, listUrls };
