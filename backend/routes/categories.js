/* ============================================================
   routes/categories.js — SQL Server version
   Returns id, label, icon for each category.
   ============================================================ */

const express = require("express");
const sql = require("mssql");
const router = express.Router();

const { getPool } = require("../db");
const { requireAuth, requireRole } = require("../middleware/auth");

/* ------------------------------------------------------------
   GET /api/categories
   Public. Returns all categories.
   ------------------------------------------------------------ */
router.get("/", async (req, res, next) => {
  try {
    const pool = await getPool();

    const result = await pool.request().query(`
      SELECT id, label, icon
      FROM Categories
      ORDER BY label
    `);

    res.json(result.recordset);
  } catch (error) {
    next(error);
  }
});

/* ------------------------------------------------------------
   POST /api/categories
   Admin or super admin.
   Body: { label, icon? }
   ------------------------------------------------------------ */
router.post(
  "/",
  requireAuth,
  requireRole("admin", "super"),
  async (req, res, next) => {
    try {
      const label = String(req.body?.label || "").trim();
      const icon = String(req.body?.icon || "").trim() || null;

      if (!label) {
        return res.status(400).json({
          error: "label is required.",
        });
      }

      if (label.length > 60) {
        return res.status(400).json({
          error: "label is too long (max 60 chars).",
        });
      }

      if (icon && icon.length > 20) {
        return res.status(400).json({
          error: "icon is too long (max 20 chars).",
        });
      }

      const pool = await getPool();

      const duplicate = await pool.request()
        .input("label", sql.NVarChar(60), label)
        .query(`
          SELECT id
          FROM Categories
          WHERE LOWER(label) = LOWER(@label)
        `);

      if (duplicate.recordset.length) {
        return res.status(409).json({
          error: "That category already exists.",
        });
      }

      const inserted = await pool.request()
        .input("label", sql.NVarChar(60), label)
        .input("icon", sql.NVarChar(20), icon)
        .query(`
          INSERT INTO Categories (label, icon)
          OUTPUT INSERTED.id, INSERTED.label, INSERTED.icon
          VALUES (@label, @icon)
        `);

      res.status(201).json({
        ...inserted.recordset[0],
        vendors: 0,
      });
    } catch (error) {
      next(error);
    }
  }
);

/* ------------------------------------------------------------
   POST /api/categories/bulk-icons
   Super admin only.
   Body: { updates: [{ id, icon }] }
   ------------------------------------------------------------ */
router.post(
  "/bulk-icons",
  requireAuth,
  requireRole("super"),
  async (req, res, next) => {
    let transaction = null;
    let transactionStarted = false;

    try {
      const updates = req.body?.updates;

      if (!Array.isArray(updates) || updates.length === 0) {
        return res.status(400).json({
          error: "Provide at least one category icon update.",
        });
      }

      if (updates.length > 500) {
        return res.status(400).json({
          error: "A maximum of 500 categories can be updated at once.",
        });
      }

      const seenIds = new Set();
      const normalizedUpdates = [];

      for (const update of updates) {
        const id = Number(update?.id);
        const icon = String(update?.icon ?? "").trim();

        if (!Number.isInteger(id) || id < 1) {
          return res.status(400).json({
            error: "Every update must include a valid category ID.",
          });
        }

        if (seenIds.has(id)) {
          return res.status(400).json({
            error: `Category ID ${id} appears more than once.`,
          });
        }

        if (icon.length > 20) {
          return res.status(400).json({
            error: `Icon for category ID ${id} exceeds 20 characters.`,
          });
        }

        seenIds.add(id);
        normalizedUpdates.push({
          id,
          icon: icon || null,
        });
      }

      const pool = await getPool();
      transaction = new sql.Transaction(pool);

      await transaction.begin();
      transactionStarted = true;

      const updatedCategories = [];

      for (const update of normalizedUpdates) {
        const result = await new sql.Request(transaction)
          .input("id", sql.Int, update.id)
          .input("icon", sql.NVarChar(20), update.icon)
          .query(`
            UPDATE Categories
            SET icon = @icon
            OUTPUT INSERTED.id, INSERTED.label, INSERTED.icon
            WHERE id = @id
          `);

        if (!result.recordset.length) {
          const error = new Error(
            `Category ID ${update.id} was not found. No icons were changed.`
          );
          error.status = 404;
          throw error;
        }

        updatedCategories.push(result.recordset[0]);
      }

      await transaction.commit();
      transactionStarted = false;

      return res.json({
        updated: updatedCategories.length,
        data: updatedCategories,
      });
    } catch (error) {
      if (transaction && transactionStarted) {
        try {
          await transaction.rollback();
        } catch (rollbackError) {
          console.error(
            "[categories] bulk icon rollback failed:",
            rollbackError
          );
        }
      }

      if (error.status) {
        return res.status(error.status).json({
          error: error.message,
        });
      }

      next(error);
    }
  }
);

