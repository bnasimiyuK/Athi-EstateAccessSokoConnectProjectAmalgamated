/* ============================================================
   utils/mpesa.js — Safaricom Daraja helpers
   - getAccessToken() : get and cache a Daraja OAuth token
   - stkPush()        : send an STK Push prompt
   - stkQuery()       : query an STK Push by CheckoutRequestID
   ============================================================ */

"use strict";

const axios = require("axios");

const ENV = (process.env.MPESA_ENV || "sandbox").trim().toLowerCase();
const CONSUMER_KEY = (process.env.MPESA_CONSUMER_KEY || "").trim();
const CONSUMER_SECRET = (process.env.MPESA_CONSUMER_SECRET || "").trim();
const SHORTCODE = (process.env.MPESA_SHORTCODE || "").trim();
const PASSKEY = (process.env.MPESA_PASSKEY || "").trim();
const DEFAULT_CALLBACK_URL = (process.env.MPESA_CALLBACK_URL || "").trim();
const TRANSACTION_TYPE =
  (process.env.MPESA_TRANSACTION_TYPE || "CustomerPayBillOnline").trim();

if (ENV !== "sandbox" && ENV !== "production") {
  throw new Error('Invalid MPESA_ENV. Set it to "sandbox" or "production".');
}

const BASE_URL =
  ENV === "production"
    ? "https://api.safaricom.co.ke"
    : "https://sandbox.safaricom.co.ke";

const ALLOWED_TRANSACTION_TYPES = new Set([
  "CustomerPayBillOnline",
  "CustomerBuyGoodsOnline",
]);

if (!ALLOWED_TRANSACTION_TYPES.has(TRANSACTION_TYPE)) {
  throw new Error(
    "Invalid MPESA_TRANSACTION_TYPE. Use CustomerPayBillOnline or CustomerBuyGoodsOnline."
  );
}

/* Daraja access tokens are cached in memory until shortly before expiry. */
let tokenCache = {
  value: null,
  expiresAt: 0,
};

function configurationError(message) {
  return new Error("M-Pesa configuration error: " + message);
}

function requireCredentials() {
  if (!CONSUMER_KEY || !CONSUMER_SECRET) {
    throw configurationError(
      "set MPESA_CONSUMER_KEY and MPESA_CONSUMER_SECRET."
    );
  }

  if (!SHORTCODE || !PASSKEY) {
    throw configurationError("set MPESA_SHORTCODE and MPESA_PASSKEY.");
  }
}

function describeDarajaError(error, operation) {
  const response = error && error.response;
  const data = response && response.data;
  const status = response && response.status;

  let detail = "";

  if (data) {
    if (typeof data === "string") {
      detail = data;
    } else {
      try {
        detail = JSON.stringify(data);
      } catch (_) {
        detail = String(data);
      }
    }
  }

  const message =
    (data && (data.errorMessage || data.ResponseDescription || data.message)) ||
    (error && error.message) ||
    "Unknown Daraja error";

  const result = new Error(
    `[M-Pesa ${operation}] ${message}` +
      (status ? ` (HTTP ${status})` : "") +
      (detail && detail !== message ? ` — ${detail}` : "")
  );

  if (status) result.status = status;
  if (data) result.darajaResponse = data;
  result.cause = error;
  return result;
}

/* ------------------------------------------------------------
   Get Daraja OAuth access token
   ------------------------------------------------------------ */
