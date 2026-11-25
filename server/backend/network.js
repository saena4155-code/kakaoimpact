const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns").promises;
const net = require("node:net");
const ipaddr = require("ipaddr.js");
const cheerio = require("cheerio");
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
async function document(url, hosts, { includeImages = false } = {}) {
  const r = await request(url, { hosts });
  if (!/text\/html|application\/xhtml/i.test(r.type)) throw Error("NOT_HTML");
  const charset = r.type.match(/charset=["']?([^;\s"']+)/i)?.[1] || "utf-8";
  const html = new TextDecoder(charset).decode(r.raw),
    $ = cheerio.load(html);
  $("script,style,noscript,template").remove();
  const text = normalize($.root().text());
  if ((!includeImages && text.length < 60) || /access denied|verify you are human|checking your browser/i.test(text.slice(0, 1200)))
    throw Error("BLOCKED_OR_EMPTY");
  const links = [];
  const labeledLinks = [];
  $("a[href]").each((_, a) => {
    try {
      const anchor = $(a);
      const href = urlcheck(new URL(anchor.attr("href"), r.url).href);
      links.push(href);
      if (includeImages) {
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
  if (includeImages) {
    result.labeledLinks = labeledLinks;
    result.headings = [
      $("meta[property='og:title']").attr("content"),
      $("h1").first().text(),
      $("title").text(),
    ].filter(Boolean);
    const exhibitionFields = $("dt + dd, li > strong + p").toArray().map((node) => ({
      label: normalize($(node).prev().text()),
      value: $(node).text().trim(),
    }));
    result.exhibitionNames = exhibitionFields.filter(({ label }) => /^전시\s*명$/u.test(label)).map(({ value }) => value);
    result.exhibitionSummary = exhibitionFields.find(({ label }) => /^전시\s*(?:요약|소개|내용)$/u.test(label))?.value || "";
    if (/^(?:www\.)?museum\.go\.kr$/iu.test(new URL(r.url).hostname)) {
      const intro = $(".board-view-content .outview-txt-box .view-info-cont").first();
      result.exhibitionBody = intro.children().toArray().map((node) => normalize($(node).text())).filter(Boolean).join("\n") || normalize(intro.text());
      const contact = exhibitionFields.find(({ label }) => /^담당\s*부서$/u.test(label))?.value || "";
      result.exhibitionPhone = contact.match(/\b02-\d{3,4}-\d{4}\b/u)?.[0] || "";
      result.museumAddress = text.match(/(?:서울시|서울특별시)\s+용산구\s+서빙고로\s+137\b/u)?.[0] || "";
    }
    const images = new Set();
    const contentImages = $("main img,article img");
    const nodes = [...(contentImages.length ? contentImages : $("img")).toArray(), ...$("meta[property='og:image']").toArray()];
    for (const node of nodes) {
      const image = $(node);
      const src = image.attr("data-src") || image.attr("src") || image.attr("content");
      if (!src) continue;
      try {
        images.add(urlcheck(new URL(src, r.url).href));
      } catch {}
      if (images.size === 8) break;
    }
    result.images = [...images];
    const body = $("body").clone();
    body.find("nav,header,footer,aside,[role='navigation'],[role='banner'],[role='contentinfo']").remove();
    const blocks = body.find("main,article").find("h2,h3,h4,h5,h6,p");
    result.paragraphs = (blocks.length ? blocks : body.find("h2,h3,h4,h5,h6,p")).toArray().map((p) => $(p).text().trim()).filter(Boolean);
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
