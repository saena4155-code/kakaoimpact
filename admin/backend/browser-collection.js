"use strict";
const { setTimeout: pause } = require("node:timers/promises");
const { chromium } = require("../../server/node_modules/playwright-core");
const { browserProxy } = require("./browser-proxy");
const { parseDocument, urlcheck } = require("../../server/backend/network");
const { cleanExhibitionDescription } = require("../../server/backend/exhibition-description");
const { publicCardLinks } = require("./exhibition-site-profiles");

const navigationLabel = /^(?:(?:현재|예정|지난|과거|기획|특별|진행|상설)\s*전시(?:\s*(?:안내|목록))?|전시(?:\s*(?:안내|목록|일정|프로그램))?|전시와\s*프로그램|문화\s*행사|공지\s*사항|(?:다음|2)\s*페이지|더\s*보기)$/u;
const authUrl = /(?:^|[./])(?:sso|login|auth)\.|\/(?:sso|login|signin|auth)(?:[./_?\-]|$)/i;
const listingUrl = /(?:boardList|exhibitList|programList|(?:\/|_)list(?:[/.]|$)|\/landing$|\/(?:main|index)\.[^/]+$|^\/$)/iu;
const normalize = (value) => String(value || "").normalize("NFKC").replace(/\s+/gu, " ").trim();
const safe = (value) => { try { return urlcheck(value); } catch { return ""; } };
function reportUrl(value) {
  const url = safe(value);
  if (!url) return "";
  const parsed = new URL(url);
  parsed.hash = "";
  for (const key of [...parsed.searchParams.keys()])
    if (/token|session|auth|password|challenge|state|code|key|sso/i.test(key)) parsed.searchParams.delete(key);
  return parsed.href;
}
const publicDetailAddress = (url) => !listingUrl.test(new URL(url).pathname) &&
  ![...new URL(url).searchParams.keys()].some(key => /token|session|auth|password|challenge|^sso$/iu.test(key));
function channelOf(url) {
  const host = new URL(url).hostname.replace(/^www\./, "");
  if (host === "instagram.com") return "instagram";
  if (/^(?:(?:m\.)?blog\.naver\.com|blog\.daum\.net)$/u.test(host)) return "blog";
  return "website";
}

function classifyPage(url, status, title, body, password) {
  if (/captcha|사람인지 확인|로봇이 아닙니다/iu.test(title + " " + body.slice(0, 600))) return "captcha";
  if (password || authUrl.test(url) || status === 401 || /^(?:로그인이 필요합니다|login required|sign in required)[.!\s]*$/iu.test(normalize(title || body))) return "authentication_required";
  if ([403, 429].includes(status) || /access denied|접근이 차단|요청하신 접근이 제한/iu.test(title + " " + body.slice(0, 600))) return "access_blocked";
  if ([404, 410].includes(status) || /페이지를 찾을 수 없|존재하지 않는 페이지|Page not found/iu.test(title + " " + body.slice(0, 600))) return "not_found";
  if (status >= 500) return "server_error";
  if (/(?:^|\/)error(?:\.[a-z]+)?\/?$/iu.test(new URL(url).pathname)) return "empty_page";
  return "";
}