async function getAccessToken() {
  const now = Date.now();

  if (tokenCache.value && now < tokenCache.expiresAt - 30_000) {
    return tokenCache.value;
  }

  if (!CONSUMER_KEY || !CONSUMER_SECRET) {
    throw configurationError(
      "missing MPESA_CONSUMER_KEY or MPESA_CONSUMER_SECRET."
    );
  }

  const authorization = Buffer.from(
    `${CONSUMER_KEY}:${CONSUMER_SECRET}`
  ).toString("base64");

  let response;
  try {
    response = await axios.get(
      `${BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
      {
        headers: {
          Authorization: `Basic ${authorization}`,
          Accept: "application/json",
        },
        timeout: 15000,
      }
    );
  } catch (error) {
    throw describeDarajaError(error, "OAuth token request");
  }

  const accessToken = response.data && response.data.access_token;
  if (!accessToken) {
    throw new Error(
      "[M-Pesa OAuth] Daraja response did not contain an access_token."
    );
  }

  const expiresIn = Number(response.data.expires_in) || 3599;
  tokenCache = {
    value: accessToken,
    expiresAt: Date.now() + expiresIn * 1000,
  };

  console.log("[mpesa] new access token, expires in", expiresIn, "s");
  return accessToken;
}

/* ------------------------------------------------------------
   Timestamp in Africa/Nairobi time: YYYYMMDDHHmmss
   ------------------------------------------------------------ */
function nairobiTimestamp() {
  const shifted = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const pad = (value) => String(value).padStart(2, "0");

  return (
    shifted.getUTCFullYear() +
    pad(shifted.getUTCMonth() + 1) +
    pad(shifted.getUTCDate()) +
    pad(shifted.getUTCHours()) +
    pad(shifted.getUTCMinutes()) +
    pad(shifted.getUTCSeconds())
  );
}

/* ------------------------------------------------------------
   Password: Base64(Shortcode + Passkey + Timestamp)
   ------------------------------------------------------------ */
function buildPassword(shortcode, passkey, timestamp) {
  return Buffer.from(`${shortcode}${passkey}${timestamp}`).toString("base64");
}

/* ------------------------------------------------------------
   Normalize Kenyan mobile number to 254XXXXXXXXX
   Accepts examples: 0712345678, 0112345678, 254712345678,
   +254712345678.
   ------------------------------------------------------------ */
function normalizePhone(raw) {
  if (raw === null || raw === undefined) return null;

  let phone = String(raw).replace(/\D/g, "");

  if (phone.startsWith("0")) {
    phone = "254" + phone.slice(1);
  } else if (phone.startsWith("7") || phone.startsWith("1")) {
    phone = "254" + phone;
  }

  if (!/^254[17]\d{8}$/.test(phone)) {
    return null;
  }

  return phone;
}

function resolveCallbackUrl(callbackUrl) {
  const value = String(callbackUrl || DEFAULT_CALLBACK_URL || "").trim();

  if (!value) {
    throw configurationError(
      "set MPESA_BOOKING_CALLBACK_URL or MPESA_CALLBACK_URL to a public HTTPS callback URL."
    );
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch (_) {
    throw configurationError("the callback URL is not a valid URL.");
  }

  if (parsed.protocol !== "https:") {
    throw configurationError(
      "the callback URL must use public HTTPS (for example, your current ngrok URL)."
    );
  }

  return parsed.toString();
}

/* ------------------------------------------------------------
   Initiate STK Push
   ------------------------------------------------------------ */
async function stkPush(options) {
  const {
    phone,
    amount,
    accountReference,
    transactionDesc,
    callbackUrl,
  } = options || {};

  requireCredentials();

  const normalizedPhone = normalizePhone(phone);
  if (!normalizedPhone) {
    throw new Error(
      "Invalid M-Pesa phone number. Enter a Kenyan Safaricom number such as 0712345678 or 0112345678."
    );
  }

  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount < 1) {
    throw new Error("M-Pesa amount must be at least KES 1.");
  }

  const roundedAmount = Math.round(numericAmount);
  const effectiveCallbackUrl = resolveCallbackUrl(callbackUrl);
  const timestamp = nairobiTimestamp();
  const password = buildPassword(SHORTCODE, PASSKEY, timestamp);
  const accessToken = await getAccessToken();

  const payload = {
    BusinessShortCode: SHORTCODE,
    Password: password,
    Timestamp: timestamp,
    TransactionType: TRANSACTION_TYPE,
    Amount: roundedAmount,
    PartyA: normalizedPhone,
    PartyB: SHORTCODE,
    PhoneNumber: normalizedPhone,
    CallBackURL: effectiveCallbackUrl,
    AccountReference: String(accountReference || "AthiSoko").slice(0, 12),
    TransactionDesc: String(transactionDesc || "Service").slice(0, 100),
  };

  let response;
  try {
    response = await axios.post(
      `${BASE_URL}/mpesa/stkpush/v1/processrequest`,
      payload,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 45000,
      }
    );
  } catch (error) {
    throw describeDarajaError(error, "STK Push request");
  }

  const result = response.data || {};

  return {
    MerchantRequestID: result.MerchantRequestID,
    CheckoutRequestID: result.CheckoutRequestID,
    ResponseCode: result.ResponseCode,
    ResponseDescription: result.ResponseDescription,
    CustomerMessage: result.CustomerMessage,
    raw: result,
  };
}

/* ------------------------------------------------------------
   Query an STK Push by CheckoutRequestID
   ------------------------------------------------------------ */
async function stkQuery(checkoutRequestId) {
  requireCredentials();

  if (!checkoutRequestId) {
    throw new Error("checkoutRequestId is required for an M-Pesa query.");
  }

  const timestamp = nairobiTimestamp();
  const password = buildPassword(SHORTCODE, PASSKEY, timestamp);
  const accessToken = await getAccessToken();

  let response;
  try {
    response = await axios.post(
      `${BASE_URL}/mpesa/stkpushquery/v1/query`,
      {
        BusinessShortCode: SHORTCODE,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: checkoutRequestId,
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        timeout: 15000,
      }
    );
  } catch (error) {
    throw describeDarajaError(error, "STK Push query");
  }

  return response.data || {};
}

module.exports = {
  getAccessToken,
  stkPush,
  stkQuery,
  normalizePhone,
  nairobiTimestamp,
};