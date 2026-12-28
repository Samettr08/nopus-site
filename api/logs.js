import { dbQuery, dbRun, writeAuditLog } from "../lib/db.js";
import { getClientIp, nowSec, readJsonBody, requireAdminSession, sendJson } from "../lib/security.js";

export default async function handler(req, res) {
  const session = requireAdminSession(req, res);
  if (!session) {
    return sendJson(res, 401, {
      error: "Bu sayfa yalnızca yetkili yöneticilere açıktır. Önce /admin üzerinden giriş yapın.",
      authenticated: false
    });
  }

  const action = String(req.query?.action || "").toLowerCase().trim();
  const ip = getClientIp(req);
  const now = nowSec();

  if (action === "list") {
    const statusFilter = String(req.query?.status || "all").trim();
    let reqRows;
    if (statusFilter === "pending" || statusFilter === "fulfilled" || statusFilter === "rejected") {
      reqRows = await dbQuery(
        `SELECT * FROM game_requests WHERE status = ? ORDER BY created_at DESC LIMIT 200`,
        [statusFilter]
      );
    } else {
      reqRows = await dbQuery(
        `SELECT * FROM game_requests ORDER BY created_at DESC LIMIT 200`
      );
    }

    const auditRows = await dbQuery(
      `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 250`
    );

    return sendJson(res, 200, {
      ok: true,
      requests: reqRows.results,
      audits: auditRows.results
    });
  }

  if (action === "request-status") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "POST gerekli" });
    const body = await readJsonBody(req);
    const id = Number(body.id || 0);
    const status = String(body.status || "").trim();
    if (status === "delete") {
      await dbRun(`DELETE FROM game_requests WHERE id = ?`, [id]);
      return sendJson(res, 200, { ok: true });
    }
    if (!["pending", "fulfilled", "rejected"].includes(status)) {
      return sendJson(res, 400, { error: "Geçersiz durum" });
    }
    await dbRun(
      `UPDATE game_requests SET status = ?, note = ?, updated_at = ? WHERE id = ?`,
      [status, String(body.note || "").slice(0, 200), now, id]
    );
    await writeAuditLog({
      level: "admin",
      eventType: "request_status",
      actor: session.username,
      target: String(id),
      ip,
      detail: `İstek durumu güncellendi: ${status}`
    });
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: "Bilinmeyen log işlemi" });
}
