// The access board is stored in the public repository. Only this ciphertext
// is written. The passphrase never is.

export async function encryptBoard(secret, board) {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(board));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return { v: 1, iv: bytesToBase64(iv), ct: bytesToBase64(new Uint8Array(cipher)) };
}

export async function decryptBoard(secret, packed) {
  if (!packed || packed.v !== 1 || typeof packed.iv !== "string" || typeof packed.ct !== "string") {
    throw new Error("The access board could not be opened.");
  }
  const key = await deriveKey(secret);
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(packed.iv) },
    key,
    base64ToBytes(packed.ct)
  );
  const board = JSON.parse(new TextDecoder().decode(plain));
  if (!board || !Array.isArray(board.requests)) throw new Error("The access board could not be opened.");
  return board;
}

export async function safeEqual(left, right) {
  const [a, b] = await Promise.all([digest(String(left)), digest(String(right))]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function deriveKey(secret) {
  const material = await digest("abelrigm-access-v1\n" + String(secret));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function digest(text) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then((buf) => new Uint8Array(buf));
}

export function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(String(text).replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
