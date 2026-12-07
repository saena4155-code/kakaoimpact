"use strict";

const { httpError } = require("./http");

function createLive() {
  const connections = new Set();
  let sequence = 0;

  function connect(res, authorize) {
    if (!authorize()) throw httpError(401, "로그인이 필요해요.");
    if (connections.size >= 500) throw httpError(503, "잠시 후 다시 연결해 주세요.");
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    res.flushHeaders();
    const client = { res, authorize };
    connections.add(client);
    const timer = setInterval(() => {
      try {
        if (authorize()) return write(client, "event: heartbeat\ndata: {}\n\n");
      } catch {}
      revoke(client);
    }, 25000);
    res.once("close", () => {
      clearInterval(timer);
      connections.delete(client);
    });
    write(client, "event: ready\ndata: {}\n\n");
  }

  function write({ res }, chunk) {
    if (!res.destroyed && !res.writableEnded && !res.write(chunk)) res.end();
  }
  function revoke({ res }) {
    if (!res.destroyed && !res.writableEnded) res.end("event: revoked\ndata: {}\n\n");
  }

  function publish(groupId, type, audience) {
    if (!groupId && !audience?.sessionId) return;
    const change = { groupId, type, ...audience };
    const chunk = `id: ${++sequence}\nevent: change\ndata: ${JSON.stringify({ groupId, type })}\n\n`;
    for (const client of connections) {
      try {
        if (client.authorize(change)) write(client, chunk);
      } catch {
        client.res.end();
      }
    }
  }

  function revalidate() {
    for (const client of connections) {
      try {
        if (client.authorize()) continue;
      } catch {}
      revoke(client);
    }
  }

  return { connect, publish, revalidate };
}

module.exports = { createLive };
