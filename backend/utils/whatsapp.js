/* ============================================================
   utils/whatsapp.js - WhatsApp payment receipts via Meta Cloud API

   .env (backend/.env):
     WHATSAPP_PHONE_NUMBER_ID=...      (API Setup page -> Phone number ID)
     WHATSAPP_ACCESS_TOKEN=...         (API Setup page -> Generate token)
     WHATSAPP_TEMPLATE_NAME=payment_receipt
     WHATSAPP_TEMPLATE_LANGUAGE=en
     WHATSAPP_GRAPH_VERSION=v25.0      (optional)
   ============================================================ */
"use strict";

const path = require("path");
const axios = require("axios");

// Load backend/.env (this file lives in backend/utils)
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

function cfg() {
  return {
    phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
    accessToken: (process.env.WHATSAPP_ACCESS_TOKEN || "").trim(),
    templateName: (process.env.WHATSAPP_TEMPLATE_NAME || "payment_receipt").trim(),
    templateLanguage: (process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en").trim(),
    graphVersion: (process.env.WHATSAPP_GRAPH_VERSION || "v25.0").trim(),
  };
}

/** True when the credentials needed to send are present in .env */
function whatsappConfigured() {
  const { phoneNumberId, accessToken } = cfg();
  return Boolean(phoneNumberId && accessToken);
}

/* Digits only, international format, e.g. 254721249825.
   Accepts +254..., 254..., 07..., 01..., 7xxxxxxxx. Returns null if invalid. */
function normalizeWhatsAppNumber(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("0")) d = "254" + d.slice(1);
  else if (/^[17]\d{8}$/.test(d)) d = "254" + d;
  return /^\d{11,15}$/.test(d) ? d : null;
}

/**
 * Sends a WhatsApp payment receipt using an approved template.
 * Template body placeholders: {{1}} name, {{2}} amount, {{3}} booking ref,
 * {{4}} M-Pesa ref, {{5}} receipt number.
 */
async function sendPaymentReceipt(recipientPhone, customerName, amount, bookingRef, mpesaRef, receiptNo) {
  const { phoneNumberId, accessToken, templateName, templateLanguage, graphVersion } = cfg();

  if (!phoneNumberId || !accessToken) {
    throw new Error(
      "WhatsApp is not configured: set WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_ACCESS_TOKEN in backend/.env"
    );
  }

  const to = normalizeWhatsAppNumber(recipientPhone);
  if (!to) throw new Error("Invalid WhatsApp number: " + recipientPhone);

  const url = `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`;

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

  try {
    const response = await axios.post(url, payload, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      timeout: 15000,
    });

    const id = response.data && response.data.messages && response.data.messages[0] && response.data.messages[0].id;
    console.log(`✅ WhatsApp receipt sent to ${to}. Message ID: ${id}`);
    return response.data;
  } catch (error) {
    const errorData = error.response ? error.response.data : error.message;
    console.error(`❌ Failed to send WhatsApp message to ${to}:`, JSON.stringify(errorData, null, 2));
    throw error;
  }
}

module.exports = {
  sendPaymentReceipt,
  whatsappConfigured,
  configured: whatsappConfigured, // alias, in case older code imports `configured`
  normalizeWhatsAppNumber,
};