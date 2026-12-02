/* ============================================================
    routes/booking-payments.js
    M-Pesa STK Push for completed service bookings.

    Mount in server.js:
      app.use("/api/booking-payments", require("./routes/booking-payments"));

    The callback route must remain public (no requireAuth).
    ============================================================ */

  "use strict";

  const express = require("express");
  const router = express.Router();
  const { getPool } = require("../db");
  const { requireAuth } = require("../middleware/auth");
  const {
    stkPush,
    stkQuery,
    normalizePhone,
  } = require("../utils/mpesa");
  const { sendReceipt } = require("../utils/receiptDelivery");
  const {
    loadReceiptData,
    buildReceiptPdf,
    verifyToken,
  } = require("../utils/receipt");

  const BOOKING_CALLBACK_URL = (
    process.env.MPESA_BOOKING_CALLBACK_URL ||
    process.env.MPESA_CALLBACK_URL ||
    ""
  ).trim();

  /* Load booking and confirm the caller is its resident (or an admin). */
  async function loadBookingForResident(pool, bookingId, user) {
    const result = await pool
      .request()
      .input("id", bookingId)
      .query(`
        SELECT b.id, b.status, b.amount, b.payment_status, b.resident_phone,
              b.service, p.name AS provider_name
        FROM Bookings b
        LEFT JOIN Providers p ON p.id = b.provider_id
        WHERE b.id = @id
      `);

    const booking = result.recordset[0];
    if (!booking) return { error: [404, "Booking not found"] };

    if (user.role !== "admin") {
      if (user.role !== "resident") {
        return {
          error: [403, "Only the resident can pay for a booking."],
        };
      }

      const residentResult = await pool
        .request()
        .input("id", user.id)
        .query("SELECT phone FROM Residents WHERE id = @id");

      const residentPhone = residentResult.recordset[0]?.phone;
      if (!residentPhone || residentPhone !== booking.resident_phone) {
        return { error: [403, "This is not your booking."] };
      }
    }

    return { booking };
  }

  /*
  * Apply an M-Pesa result under a SQL transaction.
  *
  * A success result is authoritative and can repair a prior failed state.
  * A failure result never overwrites a success or a booking already marked paid.
  */
  async function applyResult(
    pool,
    checkoutId,
    { success, receipt, paidAmount, desc }
  ) {
    if (!checkoutId) return null;

    const tx = pool.transaction();
    await tx.begin();

    try {
      // Lock this payment row while checking and updating it. This prevents a
      // callback and a browser status poll from racing each other.
      const result = await tx
        .request()
        .input("checkoutId", checkoutId)
        .query(`
          SELECT TOP 1 booking_id, amount, status
          FROM BookingPayments WITH (UPDLOCK, HOLDLOCK)
          WHERE checkout_request_id = @checkoutId
        `);

      const payment = result.recordset[0];

      if (!payment) {
        await tx.commit();
        console.warn("[booking-payments] callback has unknown checkout ID");
        return null;
      }

      // Daraja STK amounts are whole shillings. Compare against the amount
      // actually sent in the STK request, not the unrounded DB decimal.
      if (
        success &&
        paidAmount !== null &&
        paidAmount !== undefined &&
        Number(paidAmount) !== Math.round(Number(payment.amount))
      ) {
        success = false;
        desc =
          `Amount mismatch (expected ${Math.round(Number(payment.amount))}, ` +
          `got ${paidAmount})`;
      }

      // Never let a failure callback or query downgrade a confirmed success.
      if (payment.status === "success" && !success) {
        await tx.commit();
        return payment;
      }

      const paymentStatus = success ? "success" : "failed";
      const bookingStatus = success ? "paid" : "failed";

      await tx
        .request()
        .input("checkoutId", checkoutId)
        .input("status", paymentStatus)
        .input("receipt", receipt || null)
        .input("description", String(desc || "").slice(0, 255))
        .query(`
          UPDATE BookingPayments
          SET status = @status,
              mpesa_receipt = COALESCE(@receipt, mpesa_receipt),
              result_desc = @description,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @checkoutId
            AND (@status = 'success' OR status <> 'success')
        `);

      if (success) {
        // Success can recover a booking previously marked failed.
        await tx
          .request()
          .input("bookingId", payment.booking_id)
          .input("receipt", receipt || null)
          .query(`
            UPDATE Bookings
            SET payment_status = 'paid',
                mpesa_receipt = COALESCE(@receipt, mpesa_receipt),
                paid_at = COALESCE(paid_at, SYSUTCDATETIME())
            WHERE id = @bookingId
          `);
      } else {
        // Do not downgrade a booking that has already been paid.
        await tx
          .request()
          .input("bookingId", payment.booking_id)
          .query(`
            UPDATE Bookings
            SET payment_status = 'failed'
            WHERE id = @bookingId
              AND (payment_status IS NULL OR payment_status <> 'paid')
          `);
      }

      await tx.commit();

      // First time this booking becomes paid: send the receipt to the
      // customer and the vendor. Runs after the response, never blocks
      // or fails the payment, and skips channels already sent.
      if (success && payment.status !== "success") {
        const paidBookingId = payment.booking_id;
        setImmediate(() => {
          sendReceipt(pool, paidBookingId, { force: false })
            .then((r) =>
              console.log(
                `[booking-payments] receipt #${paidBookingId}: ` +
                  `${r.sent} sent, ${r.failed} failed, ${r.skipped} skipped`
              )
            )
            .catch((e) =>
              console.error("[booking-payments] receipt send failed:", e.message)
            );
        });
      }

      return payment;
    } catch (error) {
      try {
        await tx.rollback();
      } catch (_) {
        // Preserve the original transaction error.
      }
      throw error;
    }
  }

  /* Who may send / resend a receipt: admin, the booking's resident,
     or the vendor who owns the booking. */
  async function canSendReceipt(pool, bookingId, user) {
    const q = await pool
      .request()
      .input("id", bookingId)
      .query("SELECT provider_id, resident_phone FROM Bookings WHERE id = @id");
    const b = q.recordset[0];
    if (!b) return { error: [404, "Booking not found"] };

    const role = String(user.role || "").toLowerCase();
    if (role === "admin" || role === "super-admin" || role === "super_admin") {
      return { ok: true };
    }

    if (role === "resident") {
      const r = await pool
        .request()
        .input("id", user.id)
        .query("SELECT phone FROM Residents WHERE id = @id");
      if (r.recordset[0] && r.recordset[0].phone === b.resident_phone) return { ok: true };
    }

    if (role === "vendor" || role === "provider") {
      // routes/auth.js signs the vendor token with id = Providers.id.
      const providerId = user.id;
      if (String(b.provider_id) === String(providerId)) return { ok: true };
    }

    return { error: [403, "You cannot send a receipt for this booking."] };
  }

  /* ------------------------------------------------------------
    POST /api/booking-payments/:bookingId/receipt/send
    Resend the receipt to customer + vendor (email and WhatsApp).
    ------------------------------------------------------------ */
  router.post("/:bookingId/receipt/send", requireAuth, async (req, res, next) => {
    try {
      const bookingId = Number.parseInt(req.params.bookingId, 10);
      if (!Number.isInteger(bookingId) || bookingId <= 0) {
        return res.status(400).json({ error: "Invalid booking id" });
      }

      const pool = await getPool();
      const check = await canSendReceipt(pool, bookingId, req.user);
      if (check.error) {
        return res.status(check.error[0]).json({ error: check.error[1] });
      }

      let result;
      try {
        result = await sendReceipt(pool, bookingId, { force: true });
      } catch (e) {
        return res.status(400).json({ error: e.message });
      }

      const parts = [];
      if (result.sent) parts.push(`${result.sent} sent`);
      if (result.failed) parts.push(`${result.failed} failed`);
      if (result.skipped) parts.push(`${result.skipped} skipped (no contact or not configured)`);

      const firstError = (result.results.find((r) => r.status === "failed") || {}).error;

      return res.json({
        ok: result.sent > 0,
        message:
          "Receipt delivery: " + (parts.join(", ") || "nothing to send") + "." +
          (firstError ? "\n\nReason: " + firstError : ""),
        results: result.results,
      });
    } catch (error) {
      return next(error);
    }
  });

  /* ------------------------------------------------------------
    GET /api/booking-payments/receipt/:token.pdf
    Public (signed link, 30 days). Used by the links in the emails
    and WhatsApp messages. Always rebuilt from the database.
    ------------------------------------------------------------ */
  router.get("/receipt/:token", async (req, res, next) => {
    try {
      const token = String(req.params.token || "").replace(/\.pdf$/i, "");
      const bookingId = verifyToken(token);
      if (!bookingId) {
        return res.status(403).json({ error: "This receipt link is invalid or has expired." });
      }

      const pool = await getPool();
      const data = await loadReceiptData(pool, bookingId);
      if (!data || data.paymentStatus !== "paid") {
        return res.status(404).json({ error: "Receipt not available." });
      }

      const pdf = await buildReceiptPdf(data);
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${data.receiptNumber}.pdf"`,
        "Cache-Control": "private, max-age=300",
      });
      return res.send(pdf);
    } catch (error) {
      return next(error);
    }
  });

  /* ------------------------------------------------------------
    POST /api/booking-payments/:bookingId/pay
    Body: { phone? }
    ------------------------------------------------------------ */
  router.post("/:bookingId/pay", requireAuth, async (req, res, next) => {
    try {
      const bookingId = Number.parseInt(req.params.bookingId, 10);
      if (!Number.isInteger(bookingId) || bookingId <= 0) {
        return res.status(400).json({ error: "Invalid booking id" });
      }

      const pool = await getPool();
      const { booking, error } = await loadBookingForResident(
        pool,
        bookingId,
        req.user
      );

      if (error) {
        return res.status(error[0]).json({ error: error[1] });
      }

      if (booking.status !== "completed") {
        return res.status(400).json({
          error: "You can pay once the vendor marks the job completed.",
        });
      }

      if (!booking.amount || Number(booking.amount) <= 0) {
        return res.status(400).json({
          error: "The vendor has not set an amount for this booking yet.",
        });
      }

      if (booking.payment_status === "paid") {
        return res.status(409).json({ error: "This booking is already paid." });
      }

      if (booking.payment_status === "pending") {
        return res.status(409).json({
          error:
            "A payment prompt is already waiting on your phone. Check it, or retry in a minute.",
        });
      }

      const requestedPhone =
        req.body && req.body.phone
          ? req.body.phone
          : booking.resident_phone;
      const phone = normalizePhone(requestedPhone);

      if (!phone) {
        return res.status(400).json({
          error: "Enter a valid Safaricom number (07xx / 01xx).",
        });
      }

      if (!BOOKING_CALLBACK_URL) {
        return res.status(500).json({
          error:
            "M-Pesa callback URL is not configured. Set MPESA_BOOKING_CALLBACK_URL in the backend .env file.",
        });
      }

      const stk = await stkPush({
        phone,
        amount: booking.amount,
        accountReference: `BK${bookingId}`,
        transactionDesc: `${booking.service || "Service"} #${bookingId}`,
        callbackUrl: BOOKING_CALLBACK_URL,
      });

      if (String(stk.ResponseCode) !== "0") {
        console.error("[booking-payments] Daraja rejected STK request:", stk.raw);
        return res.status(502).json({
          error:
            stk.ResponseDescription ||
            "M-Pesa rejected the STK Push request.",
        });
      }

      if (!stk.CheckoutRequestID) {
        console.error(
          "[booking-payments] Daraja returned no CheckoutRequestID:",
          stk.raw
        );
        return res.status(502).json({
          error:
            "M-Pesa did not return a checkout request ID. Check the backend logs.",
        });
      }

      // Store the checkout before returning success to the browser. Safaricom's
      // callback uses this ID to match the transaction to this booking.
      const tx = pool.transaction();
      await tx.begin();

      try {
        await tx
          .request()
          .input("bookingId", bookingId)
          .input("checkoutId", stk.CheckoutRequestID)
          .input("merchantId", stk.MerchantRequestID || null)
          .input("phone", phone)
          .input("amount", booking.amount)
          .query(`
            INSERT INTO BookingPayments
              (booking_id, checkout_request_id, merchant_request_id, phone, amount)
            VALUES
              (@bookingId, @checkoutId, @merchantId, @phone, @amount);

            UPDATE Bookings
            SET payment_status = 'pending'
            WHERE id = @bookingId
              AND (payment_status IS NULL OR payment_status <> 'paid');
          `);

        await tx.commit();
      } catch (error) {
        try {
          await tx.rollback();
        } catch (_) {
          // Preserve the original transaction error.
        }
        throw error;
      }

      return res.json({
        ok: true,
        message:
          stk.CustomerMessage ||
          "Check your phone and enter your M-Pesa PIN.",
      });
    } catch (error) {
      console.error(
        "[booking-payments] pay failed:",
        error.response?.data || error.darajaResponse || error.message
      );

      // Let the application's existing error middleware produce the response.
      return next(error);
    }
  });

  /* ------------------------------------------------------------
    POST /api/booking-payments/mpesa/callback
    Called by Safaricom. This route must not use requireAuth.
    ------------------------------------------------------------ */
  router.post("/mpesa/callback", (req, res) => {
    // Acknowledge promptly. Process the callback after responding.
    res.status(200).json({ ResultCode: 0, ResultDesc: "Accepted" });

    setImmediate(async () => {
      try {
        const callback = req.body?.Body?.stkCallback;
        if (!callback?.CheckoutRequestID) {
          console.warn(
            "[booking-payments] callback did not contain CheckoutRequestID"
          );
          return;
        }

        const items = callback.CallbackMetadata?.Item || [];
        const metadataValue = (name) =>
          items.find((item) => item.Name === name)?.Value;

        const resultCode = Number(callback.ResultCode);
        const success = resultCode === 0;
        const receipt = metadataValue("MpesaReceiptNumber") || null;
        const paidAmount = metadataValue("Amount");

        const pool = await getPool();
        await applyResult(pool, callback.CheckoutRequestID, {
          success,
          receipt,
          paidAmount,
          desc: callback.ResultDesc,
        });

        console.log(
          `[booking-payments] callback processed: result=${resultCode}, ` +
            `checkout=${callback.CheckoutRequestID}, success=${success}`
        );
      } catch (error) {
        console.error(
          "[booking-payments] callback processing failed:",
          error.response?.data || error.message
        );
      }
    });
  });

  /* ------------------------------------------------------------
    GET /api/booking-payments/:bookingId/status
    ------------------------------------------------------------ */
  router.get("/:bookingId/status", requireAuth, async (req, res, next) => {
    try {
      const bookingId = Number.parseInt(req.params.bookingId, 10);
      if (!Number.isInteger(bookingId) || bookingId <= 0) {
        return res.status(400).json({ error: "Invalid booking id" });
      }

      const pool = await getPool();
      const { booking, error } = await loadBookingForResident(
        pool,
        bookingId,
        req.user
      );

      if (error) {
        return res.status(error[0]).json({ error: error[1] });
      }

      /*
      * Reconcile the most recent attempt whether it is pending or failed.
      * This allows a genuine Daraja success to repair a premature failure.
      * A non-success query result does not mark the booking failed; the
      * callback is responsible for final failure results.
      */
      const last = (
        await pool
          .request()
          .input("bookingId", bookingId)
          .query(`
            SELECT TOP 1 checkout_request_id, created_at, status
            FROM BookingPayments
            WHERE booking_id = @bookingId
            ORDER BY id DESC
          `)
      ).recordset[0];

      if (
        last &&
        (last.status === "pending" || last.status === "failed") &&
        booking.payment_status !== "paid"
      ) {
        const createdAt = last.created_at
          ? new Date(last.created_at).getTime()
          : 0;
        const ageMs = Date.now() - createdAt;

        if (ageMs > 15000) {
          try {
            const queryResult = await stkQuery(last.checkout_request_id);

            // Only a positive query result changes the booking here.
            if (String(queryResult.ResultCode) === "0") {
              await applyResult(pool, last.checkout_request_id, {
                success: true,
                receipt: null,
                paidAmount: null,
                desc: queryResult.ResultDesc,
              });
            }
          } catch (error) {
            // A query timeout or a transaction still processing is not a
            // payment failure. Leave the current status for callback/retry.
            console.warn(
              "[booking-payments] status reconciliation deferred:",
              error.response?.data || error.message
            );
          }
        }
      }

      const fresh = (
        await pool
          .request()
          .input("id", bookingId)
          .query(`
            SELECT payment_status, mpesa_receipt, paid_at, amount
            FROM Bookings
            WHERE id = @id
          `)
      ).recordset[0];

      if (!fresh) {
        return res.status(404).json({ error: "Booking not found" });
      }

      return res.json({
        paymentStatus: fresh.payment_status,
        receipt: fresh.mpesa_receipt || null,
        paidAt: fresh.paid_at || null,
        amount: fresh.amount,
      });
    } catch (error) {
      return next(error);
    }
  });

  module.exports = router;