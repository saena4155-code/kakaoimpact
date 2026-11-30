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
async function request(raw, { hosts, method = "GET", body, headers = {}, limit = 2000000, timeout = 25000 } = {}) {
  let url = urlcheck(raw);
  const redirects = [];
  for (let hop = 0; hop < 6; hop++) {
    const u = new URL(url),
      host = u.hostname;
    if (hosts && !hosts.includes(host)) throw Error("HOST_NOT_APPROVED");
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
          if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
            res.resume();
            return finish(null, { redirect: res.headers.location });
          }
          if (res.statusCode !== 200) {
            res.resume();
            return finish(Error("HTTP_" + res.statusCode));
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
async function document(url, hosts, { includeDetails = false } = {}) {
  const r = await request(url, { hosts });
  if (!/text\/html|application\/xhtml/i.test(r.type)) throw Error("NOT_HTML");
  const charset = r.type.match(/charset=["']?([^;\s"']+)/i)?.[1] || "utf-8";
  const html = new TextDecoder(charset).decode(r.raw),
    $ = cheerio.load(html);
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
    result.exhibitionNames = exhibitionFields.filter(({ label }) => /^전시\s*명$/u.test(label)).map(({ value }) => value);
    result.exhibitionSummary = exhibitionFields.find(({ label }) => /^전시\s*(?:요약|소개|내용)$/u.test(label))?.value || "";
    const labeled = (labels) => exhibitionFields.find(({ label }) =>
      new RegExp(String.raw`^(?:${labels})\s*[:：]?$`, "iu").test(label),
    )?.value;
    const contact = labeled(String.raw`${contactLabels}|담당\s*부서`);
    result.exhibitionPhone = extractExhibitionPhone(contact);
    result.exhibitionPrice = labeled(admissionLabels) || "";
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
      result.exhibitionBody = intro.children().toArray().map((node) => normalize($(node).text())).filter(Boolean).join("\n") || normalize(intro.text());
      result.museumAddress = text.match(/(?:서울시|서울특별시)\s+용산구\s+서빙고로\s+137\b/u)?.[0] || "";
    }
    const body = $("body").clone();
    body.find("nav,header,footer,aside,[role='navigation'],[role='banner'],[role='contentinfo']").remove();
    const blockSelector = "h1,h2,h3,h4,h5,h6,p,div";
    const blocks = body.find("main,article").find(blockSelector);
    result.paragraphs = (blocks.length ? blocks : body.find(blockSelector)).toArray()
      .filter((node) => node.name !== "div" || !$(node).find(blockSelector).length)
      .map((node) => {
        const block = $(node).clone();
        block.find("br").replaceWith("\n");
        return block.text().trim();
      }).filter(Boolean);
  }
  return result;
}
module.exports = {
  request,
  urlcheck,
  document,
  plain,
  normalize,
};
