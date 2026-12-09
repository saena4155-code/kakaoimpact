"use strict";
// S3 최소 클라이언트: AWS 서명 v4(SigV4)로 presigned 주소와 서버 쪽 요청(PUT·HEAD·GET·DELETE)을 만든다.
// 자격 증명은 환경변수(AWS_ACCESS_KEY_ID 등, PC 개발용)가 있으면 그것을, 없으면 EC2 인스턴스 역할(IMDSv2)을 쓴다.
// 서버에 액세스 키를 두지 않는 것이 기본이다.
const crypto = require("node:crypto");

const hmac = (key, value) => crypto.createHmac("sha256", key).update(value).digest();
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
// RFC 3986: S3는 '~'도 그대로 둔다. 경로의 '/'는 유지한다.
const encode = (value) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const encodeKey = (key) => key.split("/").map(encode).join("/");
const amzDate = (date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

function signingKey(secret, day, region) {
  return hmac(hmac(hmac(hmac("AWS4" + secret, day), region), "s3"), "aws4_request");
}

function canonicalQuery(params) {
  return Object.keys(params).sort().map((k) => encode(k) + "=" + encode(params[k])).join("&");
}

// 버킷 이름에 점이 없으면 가상 호스트 방식(https://bucket.s3.region.amazonaws.com)을 쓴다.
function endpoint(bucket, region) {
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}

function presign({ method, bucket, region, key, credentials, expires = 300, headers = {}, query = {}, date = new Date(), host }) {
  const base = host ? new URL(host) : new URL(endpoint(bucket, region));
  const time = amzDate(date);
  const day = time.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const signed = { host: base.host, ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])) };
  const names = Object.keys(signed).sort();
  const params = {
    ...query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${credentials.accessKeyId}/${scope}`,
    "X-Amz-Date": time,
    "X-Amz-Expires": String(expires),
    "X-Amz-SignedHeaders": names.join(";"),
    ...(credentials.sessionToken ? { "X-Amz-Security-Token": credentials.sessionToken } : {}),
  };
  const path = "/" + encodeKey(key);
  const request = [method, path, canonicalQuery(params), names.map((n) => `${n}:${signed[n]}\n`).join(""), names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", time, scope, hash(request)].join("\n");
  const signature = hmac(signingKey(credentials.secretAccessKey, day, region), toSign).toString("hex");
  return `${base.origin}${path}?${canonicalQuery(params)}&X-Amz-Signature=${signature}`;
}

// 헤더 방식 서명(서버가 직접 보내는 요청)
function signHeaders({ method, url, region, credentials, headers = {}, body = Buffer.alloc(0), date = new Date() }) {
  const u = new URL(url);
  const time = amzDate(date);
  const day = time.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const payload = hash(body);
  const all = {
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])),
    host: u.host,
    "x-amz-content-sha256": payload,
    "x-amz-date": time,
    ...(credentials.sessionToken ? { "x-amz-security-token": credentials.sessionToken } : {}),
  };
  const names = Object.keys(all).sort();
  const query = [...u.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => encode(k) + "=" + encode(v)).join("&");
  const request = [method, u.pathname, query, names.map((n) => `${n}:${all[n]}\n`).join(""), names.join(";"), payload].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", time, scope, hash(request)].join("\n");
  const signature = hmac(signingKey(credentials.secretAccessKey, day, region), toSign).toString("hex");
  delete all.host;
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

// 자격 증명: 환경변수 → EC2 인스턴스 역할(IMDSv2). 만료 5분 전에 새로 받는다.
function credentialProvider({ env = process.env, fetchImpl = fetch } = {}) {
  let cached = null;
  return async function credentials() {
    if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY)
      return { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || "" };
    if (cached && cached.expires - Date.now() > 5 * 60 * 1000) return cached;
    const imds = "http://169.254.169.254";
    const signal = () => AbortSignal.timeout(2000);
    const token = await (await fetchImpl(imds + "/latest/api/token", {
      method: "PUT", headers: { "X-aws-ec2-metadata-token-ttl-seconds": "21600" }, signal: signal(),
    })).text();
    const head = { headers: { "X-aws-ec2-metadata-token": token }, signal: signal() };
    const role = (await (await fetchImpl(imds + "/latest/meta-data/iam/security-credentials/", head)).text()).split("\n")[0].trim();
    if (!role) throw Error("S3_NO_INSTANCE_ROLE");
    const data = await (await fetchImpl(imds + "/latest/meta-data/iam/security-credentials/" + encodeURIComponent(role), {
      headers: { "X-aws-ec2-metadata-token": token }, signal: signal(),
    })).json();
    if (!data.AccessKeyId) throw Error("S3_NO_INSTANCE_ROLE");
    cached = { accessKeyId: data.AccessKeyId, secretAccessKey: data.SecretAccessKey, sessionToken: data.Token, expires: Date.parse(data.Expiration) };
    return cached;
  };
}

function createS3({ bucket, region, credentials = credentialProvider(), fetchImpl = fetch, host }) {
  const base = host || endpoint(bucket, region);
  async function send(method, key, { body, headers = {}, query = "" } = {}) {
    const url = `${base}/${encodeKey(key)}${query}`;
    const payload = body || Buffer.alloc(0);
    const signed = signHeaders({ method, url, region, credentials: await credentials(), headers, body: payload });
    const response = await fetchImpl(url, { method, headers: signed, body: body || undefined, signal: AbortSignal.timeout(30000) });
    return response;
  }
  return {
    endpointOrigin: new URL(base).origin,
    async presignPut(key, { contentType, contentLength, expires = 300 }) {
      return presign({ method: "PUT", bucket, region, key, credentials: await credentials(), expires, host,
        headers: { "content-type": contentType, "content-length": contentLength } });
    },
    // date를 같은 값(예: 정각)으로 주면 그동안 같은 주소가 나와 브라우저 캐시가 그대로 쓰인다.
    // until: 이 주소가 실제로 유효한 마지막 시각(서명 만료와 임시 자격 증명 만료 중 이른 쪽).
    async presignGet(key, { expires = 600, date = new Date(), cacheControl } = {}) {
      const creds = await credentials();
      const query = cacheControl ? { "response-cache-control": cacheControl } : {};
      const url = presign({ method: "GET", bucket, region, key, credentials: creds, expires, host, date, query });
      return { url, until: Math.min(date.getTime() + expires * 1000, creds.expires || Infinity) };
    },
    async put(key, body, contentType, cacheControl = "private, max-age=31536000, immutable") {
      // content-length는 fetch가 body로 직접 넣는다. 우리가 같이 넣으면 Node 22의 fetch가
      // "invalid content-length header"로 거절한다(서명에도 넣지 않는다).
      const r = await send("PUT", key, { body: Buffer.from(body), headers: { "content-type": contentType, "cache-control": cacheControl } });
      if (!r.ok) throw Error("S3_PUT_" + r.status);
    },
    async head(key) {
      const r = await send("HEAD", key);
      if (r.status === 404 || r.status === 403) return null;
      if (!r.ok) throw Error("S3_HEAD_" + r.status);
      return { size: Number(r.headers.get("content-length")), contentType: r.headers.get("content-type") || "" };
    },
    async firstBytes(key, count = 16) {
      const r = await send("GET", key, { headers: { range: `bytes=0-${count - 1}` } });
      if (!r.ok) throw Error("S3_GET_" + r.status);
      return Buffer.from(await r.arrayBuffer());
    },
    async remove(key) {
      const r = await send("DELETE", key);
      if (!r.ok && r.status !== 404) throw Error("S3_DELETE_" + r.status);
    },
  };
}

module.exports = { createS3, presign, signHeaders, credentialProvider };
