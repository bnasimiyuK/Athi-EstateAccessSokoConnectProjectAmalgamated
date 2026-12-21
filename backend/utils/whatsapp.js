/* ============================================================
   utils/whatsapp.js - WhatsApp receipts + automatic chat feedback
   Uses Meta WhatsApp Cloud API.

   .env (backend/.env):
     WHATSAPP_PHONE_NUMBER_ID=...
     WHATSAPP_ACCESS_TOKEN=...
     WHATSAPP_TEMPLATE_NAME=payment_receipt
     WHATSAPP_TEMPLATE_LANGUAGE=en
     WHATSAPP_GRAPH_VERSION=v25.0

     # Automatic feedback / welcome reply
     WHATSAPP_FEEDBACK_USE_TEXT=true            # use plain text (recommended for immediate use)
     WHATSAPP_FEEDBACK_TEMPLATE_NAME=feedback_auto_reply
     WHATSAPP_FEEDBACK_TEMPLATE_LANGUAGE=en
     WHATSAPP_VERIFY_TOKEN=...

     # Testing aid (optional): map a business-scoped user ID to a phone number
     # that is on the test number's allowed-recipient list.
     # Format: ID=phone,ID=phone   e.g.
     # WHATSAPP_BSUID_PHONE_MAP=KE.1496785039304761=254XXXXXXXXX
   ============================================================ */
"use strict";

const path = require("path");
const axios = require("axios");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

