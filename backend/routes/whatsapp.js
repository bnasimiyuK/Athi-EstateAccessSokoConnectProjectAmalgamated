/* ============================================================
   routes/whatsapp.js — Meta WhatsApp Cloud API webhook
   ============================================================ */
"use strict";

const express = require("express");
const { handleIncomingWhatsAppWebhook } = require("../utils/whatsapp");

const router = express.Router();

/* ---------- GET: Meta verification handshake ---------- */
router.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (!process.env.WHATSAPP_VERIFY_TOKEN) {
    console.warn("🚫 WhatsApp verify failed: WHATSAPP_VERIFY_TOKEN is not set in .env");
    return res.sendStatus(403);
  }

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log("✅ WhatsApp webhook verified");
    return res.status(200).send(challenge);
  }

  console.warn(
    `🚫 WhatsApp webhook verification failed (mode=${mode}, token matches=${token === process.env.WHATSAPP_VERIFY_TOKEN})`
  );
  return res.sendStatus(403);
});

/* ---------- POST: incoming messages / status updates ---------- */
router.post("/webhook", async (req, res) => {
  // Always acknowledge immediately so Meta does not retry
  res.sendStatus(200);

  console.log("📥 WhatsApp webhook hit:", JSON.stringify(req.body || {}).slice(0, 1000));

  try {
    const results = await handleIncomingWhatsAppWebhook(req.body);

    console.log(`📩 WhatsApp webhook processed: ${results.length} reply attempt(s)`);
    results.forEach((r) => {
      if (r.ok) {
        console.log(`   ✅ Replied to ${r.to} (incoming id: ${r.messageId})`);
      } else {
        console.error(`   ⚠️  Reply failed for ${r.to}: ${r.error}`);
      }
    });
  } catch (err) {
    console.error("WhatsApp webhook handler error:", err && err.stack ? err.stack : err);
  }
});

module.exports = router;