function createBrowserCollector({ launchBrowser = options => chromium.launch(options) } = {}) {
  let launch;
  const venueLists = new Map();
  let available = Promise.resolve();
  const browser = () => launch ||= launchBrowser({
    headless: true,
    timeout: 18000,
    ...(process.env.GORUDA_BROWSER_BINARY ? { executablePath: process.env.GORUDA_BROWSER_BINARY } :
      process.platform === "win32" ? { channel: "msedge" } : {}),
    args: ["--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });

  async function scan({ roots, listUrls = [], candidateUrls = [], rejectedUrls = [], titleMatches, titleLabelMatches, matches, introduction, compare, searchTerm, year }) {
    const starts = [...new Set(roots.map(safe).filter(Boolean))];
    const listings = [...new Set(listUrls.map(safe).filter(Boolean))];
    const candidates = [...new Set(candidateUrls.map(safe).filter(Boolean))];
    const rejected = new Set(rejectedUrls.map(reportUrl).filter(Boolean));
    const urls = [...starts, ...listings];
    if (!urls.length) return { status:"no_official_channel", direct:"not_tested" };
    const hosts = new Set(urls.flatMap(url => {
      const host = new URL(url).hostname.replace(/^www\./i, "");
      return [host, "www." + host];
    }));
    let proxy, context, fresh;
    let blocked = "", lastListing = "", stage = "discovery";
    const trace = { visits:[], clicks:[], responses:[], surfaces:[], comparisons:[], controls:[], failures:[] };
    const add = (key, item, limit = 35) => { if (trace[key].length < limit) trace[key].push(item); };
    const deadline = Date.now() + 47000;
    const entry = starts[0] || listings[0];
    const channel = channelOf(entry);
    const visit = async (ctx) => {
      let requests = 0, documents = 0;
      ctx.on("request", req => {
        if (req.isNavigationRequest() && authUrl.test(req.url())) {
          blocked ||= "authentication_required";
          add("responses", {stage, url:reportUrl(req.url()), previous:reportUrl(req.redirectedFrom()?.url()), status:null, blocked:"authentication_required"});
        }
      });
      ctx.on("response", response => {
        const req = response.request(), type = req.resourceType();
        if (req.isNavigationRequest() || ["xhr","fetch"].includes(type))
          add("responses", { stage, url:reportUrl(response.url()), previous:reportUrl(req.redirectedFrom()?.url()), status:response.status(), type, method:req.method() });
      });
      ctx.on("requestfailed", req => {
        if (req.isNavigationRequest() || ["xhr","fetch"].includes(req.resourceType()))
          add("failures", { stage, url:reportUrl(req.url()), type:req.resourceType(), error:req.failure()?.errorText });
      });
      await ctx.route("**/*", async (route) => {
        const req = route.request(), url = safe(req.url());
        if (req.isNavigationRequest() && authUrl.test(req.url())) blocked ||= "authentication_required";
        if (Date.now() > deadline || !url || !hosts.has(new URL(url).hostname) || authUrl.test(url) ||
            ["font", "media", "image"].includes(req.resourceType()) || !["GET","HEAD","POST"].includes(req.method()))
          return route.abort();
        if (req.isNavigationRequest() ? ++documents > 24 : ++requests > 120)
          return route.abort();
        return route.continue();
      });
      await ctx.routeWebSocket("**/*", ws => ws.close());
      ctx.setDefaultNavigationTimeout(7500);
      ctx.setDefaultTimeout(2200);
    };
    const load = async (page, url) => {
      if (Date.now() > deadline) return 0;
      try {
        const response = await page.goto(url, { waitUntil:"domcontentloaded" });
        add("visits", { stage, initial:reportUrl(url), final:reportUrl(page.url()), status:response?.status(), title:await page.title().catch(() => "") });
        return response?.status() || 0;
      } catch (error) {
        add("visits", { stage, initial:reportUrl(url), final:reportUrl(page.url()), status:null, error:error.message.match(/net::ERR_[A-Z_]+/u)?.[0] || error.name });
        return 0;
      }
    };
    const inspect = async (page, status = 0) => {
      for (const frame of page.frames().slice(0, 4)) {
        const url = safe(frame.url());
        if (!url || !hosts.has(new URL(url).hostname)) continue;
        try {
          const view = await frame.evaluate(() => ({
            title: document.title,
            text: document.body?.innerText?.slice(0, 10000) || "",
            password: [...document.querySelectorAll("input[type=password]")].some((el) => el.getClientRects().length > 0),
            dialogs: [...document.querySelectorAll("dialog[open], [role=dialog]")].filter((el) => el.getClientRects().length).slice(0, 2).map(el => el.outerHTML),
            images: [...document.querySelectorAll("main img, article img, [role=dialog] img, .table_view_content img, .board-view-content img")].slice(0, 30)
              .filter(el => /전시|포스터|작품|소개/i.test(el.alt || "") || Number(el.getAttribute("width")) >= 450)
              .map(el => el.currentSrc || el.src),
          }));
          const reason = classifyPage(url, frame === page.mainFrame() ? status : 0, view.title, view.text, view.password);
          if (reason) { blocked ||= reason; continue; }
          if (rejected.has(reportUrl(url))) continue;
          if (frame !== page.mainFrame() || view.dialogs.length || page.context().pages().length > 1)
            add("surfaces", { url:reportUrl(url), iframe:frame !== page.mainFrame(), dialogs:view.dialogs.length, popup:page.context().pages().length > 1 });
          const full = listingUrl.test(new URL(url).pathname) ? [] : [await frame.content()];
          for (const html of [...view.dialogs, ...full]) {
            if (html.length > 6000000) continue;
            const doc = parseDocument(html, url, { includeDetails:true });
            if (compare) add("comparisons", { stage, url:reportUrl(url), ...compare(doc) }, 80);
            if (!matches(doc)) continue;
            const description = cleanExhibitionDescription(introduction(doc));
            return { url, doc, description: description.length >= 30 ? description : "", imageCandidates: view.images };
          }
        } catch {}
      }
      return null;
    };
    const click = async (page, predicate) => {
      for (const frame of page.frames().slice(0, 4)) {
        if (!safe(frame.url()) || !hosts.has(new URL(frame.url()).hostname)) continue;
        const nodes = frame.locator("a,button,[role=link],[onclick],[role=button]");
        const choices = await nodes.evaluateAll(items => items.slice(0, 1200).map((el, index) => ({
          index, label: el.innerText?.trim() || el.getAttribute("aria-label") || el.querySelector("img")?.alt || el.title || "",
          titles:[el.getAttribute("aria-label"),el.title,...Array.from(
            el.querySelectorAll("h2,h3,h4,h5,h6,[role=heading]"),heading=>heading.innerText).slice(0,4)],
          tag: el.tagName, scripted:el.hasAttribute("onclick"),
          visible: el.getClientRects().length > 0,
        }))).catch(() => []);
        const choice = choices.find(el => el.visible && [el.label,...el.titles].some(label => label && predicate(normalize(label))));
        if (choice) {
          const before = { url:reportUrl(frame.url()), title: await page.title().catch(() => "") };
          const ok = await nodes.nth(choice.index).click({ timeout:2200, noWaitAfter:true }).then(() => true, () => false);
          if (ok) await pause(250);
          add("clicks", { label:normalize(choice.label).slice(0,180), tag:choice.tag, scripted:choice.scripted, ok, before,
            after:{ url:reportUrl(frame.url()), title:await page.title().catch(() => "") } });
          return ok;
        }
      }
      return false;
    };
    const waitForDetail = async (ctx, initial, status) => {
      for (let attempt = 0; attempt < 4 && Date.now() < deadline; attempt++) {
        for (const page of ctx.pages().slice(-3).reverse()) {
          const match = await inspect(page, page === initial ? status : 0);
          if (match) return match;
        }
        if (attempt < 3) await pause(350);
      }
      return null;
    };
    async function useListControls(page) {
      const form = page.locator("form").filter({ has:page.locator("input[type=search], input[name=searchKeyword], input[name=searchWord]") }).first();
      if (searchTerm && await form.isVisible().catch(() => false)) {
        const getForm = await form.evaluate(el => el.method === "get").catch(() => false);
        const input = form.locator("input[type=search], input[name=searchKeyword], input[name=searchWord]").first();
        if (getForm && await input.isVisible().catch(() => false)) {
          const applied = await input.fill(searchTerm).then(() => input.press("Enter")).then(() => true, () => false);
          add("controls", { type:"public_search", url:reportUrl(page.url()), applied });
          if (applied) await pause(350);
        }
      }
      if (!year) return;
      const years = page.locator("select[name*=year i],select[id*=year i]").first();
      if (await years.isVisible().catch(() => false)) {
        const options = await years.locator("option").evaluateAll(elements => elements.map(el => ({value:el.value, label:el.textContent.trim()}))).catch(() => []);
        const option = options.find(item => item.label === year || item.label === year + "년");
        const applied = Boolean(option && await years.selectOption(option.value).then(() => true, () => false));
        add("controls", { type:"year", url:reportUrl(page.url()), year, applied });
      }
    }
    try {
      const instance = await browser();
      proxy = await browserProxy(hosts);
      const options = { proxy:{ server:proxy.url, bypass:"<-loopback>" }, serviceWorkers:"block", acceptDownloads:false, locale:"ko-KR" };
      context = await instance.newContext(options);
      await visit(context);
      let usedPost = false, clickedTitle = false;
      context.on("request", req => { if (req.isNavigationRequest() && req.method() === "POST") usedPost = true; });
      const page = await context.newPage();
      const tried = new Set();
      const cached = venueLists.get(entry) || [];
      let detail;
      const clickedMenus = new Set();
      let searched = false;
      for (const url of [...new Set([...starts.slice(0, 1), ...listings, ...cached, ...candidates, ...starts.slice(1)])].slice(0, 8)) {
        if (Date.now() > deadline) break;
        if (!hosts.has(new URL(url).hostname)) continue;
        const status = await load(page, url);
        tried.add(url);
        if (!status || status >= 400) { blocked ||= classifyPage(url,status,"","",false); continue; }
        detail = await inspect(page, status);
        if (detail) break;
        const cardLinks = publicCardLinks(page.url(), await page.content().catch(() => ""), titleLabelMatches || titleMatches);
        if (await click(page, titleLabelMatches || titleMatches)) {
          clickedTitle = true;
          lastListing = url;
          detail = await waitForDetail(context, page, 0);
          if (detail) break;
        }
        for (const target of cardLinks) {
          if (Date.now() > deadline) break;
          add("controls", { type:"public_card_address", url:reportUrl(target) });
          const candidate = await context.newPage();
          const code = await load(candidate,target);
          if (code < 400) detail = await waitForDetail(context,candidate,code);
          await candidate.close().catch(() => {});
          if (detail) { lastListing = url; break; }
        }
        if (detail) break;
        for (let depth = 0; depth < 3 && Date.now() < deadline; depth++) {
          const current = context.pages().at(-1) || page;
          const menuAt = current.url();
          const navigated = await click(current, label => navigationLabel.test(label) && !clickedMenus.has(menuAt + label));
          if (!navigated) break;
          clickedMenus.add(menuAt + trace.clicks.at(-1)?.label);
          const listing = context.pages().at(-1) || page;
          await listing.waitForLoadState("domcontentloaded", {timeout:3500}).catch(() => {});
          const location = safe(listing.url());
          if (!location || !hosts.has(new URL(location).hostname) || authUrl.test(location)) break;
          lastListing = location;
          if (lastListing !== url && !tried.has(lastListing)) {
            const values = [...new Set([...cached, lastListing])].slice(0, 4);
            venueLists.set(entry, values);
            if (venueLists.size > 100) venueLists.delete(venueLists.keys().next().value);
          }
          if (await click(listing, titleLabelMatches || titleMatches)) {
            clickedTitle = true;
            detail = await waitForDetail(context, listing, 0);
            if (detail) break;
          }
        }
        if (detail) break;
        if (!searched && (listings.includes(url) || listingUrl.test(new URL(url).pathname)) && Date.now() < deadline) {
          searched = true;
          const source = context.pages().at(-1) || page;
          await useListControls(source);
          if (await click(source, titleLabelMatches || titleMatches)) {
            clickedTitle = true;
            detail = await waitForDetail(context, source, 0);
            if (detail) break;
          }
        }
      }
      if (!detail) return { status:blocked || "exhibition_not_confirmed", direct:"not_tested", listing:lastListing, channel, usedPost, clickedTitle, trace };
      const distinct = detail.url !== lastListing && !listings.includes(detail.url) && publicDetailAddress(detail.url) &&
        (detail.url !== entry || candidates.includes(detail.url));
      let direct = "session_only", detailUrl = "";
      if (distinct) {
        stage = "direct_validation";
        fresh = await instance.newContext(options);
        blocked = "";
        await visit(fresh);
        const page = await fresh.newPage();
        const status = await load(page, detail.url);
        const confirmed = await waitForDetail(fresh, page, status);
        if (confirmed && !listings.includes(confirmed.url) && !starts.some(url => url !== detail.url && url === confirmed.url) && publicDetailAddress(confirmed.url)) {
          direct = "verified";
          detailUrl = confirmed.url;
        } else direct = blocked || "not_same_exhibition";
      }
      return { status:detail.description ? "body_collected" : detail.imageCandidates.length ? "image_review" : "no_intro",
        direct, detailUrl, sourceUrl:detail.url, description:detail.description, listing:lastListing, channel, usedPost, clickedTitle,
        imageCandidates: detail.imageCandidates, document:detail.doc, trace };
    } catch (error) {
      return { status:launch && !proxy ? "browser_unavailable" : blocked || "browser_error", direct:"not_tested",
        detail:error.name, listing:lastListing, channel, trace };
    } finally {
      await fresh?.close().catch(() => {});
      await context?.close().catch(() => {});
      await proxy?.close();
    }
  }
  return {
    collect(input) {
      const job = available.then(() => scan(input));
      available = job.catch(() => {});
      return job;
    },
    async close() {
      await available;
      if (launch) await launch.then(instance => instance.close()).catch(() => {});
    },
  };
}

module.exports = { createBrowserCollector, classifyPage, channelOf, reportUrl };
