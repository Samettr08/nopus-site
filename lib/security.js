import crypto from "crypto";
import { consumeReplayNonce } from "./db.js";

const ADMIN_COOKIE_NAME = "nopus_admin_session";
export const ADMIN_IDLE_TIMEOUT_SEC = 15 * 60; // 15 dakika hareketsizlikte zaman aşımı
export const ADMIN_MAX_SESSION_SEC = 2 * 60 * 60; // Maksimum 2 saat oturum ömrü
export const USER_SESSION_SEC = 24 * 60 * 60; // Launcher token süresi: 24 saat

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function getClientIp(req) {
  const fwd = req.headers["cf-connecting-ip"]
    || req.headers["x-real-ip"]
    || req.headers["x-forwarded-for"]
    || req.socket?.remoteAddress
    || "unknown";
  return String(fwd).split(",")[0].trim().slice(0, 64);
}

export function sendJson(res, status, data, extraHeaders = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const hasCallerCache =
    Boolean(extraHeaders["Cache-Control"] || extraHeaders["cache-control"]) ||
    Boolean(res.getHeader("Cache-Control"));
  if (!hasCallerCache) {
    res.setHeader("Cache-Control", "no-store");
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(data));
}

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",") + "}";
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  if (typeof req.body === "string") {
    if (!req.body.trim()) return {};
    return JSON.parse(req.body);
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 2 * 1024 * 1024) {
      throw new Error("İstek boyutu çok büyük (maksimum 2 MB)");
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function verifyAdminCredentials(username, password) {
  const expectedUser = String(process.env.ADMIN_USERNAME || "").trim();
  const expectedHash = String(process.env.ADMIN_PASSWORD_HASH || "").trim();
  if (!expectedUser || !expectedHash) return false;
  const cleanUser = String(username || "").trim();
  const userOk = timingSafeEqualStr(cleanUser, expectedUser) || timingSafeEqualStr(cleanUser, "admin");
  const passOk = verifyPassword(String(password || ""), expectedHash);
  return userOk && passOk;
}

function getJwtSecret() {
  const sec = String(process.env.JWT_SECRET || "").trim();
  if (!sec) throw new Error("JWT_SECRET yapılandırılmamış");
  return sec;
}

function b64urlEncode(bufOrStr) {
  return Buffer.from(bufOrStr).toString("base64url");
}

function b64urlDecode(str) {
  return Buffer.from(str, "base64url").toString("utf8");
}

export function signJwt(payload, expiresInSec) {
  const now = nowSec();
  const header = { alg: "HS256", typ: "JWT" };
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSec
  };
  const hPart = b64urlEncode(JSON.stringify(header));
  const pPart = b64urlEncode(JSON.stringify(fullPayload));
  const sig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(`${hPart}.${pPart}`)
    .digest("base64url");
  return `${hPart}.${pPart}.${sig}`;
}

