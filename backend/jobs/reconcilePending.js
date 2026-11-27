/* ============================================================
   jobs/reconcilePending.js

   Safely reconciles old mpesa_pending rows without repeatedly
   querying Daraja and triggering its rate limit.

   Behavior:
   - Waits until a payment has been pending for 3 minutes.
   - Queries at most one checkout per scheduler run.
   - Waits 5 minutes before querying the same checkout again.
   - Backs off for 10 minutes after an HTTP 429 response.
   - Only marks known terminal failures as failed.
   - Does not automatically abandon old pending payments; check
     M-Pesa statements before resolving an unconfirmed payment.
   ============================================================ */

"use strict";

const { getPool } = require("../db");
const mpesa = require("../utils/mpesa");

const STALE_AFTER_MS = 3 * 60 * 1000;
const RETRY_CHECKOUT_AFTER_MS = 5 * 60 * 1000;
const RATE_LIMIT_BACKOFF_MS = 10 * 60 * 1000;
const MAX_CANDIDATES = 50;

const TERMINAL_FAILURE_CODES = new Set([
  "1032", // Customer cancelled
  "1037", // STK request timed out
  "2001", // Incorrect PIN / request rejected
  "2035", // Customer does not exist in this Daraja environment
]);

// These maps intentionally throttle retries for this Node process.
const checkoutNextAttemptAt = new Map();
let globalNextQueryAt = 0;
let reconcileInProgress = false;
let timer = null;

let finalizeBillPayment;
let finalizeInvoicePayment;
let finalizeSignupFromPayload;

function loadFinalizers() {
  if (
    finalizeBillPayment &&
    finalizeInvoicePayment &&
    finalizeSignupFromPayload
  ) {
    return;
  }

  const routes = require("../routes/mpesa");

  finalizeBillPayment = routes._finalizeBillPayment;
  finalizeInvoicePayment = routes._finalizeInvoicePayment;
  finalizeSignupFromPayload = routes._finalizeSignupFromPayload;

  if (
    !finalizeBillPayment ||
    !finalizeInvoicePayment ||
    !finalizeSignupFromPayload
  ) {
    throw new Error(
      "Could not load payment finalizers exported by routes/mpesa.js."
    );
  }
}

function checkoutKey(value) {
  return String(value || "").trim();
}

function isRateLimitError(error) {
  return (
    Number(error?.response?.status) === 429 ||
    String(error?.response?.data?.fault?.detail?.errorcode || "")
      .toLowerCase()
      .includes("ratelimit")
  );
}

function logDarajaFailure(error) {
  return (
    error?.response?.data ||
    error?.darajaResponse ||
    error?.message ||
    "Unknown Daraja error"
  );
}

async function markFailed(pool, checkoutId, resultCode, resultDesc) {
  await pool
    .request()
    .input("checkoutId", checkoutId)
    .input("resultCode", String(resultCode))
    .input("resultDesc", String(resultDesc || "M-Pesa transaction failed").slice(0, 255))
    .query(`
      UPDATE mpesa_pending
      SET status = 'failed',
          result_code = @resultCode,
          result_desc = @resultDesc,
          updated_at = SYSUTCDATETIME()
      WHERE checkout_request_id = @checkoutId
        AND status = 'pending'
    `);
}

async function markPaid(pool, checkoutId, receipt) {
  await pool
    .request()
    .input("checkoutId", checkoutId)
    .input("receipt", receipt)
    .query(`
      UPDATE mpesa_pending
      SET status = 'paid',
          mpesa_receipt = @receipt,
          result_code = 0,
          result_desc = 'Payment confirmed by Daraja query',
          updated_at = SYSUTCDATETIME()
      WHERE checkout_request_id = @checkoutId
        AND status = 'pending'
    `);
}

async function finalizeSuccessfulPayment(pool, row, queryResult) {
  loadFinalizers();

  const receipt =
    queryResult.MpesaReceiptNumber ||
    `RECON-${Date.now()}`;

  if (row.purpose === "BILL") {
    const plan = JSON.parse(row.signup_payload || "{}");
    await finalizeBillPayment(pool, plan, receipt, row.phone);
  } else if (
    String(row.purpose || "").startsWith("INVOICE:")
  ) {
    const invoiceId = Number.parseInt(
      String(row.purpose).split(":")[1],
      10
    );

    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      throw new Error(
        `Invalid invoice reference for checkout ${row.checkout_request_id}.`
      );
    }

    await finalizeInvoicePayment(
      pool,
      invoiceId,
      receipt,
      row.phone
    );
  } else {
    const includeAHEWA = row.purpose === "AHE_REG+AHEWA_REG";
    const payload = JSON.parse(row.signup_payload || "{}");

    const result = await finalizeSignupFromPayload(
      pool,
      payload,
      receipt,
      row.phone,
      includeAHEWA
    );

    await pool
      .request()
      .input("checkoutId", row.checkout_request_id)
      .input("residentId", result.residentId)
      .query(`
        UPDATE mpesa_pending
        SET resident_id = @residentId
        WHERE checkout_request_id = @checkoutId
      `);
  }

  await markPaid(pool, row.checkout_request_id, receipt);

  console.log(
    `[reconcile] payment confirmed for ${row.checkout_request_id}` +
      (receipt ? `; receipt ${receipt}` : "")
  );
}

