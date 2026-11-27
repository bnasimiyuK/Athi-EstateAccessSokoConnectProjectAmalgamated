/* ============================================================
   routes/residents.js - SQL Server version (court_id based)
   Residents reference a court; the court's phase is derived.
   Approval (verified: false → true) triggers a welcome email.
   + Paginated GET /
   + house_number + access_blocked support
   + GET /outstanding (resident's smart payable list)
   ============================================================ */

require("dotenv").config();

const express = require("express");
const router = express.Router();
const { getPool } = require("../db");
const { sendMail, residentApprovedEmail } = require("../utils/mailer");
const { requireAuth, requireRole } = require("../middleware/auth");

/* ------------------------------------------------------------
   Helper: DB row → JSON
   ------------------------------------------------------------ */
function residentToJson(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email || "",
    courtId: row.court_id,
    courtName: row.court_name,
    phase: row.phase,
    // houseNumber: row.house_number || null,
    accessBlocked: !!row.access_blocked,
    verified: !!row.verified,
    createdAt: row.created_at,
  };
}

/* ------------------------------------------------------------
   Helper: build WHERE clause + bind inputs
   ------------------------------------------------------------ */
function applyResidentFilters(
  request,
  { phase, courtId, q, verified, houseNumber }
) {
  const where = [];

  if (phase) {
    where.push("c.phase = @phase");
    request.input("phase", parseInt(phase, 10));
  }

  if (courtId) {
    where.push("r.court_id = @courtId");
    request.input("courtId", parseInt(courtId, 10));
  }

  // if (houseNumber) {
  //   where.push("r.house_number = @houseNumber");
  //   request.input("houseNumber", String(houseNumber).trim());
  // }

  if (q && q.trim()) {
    where.push("(r.full_name LIKE @q OR r.phone LIKE @q)");
    request.input("q", `%${q.trim()}%`);
  }

  if (verified === "true" || verified === "false") {
    where.push("r.verified = @verified");
    request.input("verified", verified === "true" ? 1 : 0);
  }

  return where.length ? "WHERE " + where.join(" AND ") : "";
}

/* ------------------------------------------------------------
   GET /api/residents/outstanding (resident, auth)
   MUST be declared BEFORE GET /:id, otherwise Express treats
   "outstanding" as an :id and this route never fires.

   Important: Do not mark invoices paid here by matching only
   resident_id and type. Payments must be applied to their exact
   invoice_id by the payment callback/finalization code.
   ------------------------------------------------------------ */
