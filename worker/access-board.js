// Pure rules for deleter access. A grant lasts five hours from the moment it
// is approved, and it is bound to the browser that asked.

export const GRANT_MS = 5 * 60 * 60 * 1000;
const PENDING_MS = 24 * 60 * 60 * 1000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const DENIED_INBOX_MS = 12 * 60 * 60 * 1000;

export const TOOL_LABELS = {
  lpn: "LPN Deleter",
  container: "Container deleter",
};

const STATE_ORDER = { pending: 0, active: 1, denied: 2 };

export function emptyBoard() {
  return { requests: [] };
}

export function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeTool(tool) {
  const value = String(tool || "");
  if (!Object.prototype.hasOwnProperty.call(TOOL_LABELS, value)) throw fail(400, "Unknown tool.");
  return value;
}

export function normalizeName(name) {
  const text = String(name || "").replace(/\s+/g, " ").trim();
  if (text.length < 2 || text.length > 40 || !/^[A-Za-z0-9][A-Za-z0-9 .'_-]*$/.test(text)) {
    throw fail(400, "Enter your login (2–40 letters or numbers).");
  }
  return text;
}

export function normalizeDevice(device) {
  const text = String(device || "").trim().toLowerCase();
  if (!/^[a-f0-9]{32,64}$/.test(text)) throw fail(400, "This browser has no access id.");
  return text;
}

function stamp(ms) {
  return new Date(ms).toISOString();
}

function at(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : 0;
}

function live(row, now) {
  return row.state === "pending" || (row.state === "active" && at(row.expiresAt) > now);
}

export function pruneRequests(requests, now) {
  const kept = (Array.isArray(requests) ? requests : []).filter((row) => {
    if (!row || typeof row !== "object") return false;
    if (row.state === "pending") return now - at(row.requestedAt) < PENDING_MS;
    if (row.state === "active") return now - at(row.expiresAt) < KEEP_MS;
    const last = at(row.decidedAt) || at(row.requestedAt);
    return now - last < KEEP_MS;
  });
  return kept.length > 400 ? kept.slice(-400) : kept;
}

export function requestAccess(board, input, now) {
  const tool = normalizeTool(input.tool);
  const name = normalizeName(input.name);
  const device = normalizeDevice(input.device);
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(input.id || "")) throw fail(400, "Missing request id.");
  let requests = pruneRequests(board && board.requests, now);
  const current = requests.find((row) => row.tool === tool && row.device === device && live(row, now));
  if (current) {
    if (current.state === "pending") current.name = name;
    return { board: { requests }, request: statusOf(current, now), created: false };
  }
  requests = requests.filter((row) => !(row.tool === tool && row.device === device));
  const request = {
    id: input.id,
    tool,
    name,
    device,
    state: "pending",
    requestedAt: stamp(now),
    decidedAt: "",
    expiresAt: "",
  };
  requests.push(request);
  return { board: { requests }, request: statusOf(request, now), created: true };
}

function findId(requests, id) {
  const row = requests.find((item) => item.id === id);
  if (!row) throw fail(404, "That request is gone.");
  return row;
}

export function grantAccess(board, id, now) {
  const requests = pruneRequests(board && board.requests, now);
  const row = findId(requests, id);
  if (row.state === "denied") throw fail(409, "That request was denied. They need to ask again.");
  row.state = "active";
  row.decidedAt = stamp(now);
  row.expiresAt = stamp(now + GRANT_MS);
  return { board: { requests }, request: inboxRow(row, now) };
}

export function denyAccess(board, id, now) {
  const requests = pruneRequests(board && board.requests, now);
  const row = findId(requests, id);
  row.state = "denied";
  row.decidedAt = stamp(now);
  row.expiresAt = "";
  return { board: { requests }, request: inboxRow(row, now) };
}

export function revokeAccess(board, id, now) {
  const requests = pruneRequests(board && board.requests, now);
  const row = findId(requests, id);
  row.state = "revoked";
  row.decidedAt = stamp(now);
  row.expiresAt = stamp(now);
  return { board: { requests }, request: inboxRow(row, now) };
}

export function statusFor(board, tool, device, now) {
  const safeTool = normalizeTool(tool);
  const safeDevice = normalizeDevice(device);
  const requests = pruneRequests(board && board.requests, now);
  const matches = requests.filter((row) => row.tool === safeTool && row.device === safeDevice);
  const row = matches[matches.length - 1];
  if (!row) return { state: "none", tool: safeTool, name: "", expiresAt: "" };
  return statusOf(row, now);
}

function statusOf(row, now) {
  let state = row.state;
  if (state === "active" && at(row.expiresAt) <= now) state = "expired";
  if (state === "revoked") state = "expired";
  return {
    state,
    tool: row.tool,
    name: row.name,
    expiresAt: state === "active" ? row.expiresAt : "",
  };
}

export function inbox(board, now) {
  const requests = pruneRequests(board && board.requests, now)
    .map((row) => inboxRow(row, now))
    .filter((row) => {
      if (row.state === "pending" || row.state === "active") return true;
      if (row.state === "denied") return now - at(row.decidedAt) < DENIED_INBOX_MS;
      return false;
    });
  requests.sort((a, b) => (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9) || String(a.requestedAt).localeCompare(String(b.requestedAt)));
  return { requests };
}

function inboxRow(row, now) {
  let state = row.state;
  if (state === "active" && at(row.expiresAt) <= now) state = "expired";
  return {
    id: row.id,
    tool: row.tool,
    label: TOOL_LABELS[row.tool] || row.tool,
    name: row.name,
    state,
    requestedAt: row.requestedAt,
    decidedAt: row.decidedAt,
    expiresAt: state === "active" ? row.expiresAt : "",
  };
}
