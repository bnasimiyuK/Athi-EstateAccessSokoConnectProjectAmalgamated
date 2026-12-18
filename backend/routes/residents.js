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
  { phase, courtId, q, verified, houseNumber },
  estateId
) {
  // MULTI-TENANT: Force isolation by estate_id
  const where = ["r.estate_id = @estate_id"];
  request.input("estate_id", estateId);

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

  return "WHERE " + where.join(" AND ");
}

/* ------------------------------------------------------------
   GET /api/residents/outstanding (resident, auth)
   MUST be declared BEFORE GET /:id, otherwise Express treats
   "outstanding" as an :id and this route never fires.
   ------------------------------------------------------------ */
router.get("/outstanding", requireAuth, async (req, res, next) => {
  try {
    const pool = await getPool();
    const residentId = req.user.id;
    const estateId = req.estate.id; // MULTI-TENANT

    /* ---- Resident state ---- */
    const me = await pool
      .request()
      .input("id", residentId)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT id, verified, house_number, join_ahewa, phone
        FROM Residents
        WHERE id = @id AND estate_id = @estate_id
      `);

    if (!me.recordset.length) {
      return res.status(404).json({ error: "Resident not found." });
    }

    const resident = me.recordset[0];

    const invs = await pool
      .request()
      .input("rid", residentId)
      .input("estate_id", estateId) // MULTI-TENANT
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
          AND estate_id = @estate_id
          AND status IN ('unpaid', 'partial', 'overdue')
          AND (amount_due - COALESCE(amount_paid, 0)) > 0
        ORDER BY due_date ASC, id ASC
      `);

    /* ---- Has the resident ever paid AHE_REG? ---- */
    const ahePaid = await pool
      .request()
      .input("rid", residentId)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT TOP 1 1
        FROM payments
        WHERE resident_id = @rid
          AND estate_id = @estate_id
          AND type = 'AHE_REG'
          AND status = 'verified'
      `);

    /* ---- Has the resident ever paid AHEWA_REG? ---- */
    const ahewaPaid = await pool
      .request()
      .input("rid", residentId)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT TOP 1 1
        FROM payments
        WHERE resident_id = @rid
          AND estate_id = @estate_id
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
   GET /api/residents
   ------------------------------------------------------------ */
router.get("/", async (req, res, next) => {
  try {
    const pool = await getPool();
    const { phase, courtId, q, verified, houseNumber, page, limit } =
      req.query;
    const estateId = req.estate.id; // MULTI-TENANT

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
      const whereClause = applyResidentFilters(countReq, filters, estateId);

      const countRes = await countReq.query(`
        SELECT COUNT(*) AS total
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        ${whereClause}
      `);

      const total = countRes.recordset[0].total || 0;

      const dataReq = pool.request();
      applyResidentFilters(dataReq, filters, estateId);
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
    const whereClause = applyResidentFilters(request, filters, estateId);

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
    const estateId = req.estate.id; // MULTI-TENANT

    const result = await pool
      .request()
      .input("id", id)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT r.*, c.name AS court_name, c.phase
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        WHERE r.id = @id AND r.estate_id = @estate_id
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
    const estateId = req.estate.id; // MULTI-TENANT

    const court = await pool
      .request()
      .input("courtId", courtIdInt)
      .input("estate_id", estateId) // MULTI-TENANT
      .query("SELECT id FROM Courts WHERE id = @courtId AND estate_id = @estate_id");

    if (!court.recordset.length) {
      return res.status(400).json({ error: "Court not found." });
    }

    const existing = await pool
      .request()
      .input("phone", phone.trim())
      .input("estate_id", estateId) // MULTI-TENANT
      .query("SELECT id FROM Residents WHERE phone = @phone AND estate_id = @estate_id");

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
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        INSERT INTO Residents
          (full_name, phone, email, court_id, verified, estate_id)
        OUTPUT INSERTED.*
        VALUES (@fullName, @phone, @email, @courtId, 0, @estate_id)
      `);

    const full = await pool
      .request()
      .input("id", inserted.recordset[0].id)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT r.*, c.name AS court_name, c.phase
        FROM Residents r
        JOIN Courts c ON c.id = r.court_id
        WHERE r.id = @id AND r.estate_id = @estate_id
      `);

    return res.status(201).json(residentToJson(full.recordset[0]));
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------
   PATCH /api/residents/:id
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
      const estateId = req.estate.id; // MULTI-TENANT
      const request = pool.request().input("id", id).input("estate_id", estateId);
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
        .input("estate_id", estateId) // MULTI-TENANT
        .query("SELECT * FROM Residents WHERE id = @id AND estate_id = @estate_id");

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
          WHERE id = @id AND estate_id = @estate_id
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
        .input("estate_id", estateId) // MULTI-TENANT
        .query(`
          SELECT r.*, c.name AS court_name, c.phase
          FROM Residents r
          JOIN Courts c ON c.id = r.court_id
          WHERE r.id = @id AND r.estate_id = @estate_id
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
      const estateId = req.estate.id; // MULTI-TENANT

      // 1. Fetch the resident first to get their phone number for Bookings
      const existing = await pool
        .request()
        .input("id", id)
        .input("estate_id", estateId) // MULTI-TENANT
        .query("SELECT id, phone FROM Residents WHERE id = @id AND estate_id = @estate_id");

      if (!existing.recordset.length) {
        return res.status(404).json({ error: "Resident not found" });
      }

      const residentPhone = existing.recordset[0].phone;

      /* Everything below runs in ONE transaction: either the resident and
         all of their records are removed, or nothing is changed. */
      const tx = pool.transaction();
      await tx.begin();

      try {
        const run = async (sql, tableName) => {
          try {
            return await tx.request().input("rid", id).input("estate_id", estateId).query(sql);
          } catch (err) {
            throw new Error(`Delete failed on table [${tableName}]: ${err.message}`);
          }
        };

        // 1. Vendor profile (if any) and its dependents.
        const vendors = await run("SELECT id FROM Providers WHERE resident_id = @rid AND estate_id = @estate_id", "Providers (SELECT)");
        for (const v of vendors.recordset) {
          const runP = async (sql, tableName) => {
            try {
              return await tx.request().input("pid", v.id).input("estate_id", estateId).query(sql);
            } catch (err) {
               throw new Error(`Delete failed on table [${tableName}]: ${err.message}`);
            }
          };
          await runP("DELETE FROM Reports WHERE provider_id = @pid AND estate_id = @estate_id", "Reports");
          await runP("DELETE FROM Reviews WHERE provider_id = @pid AND estate_id = @estate_id", "Reviews");
          await runP("DELETE FROM Bookings WHERE provider_id = @pid AND estate_id = @estate_id", "Bookings (Provider)");
          await runP("DELETE FROM Providers WHERE id = @pid AND estate_id = @estate_id", "Providers");
        }

        // 2. Bookings where this resident was the booker.
        // FIXED: The Bookings table uses resident_phone instead of resident_id
        try {
          await tx.request().input("phone", residentPhone).input("estate_id", estateId).query("DELETE FROM Bookings WHERE resident_phone = @phone AND estate_id = @estate_id");
        } catch (err) {
          throw new Error(`Delete failed on table [Bookings (Resident Phone)]: ${err.message}`);
        }

        // 3. Money records. Order matters: payments -> AHEWA contributions -> invoices.
        await run(`
          DELETE FROM payments
          WHERE (resident_id = @rid OR invoice_id IN (SELECT id FROM invoices WHERE resident_id = @rid))
            AND estate_id = @estate_id
        `, "payments");
        
        await run(`
          DELETE FROM AhewaContributions
          WHERE (resident_id = @rid OR invoice_id IN (SELECT id FROM invoices WHERE resident_id = @rid))
            AND estate_id = @estate_id
        `, "AhewaContributions");
        
        await run("DELETE FROM invoices WHERE resident_id = @rid AND estate_id = @estate_id", "invoices");

        // 4. M-Pesa checkout records that were finalised for this resident.
        await run("DELETE FROM mpesa_pending WHERE resident_id = @rid AND estate_id = @estate_id", "mpesa_pending");

        // 5. Finally the resident.
        await run("DELETE FROM Residents WHERE id = @rid AND estate_id = @estate_id", "Residents");

        await tx.commit();
      } catch (inner) {
        try { await tx.rollback(); } catch (_) { /* already rolled back */ }

        if (inner.number === 547) {
          console.error("[residents] delete blocked by FK:", inner.message);
          return res.status(409).json({
            error: "This resident still has linked records in another table and cannot be removed yet.",
            detail: inner.message,
          });
        }
        throw inner;
      }

      return res.status(204).end();
    } catch (err) {
      console.error("[residents] Delete Error:", err.message);
      return res.status(500).json({ error: err.message });
    }
  }
);

module.exports = router;