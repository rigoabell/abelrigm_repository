import assert from "node:assert/strict";
import { GRANT_MS, denyAccess, grantAccess, inbox, requestAccess, statusFor } from "../worker/access-board.js";
import { decryptBoard, encryptBoard } from "../worker/access-crypto.js";
import { clearAccessCache, handleAccess } from "../worker/access.js";
import worker from "../worker/index.js";

const device = "ab".repeat(16);
const now = Date.parse("2026-12-11T18:00:00.000Z");

const asked = requestAccess({ requests: [] }, {
  tool: "lpn",
  name: "abelrigm",
  device,
  id: "req-0001",
}, now);
assert.equal(asked.created, true);
assert.equal(asked.request.state, "pending");

const again = requestAccess(asked.board, {
  tool: "lpn",
  name: "abelrigm",
  device,
  id: "req-0002",
}, now + 1000);
assert.equal(again.created, false);
assert.equal(again.board.requests.length, 1);

const granted = grantAccess(again.board, "req-0001", now);
assert.equal(Date.parse(granted.request.expiresAt) - now, GRANT_MS);
assert.equal(statusFor(granted.board, "lpn", device, now + GRANT_MS - 1).state, "active");
assert.equal(statusFor(granted.board, "lpn", device, now + GRANT_MS).state, "expired");
assert.equal(statusFor(granted.board, "container", device, now).state, "none");
assert.equal(statusFor(granted.board, "lpn", "cd".repeat(16), now).state, "none");

const denied = denyAccess(asked.board, "req-0001", now);
assert.equal(denied.request.state, "denied");
assert.equal(inbox(denied.board, now).requests[0].state, "denied");
assert.equal("device" in inbox(granted.board, now).requests[0], false);
assert.equal(JSON.stringify(inbox(granted.board, now)).includes(device), false);

const secret = "correct horse battery staple";
const packed = await encryptBoard(secret, granted.board);
assert.equal(JSON.stringify(packed).includes("abelrigm"), false);
assert.equal((await decryptBoard(secret, packed)).requests[0].name, "abelrigm");
await assert.rejects(() => decryptBoard("wrong passphrase here", packed));

clearAccessCache();
const env = { GITHUB_TOKEN: "token", ACCESS_ADMIN_SECRET: secret };
let file = null;
const call = async (method, path, body) => {
  assert.equal(path, "/contents/access/board.json");
  if (method === "GET") {
    if (!file) return { ok: false, status: 404, data: null };
    return { ok: true, status: 200, data: { content: file.content, sha: file.sha } };
  }
  assert.equal(method, "PUT");
  assert.equal(body.message, "Update deleter access board.");
  assert.equal(JSON.stringify(body).includes("abelrigm"), false);
  if (file && body.sha !== file.sha) return { ok: false, status: 409, data: {} };
  file = { content: body.content, sha: file ? "sha-2" : "sha-1" };
  return { ok: true, status: 201, data: { content: { sha: file.sha } } };
};

async function send(method, path, body, admin) {
  const headers = { "Content-Type": "application/json" };
  if (admin) headers.Authorization = "Bearer " + secret;
  const request = new Request("https://worker.test" + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handleAccess(request, env, new URL(request.url), call);
}

const created = await (await send("POST", "/access/request", { tool: "lpn", name: "abelrigm", device })).json();
assert.equal(created.state, "pending");
assert.equal(created.created, true);
const waiting = await (await send("POST", "/access/status", { tool: "lpn", device })).json();
assert.equal(waiting.state, "pending");

const queued = await (await send("GET", "/access/admin/inbox", undefined, true)).json();
assert.equal(queued.requests.length, 1);
const requestId = queued.requests[0].id;

const refused = await send("POST", "/access/admin/grant", { id: requestId }, false);
assert.equal(refused.status, 401);

const approved = await (await send("POST", "/access/admin/grant", { id: requestId }, true)).json();
assert.equal(approved.request.state, "active");
const until = Date.parse(approved.request.expiresAt);
assert.ok(Math.abs(until - (Date.now() + GRANT_MS)) < 5000);

const active = await (await send("POST", "/access/status", { tool: "lpn", device })).json();
assert.equal(active.state, "active");
const list = await (await send("GET", "/access/admin/inbox", undefined, true)).json();
assert.equal(list.requests.length, 1);
assert.equal(list.requests[0].name, "abelrigm");
assert.equal(JSON.stringify(list).includes(device), false);

const offline = await handleAccess(
  new Request("https://worker.test/access/status", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool: "lpn", device }),
  }),
  { GITHUB_TOKEN: "token" },
  new URL("https://worker.test/access/status"),
  call
);
assert.equal(offline.status, 503);

const health = await worker.fetch(new Request("https://worker.test/health"));
assert.equal(health.status, 200);
assert.equal((await health.json()).ok, true);
const blocked = await worker.fetch(new Request("https://worker.test/access/status", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "https://rigoabell.github.io" },
  body: JSON.stringify({ tool: "lpn", device }),
}));
assert.equal(blocked.status, 503);
assert.equal(blocked.headers.get("access-control-allow-headers"), "Content-Type, Authorization");
