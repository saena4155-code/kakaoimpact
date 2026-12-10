const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns").promises;
const net = require("node:net");
const ipaddr = require("ipaddr.js");
const cheerio = require("cheerio");
const { extractExhibitionPhone } = require("./exhibition-phone");
const { admissionLabels, contactLabels } = require("./exhibition-description");
const normalize = (v) =>
  String(v || "")
    .replace(/\s+/g, " ")
    .trim();
function isPublic(ip) {
  try {
    return ipaddr.process(ip).range() === "unicast";
  } catch {
    return false;
  }
}
function urlcheck(raw, { allowWarMemorialSourcePort = false } = {}) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw Error("UNSAFE_URL");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const warMemorialSource = allowWarMemorialSourcePort && u.protocol === "https:" &&
    u.hostname === "www.warmemo.or.kr" && u.port === "8443";
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || (u.port && !warMemorialSource))
    throw Error("UNSAFE_URL_OR_PORT");
  if (host === "localhost" || (!host.includes(".") && !net.isIP(host)) || (net.isIP(host) && !isPublic(host)))
    throw Error("UNSAFE_HOST");
  u.hash = "";
  return u.href;
}
async function publicAddresses(host) {
  const entries = await dns.lookup(host, { all: true, verbatim: true });
  if (!entries.length || entries.some((e) => !isPublic(e.address))) throw Error("PRIVATE_DNS");
  return entries;
}
// Pin the connection to the addresses just validated. Keep TLS verification and
// the original hostname/SNI; revalidate every redirect before connecting again.
async function request(raw, { hosts, method = "GET", body, headers = {}, limit = 2000000, timeout = 25000, onResponse } = {}) {
  let url = urlcheck(raw);
  const redirects = [];
  for (let hop = 0; hop < 6; hop++) {
    const u = new URL(url),
      host = u.hostname;
    if (hosts && !hosts.includes(host)) throw Object.assign(Error("HOST_NOT_APPROVED"), { responseUrl:url });
    const entries = await publicAddresses(host);
    const result = await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        err ? reject(err) : resolve(result);
      };
      const lookup = (hostname, options, cb) => {
        if (typeof options === "function") {
          cb = options;
          options = {};
        }
        const list = options?.family ? entries.filter((e) => e.family === options.family) : entries;
        if (!list.length) return cb(Error("DNS_FAMILY"));
        if (options?.all) cb(null, list);
        else cb(null, list[0].address, list[0].family);
      };
      const r = (u.protocol === "https:" ? https : http).request(
        u,
        {
          method,
          lookup,
          agent: false,
          headers: {
            "User-Agent": "Gwittum/2.0 (+exhibition source verification)",
            "Accept-Encoding": "identity",
            ...headers,
          },
        },
        (res) => {
          if (onResponse) {
            const address = value => {
              try { const parsed = new URL(value); return parsed.origin + parsed.pathname; }
              catch { return ""; }
            };
            onResponse({
              method, initialUrl:address(raw), finalUrl:address(url),
              redirects:redirects.map(address), status:res.statusCode,
              contentType:/^[\w.+-]+\/[\w.+-]+/u.exec(res.headers["content-type"] || "")?.[0] || "",
              wwwAuthenticate:Object.hasOwn(res.headers,"www-authenticate"),
            });
          }
          if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
            res.resume();
            return finish(null, { redirect: res.headers.location });
          }
          if (res.statusCode !== 200) {
            res.resume();
            const error = Object.assign(Error("HTTP_" + res.statusCode), { responseUrl:url });
            const retryAfter = res.headers["retry-after"];
            if ([429,503].includes(res.statusCode) && retryAfter) {
              const retryAt = /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
              if (Number.isFinite(retryAt)) error.retryAt = retryAt;
            }
            if (res.statusCode === 429 && (host === "api.openai.com" || host === "generativelanguage.googleapis.com")) {
              for (const bucket of ["requests", "tokens", "project-tokens"]) {
                if (res.headers["x-ratelimit-remaining-" + bucket] !== "0") continue;
                const reset = res.headers["x-ratelimit-reset-" + bucket];
                if (!reset || !/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(reset)) continue;
                const units = { ms:1, s:1000, m:60000, h:3600000, d:86400000 };
                const delay = [...reset.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)]
                  .reduce((sum, [, value, unit]) => sum + Number(value) * units[unit], 0);
                if (Number.isFinite(delay)) error.retryAt = Math.max(error.retryAt || 0, Date.now() + delay);
              }
              // Only interpret allowlisted quota metadata. Provider bodies are never stored or logged.
              let body = "";
              res.on("data", chunk => {
                if (body.length < 16384) body += String(chunk).slice(0, 16384 - body.length);
              });
              res.on("error", () => finish(error));
              res.on("end", () => {
                try {
                  const info = JSON.parse(body).error;
                  if (info?.code === "insufficient_quota" || info?.type === "insufficient_quota")
                    error.message = "API_QUOTA_REVIEW";
                  for (const detail of Array.isArray(info?.details) ? info.details : []) {
                    if (host === "generativelanguage.googleapis.com" &&
                        detail["@type"] === "type.googleapis.com/google.rpc.QuotaFailure" &&
                        detail.violations?.some(item => /PerDay/i.test(item.quotaId || ""))) {
                      const format = new Intl.DateTimeFormat("en-CA", { timeZone:"America/Los_Angeles", dateStyle:"short" });
                      const today = format.format(Date.now());
                      let low = Math.floor(Date.now()/60000), high = low+26*60;
                      while (high-low>1) {
                        const mid = Math.floor((high+low)/2);
                        if (format.format(mid*60000) === today) low = mid;
                        else high = mid;
                      }
                      error.retryAt = Math.max(error.retryAt || 0, high*60000);
                    }
                    if (detail["@type"] !== "type.googleapis.com/google.rpc.RetryInfo" ||
                        !/^\d+(?:\.\d+)?s$/.test(detail.retryDelay)) continue;
                    const delay = Number(detail.retryDelay.slice(0,-1))*1000;
                    if (Number.isFinite(delay)) error.retryAt = Math.max(error.retryAt || 0, Date.now() + delay);
                  }
                } catch {}
                finish(error);
              });
              return;
            }
            return finish(error);
          }
          if (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity") {
            res.resume();
            return finish(Error("UNEXPECTED_COMPRESSION"));
          }
          const chunks = [];
          let size = 0;
          res.on("data", (c) => {
            size += c.length;
            if (size > limit) {
              finish(Error("TOO_LARGE"));
              res.destroy();
              r.destroy();
            } else chunks.push(c);
          });
          res.on("end", () =>
            finish(null, {
              raw: Buffer.concat(chunks),
              type: res.headers["content-type"] || "",
            }),
          );
          res.on("error", (e) => finish(e));
        },
      );
      const timer = setTimeout(() => {
        finish(Error("NETWORK_TIMEOUT"));
        r.destroy();
      }, timeout);
      r.on("error", (e) => finish(e));
      if (body) r.write(body);
      r.end();
    });
    if (Object.hasOwn(result, "redirect")) {
      if (method !== "GET") throw Error("POST_REDIRECT_BLOCKED");
      if (!result.redirect) throw Error("NO_REDIRECT_LOCATION");
      redirects.push(url);
      url = urlcheck(new URL(result.redirect, url).href);
      continue;
    }
    return { ...result, url, redirects };
  }
  throw Error("REDIRECT_LIMIT");
}
function plain(html, { preserveLines = false } = {}) {
  const $ = cheerio.load(String(html || ""));
  $("script,style,noscript,template").remove();
  if (preserveLines) {
    $("br").replaceWith("\n");
    $("p,div,li,section,article,h1,h2,h3,h4").append("\n");
    return $.root().text().split(/\r?\n/u).map(normalize).join("\n").trim();
  }
  return normalize($.root().text());
}
const noiseSelector = "nav,header,footer,aside,form,iframe,button,select,textarea,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary'],[aria-hidden='true']";
const noiseName = /(?:^|[\s_-])(?:comments?|cmt|reply|replies|reviews?|share|sharing|sns|social|related|recommend(?:ed|s)?|breadcrumbs?|pagination|paging|gnb|lnb|snb|quick-?menu|banner|ads?|advert\w*|popup|modal|login|tags?)(?=$|[\s_-])/i;
async function document(url, hosts, { includeDetails = false, timeout, onResponse } = {}) {
  const r = await request(url, { hosts, timeout, onResponse });
  if (!/text\/html|application\/xhtml/i.test(r.type)) throw Error("NOT_HTML");
  const charset = r.type.match(/charset=["']?([^;\s"']+)/i)?.[1] || "utf-8";
  return parseDocument(new TextDecoder(charset).decode(r.raw), r.url, { includeDetails, redirects: r.redirects });
}

function parseDocument(html, url, { includeDetails = false, redirects = [] } = {}) {
  const r = { url, redirects };
  const $ = cheerio.load(html);
  $("script,style,noscript,template").remove();
  const text = normalize($.root().text());
  if ((!includeDetails && text.length < 60) || /access denied|verify you are human|checking your browser/i.test(text.slice(0, 1200)))
    throw Error("BLOCKED_OR_EMPTY");
  const links = [];
  const labeledLinks = [];
  $("a[href]").each((_, a) => {
    try {
      const anchor = $(a);
      const href = urlcheck(new URL(anchor.attr("href"), r.url).href);
      links.push(href);
      if (includeDetails) {
        const label = normalize([anchor.text(), anchor.attr("title"), anchor.attr("aria-label"), anchor.find("img").first().attr("alt")].filter(Boolean).join(" "));
        if (label) labeledLinks.push({ url: href, label });
      }
    } catch {}
  });
  const result = {
    url: r.url,
    redirects: r.redirects,
    text,
    links: [...new Set(links)],
  };
  if (includeDetails) {
    result.labeledLinks = labeledLinks;
    result.koreanAlternates = $("link[rel=alternate][hreflang]").toArray().flatMap(node => {
      if (!/^ko(?:-|$)/iu.test($(node).attr("hreflang"))) return [];
      try { return [urlcheck(new URL($(node).attr("href"),url).href)]; } catch { return []; }
    });
    if (new URL(url).hostname === "sema.seoul.go.kr" && new URL(url).pathname === "/kr/whatson/landing") {
      $(".viewLink[data-whatson-menu-div=EX][data-idx]").each((_,node)=>{
        const id=$(node).attr("data-idx");
        if(!/^\d+$/u.test(id))return;
        const link=new URL("/kr/whatson/exhibition/detail",url);
        link.search=new URLSearchParams({acadmyEeNo:"0",evtNo:"0",exNo:id});
        const label=normalize($(node).text());
        if(label)labeledLinks.push({url:link.href,label});
      });
    }
    if (/^(?:www\.)?mcst\.go\.kr$/iu.test(new URL(url).hostname) &&
        new URL(url).pathname === "/site/s_culture/culture/cultureView.jsp") {
      result.relatedWebsiteLinks = $("dt + dd, th + td").toArray()
        .filter(node => /^관련\s*누리집$/u.test(normalize($(node).prev().text())))
        .flatMap(node => $(node).find("a[href]").toArray())
        .flatMap(anchor => {
          try {
            const target = urlcheck(new URL($(anchor).attr("href"), url).href);
            return /^(?:www\.)?mcst\.go\.kr$/iu.test(new URL(target).hostname) ? [] : [target];
          } catch { return []; }
        });
    }
    result.poster = $("meta[property='og:image']").attr("content") || "";
    result.headings = [
      $("meta[property='og:title']").attr("content"),
      $("h1").first().text(),
      $("title").text(),
      ...$("h2,h3,h4,[role='heading'],.event_vt_tit").toArray()
        .filter((node) => !$(node).closest("nav,header,footer,aside").length)
        .map((node) => normalize($(node).text())),
    ].filter(Boolean);
    const exhibitionFields = $("dt + dd, li > strong + p, th + td").toArray()
      .filter((node) => !$(node).closest("nav,header,footer,aside,[role='navigation'],[role='contentinfo']").length)
      .map((node) => ({
        label: normalize($(node).prev().text()),
        value: $(node).text().trim(),
      }));
    for (const labelNode of $("li > span.box").toArray()) {
      if ($(labelNode).closest("nav,header,footer,aside").length) continue;
      const label = normalize($(labelNode).text());
      if (!/^(?:전시\s*(?:기간|장소|시간)|관람\s*시간|티켓\s*정보|문의\s*전화)$/u.test(label)) continue;
      const row = $(labelNode).parent().clone();
      row.children("span.box").first().remove();
      exhibitionFields.push({label,value:normalize(row.text())});
    }
    const sourceAddress=new URL(url);
    if (/^(?:www\.)?mfac\.or\.kr$/u.test(sourceAddress.hostname) &&
        sourceAddress.pathname==="/performance/whole_view.jsp") {
      const detail=$(".view_top .txtbox");
      const heading=normalize(detail.find("h3").first().text());
      if (heading) exhibitionFields.push({label:"전시명",value:heading.replace(/(?:지역작가전\s+)+/gu,"")});
      for (const row of detail.find("li > p:first-child").toArray()) {
        const label=normalize($(row).text());
        const value=normalize($(row).next("span").text());
        if (value) exhibitionFields.push({label:label==="티켓가격"?"티켓 정보":label,
          value:label==="장소" && value==="갤러리맥" ? "마포아트센터 "+value : value});
      }
    }
    result.exhibitionNames = exhibitionFields.filter(({ label }) => /^전시\s*명$/u.test(label)).map(({ value }) => value);
    result.exhibitionSummary = exhibitionFields.find(({ label }) => /^전시\s*(?:요약|소개|내용)$/u.test(label))?.value || "";
    const labeled = (labels) => exhibitionFields.find(({ label }) =>
      new RegExp(String.raw`^(?:${labels})\s*[:：]?$`, "iu").test(label),
    )?.value;
    result.exhibitionVenue = labeled(String.raw`전시\s*장소|장소|전시장`) || "";
    result.exhibitionPeriod = labeled(String.raw`전시\s*기간|기간|전시\s*일정`) || "";
    result.exhibitionArtist = labeled(String.raw`참여\s*작가|전시\s*작가|작가`) || "";
    const contact = labeled(String.raw`${contactLabels}|담당\s*부서`);
    result.exhibitionPhone = extractExhibitionPhone(contact);
    result.exhibitionPrice = labeled(String.raw`${admissionLabels}|티켓\s*정보`) || "";
    result.exhibitionHours = labeled(String.raw`전시\s*시간|관람\s*시간|운영\s*시간|공연\s*시간|시간`) || "";
    if (/^jgpm\.ggcf\.kr$/u.test(sourceAddress.hostname)) {
      if (/^\/exhibitions\/\d+\/?$/u.test(sourceAddress.pathname) &&
          $(".like-mark-b").closest("li").next("li").find(".free").text().trim()==="무료")
        result.exhibitionPrice ||= "무료";
      if (sourceAddress.pathname==="/") {
        const hours=normalize($(".guide_title").filter((_,node)=>normalize($(node).text())==="관람시간")
          .first().next(".guide_text").text());
        const phoneLine=$("footer li").toArray().map(node=>normalize($(node).text()))
          .find(text=>/^(?:Tel\.\s*)?대표\s*전화\s*[:：]/iu.test(text));
        result.venueGuide={
          hours:/\d{1,2}:\d{2}\s*[~～–-]\s*\d{1,2}:\d{2}/u.test(hours) ? hours : "",
          phone:extractExhibitionPhone((phoneLine || "").split(/\bFax\b|팩스/iu)[0]),
        };
      }
    }
    result.exhibitionClosed = labeled(String.raw`휴관\s*일|휴관\s*안내|휴관`) || "";
    result.exhibitionStatus = labeled(String.raw`전시\s*상태|진행\s*상태|상태`) || "";
    result.exhibitionAddress = labeled(String.raw`주소|전시\s*장소\s*주소|도로명\s*주소`) || "";
    result.facilityAccess = Object.fromEntries(Object.entries({
      disabledEntrance:String.raw`장애인(?:용)?\s*출입(?:문|구)`,
      wheelchairRental:String.raw`휠체어\s*대여`,
      accessibleRestroom:String.raw`장애인(?:용)?\s*화장실`,
      accessibleParking:String.raw`장애인(?:\s*전용)?\s*주차(?:장|구역)`,
    }).flatMap(([key,label])=>{
      const value=normalize(labeled(label));
      const states={가능:"AVAILABLE",있음:"AVAILABLE",불가능:"UNAVAILABLE",불가:"UNAVAILABLE",없음:"UNAVAILABLE"};
      return Object.hasOwn(states,value) ? [[key,states[value]]] : [];
    }));
    if (/^(?:www\.)?grimson\.co\.kr$/iu.test(new URL(r.url).hostname) && new URL(r.url).pathname === "/exhibition/view.php") {
      const statement = $("h4").filter((_, heading) => normalize($(heading).text()) === "Statement").first();
      const contents = statement.next();
      if (contents.length && !contents.is("h4")) result.exhibitionBody = contents.text().trim();
    }
    if (/^(?:www\.)?instagram\.com$/iu.test(new URL(r.url).hostname) && /^\/p\//u.test(new URL(r.url).pathname)) {
      const caption = $("meta[property='og:title']").attr("content")?.match(/ on Instagram: "([\s\S]*)"$/u)?.[1];
      if (caption) {
        result.socialCaption = caption;
        result.exhibitionBody = caption.split(/\n\s*\n/u)
          .filter((paragraph) => /전시|작품|작가/u.test(paragraph) && /[가-힣]{2,}/u.test(paragraph) &&
            !/참여\s*작가\s*[:：]|전시\s*(?:장소|기간)\s*[:：]|소식을\s*전해/u.test(paragraph))
          .join("\n");
      }
    }
    if (/^(?:www\.)?museum\.go\.kr$/iu.test(new URL(r.url).hostname)) {
      const intro = $(".board-view-content .outview-txt-box .view-info-cont").first();
      intro.find("table").remove();
      result.exhibitionBody = museumExhibitionBody(
        intro.children().toArray().map((node) => normalize($(node).text())).filter(Boolean).join("\n") || normalize(intro.text()),
      );
      result.museumAddress = text.match(/(?:서울시|서울특별시)\s+용산구\s+서빙고로\s+137\b/u)?.[0] || "";
    }
    result.paragraphs = contentParagraphs($);
  }
  return result;
}
// 국립중앙박물관 본문은 전시 소개 → "주요전시품" 작품 해설 → "전시품 목록" 표 순서다.
// 소개는 그대로 두고, 작품 해설은 작품마다 이름과 첫 문장으로 줄이고, 목록은 버린다.
const museumCollectionNo = String.raw`(?:덕수|본관|동원|건희|구입|증|신수|수집)\s*\d+(?:-\d+)?`;
const museumCaptionTail = new RegExp(
  String.raw`${museumCollectionNo}(?:\s*,\s*(?:\d{4}년\s+[^,\s]+\s+기증|보물|국보)(?:\s*제?\s*\d+\s*호)?)*(?:\s*★[^(]*\([^)]*\))?\s*`,
  "u",
);
function museumWorkSummary(item) {
  const caption = item.match(/^도\d{1,2}\.\s*([^,<]*?)\s*,\s*<([^>]+)>/u);
  if (!caption) return "";
  const artist = caption[1].replace(/작가\s*(?:모름|미상)/u, "작가 미상");
  const title = normalize(caption[2].replace(/[㐀-鿿]+/gu, " "));
  const rest = item.slice(caption[0].length);
  const tail = museumCaptionTail.exec(rest);
  const sentence = tail ? rest.slice(tail.index + tail[0].length).match(/^.+?[.!?。](?=\s|$)/u)?.[0] : "";
  return `- ${title}${artist ? `(${artist})` : ""}${sentence ? `: ${sentence}` : ""}`;
}
function museumExhibitionBody(text) {
  const body = String(text || "").split(/-?[ \t]*전시품[ \t]*목록/u)[0];
  const [intro, works = ""] = body.split(/-?[ \t]*주요[ \t]*전시품[ \t]*-?/u);
  const featured = normalize(works).split(/\s(?=도\d{1,2}\.\s)/u).map((item) => museumWorkSummary(item.trim())).filter(Boolean);
  return [intro.trim(), featured.length ? "주요 전시품\n" + featured.join("\n") : ""].filter(Boolean).join("\n\n");
}
// Body text blocks of a page, without menus, comment threads, share bars or related-item lists.
function contentParagraphs($) {
  const body = $("body").clone();
  body.find(noiseSelector).remove();
  // Comment threads, share bars and related-item lists are marked by class/id, not by tag.
  const bodyLength = normalize(body.text()).length;
  body.find("[class],[id]").toArray().reverse().forEach((node) => {
    const element = $(node);
    if (!noiseName.test([element.attr("class"), element.attr("id")].filter(Boolean).join(" "))) return;
    if (element.is("main,article,body") || element.find("main,article,h1").length) return;
    if (normalize(element.text()).length < bodyLength * 0.5) element.remove();
  });
  const blockSelector = "h1,h2,h3,h4,h5,h6,p,div";
  // <main>·<article> 틀은 비워 두고 글을 그 바깥에 넣는 사이트도 있다(예: 마리나갤러리 게시판).
  // 그 안에 글이 거의 없으면 페이지 전체에서 읽는다.
  const scoped = body.find("main,article");
  const blocks = normalize(scoped.text()).length >= 50 ? scoped.find(blockSelector) : $();
  return (blocks.length ? blocks : body.find(blockSelector)).toArray()
    .filter((node) => node.name !== "div" || !$(node).find(blockSelector).length)
    .filter((node) => {
      // Drop link-dense blocks such as SNS share lists ("페이스북 트위터 카카오톡").
      const all = normalize($(node).text()).length;
      const linked = normalize($(node).find("a").text()).length;
      return !all || linked / all < 0.6;
    })
    .map((node) => {
      const block = $(node).clone();
      block.find("br").replaceWith("\n");
      return block.text().trim();
    }).filter(Boolean);
}
module.exports = {
  request,
  publicAddresses,
  urlcheck,
  document,
  parseDocument,
  plain,
  normalize,
  contentParagraphs,
  museumExhibitionBody,
};
