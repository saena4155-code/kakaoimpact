"use strict";
const { createBrowserCollector, channelOf } = require("./browser-collection");
const naver = require("./naver-search");
const { browserInput } = require("./naver-auto");
const network = require("../../server/backend/network");
const { createEvents } = require("../../server/backend/events");
const { cleanExhibitionDescription } = require("../../server/backend/exhibition-description");
const { publicCardLinks } = require("./exhibition-site-profiles");

const pilotIds = [
  "seoul:160283", "seoul:158400", "seoul:159701", "seoul:159582", "seoul:160106",
  "seoul:159889", "culture:409453", "culture:409438", "culture:409456", "culture:409455",
];

async function runBrowserPilot(core, { ids = pilotIds, ocr = false, freshSearch = false, onResult = () => {} } = {}) {
  if (ids.length > 10) throw Error("브라우저 검증은 한 번에 최대 10개 전시까지 실행할 수 있어요.");
  const { db } = core;
  if (freshSearch && !db.tx) throw Error("새 네이버 검색은 호출량을 기록할 수 있는 관리자 검색 경로를 사용해 주세요.");
  const events = createEvents(db);
  const browser = createBrowserCollector();
  const documents = new Map();
  const cardPages = new Map();
  const results = [];
  let searchBudget = freshSearch ? Math.min(10, Math.max(0, naver.dailyLimit - naver.usageToday(db))) : 0;
  const get = (eventId, field) => db.get("SELECT value FROM gw_source_facts WHERE event_id=? AND field=?", [eventId, field])?.value;
  const checkHtml = async (url) => {
    if (!url) return { reason:"no_direct_candidate" };
    if (!documents.has(url)) {
      documents.set(url, Promise.resolve().then(() => {
        const host = new URL(network.urlcheck(url)).hostname;
        return network.document(url, [host, host.startsWith("www.") ? host.slice(4) : "www." + host], { includeDetails:true });
      }).then(doc => ({ doc })).catch(e => ({ reason:e.message })));
    }
    return documents.get(url);
  };
  try {
    for (const id of ids) {
      const row = db.get("SELECT fields FROM events WHERE id=?", [id]);
      if (!row) {
        results.push({ id, status:"event_not_found" });
        onResult(results.at(-1));
        continue;
      }
      const fields = JSON.parse(row.fields);
      const baseline = events.easySource(id);
      const cache = naver.cacheState(db,id,fields);
      const search = cache.valid && cache.row.status === "ok" ? cache.row : null;
      const original = get(id, "seoul_culture_portal");
      const portalDoc = original && !get(id, "portal_homepage") ? (await checkHtml(original)).doc : null;
      const links = portalDoc?.labeledLinks?.filter(({ label, url }) =>
        /^홈페이지\s*바로\s*가기(?:\s+홈페이지\s*바로\s*가기)?(?:\s*새\s*창\s*열림)?$/u.test(label) &&
        new URL(url).hostname !== "culture.seoul.go.kr") || [];
      const portalHomepage = get(id, "portal_homepage") || (links.length === 1 ? links[0].url : "");
      const input = browserInput(db, id, fields, search ? JSON.parse(search.candidates).map(x => x.url) : [], portalHomepage);
      const cardCandidates = [];
      for (const list of input.listUrls.filter(url => new URL(url).hostname === "sema.seoul.go.kr").slice(0, 1)) {
        if (!cardPages.has(list))
          cardPages.set(list, network.request(list,{hosts:["sema.seoul.go.kr"],limit:2500000,timeout:10000}).catch(() => null));
        const document = await cardPages.get(list);
        if (document)
          cardCandidates.push(...publicCardLinks(document.url,document.raw.toString("utf8"),input.titleLabelMatches));
      }
      const official = input.roots[0] || "";
      const eventUrl = fields.eventUrl?.value || "";
      const direct = portalHomepage || (eventUrl && eventUrl !== original && !/culture\.seoul\.go\.kr|culture\.go\.kr/u.test(eventUrl) ? eventUrl : "");
      const html = await checkHtml(direct);
      const htmlMatched = !!html.doc && input.matches(html.doc) && !!input.introduction(html.doc);
      const reason = html.reason === "HOST_NOT_APPROVED" ? "redirect_outside_official_host" :
        html.reason || (htmlMatched ? "html_intro_present" : "html_detail_or_intro_unconfirmed");
      let scanned = await browser.collect({
        ...input,
        candidateUrls: [...new Set([...cardCandidates, ...(direct ? [direct] : []), ...input.candidateUrls])],
      });
      let searchStatus = "not_needed", secondTrace;
      if (!scanned.detailUrl && !scanned.description && searchBudget > 0) {
        searchBudget--;
        try {
          const { candidates } = await naver.searchEvent(db,id,fields,{force:true});
          const second = browserInput(db,id,fields,candidates.map(candidate => candidate.url),portalHomepage);
          searchStatus = second.candidateUrls.some(url => url !== portalHomepage) ? "official_candidates" : "no_additional_official_candidates";
          if (searchStatus === "official_candidates") {
            const followup = await browser.collect(second);
            secondTrace = followup.trace;
            if (followup.detailUrl || followup.description) scanned = { ...followup, trace:scanned.trace };
          }
        } catch (error) { searchStatus = /^(?:NAVER_NOT_CONFIGURED|HTTP_\d+)$/u.test(error.message) ? error.message : "search_request_failed"; }
      }
      const staticSocial = direct === portalHomepage && direct && channelOf(direct) !== "website" &&
        htmlMatched && html.doc.socialCaption ? cleanExhibitionDescription(input.introduction(html.doc)) : "";
      let imageText = "", ocrStatus = scanned.status === "image_review" ? "not_run" : "not_needed";
      if (ocr && scanned.status === "image_review" && scanned.imageCandidates?.length) {
        try {
          const host = new URL(scanned.sourceUrl).hostname;
          const image = scanned.imageCandidates.find(url => {
            try { return new URL(network.urlcheck(url)).hostname === host; } catch { return false; }
          });
          if (image) {
            const { raw, type } = await network.request(image, { hosts:[host], limit:2500000, timeout:10000 });
            const format = type.split(";")[0];
            if (!/^image\/(?:png|jpeg|webp)$/i.test(format)) throw Error("IMAGE_TYPE_UNSUPPORTED");
            const { createAI } = require("../../server/backend/ai");
            imageText = cleanExhibitionDescription(await createAI(core).transcribeExhibitionImage(raw, format));
            ocrStatus = imageText.length >= 30 ? "review_candidate" : "no_readable_intro";
          } else ocrStatus = "no_approved_image";
        } catch { ocrStatus = "image_request_failed"; }
      }
      const report = {
        id, title:fields.title?.value || "", venue:fields.venue?.value || "", official,
        listing:scanned.listing || input.listUrls[0] || "", html:reason, browser:scanned.status,
        navigation:scanned.usedPost ? "browser_post" : scanned.clickedTitle ? "title_click" : "browser_get_or_dom",
        detailUrl:scanned.detailUrl || "", direct:scanned.direct,
        collected:Boolean(scanned.description || staticSocial), existingIntro:Boolean(baseline.descriptionText), ocr:ocrStatus,
        sourceVerification:staticSocial ? "public_post_linked_by_portal" :
          scanned.detailUrl || scanned.description ? "official_detail_host_verified" :
          scanned.trace?.visits.some(visit => visit.status === 200) ? "official_entry_reached" : "not_verified",
        match: [...(scanned.trace?.comparisons || []), ...(secondTrace?.comparisons || []),
          ...(html.doc ? [input.compare(html.doc)] : [])].sort((a,b) => b.score-a.score)[0] || null,
        bodyStatus:scanned.description ? "browser_body" : staticSocial ? "public_metadata_body" : imageText ? ocrStatus :
          scanned.status === "no_intro" ? "matching_detail_without_extractable_prose" : "no_matching_body_source",
        staticComparison:html.doc ? input.compare(html.doc) : null,
        trace:scanned.trace, searchStatus, secondTrace, cardCandidates,
      };
      results.push(report);
      onResult(report);
    }
    return results;
  } finally {
    await browser.close();
  }
}

module.exports = { runBrowserPilot };