/* ---------- config ---------- */
function cfg() {
  return {
    phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
    accessToken: (process.env.WHATSAPP_ACCESS_TOKEN || "").trim(),
    templateName: (process.env.WHATSAPP_TEMPLATE_NAME || "payment_receipt").trim(),
    templateLanguage: (process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en").trim(),
    graphVersion: (process.env.WHATSAPP_GRAPH_VERSION || "v25.0").trim(),

    feedbackTemplateName: (process.env.WHATSAPP_FEEDBACK_TEMPLATE_NAME || "feedback_auto_reply").trim(),
    feedbackTemplateLanguage: (process.env.WHATSAPP_FEEDBACK_TEMPLATE_LANGUAGE || "en").trim(),
    feedbackUseText: String(process.env.WHATSAPP_FEEDBACK_USE_TEXT || "true").toLowerCase() === "true",
  };
}

function whatsappConfigured() {
  const { phoneNumberId, accessToken } = cfg();
  return Boolean(phoneNumberId && accessToken);
}

/* Digits only, international format (e.g. 254769189279) */
function normalizeWhatsAppNumber(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "254" + d.slice(1);
  else if (/^[17]\d{8}$/.test(d)) d = "254" + d;
  return /^\d{11,15}$/.test(d) ? d : null;
}

/* Optional testing aid: WHATSAPP_BSUID_PHONE_MAP="KE.123=2547...,KE.456=2547..." */
function bsuidPhoneMap() {
  const map = {};
  String(process.env.WHATSAPP_BSUID_PHONE_MAP || "")
    .split(",")
    .forEach((pair) => {
      const [id, phone] = pair.split("=").map((s) => (s || "").trim());
      if (id && phone) map[id] = phone;
    });
  return map;
}

/*
 * Works out how to address a recipient:
 *   - business-scoped user ID (e.g. "KE.1496785039304761"):
 *       mapped to a phone via WHATSAPP_BSUID_PHONE_MAP if present -> { to }
 *       otherwise                                                 -> { recipient }
 *   - phone number                                                -> { to }
 * WhatsApp users with usernames enabled arrive without a phone number,
 * only with a business-scoped user ID (from_user_id).
 */
function resolveRecipient(raw) {
  const s = String(raw || "").trim();

  if (/^[A-Za-z]{2}\.[A-Za-z0-9]+$/.test(s)) {
    const mapped = bsuidPhoneMap()[s];
    if (mapped) {
      const to = normalizeWhatsAppNumber(mapped);
      if (to) return { to };
    }
    return { recipient: s };
  }

  const to = normalizeWhatsAppNumber(s);
  return to ? { to } : null;
}

/* ---------- low-level sender ---------- */
async function postMessage(payload) {
  const { phoneNumberId, accessToken, graphVersion } = cfg();
  const target = payload.to || payload.recipient;

  if (!phoneNumberId || !accessToken) {
    throw new Error(
      "WhatsApp is not configured: set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN in backend/.env"
    );
  }

  const url = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`;

  try {
    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      timeout: 15000,
    });

    const id =
      response.data &&
      response.data.messages &&
      response.data.messages[0] &&
      response.data.messages[0].id;

    console.log(`✅ WhatsApp sent to ${target}. Message ID: ${id}`);
    return response.data;
  } catch (error) {
    const errorData = error.response ? error.response.data : error.message;
    console.error(`❌ Failed to send WhatsApp message to ${target}:`, JSON.stringify(errorData, null, 2));

    // Surface Meta's real reason (e.g. expired token code 190) in the thrown error
    const metaErr = error.response && error.response.data && error.response.data.error;
    if (metaErr) {
      const status = error.response.status;
      error.message = `HTTP ${status} | code ${metaErr.code}${
        metaErr.error_subcode ? "/" + metaErr.error_subcode : ""
      } | ${metaErr.message}`;
    }
    throw error;
  }
}

/* ============================================================
   1. PAYMENT RECEIPT (existing behaviour preserved)
   ============================================================ */
async function sendPaymentReceipt(recipientPhone, customerName, amount, bookingRef, mpesaRef, receiptNo) {
  const { templateName, templateLanguage } = cfg();

  const to = normalizeWhatsAppNumber(recipientPhone);
  if (!to) throw new Error("Invalid WhatsApp number: " + recipientPhone);

  const payload = {
    messaging_product: "whatsapp",
    to,
    type: "template",
    template: {
      name: templateName,
      language: { code: templateLanguage },
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: String(customerName || "Customer") },
            { type: "text", text: String(amount) },
            { type: "text", text: String(bookingRef) },
            { type: "text", text: String(mpesaRef || "N/A") },
            { type: "text", text: String(receiptNo) },
          ],
        },
      ],
    },
  };

  return postMessage(payload);
}

/* ============================================================
   2. TEXT MESSAGE (phone number or business-scoped user ID)
   ============================================================ */
async function sendTextMessage(recipient, body) {
  const addr = resolveRecipient(recipient);
  if (!addr) throw new Error("Invalid WhatsApp recipient: " + recipient);

  const payload = {
    messaging_product: "whatsapp",
    ...addr,
    type: "text",
    text: { preview_url: false, body: String(body || "") },
  };

  return postMessage(payload);
}

/* ============================================================
   3. WELCOME / AUTO-FEEDBACK MESSAGE
   ============================================================ */
function buildWelcomeText(senderName) {
  const name = String(senderName || "").trim();
  const greeting = name ? `Hi ${name},\n\n` : "";
  return (
    `${greeting}Welcome to Athi Soko Connect — Everything You Need in One Place.\n\n` +
    `We have received your message and shall attend to your request shortly.\n\n` +
    `For urgent security matters, call +254 769 189 279.`
  );
}

/**
 * Sends the welcome / auto-feedback reply.
 * Uses plain text if WHATSAPP_FEEDBACK_USE_TEXT=true (default),
 * otherwise uses an approved template with {{1}} = sender name.
 * `recipient` can be a phone number or a business-scoped user ID.
 */
async function sendFeedbackReply(recipient, senderName) {
  const {
    feedbackTemplateName,
    feedbackTemplateLanguage,
    feedbackUseText,
  } = cfg();

  const addr = resolveRecipient(recipient);
  if (!addr) throw new Error("Invalid WhatsApp recipient: " + recipient);

  const name = String(senderName || "there").trim() || "there";

  // Default: plain text (works immediately inside 24h window)
  if (feedbackUseText) {
    return sendTextMessage(recipient, buildWelcomeText(name));
  }

  // Optional: approved template
  const payload = {
    messaging_product: "whatsapp",
    ...addr,
    type: "template",
    template: {
      name: feedbackTemplateName,
      language: { code: feedbackTemplateLanguage },
      components: [
        {
          type: "body",
          parameters: [{ type: "text", text: name }],
        },
      ],
    },
  };

  return postMessage(payload);
}

/* ============================================================
   4. INCOMING WEBHOOK HANDLER (auto-responder)
   ============================================================ */
const seenMessageIds = new Set();
const SEEN_LIMIT = 500;

function rememberMessage(id) {
  if (!id) return false;
  if (seenMessageIds.has(id)) return true;
  seenMessageIds.add(id);
  if (seenMessageIds.size > SEEN_LIMIT) {
    const first = seenMessageIds.values().next().value;
    seenMessageIds.delete(first);
  }
  return false;
}

async function handleIncomingWhatsAppWebhook(body) {
  const results = [];

  if (!body || body.object !== "whatsapp_business_account") {
    console.log(`ℹ️  Ignoring webhook with object="${body && body.object}"`);
    return results;
  }

  const entries = Array.isArray(body.entry) ? body.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry.changes) ? entry.changes : [];

    for (const change of changes) {
      const value = change.value || {};
      const messages = Array.isArray(value.messages) ? value.messages : [];
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];

      // Delivery/read/failed updates for messages we sent (useful for debugging)
      for (const st of statuses) {
        console.log(
          `📊 Status update: ${st.status} for ${st.recipient_id || st.recipient_user_id || "?"} (id: ${st.id})` +
            (st.errors ? ` errors: ${JSON.stringify(st.errors)}` : "")
        );
      }

      if (!messages.length && !statuses.length) {
        console.log(`ℹ️  Webhook change field="${change.field}" had no messages or statuses`);
      }

      for (const msg of messages) {
        // Phone number when WhatsApp provides it, otherwise the business-scoped user ID
        const sender = msg.from || msg.from_user_id;
        if (!sender) {
          console.log("ℹ️  Skipping message with no sender id:", JSON.stringify(msg).slice(0, 300));
          continue;
        }

        const messageId = msg.id || null;
        if (rememberMessage(messageId)) {
          console.log(`↩️  Skipping duplicate webhook message: ${messageId}`);
          continue;
        }

        const contact = contacts.find(
          (c) =>
            (msg.from && c.wa_id === msg.from) ||
            (msg.from_user_id && c.user_id === msg.from_user_id)
        );
        const senderName =
          contact && contact.profile && contact.profile.name
            ? contact.profile.name
            : "";

        console.log(`💬 Incoming ${msg.type || "message"} from ${sender}${senderName ? " (" + senderName + ")" : ""}`);

        try {
          const res = await sendFeedbackReply(sender, senderName);
          results.push({ to: sender, messageId, ok: true, res });
        } catch (err) {
          // Allow Meta's retry to be processed again after a failed send
          if (messageId) seenMessageIds.delete(messageId);
          results.push({ to: sender, messageId, ok: false, error: err.message });
        }
      }
    }
  }

  return results;
}

module.exports = {
  sendPaymentReceipt,
  sendFeedbackReply,
  sendTextMessage,
  handleIncomingWhatsAppWebhook,
  whatsappConfigured,
  configured: whatsappConfigured,
  normalizeWhatsAppNumber,
  resolveRecipient,
};