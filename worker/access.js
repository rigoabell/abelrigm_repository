import { REPO } from "../docs/inventory/github-save.js";
import { decryptBoard, encryptBoard, safeEqual, bytesToBase64, base64ToBytes } from "./access-crypto.js";
import {
  denyAccess,
  emptyBoard,
  fail,
  grantAccess,
  inbox,
  requestAccess,
  revokeAccess,
  statusFor,
} from "./access-board.js";

const API = "https://api.github.com/repos/" + REPO;
const BOARD_PATH = "/contents/access/board.json";
const CACHE_MS = 5000;
const NOT_CONNECTED = "Access grants are not connected yet.";

let cache = { at: 0, sha: null, board: null };
const hits = new Map();

export function clearAccessCache() {
  cache = { at: 0, sha: null, board: null };
  hits.clear();
}

export async function handleAccess(request, env, url, call) {
  if (!url.pathname.startsWith("/access")) return null;
  try {
    if (request.method === "POST" && url.pathname === "/access/request") return await postRequest(request, env, call);
    if (request.method === "POST" && url.pathname === "/access/status") return await getStatus(request, env, call);
    if (request.method === "POST" && url.pathname === "/access/admin/unlock") {
      await assertAdmin(request, env);
      return json({ ok: true });
    }
    if (request.method === "GET" && url.pathname === "/access/admin/inbox") {
      await assertAdmin(request, env);
      if (limited("inbox:" + clientIp(request), 60, 60 * 1000)) throw fail(429, "Too many refreshes. Wait a minute.");
      const loaded = await loadBoard(env, github(env, call), false);
      return json(inbox(loaded.board, Date.now()));
    }
    if (request.method === "POST" && url.pathname === "/access/admin/grant") return await decide(request, env, call, grantAccess);
    if (request.method === "POST" && url.pathname === "/access/admin/deny") return await decide(request, env, call, denyAccess);
    if (request.method === "POST" && url.pathname === "/access/admin/revoke") return await decide(request, env, call, revokeAccess);
    return json({ error: "Not found." }, 404);
  } catch (error) {
    const status = error && error.status ? error.status : 502;
    const message = error && error.message ? error.message : "Access check failed.";
    return json({ error: message }, status);
  }
}

async function postRequest(request, env, call) {
  requireReady(env);
  const body = await readBody(request);
  const device = String(body.device || "");
  if (limited("request:" + device, 6, 60 * 60 * 1000)) throw fail(429, "Too many requests. Wait and try again.");
  const now = Date.now();
  const id = crypto.randomUUID();
  const result = await mutate(env, call, (board) => requestAccess(board, {
    tool: body.tool,
    name: body.name,
    device,
    id,
  }, now));
  return json({ ok: true, created: result.created, ...result.request });
}

async function getStatus(request, env, call) {
  requireReady(env);
  const body = await readBody(request);
  const device = String(body.device || "");
  if (limited("status:" + clientIp(request) + ":" + device, 30, 60 * 1000)) {
    throw fail(429, "Too many access checks. Wait a minute.");
  }
  const loaded = await loadBoard(env, github(env, call), false);
  return json(statusFor(loaded.board, body.tool, device, Date.now()));
}

async function decide(request, env, call, change) {
  await assertAdmin(request, env);
  const body = await readBody(request);
  const id = String(body.id || "");
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) throw fail(400, "Missing request id.");
  const result = await mutate(env, call, (board) => change(board, id, Date.now()));
  return json({ ok: true, request: result.request });
}

async function assertAdmin(request, env) {
  requireReady(env);
  const ip = clientIp(request);
  if (locked("admin-fail:" + ip, 8, 10 * 60 * 1000)) throw fail(429, "Too many passphrase attempts. Wait and try again.");
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const ok = token ? await safeEqual(token, env.ACCESS_ADMIN_SECRET) : false;
  if (!ok) {
    limited("admin-fail:" + ip, 8, 10 * 60 * 1000);
    throw fail(401, "Incorrect passphrase.");
  }
}