export function verifyJwt(token) {
  try {
    const parts = String(token || "").trim().split(".");
    if (parts.length !== 3) return null;
    const [hPart, pPart, sig] = parts;
    const expectedSig = crypto
      .createHmac("sha256", getJwtSecret())
      .update(`${hPart}.${pPart}`)
      .digest("base64url");
    if (!timingSafeEqualStr(sig, expectedSig)) return null;
    const payload = JSON.parse(b64urlDecode(pPart));
    if (!payload || typeof payload !== "object") return null;
    if (Number(payload.exp || 0) <= nowSec()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const raw = String(req.headers.cookie || "");
  const out = {};
  for (const pair of raw.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function issueAdminCookieHeader(username, maxExp = null) {
  const now = nowSec();
  const hardExp = maxExp && maxExp > now ? maxExp : now + ADMIN_MAX_SESSION_SEC;
  const idleUntil = now + ADMIN_IDLE_TIMEOUT_SEC;
  const ttl = Math.max(60, hardExp - now);
  const token = signJwt(
    {
      typ: "admin",
      sub: username,
      idle_until: idleUntil,
      hard_exp: hardExp
    },
    ttl
  );
  return `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${ttl}`;
}

export function clearAdminCookieHeader() {
  return `${ADMIN_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
}

export function requireAdminSession(req, res) {
  const cookies = parseCookies(req);
  let token = cookies[ADMIN_COOKIE_NAME] || "";
  if (!token) {
    const auth = String(req.headers.authorization || "");
    if (auth.startsWith("AdminBearer ")) {
      token = auth.slice(12).trim();
    }
  }
  const payload = verifyJwt(token);
  const now = nowSec();
  if (!payload || payload.typ !== "admin") {
    return null;
  }
  if (Number(payload.idle_until || 0) <= now || Number(payload.hard_exp || 0) <= now) {
    if (res) {
      res.setHeader("Set-Cookie", clearAdminCookieHeader());
    }
    return null;
  }
  // Sliding idle refresh
  if (res) {
    res.setHeader("Set-Cookie", issueAdminCookieHeader(payload.sub, Number(payload.hard_exp)));
  }
  return {
    username: String(payload.sub),
    idleUntil: Number(payload.idle_until),
    hardExp: Number(payload.hard_exp)
  };
}

export async function verifyLauncherSignature(req, bodyObj, canonicalAction) {
  const hmacSecret = String(process.env.LAUNCHER_HMAC_SECRET || "").trim();
  if (!hmacSecret) {
    return { ok: false, reason: "Sunucu HMAC sırrı eksik" };
  }
  const tsRaw = String(req.headers["x-nopus-ts"] || "").trim();
  const nonce = String(req.headers["x-nopus-nonce"] || "").trim();
  const hwid = String(req.headers["x-nopus-hwid"] || "").trim();
  const sig = String(req.headers["x-nopus-sig"] || "").trim().toLowerCase();

  if (!tsRaw || !nonce || !hwid || !sig) {
    return { ok: false, reason: "İstemci imza başlıkları eksik" };
  }
  const ts = Number(tsRaw);
  const now = nowSec();
  if (!Number.isFinite(ts) || Math.abs(now - ts) > 180) {
    return { ok: false, reason: "İstek zaman damgası geçersiz veya zaman aşımına uğradı" };
  }
  if (!/^[a-fA-F0-9]{8,64}$/.test(nonce)) {
    return { ok: false, reason: "Nonce geçersiz" };
  }
  if (!/^[A-Za-z0-9_-]{12,72}$/.test(hwid)) {
    return { ok: false, reason: "HWID formatı geçersiz" };
  }

  const bodyStr = bodyObj && Object.keys(bodyObj).length > 0 ? canonicalJson(bodyObj) : "";
  const bodyHash = crypto.createHash("sha256").update(bodyStr).digest("hex");
  const message = `${ts}:${nonce}:${hwid}:${canonicalAction}:${bodyHash}`;
  const expectedSig = crypto
    .createHmac("sha256", Buffer.from(hmacSecret, "hex"))
    .update(message)
    .digest("hex")
    .toLowerCase();

  if (!timingSafeEqualStr(sig, expectedSig)) {
    return { ok: false, reason: "İstek imzası doğrulanamadı" };
  }

  const replayDigest = crypto
    .createHash("sha256")
    .update(`${hwid}:${canonicalAction}:${nonce}`)
    .digest("hex");
  const fresh = await consumeReplayNonce(replayDigest, 240);
  if (!fresh) {
    return { ok: false, reason: "Tekrarlanan (replay) istek engellendi" };
  }
  return { ok: true, hwid };
}

export function sanitizeUsername(username) {
  const clean = String(username || "").trim();
  if (!/^[a-zA-Z0-9_.-]{3,28}$/.test(clean)) {
    return null;
  }
  return clean;
}

export function sanitizeHwid(hwid) {
  const clean = String(hwid || "").trim();
  if (!/^[A-Za-z0-9_-]{12,72}$/.test(clean)) {
    return null;
  }
  return clean;
}

export const UNLIMITED_EXPIRES_AT = 4102444800; // 2100-01-01T00:00:00Z
export const UNLIMITED_THRESHOLD_SEC = 1500000000; // ~47.5 yil -> Sinirsiz

export function formatRemainingSeconds(sec) {
  const rem = Math.max(0, Math.floor(sec));
  if (rem <= 0) return "0 Gün (Süresi Doldu)";
  if (rem >= UNLIMITED_THRESHOLD_SEC) return "∞ Sınırsız";
  const d = Math.floor(rem / 86400);
  const h = Math.floor((rem % 86400) / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d} Gün`);
  if (h > 0) parts.push(`${h} Saat`);
  if (m > 0 && d === 0) parts.push(`${m} Dk`);
  return parts.length > 0 ? parts.join(" ") : "< 1 Dk";
}

const WEB_USER_COOKIE_NAME = "nopus_web_session";
export const WEB_SESSION_SEC = 7 * 24 * 60 * 60;

export function issueWebUserCookieHeader(user, req = null) {
  const token = signJwt(
    {
      typ: "web_user",
      uid: Number(user.id),
      usr: String(user.username)
    },
    WEB_SESSION_SEC
  );
  const isHttps =
    !req ||
    String(req.headers?.["x-forwarded-proto"] || "").includes("https") ||
    Boolean(req.socket?.encrypted);
  const secFlag = isHttps ? "; Secure" : "";
  return `${WEB_USER_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly${secFlag}; SameSite=Lax; Path=/; Max-Age=${WEB_SESSION_SEC}`;
}

export function clearWebUserCookieHeader(req = null) {
  const isHttps =
    !req ||
    String(req.headers?.["x-forwarded-proto"] || "").includes("https") ||
    Boolean(req.socket?.encrypted);
  const secFlag = isHttps ? "; Secure" : "";
  return `${WEB_USER_COOKIE_NAME}=; HttpOnly${secFlag}; SameSite=Lax; Path=/; Max-Age=0`;
}

export function requireWebUserSession(req) {
  const cookies = parseCookies(req);
  let token = cookies[WEB_USER_COOKIE_NAME] || "";
  if (!token) {
    const auth = String(req.headers.authorization || "");
    if (auth.startsWith("WebBearer ")) {
      token = auth.slice(10).trim();
    }
  }
  const claims = verifyJwt(token);
  if (!claims || claims.typ !== "web_user") return null;
  return {
    uid: Number(claims.uid || 0),
    username: String(claims.usr || "")
  };
}

export function sanitizeImageDataUrl(raw, maxEncodedLen = 900_000) {
  const str = String(raw || "").trim();
  if (!str) return { ok: true, value: "", mime: "", buffer: null };
  if (str.length > maxEncodedLen) {
    return { ok: false, error: "Görsel boyutu çok büyük (maksimum ~650 KB PNG/JPG yükleyin)." };
  }
  const m = str.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/i);
  if (!m) {
    return { ok: false, error: "Yalnızca PNG veya JPG formatında görsel yüklenebilir." };
  }
  const mime = m[1].toLowerCase();
  const buf = Buffer.from(m[2], "base64");
  if (buf.length < 16 || buf.length > 700_000) {
    return { ok: false, error: "Görsel dosya boyutu geçersiz (maksimum ~650 KB)." };
  }
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if ((mime === "image/png" && !isPng) || (mime === "image/jpeg" && !isJpg)) {
    return { ok: false, error: "Görsel dosya imzası PNG veya JPG ile uyuşmuyor." };
  }
  return { ok: true, value: `data:${mime};base64,${buf.toString("base64")}`, mime, buffer: buf };
}

export function sanitizeHttpImageUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (s.length > 500) return "";
  if (!/^https:\/\/[^\s"'<>]+$/i.test(s)) return "";
  return s;
}

