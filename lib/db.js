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
    "NopusLauncher şu anda bakım çalışması nedeniyle geçici olarak kapalıdır. Kısa süre içinde tekrar açılacaktır.",
  support_enabled: "false",
  support_disabled_message:
    "Destek talebi sistemi saldırı/spam nedeniyle geçici olarak kapalıdır. Acil durumlar için Discord sunucumuza ulaşabilirsiniz."
};

let siteConfigReady = false;
let siteConfigPromise = null;
async function ensureSiteConfigTable() {
  if (siteConfigReady) return;
  if (!siteConfigPromise) {
    siteConfigPromise = (async () => {
      const now = Math.floor(Date.now() / 1000);
      const stmts = [
        {
          sql: `CREATE TABLE IF NOT EXISTS site_config (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
          params: []
        },
        ...Object.entries(DEFAULT_SITE_CONFIG).map(([k, v]) => ({
          sql: `INSERT OR IGNORE INTO site_config (key, value, updated_at) VALUES (?, ?, ?)`,
          params: [k, v, now]
        }))
      ];
      await dbBatch(stmts);
      siteConfigReady = true;
    })().catch((err) => {
      siteConfigPromise = null;
      throw err;
    });
  }
  return siteConfigPromise;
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

let extSchemaReady = false;
let extSchemaPromise = null;
export async function ensureExtendedSchema() {
  if (extSchemaReady) return;
  if (!extSchemaPromise) {
    extSchemaPromise = dbBatch([
      {
        sql: `CREATE TABLE IF NOT EXISTS user_game_grants (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          hwid TEXT NOT NULL,
          appid INTEGER NOT NULL,
          game_name TEXT NOT NULL DEFAULT '',
          granted_at INTEGER NOT NULL,
          UNIQUE(user_id, appid)
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS support_tickets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          username TEXT NOT NULL,
          subject TEXT NOT NULL,
          message TEXT NOT NULL,
          image_data TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          admin_reply TEXT NOT NULL DEFAULT '',
          admin_actor TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS vram_notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          message TEXT NOT NULL,
          image_url TEXT NOT NULL DEFAULT '',
          image_data TEXT NOT NULL DEFAULT '',
          persistent INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL DEFAULT 'admin',
          created_at INTEGER NOT NULL
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS community_media (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'tv',
          overview TEXT NOT NULL DEFAULT '',
          poster_url TEXT NOT NULL DEFAULT '',
          backdrop_url TEXT NOT NULL DEFAULT '',
          tmdb_id TEXT NOT NULL DEFAULT '',
          imdb_id TEXT NOT NULL DEFAULT '',
          stream_url TEXT NOT NULL DEFAULT '',
          year TEXT NOT NULL DEFAULT '',
          genres TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS used_nonces (
          nonce TEXT PRIMARY KEY,
          expires_at INTEGER NOT NULL
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS music_cache (
          cache_key TEXT PRIMARY KEY,
          payload TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        )`,
        params: []
      },
      {
        sql: `CREATE TABLE IF NOT EXISTS wishlist_auto_deliveries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          appid INTEGER NOT NULL,
          game_name TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'waiting',
          created_at INTEGER NOT NULL,
          delivered_at INTEGER NOT NULL DEFAULT 0,
          UNIQUE(user_id, appid)
        )`,
        params: []
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_wad_user_status ON wishlist_auto_deliveries(user_id, status)`,
        params: []
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_grants_user_hwid ON user_game_grants(user_id, hwid, granted_at)`,
        params: []
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_vram_active ON vram_notifications(is_active, expires_at)`,
        params: []
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_music_exp ON music_cache(expires_at)`,
        params: []
      },
      {
        sql: `CREATE INDEX IF NOT EXISTS idx_nonces_exp ON used_nonces(expires_at)`,
        params: []
      }
    ])
      .then(() => {
        extSchemaReady = true;
      })
      .catch((err) => {
        extSchemaPromise = null;
        throw err;
      });
  }
  return extSchemaPromise;
}

export async function consumeReplayNonce(nonce, ttlSec = 240) {
  const clean = String(nonce || "").trim();
  if (!clean) return false;
  await ensureExtendedSchema();
  const now = Math.floor(Date.now() / 1000);
  await dbRun(`DELETE FROM used_nonces WHERE expires_at <= ?`, [now]).catch(() => {});
  const res = await dbRun(
    `INSERT OR IGNORE INTO used_nonces (nonce, expires_at) VALUES (?, ?)`,
    [clean.slice(0, 64), now + ttlSec]
  );
  return Number(res?.meta?.changes || 0) > 0;
}

export async function getActiveVramNotification(nowSecVal = Math.floor(Date.now() / 1000)) {
  await ensureExtendedSchema();
  const row = await dbFirst(
    `SELECT id, title, subject, message, image_url,
            CASE WHEN length(image_data) > 0 THEN 1 ELSE 0 END as has_image_data,
            persistent, expires_at, created_at
     FROM vram_notifications
     WHERE is_active = 1 AND (persistent = 1 OR expires_at = 0 OR expires_at > ?)
     ORDER BY id DESC LIMIT 1`,
    [nowSecVal]
  );
  if (!row) return null;
  const resolvedImageUrl = Number(row.has_image_data) === 1
    ? `https://api.nopusdevelopment.com.tr/vram?media=${row.id}`
    : String(row.image_url || "");
  return {
    id: Number(row.id),
    title: String(row.title || ""),
    subject: String(row.subject || ""),
    message: String(row.message || ""),
    image_url: resolvedImageUrl,
    persistent: Number(row.persistent) === 1 || Number(row.expires_at || 0) === 0,
    expires_at: Number(row.expires_at || 0),
    created_at: Number(row.created_at || 0)
  };
}


