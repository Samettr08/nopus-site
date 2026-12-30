import crypto from "crypto";
import { sendJson } from "../lib/security.js";

const DISCORD_PUBLIC_KEY = "f0c1ddf194a128e26a7c29fee4a366871b1567e5e7270a79d45569ca1979432f";

function verifyDiscordSignature(rawBody, signatureHex, timestamp) {
  try {
    const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
    const rawKey = Buffer.from(DISCORD_PUBLIC_KEY, "hex");
    const pubKey = crypto.createPublicKey({
      key: Buffer.concat([spkiPrefix, rawKey]),
      format: "der",
      type: "spki"
    });
    const message = Buffer.from(String(timestamp || "") + rawBody, "utf8");
    const sig = Buffer.from(String(signatureHex || ""), "hex");
    return crypto.verify(null, message, pubKey, sig);
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const rawBody = Buffer.concat(chunks).toString("utf8");

  const sig = req.headers["x-signature-ed25519"];
  const ts = req.headers["x-signature-timestamp"];
  if (!verifyDiscordSignature(rawBody, sig, ts)) {
    return sendJson(res, 401, { error: "Invalid request signature" });
  }

  let body = {};
  try {
    body = JSON.parse(rawBody);
  } catch {
    return sendJson(res, 400, { error: "Invalid JSON" });
  }

  if (body.type === 1) {
    return sendJson(res, 200, { type: 1 });
  }

  return sendJson(res, 200, {
    type: 4,
    data: {
      content: "NopusLauncher — Güncel abonelik ve destek için: https://nopusdevelopment.com.tr | https://discord.gg/etX6YTJ8DY"
    }
  });
}