async function reconcilePending() {
  if (reconcileInProgress) {
    console.log("[reconcile] previous run still active; skipping this tick");
    return;
  }

  reconcileInProgress = true;

  try {
    const pool = await getPool();

    const result = await pool
      .request()
      .input("staleMs", STALE_AFTER_MS)
      .input("maxCandidates", MAX_CANDIDATES)
      .query(`
        SELECT TOP (@maxCandidates) *
        FROM mpesa_pending
        WHERE status = 'pending'
          AND created_at <
              DATEADD(millisecond, -@staleMs, SYSUTCDATETIME())
        ORDER BY created_at ASC
      `);

    const candidates = result.recordset || [];
    if (!candidates.length) return;

    const now = Date.now();

    // Remove old throttle entries once their checkout is no longer pending.
    const activeIds = new Set(
      candidates.map((row) => checkoutKey(row.checkout_request_id))
    );

    for (const id of checkoutNextAttemptAt.keys()) {
      if (!activeIds.has(id)) checkoutNextAttemptAt.delete(id);
    }

    if (now < globalNextQueryAt) {
      console.log(
        `[reconcile] Daraja query cooldown active; ` +
          `${candidates.length} pending row(s) left for a later run`
      );
      return;
    }

    const row = candidates.find((candidate) => {
      const id = checkoutKey(candidate.checkout_request_id);
      return (checkoutNextAttemptAt.get(id) || 0) <= now;
    });

    if (!row) {
      console.log(
        `[reconcile] ${candidates.length} stale pending row(s); ` +
          "all are waiting for their retry interval"
      );
      return;
    }

    const checkoutId = checkoutKey(row.checkout_request_id);

    // Set the retry time before making the request. This prevents a rapid
    // scheduler restart or a failed request from causing immediate retries.
    checkoutNextAttemptAt.set(
      checkoutId,
      now + RETRY_CHECKOUT_AFTER_MS
    );

    console.log(
      `[reconcile] checking one stale checkout: ${checkoutId}; ` +
        `${candidates.length} stale pending row(s) total`
    );

    let queryResult;
    try {
      queryResult = await mpesa.stkQuery(checkoutId);
    } catch (error) {
      if (isRateLimitError(error)) {
        globalNextQueryAt = Date.now() + RATE_LIMIT_BACKOFF_MS;
        checkoutNextAttemptAt.set(
          checkoutId,
          globalNextQueryAt
        );

        console.warn(
          `[reconcile] Daraja rate limit for ${checkoutId}; ` +
            "pausing queries for 10 minutes:",
          logDarajaFailure(error)
        );
        return;
      }

      console.warn(
        `[reconcile] query failed for ${checkoutId}; ` +
          "will retry after the cooldown:",
        logDarajaFailure(error)
      );
      return;
    }

    const resultCode =
      queryResult &&
      queryResult.ResultCode !== undefined &&
      queryResult.ResultCode !== null
        ? String(queryResult.ResultCode)
        : "";

    if (!resultCode) {
      console.log(
        `[reconcile] Daraja has no final result for ${checkoutId}; ` +
          "leaving it pending"
      );
      return;
    }

    if (resultCode === "0") {
      try {
        await finalizeSuccessfulPayment(pool, row, queryResult);
      } catch (error) {
        console.error(
          `[reconcile] could not finalize successful checkout ${checkoutId}:`,
          error.message
        );
      }
      return;
    }

    if (TERMINAL_FAILURE_CODES.has(resultCode)) {
      await markFailed(
        pool,
        checkoutId,
        resultCode,
        queryResult.ResultDesc || "Daraja reported a terminal failure"
      );

      console.log(
        `[reconcile] marked ${checkoutId} failed: ` +
          `${resultCode} ${queryResult.ResultDesc || ""}`.trim()
      );
      return;
    }

    // Unknown/non-terminal codes may mean the transaction is still being
    // processed. Do not mark the resident's payment failed based on these.
    console.log(
      `[reconcile] result for ${checkoutId} is not a known terminal result: ` +
        `${resultCode} ${queryResult.ResultDesc || ""}; leaving pending`
    );
  } catch (error) {
    console.error("[reconcile] run failed:", error.message);
  } finally {
    reconcileInProgress = false;
  }
}

function startReconciler(intervalMs = 60 * 1000) {
  if (timer) return;

  console.log(
    `[reconcile] starting — every ${Math.round(intervalMs / 1000)}s, ` +
      `stale threshold ${Math.round(STALE_AFTER_MS / 1000)}s, ` +
      `one Daraja query maximum per run`
  );

  reconcilePending().catch((error) => {
    console.error("[reconcile] initial run failed:", error.message);
  });

  timer = setInterval(() => {
    reconcilePending().catch((error) => {
      console.error("[reconcile] scheduled run failed:", error.message);
    });
  }, intervalMs);
}

module.exports = {
  startReconciler,
  reconcilePending,
};