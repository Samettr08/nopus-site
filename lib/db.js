// Parameterized Cloudflare D1 Gateway Client (Zero SQL concatenation)

function getGatewayConfig() {
  const url = String(process.env.D1_GATEWAY_URL || "").trim().replace(/\/+$/, "");
  const secret = String(process.env.D1_GATEWAY_SECRET || "").trim();
  if (!url || !secret) {
    throw new Error("Veritabanı yapılandırması eksik (D1_GATEWAY_URL / D1_GATEWAY_SECRET)");
  }
  return { url, secret };
}

export async function dbQuery(sql, params = []) {
  const { url, secret } = getGatewayConfig();
  const res = await fetch(`${url}/query`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${secret}`
    },
    body: JSON.stringify({ sql, params })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `D1 query failed (HTTP ${res.status})`);
  }
  return {
    results: Array.isArray(data.results) ? data.results : [],
    meta: data.meta || {}
  };
}

export async function dbFirst(sql, params = []) {
  const res = await dbQuery(sql, params);
  return res.results.length > 0 ? res.results[0] : null;
}

export async function dbRun(sql, params = []) {
  return dbQuery(sql, params);
}

export async function dbBatch(statements) {
  const { url, secret } = getGatewayConfig();
  const res = await fetch(`${url}/batch`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${secret}`
    },
    body: JSON.stringify({ statements })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    throw new Error(data.error || `D1 batch failed (HTTP ${res.status})`);
  }
  return Array.isArray(data.results) ? data.results : [];
}

export async function writeAuditLog({
  level = "info",
  eventType = "event",
  actor = "",
  target = "",
  ip = "",
  hwid = "",
  detail = ""
}) {
  try {
    const now = Math.floor(Date.now() / 1000);
    await dbRun(
      `INSERT INTO audit_logs (level, event_type, actor, target, ip, hwid, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(level).slice(0, 24),
        String(eventType).slice(0, 64),
        String(actor).slice(0, 64),
        String(target).slice(0, 128),
        String(ip).slice(0, 64),
        String(hwid).slice(0, 80),
        String(detail).slice(0, 500),
        now
      ]
    );
  } catch {
    // Non-fatal telemetry write
  }
}

export async function checkRateLimit(key, maxAttempts = 8, windowSec = 300, blockSec = 900) {
  const now = Math.floor(Date.now() / 1000);
  const safeKey = String(key).slice(0, 128);
  const row = await dbFirst(
    `SELECT key, attempts, window_start, blocked_until FROM rate_limits WHERE key = ?`,
    [safeKey]
  );

  if (!row) {
    await dbRun(
      `INSERT INTO rate_limits (key, attempts, window_start, blocked_until) VALUES (?, 1, ?, 0)`,
      [safeKey, now]
    );
    return { allowed: true, retryAfter: 0 };
  }

  if (Number(row.blocked_until || 0) > now) {
    return { allowed: false, retryAfter: Number(row.blocked_until) - now };
  }

  const windowAge = now - Number(row.window_start || 0);
  if (windowAge > windowSec) {
    await dbRun(
      `UPDATE rate_limits SET attempts = 1, window_start = ?, blocked_until = 0 WHERE key = ?`,
      [now, safeKey]
    );
    return { allowed: true, retryAfter: 0 };
  }

  const nextAttempts = Number(row.attempts || 0) + 1;
  if (nextAttempts > maxAttempts) {
    const blockedUntil = now + blockSec;
    await dbRun(
      `UPDATE rate_limits SET attempts = ?, blocked_until = ? WHERE key = ?`,
      [nextAttempts, blockedUntil, safeKey]
    );
    return { allowed: false, retryAfter: blockSec };
  }

  await dbRun(
    `UPDATE rate_limits SET attempts = ? WHERE key = ?`,
    [nextAttempts, safeKey]
  );
  return { allowed: true, retryAfter: 0 };
}

export async function clearRateLimit(key) {
  await dbRun(`DELETE FROM rate_limits WHERE key = ?`, [String(key).slice(0, 128)]).catch(() => {});
}

const DEFAULT_SITE_CONFIG = {
  snow: "true",
  maintenance: "false",
  maintenance_message:
    "NopusLauncher şu anda bakım çalışması nedeniyle geçici olarak kapalıdır. Kısa süre içinde tekrar açılacaktır."
};

let siteConfigReady = false;
async function ensureSiteConfigTable() {
  if (siteConfigReady) return;
  await dbRun(
    `CREATE TABLE IF NOT EXISTS site_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`
  );
  const now = Math.floor(Date.now() / 1000);
  for (const [k, v] of Object.entries(DEFAULT_SITE_CONFIG)) {
    await dbRun(
      `INSERT OR IGNORE INTO site_config (key, value, updated_at) VALUES (?, ?, ?)`,
      [k, v, now]
    );
  }
  siteConfigReady = true;
}

export async function getSiteConfig() {
  await ensureSiteConfigTable();
  const q = await dbQuery(`SELECT key, value, updated_at FROM site_config ORDER BY key ASC`);
  const rows = Array.isArray(q?.results) ? q.results : [];
  const values = { ...DEFAULT_SITE_CONFIG };
  let updatedAt = 0;
  for (const row of rows) {
    if (row && row.key) {
      values[String(row.key)] = String(row.value ?? "");
      updatedAt = Math.max(updatedAt, Number(row.updated_at || 0));
    }
  }
  return { values, rows, updated_at: updatedAt };
}

export async function setSiteConfigEntries(entries = {}) {
  await ensureSiteConfigTable();
  const now = Math.floor(Date.now() / 1000);
  const stmts = [];
  for (const [rawKey, rawVal] of Object.entries(entries)) {
    const key = String(rawKey || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "")
      .slice(0, 48);
    if (!key) continue;
    if (rawVal === null) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_SITE_CONFIG, key)) {
        stmts.push({ sql: `DELETE FROM site_config WHERE key = ?`, params: [key] });
      }
      continue;
    }
    const val = String(rawVal ?? "").slice(0, 500);
    stmts.push({
      sql: `INSERT INTO site_config (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      params: [key, val, now]
    });
  }
  if (stmts.length > 0) {
    await dbBatch(stmts);
  }
  return getSiteConfig();
}

