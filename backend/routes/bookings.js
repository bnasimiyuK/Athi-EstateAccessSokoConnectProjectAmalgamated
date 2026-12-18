/* ============================================================
   routes/bookings.js — SQL Server bookings API (Multi-Tenant)
   ============================================================ */

"use strict";

const express = require("express");
const router = express.Router();
const { getPool } = require("../db");
const { requireAuth } = require("../middleware/auth");

const VALID_STATUSES = new Set([
  "requested",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
]);

const VALID_PAYMENT_STATUSES = new Set([
  "unpaid",
  "pending",
  "paid",
  "failed",
]);

const SORT_ORDERS = {
  job_newest: "b.job_date DESC, b.id DESC",
  job_oldest: "b.job_date ASC, b.id ASC",
  created_newest: "b.created_at DESC, b.id DESC",
  provider_az: "p.name ASC, b.created_at DESC, b.id DESC",
  service_az: "b.service ASC, b.created_at DESC, b.id DESC",
};

function bookingToJson(row) {
  return {
    id: row.id,
    providerId: row.provider_id,
    providerName: row.provider_name,
    service: row.service,
    date: row.job_date,
    notes: row.notes || "",
    residentName: row.resident_name,
    residentPhone: row.resident_phone,
    status: row.status,
    reviewed: Boolean(row.reviewed),
    createdAt: row.created_at,
    cancellationReason: row.cancellation_reason || null,
    rating: row.review_rating || null,
    amount: row.amount !== null && row.amount !== undefined
      ? Number(row.amount)
      : null,
    paymentStatus: row.payment_status || "unpaid",
    mpesaReceipt: row.mpesa_receipt || null,
    paidAt: row.paid_at || null,
  };
}

function isValidISODate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

/*
 * Escape SQL LIKE wildcard characters in user search text.
 * The query uses ESCAPE '~' so these characters are treated literally.
 */