function requireReady(env) {
  if (!env || !env.GITHUB_TOKEN || !env.ACCESS_ADMIN_SECRET) throw fail(503, NOT_CONNECTED);
}

async function mutate(env, call, change) {
  const githubCall = github(env, call);
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const loaded = await readStoredBoard(githubCall, env.ACCESS_ADMIN_SECRET);
    const result = await change(loaded.board);
    try {
      const sha = await writeStoredBoard(githubCall, env.ACCESS_ADMIN_SECRET, result.board, loaded.sha);
      cache = { at: Date.now(), sha, board: result.board };
      return result;
    } catch (error) {
      lastError = error;
      if (!error || error.status !== 409) throw error;
    }
  }
  throw lastError || fail(409, "The access board changed. Try again.");
}

async function loadBoard(env, githubCall, force) {
  if (!force && cache.board && Date.now() - cache.at < CACHE_MS) return cache;
  const loaded = await readStoredBoard(githubCall, env.ACCESS_ADMIN_SECRET);
  cache = { at: Date.now(), sha: loaded.sha, board: loaded.board };
  return cache;
}

export async function readStoredBoard(call, secret) {
  const response = await call("GET", BOARD_PATH);
  if (response.status === 404) return { sha: null, board: emptyBoard() };
  if (!response.ok) throw fail(502, "The access board could not be read.");
  const content = response.data && response.data.content;
  const sha = response.data && response.data.sha;
  if (!content || !sha) throw fail(502, "The access board could not be read.");
  let packed;
  try {
    packed = JSON.parse(new TextDecoder().decode(base64ToBytes(content)));
  } catch (error) {
    throw fail(503, "The access board could not be opened.");
  }
  try {
    return { sha, board: await decryptBoard(secret, packed) };
  } catch (error) {
    throw fail(503, "The grant passphrase no longer opens the saved board.");
  }
}

export async function writeStoredBoard(call, secret, board, sha) {
  const packed = await encryptBoard(secret, board);
  const payload = {
    message: "Update deleter access board.",
    content: bytesToBase64(new TextEncoder().encode(JSON.stringify(packed))),
    branch: "main",
  };
  if (sha) payload.sha = sha;
  const response = await call("PUT", BOARD_PATH, payload);
  if (response.status === 409 || response.status === 422) throw fail(409, "The access board changed. Try again.");
  if (!response.ok) throw fail(502, "The access board could not be saved.");
  const content = response.data && response.data.content;
  const nextSha = (content && content.sha) || (response.data && response.data.sha);
  if (!nextSha) throw fail(502, "The access board could not be saved.");
  return nextSha;
}

function github(env, call) {
  if (call) return call;
  return (method, path, payload) => callGitHub(env.GITHUB_TOKEN, method, path, payload);
}

async function callGitHub(token, method, path, payload) {
  const headers = {
    Authorization: "Bearer " + token,
    Accept: "application/vnd.github+json",
    "User-Agent": "abelrigm-access",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(API + path, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (error) {
      data = { message: text.slice(0, 180) };
    }
  }
  return { ok: response.ok, status: response.status, data };
}

async function readBody(request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object") throw fail(400, "The request was empty.");
    return body;
  } catch (error) {
    if (error && error.status) throw error;
    throw fail(400, "The request was not valid JSON.");
  }
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "unknown";
}

function bucket(key, windowMs) {
  const now = Date.now();
  const recent = (hits.get(key) || []).filter((time) => now - time < windowMs);
  hits.set(key, recent);
  return recent;
}

function locked(key, max, windowMs) {
  return bucket(key, windowMs).length >= max;
}

function limited(key, max, windowMs) {
  const recent = bucket(key, windowMs);
  if (recent.length >= max) return true;
  recent.push(Date.now());
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return false;
}
