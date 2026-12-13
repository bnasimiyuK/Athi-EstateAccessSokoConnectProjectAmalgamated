/* ============================================================
   routes/mpesa.js — M-Pesa STK push integration
   ============================================================ */

const express  = require("express");
const bcrypt   = require("bcryptjs");
const router   = express.Router();
const { getPool } = require("../db");
const mpesa       = require("../utils/mpesa");
const { requireAuth } = require("../middleware/auth");

const BCRYPT_ROUNDS   = parseInt(process.env.BCRYPT_ROUNDS || "10", 10);
const ENABLE_SIMULATE = (process.env.MPESA_ENABLE_SIMULATE || "false") === "true";

const FEE_AHE     = parseInt(process.env.FEE_AHE     || "1", 10);
const FEE_AHEWA   = parseInt(process.env.FEE_AHEWA   || "1", 10);
const FEE_SERVICE = parseInt(process.env.FEE_SERVICE || "1", 10);

function currentMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/* ------------------------------------------------------------
   Notify the admin that a new resident is pending approval.
   Called from /submit-registration only, NEVER from the callback.
   ------------------------------------------------------------ */
async function notifyAdminOfNewRegistration(pool, residentId) {
  try {
    await pool.request()
      .input("rid", residentId)
      .query(`
        INSERT INTO admin_notifications (type, payload, created_at)
        SELECT 'resident_registration',
               (SELECT id, full_name, phone FROM Residents WHERE id = @rid FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
               SYSUTCDATETIME()
      `);
  } catch (err) {
    /* Notifications table may not exist yet — log but don't fail the submit. */
    console.warn("[mpesa] admin notification failed (non-fatal):", err.message);
  }
}

async function syncAhewaContribution(tx, invoiceId, newPaid, fullyPaid) {
  await tx.request()
    .input("invoiceId", invoiceId)
    .input("amt",       newPaid)
    .input("status",    fullyPaid ? "paid" : "partial")
    .input("paidAt",    fullyPaid ? new Date() : null)
    .query(`
      UPDATE AhewaContributions
      SET amount_paid = @amt,
          status      = @status,
          paid_at     = COALESCE(@paidAt, paid_at)
      WHERE invoice_id = @invoiceId
    `);
}

/* ============================================================
   finalizeSignupFromPayload — creates the resident + invoices.
   NOW ONLY CALLED from POST /submit-registration, never from
   the M-Pesa callback.
   ============================================================ */