function escapeLike(value) {
  return value
    .replace(/~/g, "~~")
    .replace(/%/g, "~%")
    .replace(/_/g, "~_")
    .replace(/\[/g, "~[");
}

/*
 * Bind all caller filters to a query request and return the shared WHERE.
 * This helper is used for both count and data queries.
 */
function applyBookingFilters(request, filters, estateId) {
  // MULTI-TENANT: Force every query to filter by the current estate
  const conditions = ["b.estate_id = @estate_id"];
  request.input("estate_id", estateId);

  if (filters.status) {
    conditions.push("b.status = @status");
    request.input("status", filters.status);
  }

  if (filters.paymentStatus) {
    conditions.push(
      "COALESCE(NULLIF(b.payment_status, ''), 'unpaid') = @paymentStatus"
    );
    request.input("paymentStatus", filters.paymentStatus);
  }

  if (filters.providerId !== undefined && filters.providerId !== null) {
    conditions.push("b.provider_id = @providerId");
    request.input("providerId", filters.providerId);
  }

  if (filters.phone) {
    conditions.push("b.resident_phone = @phone");
    request.input("phone", filters.phone);
  }

  if (filters.search) {
    conditions.push(
      "(p.name LIKE @search ESCAPE '~' OR b.service LIKE @search ESCAPE '~')"
    );
    request.input("search", `%${escapeLike(filters.search)}%`);
  }

  if (filters.dateFrom) {
    conditions.push("b.job_date >= @dateFrom");
    request.input("dateFrom", filters.dateFrom);
  }

  if (filters.dateTo) {
    conditions.push(
      "b.job_date < DATEADD(day, 1, CONVERT(date, @dateTo))"
    );
    request.input("dateTo", filters.dateTo);
  }

  return conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
}

/* ------------------------------------------------------------
   GET /api/bookings
   Query parameters:
     page, limit, search, status, paymentStatus,
     dateFrom, dateTo, sort

   Paginated response:
     { data, total, page, limit, totalPages }
   ------------------------------------------------------------ */
router.get("/", requireAuth, async (req, res, next) => {
  try {
    const pool = await getPool();
    const { role, id } = req.user;
    const estateId = req.estate.id; // MULTI-TENANT

    const status = String(req.query.status || "").trim();
    const paymentStatus = String(req.query.paymentStatus || "")
      .trim()
      .toLowerCase();
    const search = String(req.query.search || "").trim().slice(0, 100);
    const dateFrom = String(req.query.dateFrom || "").trim();
    const dateTo = String(req.query.dateTo || "").trim();
    const sortKey = String(req.query.sort || "job_newest").trim();

    if (status && !VALID_STATUSES.has(status)) {
      return res.status(400).json({
        error: "Invalid status filter.",
      });
    }

    if (paymentStatus && !VALID_PAYMENT_STATUSES.has(paymentStatus)) {
      return res.status(400).json({
        error: "Invalid payment status filter.",
      });
    }

    if (dateFrom && !isValidISODate(dateFrom)) {
      return res.status(400).json({
        error: "From date must be a valid date in YYYY-MM-DD format.",
      });
    }

    if (dateTo && !isValidISODate(dateTo)) {
      return res.status(400).json({
        error: "To date must be a valid date in YYYY-MM-DD format.",
      });
    }

    if (dateFrom && dateTo && dateFrom > dateTo) {
      return res.status(400).json({
        error: "From date must be on or before the to date.",
      });
    }

    // Sort expressions are selected only from this fixed whitelist.
    const orderBy = SORT_ORDERS[sortKey];
    if (!orderBy) {
      return res.status(400).json({
        error: "Invalid sort option.",
      });
    }

    let providerId;
    let phone;

    if (role === "vendor" || role === "provider") {
      providerId = id;
    } else if (role === "resident") {
      const residentResult = await pool
        .request()
        .input("id", id)
        .input("estate_id", estateId) // MULTI-TENANT
        .query("SELECT phone FROM Residents WHERE id = @id AND estate_id = @estate_id");

      phone = residentResult.recordset[0]?.phone;

      if (!phone) {
        if (req.query.page !== undefined) {
          const requestedLimit = Math.min(
            100,
            Math.max(1, parseInt(req.query.limit, 10) || 10)
          );

          return res.json({
            data: [],
            total: 0,
            page: 1,
            limit: requestedLimit,
            totalPages: 1,
          });
        }

        return res.json([]);
      }
    }

    const filters = {
      status,
      paymentStatus,
      search,
      dateFrom,
      dateTo,
      providerId,
      phone,
    };

    const paginated = req.query.page !== undefined;
    const requestedPage = Math.max(
      1,
      parseInt(req.query.page, 10) || 1
    );
    const limit = Math.min(
      100,
      Math.max(1, parseInt(req.query.limit, 10) || 10)
    );

    const whereRequest = pool.request();
    const whereClause = applyBookingFilters(whereRequest, filters, estateId);

    if (paginated) {
      const countResult = await whereRequest.query(`
        SELECT COUNT_BIG(*) AS total
        FROM Bookings b
        LEFT JOIN Providers p ON p.id = b.provider_id
        ${whereClause}
      `);

      const total = Number(countResult.recordset[0]?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const page = Math.min(requestedPage, totalPages);
      const offset = (page - 1) * limit;

      const dataRequest = pool.request();
      applyBookingFilters(dataRequest, filters, estateId);
      dataRequest.input("offset", offset);
      dataRequest.input("limit", limit);

      const dataResult = await dataRequest.query(`
        SELECT
          b.*,
          p.name AS provider_name,
          review.review_rating
        FROM Bookings b
        LEFT JOIN Providers p ON p.id = b.provider_id
        OUTER APPLY (
          SELECT MAX(r.rating) AS review_rating
          FROM Reviews r
          WHERE r.booking_id = b.id
        ) review
        ${whereClause}
        ORDER BY ${orderBy}
        OFFSET @offset ROWS
        FETCH NEXT @limit ROWS ONLY
      `);

      return res.json({
        data: dataResult.recordset.map(bookingToJson),
        total,
        page,
        limit,
        totalPages,
      });
    }

    // Legacy callers without page receive a plain array.
    const legacyResult = await whereRequest.query(`
      SELECT
        b.*,
        p.name AS provider_name,
        review.review_rating
      FROM Bookings b
      LEFT JOIN Providers p ON p.id = b.provider_id
      OUTER APPLY (
        SELECT MAX(r.rating) AS review_rating
        FROM Reviews r
        WHERE r.booking_id = b.id
      ) review
      ${whereClause}
      ORDER BY ${orderBy}
    `);

    return res.json(legacyResult.recordset.map(bookingToJson));
  } catch (error) {
    return next(error);
  }
});

/* ------------------------------------------------------------
   POST /api/bookings
   ------------------------------------------------------------ */
router.post("/", async (req, res, next) => {
  try {
    const {
      providerId,
      service,
      date,
      notes = "",
      residentName = null,
    } = req.body;

    let residentPhone = req.body.residentPhone || null;

    if (!providerId || !service || !date) {
      return res.status(400).json({
        error: "Missing required booking fields.",
      });
    }

    const providerIdInt = parseInt(providerId, 10);
    if (!Number.isInteger(providerIdInt) || providerIdInt <= 0) {
      return res.status(400).json({
        error: "Invalid provider id.",
      });
    }

    const pool = await getPool();
    const estateId = req.estate.id; // MULTI-TENANT

    // A logged-in resident can only create a booking using their own phone.
    if (req.user?.role === "resident") {
      const residentResult = await pool
        .request()
        .input("id", req.user.id)
        .input("estate_id", estateId) // MULTI-TENANT
        .query("SELECT phone FROM Residents WHERE id = @id AND estate_id = @estate_id");

      if (residentResult.recordset[0]?.phone) {
        residentPhone = residentResult.recordset[0].phone;
      }
    }

    const inserted = await pool
      .request()
      .input("providerId", providerIdInt)
      .input("service", service)
      .input("job_date", date)
      .input("notes", notes)
      .input("residentName", residentName)
      .input("residentPhone", residentPhone)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        INSERT INTO Bookings
          (provider_id, service, job_date, notes,
           resident_name, resident_phone, status, reviewed, estate_id)
        OUTPUT INSERTED.*
        VALUES
          (@providerId, @service, @job_date, @notes,
           @residentName, @residentPhone, 'requested', 0, @estate_id)
      `);

    const bookingId = inserted.recordset[0].id;

    const enriched = await pool
      .request()
      .input("id", bookingId)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT
          b.*,
          p.name AS provider_name,
          CAST(NULL AS INT) AS review_rating
        FROM Bookings b
        LEFT JOIN Providers p ON p.id = b.provider_id
        WHERE b.id = @id AND b.estate_id = @estate_id
      `);

    return res.status(201).json(bookingToJson(enriched.recordset[0]));
  } catch (error) {
    return next(error);
  }
});

/* ------------------------------------------------------------
   PATCH /api/bookings/:id
   ------------------------------------------------------------ */
router.patch("/:id", requireAuth, async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Invalid booking id." });
    }

    if (
      req.body.status &&
      !VALID_STATUSES.has(req.body.status)
    ) {
      return res.status(400).json({
        error:
          "Invalid status. Allowed values: " +
          Array.from(VALID_STATUSES).join(", "),
      });
    }

    const pool = await getPool();
    const estateId = req.estate.id; // MULTI-TENANT

    const bookingResult = await pool
      .request()
      .input("id", id)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT provider_id, resident_phone, amount, payment_status
        FROM Bookings
        WHERE id = @id AND estate_id = @estate_id
      `);

    const booking = bookingResult.recordset[0];
    if (!booking) {
      return res.status(404).json({ error: "Booking not found." });
    }

    const { role, id: userId } = req.user;
    const isAdmin = role === "admin" || role === "super-admin";
    const isOwnerVendor =
      (role === "vendor" || role === "provider") &&
      Number(booking.provider_id) === Number(userId);

    let isOwnerResident = false;
    if (role === "resident") {
      const residentResult = await pool
        .request()
        .input("id", userId)
        .input("estate_id", estateId) // MULTI-TENANT
        .query("SELECT phone FROM Residents WHERE id = @id AND estate_id = @estate_id");

      const residentPhone = residentResult.recordset[0]?.phone;
      isOwnerResident =
        Boolean(residentPhone) &&
        residentPhone === booking.resident_phone;
    }

    if (!isAdmin && !isOwnerVendor && !isOwnerResident) {
      return res.status(403).json({
        error: "You cannot modify this booking.",
      });
    }

    // Residents may cancel their own booking, but cannot set its status,
    // amount, or review flag.
    if (
      isOwnerResident &&
      !isAdmin &&
      req.body.status &&
      req.body.status !== "cancelled"
    ) {
      return res.status(403).json({
        error: "Residents can only cancel a booking.",
      });
    }

    if (req.body.amount !== undefined) {
      if (!isAdmin && !isOwnerVendor) {
        return res.status(403).json({
          error: "Only the vendor can set the amount.",
        });
      }

      const amount = Number(req.body.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 150000) {
        return res.status(400).json({
          error: "Amount must be between 1 and 150,000.",
        });
      }

      if (["paid", "pending"].includes(booking.payment_status)) {
        return res.status(409).json({
          error: "The amount cannot change once payment has started.",
        });
      }
    }

    if (
      req.body.status === "confirmed" ||
      req.body.status === "completed"
    ) {
      const amountIsSet =
        Number(booking.amount) > 0 ||
        req.body.amount !== undefined;

      if (!amountIsSet && (isOwnerVendor || isAdmin)) {
        return res.status(400).json({
          error:
            "Set the booking amount before " +
            (req.body.status === "confirmed"
              ? "confirming the booking."
              : "completing the job."),
        });
      }
    }

    const allowedFields = {
      status: req.body.status,
      reviewed: req.body.reviewed,
      cancellation_reason: req.body.cancellationReason,
      amount:
        req.body.amount !== undefined
          ? Number(req.body.amount)
          : undefined,
    };

    const updateRequest = pool.request().input("id", id);
    const assignments = [];

    for (const [column, value] of Object.entries(allowedFields)) {
      if (value === undefined) continue;

      if (column === "reviewed" && !isAdmin && !isOwnerResident) {
        return res.status(403).json({
          error: "Only the resident can mark a booking as reviewed.",
        });
      }

      updateRequest.input(
        column,
        column === "reviewed" ? (value ? 1 : 0) : value
      );
      assignments.push(`${column} = @${column}`);
    }

    if (!assignments.length) {
      return res.status(400).json({
        error: "No updatable fields were provided.",
      });
    }

    await updateRequest.query(`
      UPDATE Bookings
      SET ${assignments.join(", ")}
      WHERE id = @id
    `);

    const updated = await pool
      .request()
      .input("id", id)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT
          b.*,
          p.name AS provider_name,
          review.review_rating
        FROM Bookings b
        LEFT JOIN Providers p ON p.id = b.provider_id
        OUTER APPLY (
          SELECT MAX(r.rating) AS review_rating
          FROM Reviews r
          WHERE r.booking_id = b.id
        ) review
        WHERE b.id = @id AND b.estate_id = @estate_id
      `);

    return res.json(bookingToJson(updated.recordset[0]));
  } catch (error) {
    return next(error);
  }
});

