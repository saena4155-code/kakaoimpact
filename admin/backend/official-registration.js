"use strict";
const network = require("../../server/backend/network");
const { ident } = require("../../server/backend/core");
const { todayKST } = require("../../server/backend/http");
const { isSupportedExhibition } = require("../../server/backend/regions");
const { exhibitionUrl } = require("../../server/backend/exhibition-url");
const { recordExternal, explicitExhibitionStatus, sourceAlias } = require("../../server/backend/seoul-portal");
const { extractPeriod, extractFacts, pageIntroduction } = require("./naver-auto");
const { museumWebsites } = require("./museum-websites");
const { classify } = require("../../server/backend/api-policy");

const key = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const host = (u) => new URL(u).hostname.replace(/^www\./iu,"");
const detailLink = (u) => /\/exhibitions?\/(?:view\/)?[\w-]+|\/dspy\/display\/\d+|[?&](?:exhiSpThemId|bmode|wr_id|EXB_CODE|exhbtnSn|planExhibitionIdx)=/iu.test(u) &&
  !/\/exhibitions?\/(?:current|past|upcoming|list)(?:[/?#]|$)/iu.test(u);
const excluded = /대관\s*(?:공고|신청|모집)|(?:해설|워크숍|강좌|교육\s*프로그램|공연)\s*안내/u;

async function syncOfficialListings(db, { read = network.document, onOriginalChanged } = {}) {
  const today = todayKST();
  const report = { lists:0, candidates:0, added:0, matched:0, ambiguous:0, skipped:0, failed:0, filled:{}, regions:{} };
  const sources = db.all("SELECT name,api_address,catalog_region,catalog_url,catalog_list_url FROM institutions WHERE catalog_region IS NOT NULL")
    .flatMap((venue) => {
      const registered = /^(?:국립중앙박물관|국립현대미술관(?:\s*(?:서울|과천|덕수궁))?)$/u.test(venue.name)
        ? museumWebsites({ venue:{value:venue.name}, region:{value:venue.catalog_region}, address:{value:venue.api_address} }) : [];
      const soma = /^(?:소마미술관)\s*[12]관$/u.test(venue.name) ? ["https://soma.kspo.or.kr/dspy/display/list"] : [];
      return [...new Set([venue.catalog_list_url,...registered,...soma].filter(Boolean))].map((url)=>({venue,url}));
    });
  const cache = new Map();
  let inspected = 0;
  let retryError;
  const failure = (error, regional) => {
    report.failed++;
    regional.failed++;
    if (["transient","rate_limit"].includes(classify(error).type)) retryError ||= error;
  };
  const load = (url) => {
    if (!cache.has(url)) cache.set(url,read(url,[host(url),"www."+host(url)],{includeDetails:true}));
    return cache.get(url);
  };
  for (const {venue,url} of sources) {
    const regional = report.regions[venue.catalog_region] ||= {lists:0, read:0, candidates:0, failed:0};
    regional.lists++;
    report.lists++;
    try {
      const page = await load(url);
      regional.read++;
      const candidates = [...new Map((page.labeledLinks || []).filter((l) =>
        host(l.url)===host(page.url) && detailLink(l.url) && !excluded.test(l.label)).map(l=>[l.url,l])).values()].slice(0,25);
      report.candidates += candidates.length;
      regional.candidates += candidates.length;
      if (!candidates.length) inspected++;
      for (const link of candidates) {
        try {
          const doc = await load(link.url);
          inspected++;
          const area = key(venue.name);
          const label = key(link.label);
          const named = (doc.exhibitionNames || []).map(s=>String(s).trim()).filter(s=>key(s).length>=4 && !excluded.test(s));
          const knownUrl = db.get("SELECT 1 FROM gw_external_event_links WHERE provider='official_website' AND source_key=?",
            [sourceAlias(link.url)]) || db.get("SELECT 1 FROM gw_source_facts WHERE field='official_website' AND value=?",[link.url]);
          const title = (knownUrl && named.length === 1 ? named[0] : "") || [...named,...(doc.headings||[])]
            .map(s=>String(s).trim())
            .filter((s)=>key(s).length>=4 && label.includes(key(s)) && !excluded.test(s))
            .sort((a,b)=>b.length-a.length)[0];
          const status = explicitExhibitionStatus(doc.exhibitionStatus);
          const period = extractPeriod("전시기간 " + (doc.exhibitionPeriod || "")) || extractPeriod(doc.text);
          if (!title || ((!period || period.end<today && !knownUrl) && status !== "cancelled") || !area || !key(doc.text).includes(area) ||
            !isSupportedExhibition(venue.catalog_region,"전시",title)) { report.skipped++;continue; }
          const facts = extractFacts(doc.text,{},doc);
          const description = pageIntroduction(doc,title,(s)=>key(s)===key(title));
          const listedVenue = doc.exhibitionVenue?.trim();
          const updatedVenue = /^(?:제?\s*\d+\s*)?(?:기획|상설)?\s*전시실(?:\s*\d+)?$/u.test(listedVenue || "") ?
            venue.name + " " + listedVenue : listedVenue || venue.name;
          const image = doc.poster && URL.canParse(doc.poster,doc.url) ? exhibitionUrl(new URL(doc.poster,doc.url).href) : "";
          const values = { title,venue:updatedVenue,address:facts.address || (key(updatedVenue)===area ? venue.api_address : ""),
            region:venue.catalog_region,genre:"전시",...period,exhibitionStatus:status,closed:doc.exhibitionClosed,
            phone:facts.phone,price:facts.price,hours:facts.hours,image,
            description:description.length>=30?description:"" };
          const result=recordExternal(db,"official:"+ident([title,venue.name,period?.start].map(key).join("|")),
            doc.url,values,"official_website",link.url);
          report[result.status]++;
          for(const field of result.changed)report.filled[field]=(report.filled[field]||0)+1;
          if (result.changed.includes("description")) onOriginalChanged?.(result.id);
        } catch (error) { failure(error, regional); }
      }
    } catch (error) { failure(error, regional); }
  }
  if (!inspected && retryError) {
    retryError.collectionRegions = report.regions;
    throw retryError;
  }
  require("../../server/backend/exhibition-duplicates").reconcile(db);
  return report;
}

module.exports={syncOfficialListings};