async function finalizeSignupFromPayload(pool, payload, mpesaReceipt, phoneUsed, includeAHEWA) {
  const { fullName, phone, email, courtId, password } = payload;

  /* Idempotency: if this resident already exists from a prior successful
     submit, return them rather than failing on the UNIQUE phone constraint. */
  const dup = await pool.request()
    .input("phone", phone.trim())
    .query("SELECT id FROM Residents WHERE phone = @phone");
  if (dup.recordset.length) {
    const existingId = dup.recordset[0].id;
    const paid = await pool.request()
      .input("rid", existingId)
      .input("rec", mpesaReceipt)
      .query(`
        SELECT TOP 1 1 FROM payments
        WHERE resident_id = @rid
          AND type = 'AHE_REG'
          AND (mpesa_receipt = @rec OR status = 'verified')
      `);
    if (paid.recordset.length) {
      return { residentId: existingId, aheInvoiceId: null, ahewaInvoiceId: null, alreadyFinalized: true };
    }
    throw new Error(
      `Phone ${phone.trim()} is already registered (resident ${existingId}) without a matching AHE payment - needs manual review.`
    );
  }

  const courtIdInt   = parseInt(courtId, 10);
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const now          = new Date();
  const month        = currentMonth();
  const [y, m]       = month.split("-").map(Number);
  const dueDate      = new Date(Date.UTC(y, m - 1, 5));

  const tx = pool.transaction();
  await tx.begin();

  try {
    const inserted = await tx.request()
      .input("fullName",  fullName.trim())
      .input("phone",     phone.trim())
      .input("email",     email ? email.trim() : null)
      .input("courtId",   courtIdInt)
      .input("hash",      passwordHash)
      .input("joinAHEWA", includeAHEWA ? 1 : 0)
      .query(`
        INSERT INTO Residents
          (full_name, phone, email, court_id, password_hash,
           verified, must_change_password, join_ahewa)
        OUTPUT INSERTED.id
        VALUES (@fullName, @phone, @email, @courtId, @hash, 0, 0, @joinAHEWA)
      `);
    const residentId  = inserted.recordset[0].id;
    const placeholder = `PENDING-${residentId}`;

    const aheInv = await tx.request()
      .input("rid", residentId)
      .input("h",   placeholder)
      .input("m",   month)
      .input("amt", FEE_AHE)
      .input("due", dueDate)
      .query(`
        INSERT INTO invoices
          (resident_id, house_number, billing_month, amount_due, amount_paid, status, due_date, type, paid_at)
        OUTPUT INSERTED.id
        VALUES (@rid, @h, @m, @amt, @amt, 'paid', @due, 'AHE_REG', SYSUTCDATETIME())
      `);
    const aheInvoiceId = aheInv.recordset[0].id;

    await tx.request()
      .input("inv",  aheInvoiceId)
      .input("h",    placeholder)
      .input("rid",  residentId)
      .input("amt",  FEE_AHE)
      .input("rec",  mpesaReceipt)
      .input("ph",   phoneUsed)
      .input("date", now)
      .query(`
        INSERT INTO payments
          (invoice_id, house_number, resident_id, amount, method, status,
           mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
        VALUES
          (@inv, @h, @rid, @amt, 'mpesa', 'verified',
           @rec, @ph, @date, @rid, 'AHE_REG', SYSUTCDATETIME())
      `);

    let ahewaInvoiceId = null;
    if (includeAHEWA) {
      const ahewaInv = await tx.request()
        .input("rid", residentId)
        .input("h",   placeholder)
        .input("m",   month)
        .input("amt", FEE_AHEWA)
        .input("due", dueDate)
        .query(`
          INSERT INTO invoices
            (resident_id, house_number, billing_month, amount_due, amount_paid, status, due_date, type, paid_at)
          OUTPUT INSERTED.id
          VALUES (@rid, @h, @m, @amt, @amt, 'paid', @due, 'AHEWA_REG', SYSUTCDATETIME())
        `);
      ahewaInvoiceId = ahewaInv.recordset[0].id;

      await tx.request()
        .input("inv",  ahewaInvoiceId)
        .input("h",    placeholder)
        .input("rid",  residentId)
        .input("amt",  FEE_AHEWA)
        .input("rec",  mpesaReceipt)
        .input("ph",   phoneUsed)
        .input("date", now)
        .query(`
          INSERT INTO payments
            (invoice_id, house_number, resident_id, amount, method, status,
             mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
          VALUES
            (@inv, @h, @rid, @amt, 'mpesa', 'verified',
             @rec, @ph, @date, @rid, 'AHEWA_REG', SYSUTCDATETIME())
        `);
    }

    /* NOTE: the resident is deliberately left with verified = 0.
       Paying the AHE fee does NOT approve the account. An admin must
       approve the resident (PATCH /api/residents/:id { verified: true })
       before they can log in and reach the dashboard. */

    await tx.request()
      .input("rid", residentId)
      .input("h",   placeholder)
      .input("m",   month)
      .input("amt", FEE_SERVICE)
      .input("due", dueDate)
      .query(`
        INSERT INTO invoices
          (resident_id, house_number, billing_month, amount_due, due_date, type)
        VALUES (@rid, @h, @m, @amt, @due, 'SERVICE')
      `);

    await tx.commit();

    return { residentId, aheInvoiceId, ahewaInvoiceId };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

async function finalizeInvoicePayment(pool, invoiceId, mpesaReceipt, phoneUsed) {
  const tx = pool.transaction();
  await tx.begin();

  try {
    const invQ = await tx.request()
      .input("id", invoiceId)
      .query("SELECT * FROM invoices WHERE id = @id");
    if (!invQ.recordset.length) {
      await tx.rollback();
      throw new Error("Invoice not found.");
    }
    const inv = invQ.recordset[0];

    const remaining = Number(inv.amount_due) - Number(inv.amount_paid);
    if (remaining <= 0) {
      await tx.rollback();
      throw new Error("Invoice already paid.");
    }

    const newPaid   = Number(inv.amount_paid) + remaining;
    const fullyPaid = newPaid >= Number(inv.amount_due);

    await tx.request()
      .input("id",  invoiceId)
      .input("amt", newPaid)
      .input("st",  fullyPaid ? "paid" : "partial")
      .query(`
        UPDATE invoices
        SET amount_paid = @amt,
            status      = @st,
            paid_at     = CASE WHEN @st = 'paid' THEN SYSUTCDATETIME() ELSE paid_at END
        WHERE id = @id
      `);

    const houseNumber = inv.house_number || `PENDING-${inv.resident_id}`;

    await tx.request()
      .input("inv",  invoiceId)
      .input("h",    houseNumber)
      .input("rid",  inv.resident_id)
      .input("amt",  remaining)
      .input("rec",  mpesaReceipt)
      .input("ph",   phoneUsed)
      .input("date", new Date())
      .input("type", inv.type || "SERVICE")
      .query(`
        INSERT INTO payments
          (invoice_id, house_number, resident_id, amount, method, status,
           mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
        VALUES
          (@inv, @h, @rid, @amt, 'mpesa', 'verified',
           @rec, @ph, @date, @rid, @type, SYSUTCDATETIME())
      `);

    if ((inv.type || "").toUpperCase() === "AHEWA_EVENT") {
      await syncAhewaContribution(tx, invoiceId, newPaid, fullyPaid);
    }

    const overdueQ = await tx.request()
      .input("rid", inv.resident_id)
      .query(`SELECT COUNT(*) AS n FROM invoices WHERE resident_id = @rid AND status = 'overdue'`);
    if (overdueQ.recordset[0].n === 0) {
      await tx.request()
        .input("rid", inv.resident_id)
        .query(`UPDATE Residents SET access_blocked = 0, access_blocked_reason = NULL WHERE id = @rid`);
    }

    await tx.commit();
    return { invoiceId, newPaid, fullyPaid };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

async function finalizeBillPayment(pool, plan, mpesaReceipt, phoneUsed) {
  const { residentId, toCreate = [], toAllocate = [] } = plan;

  const tx = pool.transaction();
  await tx.begin();

  try {
    const now   = new Date();
    const month = currentMonth();
    const [y, m] = month.split("-").map(Number);
    const dueDate = new Date(Date.UTC(y, m - 1, 5));

    const meQ = await tx.request()
      .input("id", residentId)
      .query("SELECT house_number FROM Residents WHERE id = @id");
    const house = (meQ.recordset[0] && meQ.recordset[0].house_number) || `PENDING-${residentId}`;

    for (const c of toCreate) {
      const dup = await tx.request()
        .input("rid",  residentId)
        .input("type", c.type)
        .query(`
          SELECT TOP 1 id, amount_due, amount_paid
          FROM invoices
          WHERE resident_id = @rid AND type = @type
            AND status IN ('unpaid','partial','overdue')
          ORDER BY id ASC
        `);

      if (dup.recordset.length) {
        const inv = dup.recordset[0];
        const newPaid   = Number(inv.amount_paid) + Number(c.amount);
        const fullyPaid = newPaid >= Number(inv.amount_due);

        await tx.request()
          .input("id",  inv.id)
          .input("amt", newPaid)
          .input("st",  fullyPaid ? "paid" : "partial")
          .query(`
            UPDATE invoices
            SET amount_paid = @amt,
                status      = @st,
                paid_at     = CASE WHEN @st = 'paid' THEN SYSUTCDATETIME() ELSE paid_at END
            WHERE id = @id
          `);

        await tx.request()
          .input("inv",  inv.id)
          .input("h",    house)
          .input("rid",  residentId)
          .input("amt",  c.amount)
          .input("rec",  mpesaReceipt)
          .input("ph",   phoneUsed)
          .input("date", now)
          .input("type", c.type)
          .query(`
            INSERT INTO payments
              (invoice_id, house_number, resident_id, amount, method, status,
               mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
            VALUES (@inv, @h, @rid, @amt, 'mpesa', 'verified',
                    @rec, @ph, @date, @rid, @type, SYSUTCDATETIME())
          `);

        if ((c.type || "").toUpperCase() === "AHEWA_EVENT") {
          await syncAhewaContribution(tx, inv.id, newPaid, fullyPaid);
        }
        continue;
      }

      const invR = await tx.request()
        .input("rid", residentId)
        .input("h",   house)
        .input("m",   month)
        .input("amt", c.amount)
        .input("due", dueDate)
        .input("type", c.type)
        .query(`
          INSERT INTO invoices
            (resident_id, house_number, billing_month, amount_due, amount_paid, status, due_date, type, paid_at)
          OUTPUT INSERTED.id
          VALUES (@rid, @h, @m, @amt, @amt, 'paid', @due, @type, SYSUTCDATETIME())
        `);
      const invId = invR.recordset[0].id;

      await tx.request()
        .input("inv",  invId)
        .input("h",    house)
        .input("rid",  residentId)
        .input("amt",  c.amount)
        .input("rec",  mpesaReceipt)
        .input("ph",   phoneUsed)
        .input("date", now)
        .input("type", c.type)
        .query(`
          INSERT INTO payments
            (invoice_id, house_number, resident_id, amount, method, status,
             mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
          VALUES (@inv, @h, @rid, @amt, 'mpesa', 'verified',
                  @rec, @ph, @date, @rid, @type, SYSUTCDATETIME())
        `);

      if ((c.type || "").toUpperCase() === "AHEWA_EVENT") {
        await syncAhewaContribution(tx, invId, Number(c.amount), true);
      }
    }

    for (const a of toAllocate) {
      const invQ = await tx.request()
        .input("id", a.invoiceId)
        .query("SELECT amount_due, amount_paid, type, house_number FROM invoices WHERE id = @id");
      if (!invQ.recordset.length) continue;

      const inv = invQ.recordset[0];
      const newPaid = Number(inv.amount_paid) + a.amount;
      const fullyPaid = newPaid >= Number(inv.amount_due);

      await tx.request()
        .input("id",  a.invoiceId)
        .input("amt", newPaid)
        .input("st",  fullyPaid ? "paid" : "partial")
        .query(`
          UPDATE invoices
          SET amount_paid = @amt,
              status      = @st,
              paid_at     = CASE WHEN @st = 'paid' THEN SYSUTCDATETIME() ELSE paid_at END
          WHERE id = @id
        `);

      await tx.request()
        .input("inv",  a.invoiceId)
        .input("h",    inv.house_number || house)
        .input("rid",  residentId)
        .input("amt",  a.amount)
        .input("rec",  mpesaReceipt)
        .input("ph",   phoneUsed)
        .input("date", now)
        .input("type", a.type)
        .query(`
          INSERT INTO payments
            (invoice_id, house_number, resident_id, amount, method, status,
             mpesa_receipt, mpesa_phone, payment_date, entered_by, type, verified_at)
          VALUES (@inv, @h, @rid, @amt, 'mpesa', 'verified',
                  @rec, @ph, @date, @rid, @type, SYSUTCDATETIME())
        `);

      if ((inv.type || "").toUpperCase() === "AHEWA_EVENT") {
        await syncAhewaContribution(tx, a.invoiceId, newPaid, fullyPaid);
      }
    }

    const hasAhewa = [...toCreate, ...toAllocate].some((x) => x.type === "AHEWA_REG");
    if (hasAhewa) {
      await tx.request()
        .input("rid", residentId)
        .query(`UPDATE Residents SET join_ahewa = 1 WHERE id = @rid`);
    }

    const overdueQ = await tx.request()
      .input("rid", residentId)
      .query(`SELECT COUNT(*) AS n FROM invoices WHERE resident_id = @rid AND status = 'overdue'`);
    if (overdueQ.recordset[0].n === 0) {
      await tx.request()
        .input("rid", residentId)
        .query(`UPDATE Residents SET access_blocked = 0, access_blocked_reason = NULL WHERE id = @rid`);
    }

    await tx.commit();
    return { residentId };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

/* ============================================================
   POST /stkpush — unchanged
   ============================================================ */
router.post("/stkpush", async (req, res, next) => {
  try {
    const { phone, amount, purpose, includeAHEWA = false, signup } = req.body;

    if (!phone || !amount || !purpose || !signup) {
      return res.status(400).json({ error: "phone, amount, purpose, and signup payload are required." });
    }
    if (purpose !== "AHE_REG") {
      return res.status(400).json({ error: "Invalid purpose for signup." });
    }
    if (!signup.fullName || !signup.phone || !signup.courtId || !signup.password) {
      return res.status(400).json({ error: "signup payload incomplete." });
    }

    const expectedAmount = includeAHEWA ? FEE_AHE + FEE_AHEWA : FEE_AHE;
    if (Number(amount) !== expectedAmount) {
      return res.status(400).json({
        error: `Amount mismatch. Expected ${expectedAmount} for ${includeAHEWA ? "AHE + AHEWA" : "AHE only"}.`,
      });
    }

    const pool = await getPool();

    const existing = await pool.request()
      .input("phone", signup.phone.trim())
      .query("SELECT id FROM Residents WHERE phone = @phone");
    if (existing.recordset.length) {
      return res.status(409).json({ error: "Phone number already registered." });
    }

    const stk = await mpesa.stkPush({
      phone,
      amount:           expectedAmount,
      accountReference: signup.phone.slice(-6),
      transactionDesc:  includeAHEWA ? "AHE+AHEWA reg" : "AHE registration",
    });

    if (stk.ResponseCode !== "0") {
      return res.status(400).json({
        error: stk.ResponseDescription || "STK push rejected.",
        raw: stk.raw,
      });
    }

    await pool.request()
      .input("crid", stk.CheckoutRequestID)
      .input("mrid", stk.MerchantRequestID)
      .input("phone", mpesa.normalizePhone(phone))
      .input("amt", expectedAmount)
      .input("purpose", includeAHEWA ? "AHE_REG+AHEWA_REG" : "AHE_REG")
      .input("payload", JSON.stringify(signup))
      .query(`
        INSERT INTO mpesa_pending
          (checkout_request_id, merchant_request_id, phone, amount, purpose, signup_payload, status)
        VALUES (@crid, @mrid, @phone, @amt, @purpose, @payload, 'pending')
      `);

    res.json({
      ok: true,
      checkoutRequestId: stk.CheckoutRequestID,
      customerMessage:   stk.CustomerMessage,
      amount:            expectedAmount,
    });
  } catch (err) {
    console.error("[mpesa] stkpush error:", err.message);
    next(err);
  }
});

/* ============================================================
   POST /submit-registration — NEW
   The resident clicks "Submit Registration" AFTER M-Pesa success.
   This is the ONLY place that creates the resident row and notifies
   the admin. Idempotent: a second click returns ALREADY_SUBMITTED.
   ============================================================ */
router.post("/submit-registration", async (req, res, next) => {
  try {
    const { checkoutRequestId } = req.body;
    if (!checkoutRequestId) {
      return res.status(400).json({ error: "checkoutRequestId is required." });
    }

    const pool = await getPool();

    const pendingQ = await pool.request()
      .input("crid", checkoutRequestId)
      .query(`
        SELECT checkout_request_id, signup_payload, purpose, status, mpesa_receipt, phone
        FROM mpesa_pending
        WHERE checkout_request_id = @crid
      `);
    if (!pendingQ.recordset.length) {
      return res.status(404).json({ error: "Registration payment not found." });
    }
    const pending = pendingQ.recordset[0];

    if (pending.status === "submitted") {
      return res.status(409).json({
        error: "Registration already submitted. Awaiting admin approval.",
        code:  "ALREADY_SUBMITTED",
      });
    }

    if (pending.status !== "paid") {
      return res.status(400).json({
        error: "Payment has not been confirmed yet.",
        code:  "PAYMENT_NOT_PAID",
      });
    }

    if (!pending.purpose || !pending.purpose.startsWith("AHE_REG")) {
      return res.status(400).json({ error: "Not a registration checkout." });
    }

    const includeAHEWA = pending.purpose === "AHE_REG+AHEWA_REG";
    const payload      = JSON.parse(pending.signup_payload || "{}");

    const result = await finalizeSignupFromPayload(
      pool,
      payload,
      pending.mpesa_receipt,
      pending.phone,
      includeAHEWA
    );

    await pool.request()
      .input("crid", checkoutRequestId)
      .input("rid",  result.residentId)
      .query(`
        UPDATE mpesa_pending
        SET status = 'submitted', resident_id = @rid,
            updated_at = SYSUTCDATETIME()
        WHERE checkout_request_id = @crid
      `);

    await notifyAdminOfNewRegistration(pool, result.residentId);

    res.json({
      ok: true,
      residentId: result.residentId,
      message: "Registration submitted. Awaiting admin approval.",
    });
  } catch (err) {
    console.error("[mpesa] submit-registration error:", err.message);
    next(err);
  }
});

router.post("/pay-invoice", requireAuth, async (req, res, next) => {
  try {
    const { invoiceId, phone } = req.body;
    if (!invoiceId) return res.status(400).json({ error: "invoiceId required." });

    const pool = await getPool();
    const invQ = await pool.request()
      .input("id",  invoiceId)
      .input("rid", req.user.id)
      .query("SELECT * FROM invoices WHERE id = @id AND resident_id = @rid");
    if (!invQ.recordset.length) {
      return res.status(404).json({ error: "Invoice not found for this resident." });
    }
    const inv = invQ.recordset[0];
    if (inv.status === "paid") {
      return res.status(400).json({ error: "Invoice already paid." });
    }

    const alreadyPaidQ = await pool.request()
      .input("invId", invoiceId)
      .query(`
        SELECT TOP 1 1 FROM payments
        WHERE invoice_id = @invId AND status = 'verified'
      `);
    if (alreadyPaidQ.recordset.length) {
      return res.status(400).json({ error: "A verified payment already exists for this invoice." });
    }

    const remaining = Number(inv.amount_due) - Number(inv.amount_paid);
    if (remaining <= 0) return res.status(400).json({ error: "Nothing left to pay." });

    const meQ = await pool.request()
      .input("id", req.user.id)
      .query("SELECT phone FROM Residents WHERE id = @id");
    const residentPhone = (meQ.recordset[0] || {}).phone;
    const targetPhone   = mpesa.normalizePhone(phone || residentPhone);
    if (!targetPhone) return res.status(400).json({ error: "No valid phone number on file." });

    const stk = await mpesa.stkPush({
      phone: targetPhone,
      amount: remaining,
      accountReference: String(invoiceId),
      transactionDesc:  `${inv.type || "SERVICE"} ${inv.billing_month || ""}`.trim().slice(0, 100),
    });

    if (stk.ResponseCode !== "0") {
      return res.status(400).json({
        error: stk.ResponseDescription || "STK push rejected.",
        raw: stk.raw,
      });
    }

    await pool.request()
      .input("crid", stk.CheckoutRequestID)
      .input("mrid", stk.MerchantRequestID)
      .input("phone", mpesa.normalizePhone(targetPhone))
      .input("amt", remaining)
      .input("purpose", "INVOICE:" + invoiceId)
      .input("payload", JSON.stringify({ invoiceId }))
      .query(`
        INSERT INTO mpesa_pending
          (checkout_request_id, merchant_request_id, phone, amount, purpose, signup_payload, status)
        VALUES (@crid, @mrid, @phone, @amt, @purpose, @payload, 'pending')
      `);

    res.json({
      ok: true,
      checkoutRequestId: stk.CheckoutRequestID,
      customerMessage:   stk.CustomerMessage,
      amount:            remaining,
    });
  } catch (err) {
    console.error("[mpesa] pay-invoice error:", err.message);
    next(err);
  }
});

router.post("/pay-for", requireAuth, async (req, res, next) => {
  try {
    const { items = [], invoiceId, phone } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "Choose at least one item to pay." });
    }

    const pool = await getPool();
    const residentId = req.user.id;

    const meQ = await pool
      .request()
      .input("id", residentId)
      .query(`
        SELECT id, verified, join_ahewa, house_number, phone
        FROM Residents
        WHERE id = @id
      `);

    if (!meQ.recordset.length) {
      return res.status(404).json({ error: "Resident not found." });
    }

    const me = meQ.recordset[0];

    if (!me.verified) {
      return res.status(403).json({ error: "Your account is not yet approved." });
    }

    const requestedPhone =
      typeof phone === "string" && phone.trim()
        ? phone.trim()
        : me.phone;

    const targetPhone = mpesa.normalizePhone(requestedPhone);

    if (!targetPhone) {
      return res.status(400).json({ error: "Enter a valid M-Pesa phone number." });
    }

    const feeAhe = parseInt(process.env.FEE_AHE || "1", 10);
    const feeAhewa = parseInt(process.env.FEE_AHEWA || "1", 10);
    const feeService = parseInt(process.env.FEE_SERVICE || "1", 10);

    let totalAmount = 0;
    const toCreate = [];
    const toAllocate = [];

    if (items.includes("AHE_REG")) {
      const ahePaid = await pool
        .request()
        .input("rid", residentId)
        .query(`
          SELECT TOP 1 1
          FROM payments
          WHERE resident_id = @rid
            AND type = 'AHE_REG'
            AND status = 'verified'
        `);

      if (ahePaid.recordset.length) {
        return res.status(400).json({ error: "AHE registration is already paid." });
      }

      const aheUnpaid = await pool
        .request()
        .input("rid", residentId)
        .query(`
          SELECT id, amount_due, amount_paid
          FROM invoices
          WHERE resident_id = @rid
            AND type = 'AHE_REG'
            AND status IN ('unpaid', 'partial', 'overdue')
          ORDER BY id ASC
        `);

      if (aheUnpaid.recordset.length) {
        const invoice = aheUnpaid.recordset[0];
        const remaining = Number(invoice.amount_due) - Number(invoice.amount_paid || 0);
        if (remaining > 0) {
          totalAmount += remaining;
          toAllocate.push({ invoiceId: invoice.id, amount: remaining, type: "AHE_REG" });
        }
      } else {
        totalAmount += feeAhe;
        toCreate.push({ type: "AHE_REG", amount: feeAhe });
      }
    }

    if (items.includes("SERVICE")) {
      const serviceQ = await pool
        .request()
        .input("rid", residentId)
        .query(`
          SELECT TOP 1 id, amount_due, amount_paid
          FROM invoices
          WHERE resident_id = @rid
            AND type = 'SERVICE'
            AND status IN ('unpaid', 'partial', 'overdue')
            AND (amount_due - COALESCE(amount_paid, 0)) > 0
          ORDER BY billing_month ASC, id ASC
        `);

      if (serviceQ.recordset.length) {
        const invoice = serviceQ.recordset[0];
        const remaining = Number(invoice.amount_due) - Number(invoice.amount_paid || 0);
        totalAmount += remaining;
        toAllocate.push({ invoiceId: invoice.id, amount: remaining, type: "SERVICE" });
      } else {
        totalAmount += feeService;
        toCreate.push({ type: "SERVICE", amount: feeService });
      }
    }

    if (items.includes("AHEWA_REG")) {
      const ahewaPaid = await pool
        .request()
        .input("rid", residentId)
        .query(`
          SELECT TOP 1 1
          FROM payments
          WHERE resident_id = @rid
            AND type = 'AHEWA_REG'
            AND status = 'verified'
        `);

      if (me.join_ahewa || ahewaPaid.recordset.length) {
        return res.status(400).json({ error: "You are already an AHEWA member." });
      }

      const ahewaUnpaid = await pool
        .request()
        .input("rid", residentId)
        .query(`
          SELECT id, amount_due, amount_paid
          FROM invoices
          WHERE resident_id = @rid
            AND type = 'AHEWA_REG'
            AND status IN ('unpaid', 'partial', 'overdue')
          ORDER BY id ASC
        `);

      if (ahewaUnpaid.recordset.length) {
        const invoice = ahewaUnpaid.recordset[0];
        const remaining = Number(invoice.amount_due) - Number(invoice.amount_paid || 0);
        if (remaining > 0) {
          totalAmount += remaining;
          toAllocate.push({ invoiceId: invoice.id, amount: remaining, type: "AHEWA_REG" });
        }
      } else {
        totalAmount += feeAhewa;
        toCreate.push({ type: "AHEWA_REG", amount: feeAhewa });
      }
    }

    if (items.includes("AHEWA_EVENT")) {
      const parsedInvoiceId = parseInt(invoiceId, 10);

      if (!Number.isInteger(parsedInvoiceId) || parsedInvoiceId <= 0) {
        return res.status(400).json({ error: "AHEWA_EVENT requires a valid invoiceId." });
      }

      const eventInvoiceQ = await pool
        .request()
        .input("id", parsedInvoiceId)
        .input("rid", residentId)
        .query(`
          SELECT id, amount_due, amount_paid, status
          FROM invoices
          WHERE id = @id
            AND resident_id = @rid
            AND type = 'AHEWA_EVENT'
        `);

      if (!eventInvoiceQ.recordset.length) {
        return res.status(404).json({ error: "Event invoice not found." });
      }

      const invoice = eventInvoiceQ.recordset[0];
      const remaining = Number(invoice.amount_due) - Number(invoice.amount_paid || 0);

      if (remaining <= 0 || invoice.status === "paid") {
        return res.status(400).json({ error: "This event invoice has no remaining balance." });
      }

      totalAmount += remaining;
      toAllocate.push({ invoiceId: invoice.id, amount: remaining, type: "AHEWA_EVENT" });
    }

    if (totalAmount <= 0) {
      return res.status(400).json({ error: "Nothing to pay." });
    }

    const stk = await mpesa.stkPush({
      phone: targetPhone,
      amount: totalAmount,
      accountReference: "Bill",
      transactionDesc: items.join("+").slice(0, 100),
    });

    if (!stk || stk.ResponseCode !== "0") {
      return res.status(400).json({
        error: (stk && stk.ResponseDescription) || "STK push rejected.",
        raw: stk && stk.raw,
      });
    }

    await pool
      .request()
      .input("crid", stk.CheckoutRequestID)
      .input("mrid", stk.MerchantRequestID)
      .input("phone", targetPhone)
      .input("amt", totalAmount)
      .input("purpose", "BILL")
      .input("payload", JSON.stringify({
        residentId, items, toCreate, toAllocate, invoiceId: invoiceId || null,
      }))
      .query(`
        INSERT INTO mpesa_pending
          (checkout_request_id, merchant_request_id, phone, amount,
           purpose, signup_payload, status)
        VALUES
          (@crid, @mrid, @phone, @amt, @purpose, @payload, 'pending')
      `);

    return res.json({
      ok: true,
      checkoutRequestId: stk.CheckoutRequestID,
      amount: totalAmount,
      phone: targetPhone,
    });
  } catch (err) {
    console.error("[mpesa] pay-for error:", err.message);
    next(err);
  }
});

/* ============================================================
   POST /callback — M-Pesa → us.
   For AHE_REG purposes: ONLY records the payment as 'paid'.
   Does NOT create the resident. Does NOT notify admin.
   The resident must click "Submit Registration" to trigger
   POST /submit-registration, which does the real work.
   ============================================================ */
router.post("/callback", async (req, res, next) => {
  try {
    console.log("[mpesa] callback received:", JSON.stringify(req.body));

    const stk = req.body && req.body.Body && req.body.Body.stkCallback;
    if (!stk || !stk.CheckoutRequestID) {
      return res.json({ ok: true, ignored: true });
    }

    const pool = await getPool();
    const rowQ = await pool.request()
      .input("crid", stk.CheckoutRequestID)
      .query("SELECT * FROM mpesa_pending WHERE checkout_request_id = @crid");

    if (!rowQ.recordset.length) {
      console.warn("[mpesa] callback for unknown CheckoutRequestID:", stk.CheckoutRequestID);
      return res.json({ ok: true, ignored: true });
    }

    const row = rowQ.recordset[0];

    if (Number(stk.ResultCode) !== 0) {
      await pool.request()
        .input("crid", stk.CheckoutRequestID)
        .input("rc", stk.ResultCode)
        .input("rd", stk.ResultDesc || "failed")
        .query(`
          UPDATE mpesa_pending
          SET status = 'failed', result_code = @rc, result_desc = @rd,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @crid
        `);
      console.warn("[mpesa] Transaction failed:", stk.ResultDesc);
      return res.json({ ok: true });
    }

    const cbItems = (stk.CallbackMetadata && stk.CallbackMetadata.Item) || [];
    const getItem = (n) => (cbItems.find((i) => i.Name === n) || {}).Value;
    const receipt = getItem("MpesaReceiptNumber") || "UNKNOWN";

    if (row.status === "paid" || row.status === "submitted") {
      return res.json({ ok: true, already: true });
    }

    /* ---------- BILL payment (unchanged) ---------- */
    if (row.purpose === "BILL") {
      const plan = JSON.parse(row.signup_payload || "{}");
      const result = await finalizeBillPayment(pool, plan, receipt, row.phone);
      await pool.request()
        .input("crid", stk.CheckoutRequestID)
        .input("rec",  receipt)
        .query(`
          UPDATE mpesa_pending
          SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @crid
        `);
      console.log(`[mpesa] ✅ bill paid for resident ${result.residentId} via STK ${receipt}`);
      return res.json({ ok: true, ...result });
    }

    /* ---------- INVOICE payment (unchanged) ---------- */
    if (row.purpose && row.purpose.startsWith("INVOICE:")) {
      const invoiceId = parseInt(row.purpose.split(":")[1], 10);
      await finalizeInvoicePayment(pool, invoiceId, receipt, row.phone);
      await pool.request()
        .input("crid", stk.CheckoutRequestID)
        .input("rec", receipt)
        .query(`
          UPDATE mpesa_pending
          SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @crid
        `);
      console.log(`[mpesa] ✅ invoice ${invoiceId} paid via STK ${receipt}`);
      return res.json({ ok: true, invoiceId });
    }

    /* ---------- AHE_REG / AHE_REG+AHEWA_REG: RECORD PAYMENT ONLY ----------
       We deliberately do NOT call finalizeSignupFromPayload here.
       The resident must click "Submit Registration", which calls
       POST /submit-registration.                                   */
    await pool.request()
      .input("crid", stk.CheckoutRequestID)
      .input("rec",  receipt)
      .query(`
        UPDATE mpesa_pending
        SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
            updated_at = SYSUTCDATETIME()
        WHERE checkout_request_id = @crid
      `);

    console.log(`[mpesa] ✅ signup payment received for ${stk.CheckoutRequestID} via STK ${receipt} - awaiting resident submit`);
    return res.json({ ok: true, awaitingSubmit: true });
  } catch (err) {
    console.error("[mpesa] callback error:", err.message);
    res.json({ ok: false, error: err.message });
  }
});

/* ============================================================
   POST /query — unchanged
   ============================================================ */
router.post("/query", async (req, res, next) => {
  try {
    const { checkoutRequestId } = req.body;
    if (!checkoutRequestId) return res.status(400).json({ error: "checkoutRequestId required." });

    const pool = await getPool();
    const q = await pool.request()
      .input("crid", checkoutRequestId)
      .query(`
        SELECT status, resident_id, mpesa_receipt, result_code, result_desc
        FROM mpesa_pending WHERE checkout_request_id = @crid
      `);
    if (!q.recordset.length) {
      return res.status(404).json({ error: "Unknown checkoutRequestId." });
    }
    const r = q.recordset[0];
    res.json({
      status:       r.status,
      residentId:   r.resident_id,
      mpesaReceipt: r.mpesa_receipt,
      resultCode:   r.result_code,
      resultDesc:   r.result_desc,
    });
  } catch (err) {
    next(err);
  }
});

/* ============================================================
   POST /simulate — mirrors the callback. For signup: marks paid only.
   ============================================================ */
router.post("/simulate", async (req, res, next) => {
  try {
    if (!ENABLE_SIMULATE) {
      return res.status(403).json({ error: "Simulate is disabled. Set MPESA_ENABLE_SIMULATE=true." });
    }
    const { checkoutRequestId, receipt } = req.body;
    if (!checkoutRequestId) return res.status(400).json({ error: "checkoutRequestId required." });

    const pool = await getPool();
    const q = await pool.request()
      .input("crid", checkoutRequestId)
      .query("SELECT * FROM mpesa_pending WHERE checkout_request_id = @crid");
    if (!q.recordset.length) return res.status(404).json({ error: "Unknown checkoutRequestId." });

    const row = q.recordset[0];
    if (row.status === "paid" || row.status === "submitted") {
      return res.json({ ok: true, already: true });
    }

    const simReceipt = (receipt || "SIM" + Date.now()).slice(0, 12);

    if (row.purpose === "BILL") {
      const plan = JSON.parse(row.signup_payload || "{}");
      const result = await finalizeBillPayment(pool, plan, simReceipt, row.phone);
      await pool.request()
        .input("crid", checkoutRequestId)
        .input("rec",  simReceipt)
        .query(`
          UPDATE mpesa_pending
          SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @crid
        `);
      console.log(`[mpesa] ✅ bill paid for resident ${result.residentId} via STK ${simReceipt}`);
      return res.json({ ok: true, ...result });
    }

    if (row.purpose && row.purpose.startsWith("INVOICE:")) {
      const invoiceId = parseInt(row.purpose.split(":")[1], 10);
      await finalizeInvoicePayment(pool, invoiceId, simReceipt, row.phone);
      await pool.request()
        .input("crid", checkoutRequestId)
        .input("rec",  simReceipt)
        .query(`
          UPDATE mpesa_pending
          SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
              updated_at = SYSUTCDATETIME()
          WHERE checkout_request_id = @crid
        `);
      return res.json({ ok: true, invoiceId, receipt: simReceipt });
    }

    /* Signup: mark paid only — resident must click Submit Registration. */
    await pool.request()
      .input("crid", checkoutRequestId)
      .input("rec",  simReceipt)
      .query(`
        UPDATE mpesa_pending
        SET status = 'paid', mpesa_receipt = @rec, result_code = 0,
            updated_at = SYSUTCDATETIME()
        WHERE checkout_request_id = @crid
      `);

    res.json({ ok: true, receipt: simReceipt, awaitingSubmit: true });
  } catch (err) {
    next(err);
  }
});

router._finalizeBillPayment       = finalizeBillPayment;
router._finalizeInvoicePayment    = finalizeInvoicePayment;
router._finalizeSignupFromPayload = finalizeSignupFromPayload;

module.exports = router;