router.get("/outstanding", requireAuth, async (req, res, next) => {
  try {
    const pool = await getPool();
    const residentId = req.user.id;

    /* ---- Resident state ---- */
    const me = await pool
      .request()
      .input("id", residentId)
      .query(`
        SELECT id, verified, house_number, join_ahewa, phone
        FROM Residents
        WHERE id = @id
      `);

    if (!me.recordset.length) {
      return res.status(404).json({ error: "Resident not found." });
    }

    const resident = me.recordset[0];

    /*
     * Do not update invoice balances/status in this read endpoint.
     * A payment for one invoice must not affect another invoice of
     * the same type.
     */
    const invs = await pool
      .request()
      .input("rid", residentId)
      .query(`
        SELECT
          id,
          type,
          billing_month,
          notes,
          amount_due,
          COALESCE(amount_paid, 0) AS amount_paid,
          (amount_due - COALESCE(amount_paid, 0)) AS balance,
          due_date,
          status
        FROM invoices
        WHERE resident_id = @rid
          AND status IN ('unpaid', 'partial', 'overdue')
          AND (amount_due - COALESCE(amount_paid, 0)) > 0
        ORDER BY due_date ASC, id ASC
      `);

    /* ---- Has the resident ever paid AHE_REG? ---- */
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

    /* ---- Has the resident ever paid AHEWA_REG? ---- */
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

    /* ---- Fees from environment ---- */
    const feeAhe = parseInt(process.env.FEE_AHE || "1", 10);
    const feeAhewa = parseInt(process.env.FEE_AHEWA || "1", 10);

    const now = new Date();
    const month =
      `${now.getUTCFullYear()}-` +
      `${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

    /* ---- Build payable list ---- */
    const payable = [];

    /*
     * AHE_REG is a one-off fee. Existing invoices of this type are
     * handled here rather than included again in the invoice loop.
     */
    const aheRegistrationInvoice = invs.recordset.find(
      (invoice) => String(invoice.type || "").toUpperCase() === "AHE_REG"
    );

    if (!ahePaid.recordset.length) {
      payable.push({
        type: "AHE_REG",
        label: "AHE registration (one-off)",
        amount: aheRegistrationInvoice
          ? Number(aheRegistrationInvoice.balance)
          : feeAhe,
        invoiceId: aheRegistrationInvoice
          ? aheRegistrationInvoice.id
          : null,
        reason: aheRegistrationInvoice
          ? "outstanding_invoice"
          : "not_paid",
      });
    }

    /* ---- Outstanding invoices, each kept separate by invoice ID ---- */
    for (const invoice of invs.recordset) {
      const type = String(invoice.type || "SERVICE").toUpperCase();

      // AHE_REG is handled above.
      if (type === "AHE_REG") continue;

      // AHEWA_REG is omitted if already paid.
      if (type === "AHEWA_REG" && ahewaPaid.recordset.length) continue;

      payable.push({
        type,
        label:
          type === "AHEWA_EVENT"
            ? `AHEWA event: ${invoice.notes || "Contribution"}`
            : ({
                SERVICE: "Monthly service charge",
                AHEWA_REG: "AHEWA registration (one-off)",
              }[type] || type),
        amount: Number(invoice.balance),
        invoiceId: invoice.id,
        billingMonth: invoice.billing_month,
        reason: "outstanding_invoice",
      });
    }

    /*
     * Keep the existing registration-fee behavior for residents
     * who are not AHEWA members and have no AHEWA_REG invoice/payment.
     */
    const isAhewaMember =
      !!resident.join_ahewa || ahewaPaid.recordset.length > 0;

    const hasAhewaRegistrationPayable = payable.some(
      (item) => item.type === "AHEWA_REG"
    );

    if (!isAhewaMember && !hasAhewaRegistrationPayable) {
      payable.push({
        type: "AHEWA_REG",
        label: "AHEWA registration (one-off)",
        amount: feeAhewa,
        invoiceId: null,
        reason: "not_a_member",
      });
    }

    /* ---- Totals ---- */
    const total = payable.reduce(
      (sum, item) => sum + Number(item.amount || 0),
      0
    );

    const overdue = invs.recordset
      .filter((invoice) => invoice.status === "overdue")
      .reduce(
        (sum, invoice) => sum + Number(invoice.balance || 0),
        0
      );

    return res.json({
      residentId,
      houseNumber: resident.house_number || null,
      isAhewaMember,
      verified: !!resident.verified,
      payable,
      totalOutstanding: total,
      overdueOutstanding: overdue,
      billingMonth: month,
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------
   GET /api/residents?phase=&courtId=&q=&verified=&houseNumber=&page=&limit=
   ------------------------------------------------------------ */
router.get("/", async (req, res, next) => {
  try {
    const pool = await getPool();
    const { phase, courtId, q, verified, houseNumber, page, limit } =
      req.query;

    const filters = { phase, courtId, q, verified, houseNumber };

    const baseSelect = `
      SELECT r.*, c.name AS court_name, c.phase
      FROM Residents r
      JOIN Courts c ON c.id = r.court_id
    `;

    const orderBy =
      "ORDER BY c.phase ASC, c.name ASC, r.full_name ASC";

    /* ---------- PAGINATED ---------- */
    if (page !== undefined) {
      const pageNum = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(
        100,
        Math.max(1, parseInt(limit, 10) || 20)
      );
      const offset = (pageNum - 1) * limitNum;

      const countReq = pool.request();
      const whereClause = applyResidentFilters(countReq, filters);

      const countRes = await countReq.query(`
        SELECT COUNT(*) AS total
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        ${whereClause}
      `);

      const total = countRes.recordset[0].total || 0;

      const dataReq = pool.request();
      applyResidentFilters(dataReq, filters);
      dataReq.input("offset", offset);
      dataReq.input("limit", limitNum);

      const dataRes = await dataReq.query(`
        ${baseSelect}
        ${whereClause}
        ${orderBy}
        OFFSET @offset ROWS
        FETCH NEXT @limit ROWS ONLY
      `);

      return res.json({
        data: dataRes.recordset.map(residentToJson),
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum) || 1,
      });
    }

    /* ---------- LEGACY (plain array) ---------- */
    const request = pool.request();
    const whereClause = applyResidentFilters(request, filters);

    const result = await request.query(`
      ${baseSelect}
      ${whereClause}
      ${orderBy}
    `);

    return res.json(result.recordset.map(residentToJson));
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------
   GET /api/residents/:id
   ------------------------------------------------------------ */
router.get("/:id", async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ error: "Invalid id" });
    }

    const pool = await getPool();
    const result = await pool
      .request()
      .input("id", id)
      .query(`
        SELECT r.*, c.name AS court_name, c.phase
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        WHERE r.id = @id
      `);

    if (!result.recordset.length) {
      return res.status(404).json({ error: "Resident not found" });
    }

    return res.json(residentToJson(result.recordset[0]));
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------
   POST /api/residents
   Body: { fullName, phone, email, courtId }
   ------------------------------------------------------------ */
router.post("/", async (req, res, next) => {
  try {
    const { fullName, phone, email, courtId } = req.body;

    if (!fullName || !phone || !courtId) {
      return res.status(400).json({
        error: "fullName, phone, and courtId are required.",
      });
    }

    const courtIdInt = parseInt(courtId, 10);
    if (isNaN(courtIdInt)) {
      return res.status(400).json({ error: "Invalid courtId." });
    }

    const pool = await getPool();

    const court = await pool
      .request()
      .input("courtId", courtIdInt)
      .query("SELECT id FROM Courts WHERE id = @courtId");

    if (!court.recordset.length) {
      return res.status(400).json({ error: "Court not found." });
    }

    const existing = await pool
      .request()
      .input("phone", phone.trim())
      .query("SELECT id FROM Residents WHERE phone = @phone");

    if (existing.recordset.length) {
      return res.status(409).json({
        error: "Phone number already registered.",
      });
    }

    const inserted = await pool
      .request()
      .input("fullName", fullName.trim())
      .input("phone", phone.trim())
      .input("email", email ? email.trim() : null)
      .input("courtId", courtIdInt)
      .query(`
        INSERT INTO Residents
          (full_name, phone, email, court_id, verified)
        OUTPUT INSERTED.*
        VALUES (@fullName, @phone, @email, @courtId, 0)
      `);

    const full = await pool
      .request()
      .input("id", inserted.recordset[0].id)
      .query(`
        SELECT r.*, c.name AS court_name, c.phase
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        WHERE r.id = @id
      `);

    return res.status(201).json(residentToJson(full.recordset[0]));
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------
   PATCH /api/residents/:id
   Body: { fullName, phone, email, courtId, verified, houseNumber, accessBlocked }
   Admin or super. When verified flips true → welcome email.
   ------------------------------------------------------------ */
router.patch(
  "/:id",
  requireAuth,
  requireRole("admin", "super"),
  async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (isNaN(id)) {
        return res.status(400).json({ error: "Invalid id" });
      }

      const map = {
        fullName: "full_name",
        phone: "phone",
        email: "email",
        courtId: "court_id",
        verified: "verified",
        houseNumber: "house_number",
        accessBlocked: "access_blocked",
      };

      const pool = await getPool();
      const request = pool.request().input("id", id);
      const sets = [];

      for (const [key, column] of Object.entries(map)) {
        if (req.body[key] !== undefined) {
          let value = req.body[key];

          if (column === "court_id") value = parseInt(value, 10);
          if (column === "verified") value = value ? 1 : 0;
          if (column === "access_blocked") value = value ? 1 : 0;
          if (column === "house_number") {
            value = value ? String(value).trim() : null;
          }

          request.input(column, value);
          sets.push(`${column} = @${column}`);
        }
      }

      if (!sets.length) {
        return res.status(400).json({
          error: "No updatable fields provided",
        });
      }

      const before = await pool
        .request()
        .input("id", id)
        .query("SELECT * FROM Residents WHERE id = @id");

      if (!before.recordset.length) {
        return res.status(404).json({ error: "Resident not found" });
      }

      const wasVerified = !!before.recordset[0].verified;

      let updated;
      try {
        updated = await request.query(`
          UPDATE Residents
          SET ${sets.join(", ")}
          OUTPUT INSERTED.*
          WHERE id = @id
        `);
      } catch (err) {
        if (err.number === 2601 || err.number === 2627) {
          return res.status(409).json({
            error:
              "That house number is already assigned to another resident.",
          });
        }
        throw err;
      }

      if (!updated.recordset.length) {
        return res.status(404).json({ error: "Resident not found" });
      }

      const updatedRow = updated.recordset[0];
      const isNowVerified = !!updatedRow.verified;

      /* ---------- Welcome email on approval ---------- */
      if (!wasVerified && isNowVerified) {
        try {
          if (updatedRow.email) {
            const tpl = residentApprovedEmail({
              fullName: updatedRow.full_name,
              phone: updatedRow.phone,
            });

            await sendMail({
              to: updatedRow.email,
              subject: tpl.subject,
              text: tpl.text,
              html: tpl.html,
            });

            console.log(
              `[residents] ✅ Approval email sent to ${updatedRow.email}`
            );
          } else {
            console.log(
              `[residents] ⚠️ No email on file for resident ${updatedRow.id} - email skipped.`
            );
          }
        } catch (mailErr) {
          console.error(
            "[residents] ❌ Approval email failed:",
            mailErr.message
          );
        }
      }

      const full = await pool
        .request()
        .input("id", id)
        .query(`
          SELECT r.*, c.name AS court_name, c.phase
          FROM Residents r
          JOIN Courts c ON c.id = r.court_id
          WHERE r.id = @id
        `);

      return res.json(residentToJson(full.recordset[0]));
    } catch (err) {
      next(err);
    }
  }
);

/* ------------------------------------------------------------
   DELETE /api/residents/:id
   Super admin only. Cascades through any vendor profile and
   its dependents (Reports / Reviews / Bookings), then the
   resident. Also removes bookings where this resident was the
   booker.
   ------------------------------------------------------------ */
router.delete(
  "/:id",
  requireAuth,
  requireRole("super"),
  async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (isNaN(id)) {
        return res.status(400).json({ error: "Invalid id" });
      }

      const pool = await getPool();

      const existing = await pool
        .request()
        .input("id", id)
        .query("SELECT id FROM Residents WHERE id = @id");

      if (!existing.recordset.length) {
        return res.status(404).json({ error: "Resident not found" });
      }

      // Cascade: if this resident has a vendor profile, clean its children first.
      const vendor = await pool
        .request()
        .input("residentId", id)
        .query("SELECT id FROM Providers WHERE resident_id = @residentId");

      if (vendor.recordset.length) {
        const providerId = vendor.recordset[0].id;

        await pool.request().input("id", providerId)
          .query("DELETE FROM Reports WHERE provider_id = @id");
        await pool.request().input("id", providerId)
          .query("DELETE FROM Reviews WHERE provider_id = @id");
        await pool.request().input("id", providerId)
          .query("DELETE FROM Bookings WHERE provider_id = @id");
        await pool.request().input("id", providerId)
          .query("DELETE FROM Providers WHERE id = @id");
      }

      // Bookings where this resident was the booker.
      await pool
        .request()
        .input("residentId", id)
        .query("DELETE FROM Bookings WHERE resident_id = @residentId");

      // Finally delete the resident.
      await pool
        .request()
        .input("id", id)
        .query("DELETE FROM Residents WHERE id = @id");

      return res.status(204).end();
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;