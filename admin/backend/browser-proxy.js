"use strict";
const http = require("node:http");
const net = require("node:net");
const { once } = require("node:events");
const { urlcheck, publicAddresses } = require("../../server/backend/network");

// Chromium cannot resolve or connect to an unchecked upstream address. HTTPS
// tunnels are pinned to a public IP while Chromium still verifies the certificate.
async function browserProxy(hosts) {
  const sockets = new Set();
  const remember = (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(12000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    return socket;
  };
  const peer = async (raw) => {
    const url = new URL(urlcheck(raw));
    if (!hosts.has(url.hostname)) throw Error("HOST_NOT_APPROVED");
    const [address] = await publicAddresses(url.hostname);
    return { url, address: address.address };
  };
  const server = http.createServer(async (req, res) => {
    try {
      const { url, address } = await peer(req.url);
      if (url.protocol !== "http:" || !["GET", "HEAD", "POST"].includes(req.method)) throw Error("UNSUPPORTED_REQUEST");
      const headers = { ...req.headers, host: url.host };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const outbound = http.request({ host: address, port: 80, method: req.method,
        path: url.pathname + url.search, headers, agent: false }, (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
        upstream.on("error", () => res.destroy());
      });
      outbound.on("socket", remember);
      outbound.on("error", () => res.destroy());
      req.pipe(outbound);
    } catch {
      res.writeHead(403).end();
    }
  });
  server.on("connection", remember);
  server.on("connect", async (req, client, head) => {
    try {
      if (!/^[a-z0-9.-]+:443$/i.test(req.url)) throw Error("UNSUPPORTED_TUNNEL");
      const { address } = await peer("https://" + req.url);
      if (client.destroyed) return;
      const upstream = remember(net.connect(443, address));
      upstream.once("close", () => client.destroy());
      client.once("close", () => upstream.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        upstream.pipe(client).pipe(upstream);
      });
    } catch {
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: "http://127.0.0.1:" + server.address().port,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { browserProxy };