router.get("/:id/receipt", requireAuth, async (req, res, next) => {
  try {
    const bookingId = Number.parseInt(req.params.id, 10);

    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      return res.status(400).json({ error: "Invalid booking ID." });
    }

    const pool = await getPool();
    const estateId = req.estate.id; // MULTI-TENANT

    const r = await pool
      .request()
      .input("id", bookingId)
      .input("estate_id", estateId) // MULTI-TENANT
      .query(`
        SELECT
          b.id,
          b.job_date,
          b.created_at,
          b.status,
          b.service,
          b.notes,
          b.amount,
          b.payment_status,
          b.mpesa_receipt,
          b.paid_at,
          b.reviewed,
          b.review_rating,
          resident.name AS resident_name,
          resident.phone AS resident_phone,
          provider.name AS provider_name,
          provider.phone AS provider_phone,
          provider.address AS provider_address
        FROM Bookings b
        LEFT JOIN Residents resident ON resident.id = b.resident_id
        LEFT JOIN Providers provider ON provider.id = b.provider_id
        WHERE b.id = @id AND b.estate_id = @estate_id
      `);

    const receipt = r.recordset[0];
    if (!receipt) {
      return res.status(404).json({ error: "Booking not found." });
    }

    const user = req.user;
    const isOwner =
      Number(user.id) === Number(receipt.resident_id) ||
      Number(user.id) === Number(receipt.provider_id);

    if (
      user.role !== "admin" &&
      user.role !== "super-admin" &&
      !isOwner
    ) {
      return res.status(403).json({ error: "Access denied." });
    }

    if (
      receipt.status !== "completed" ||
      receipt.payment_status !== "paid" ||
      !receipt.mpesa_receipt
    ) {
      return res.status(409).json({
        error: "A receipt is available only after verified payment.",
      });
    }

    res.json(receipt);
  } catch (err) {
    next(err);
  }
});

module.exports = router;