/* ------------------------------------------------------------
   PATCH /api/categories/:id
   Admin or super admin.
   Body: { label?, icon? }
   Only supplied fields are updated.
   ------------------------------------------------------------ */
router.patch(
  "/:id",
  requireAuth,
  requireRole("admin", "super"),
  async (req, res, next) => {
    try {
      const id = Number.parseInt(req.params.id, 10);

      if (!Number.isInteger(id) || id < 1) {
        return res.status(400).json({
          error: "Invalid id.",
        });
      }

      const pool = await getPool();
      const sets = [];
      const request = pool.request().input("id", sql.Int, id);

      if (req.body?.label !== undefined) {
        const label = String(req.body.label || "").trim();

        if (!label) {
          return res.status(400).json({
            error: "label cannot be empty.",
          });
        }

        if (label.length > 60) {
          return res.status(400).json({
            error: "label is too long (max 60 chars).",
          });
        }

        const duplicate = await pool.request()
          .input("label", sql.NVarChar(60), label)
          .input("id", sql.Int, id)
          .query(`
            SELECT id
            FROM Categories
            WHERE LOWER(label) = LOWER(@label)
              AND id <> @id
          `);

        if (duplicate.recordset.length) {
          return res.status(409).json({
            error: "Another category already uses that name.",
          });
        }

        request.input("label", sql.NVarChar(60), label);
        sets.push("label = @label");
      }

      if (req.body?.icon !== undefined) {
        const icon = String(req.body.icon || "").trim() || null;

        if (icon && icon.length > 20) {
          return res.status(400).json({
            error: "icon is too long (max 20 chars).",
          });
        }

        request.input("icon", sql.NVarChar(20), icon);
        sets.push("icon = @icon");
      }

      if (!sets.length) {
        return res.status(400).json({
          error: "No fields to update.",
        });
      }

      const result = await request.query(`
        UPDATE Categories
        SET ${sets.join(", ")}
        OUTPUT INSERTED.id, INSERTED.label, INSERTED.icon
        WHERE id = @id
      `);

      if (!result.recordset.length) {
        return res.status(404).json({
          error: "Category not found.",
        });
      }

      res.json({
        ...result.recordset[0],
        vendors: 0,
      });
    } catch (error) {
      next(error);
    }
  }
);

/* ------------------------------------------------------------
   DELETE /api/categories/:id
   Super admin only.
   Refuses if any provider still uses this category.
   ------------------------------------------------------------ */
router.delete(
  "/:id",
  requireAuth,
  requireRole("super"),
  async (req, res, next) => {
    try {
      const id = Number.parseInt(req.params.id, 10);

      if (!Number.isInteger(id) || id < 1) {
        return res.status(400).json({
          error: "Invalid id.",
        });
      }

      const pool = await getPool();

      const usage = await pool.request()
        .input("id", sql.Int, id)
        .query(`
          SELECT COUNT(*) AS n
          FROM Providers
          WHERE category_id = @id
        `);

      const count = Number(usage.recordset[0]?.n || 0);

      if (count > 0) {
        return res.status(409).json({
          error:
            `Cannot delete: ${count} vendor${count === 1 ? "" : "s"} ` +
            "still use this category.",
        });
      }

      const result = await pool.request()
        .input("id", sql.Int, id)
        .query(`
          DELETE FROM Categories
          WHERE id = @id
        `);

      if (!result.rowsAffected[0]) {
        return res.status(404).json({
          error: "Category not found.",
        });
      }

      res.status(204).end();
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;