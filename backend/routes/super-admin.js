/* ============================================================
   routes/super-admin.js — super admin endpoints
   Only users with role === "super-admin" can access these.
   ============================================================ */
const express = require('express');
const bcrypt  = require('bcryptjs');
const router  = express.Router();
const { getPool } = require('../db');
const { requireAuth } = require('../middleware/auth');

const BCRYPT_ROUNDS = 10;

/* Every route requires super-admin auth */
router.use(requireAuth, (req, res, next) => {
  if (!req.user || req.user.role !== 'super-admin') {
    return res.status(403).json({ error: 'Super-admin access required' });
  }
  next();
});

/* ------------------------------------------------------------
   Helper: remove a provider and everything that points at it.
   Runs inside the caller's transaction.
   ------------------------------------------------------------ */
async function deleteProviderRecords(tx, providerId) {
  const run = (sql) => tx.request().input('pid', providerId).query(sql);
  await run('DELETE FROM Reports   WHERE provider_id = @pid');
  await run('DELETE FROM Reviews   WHERE provider_id = @pid');
  await run('DELETE FROM Bookings  WHERE provider_id = @pid');
  await run('DELETE FROM Providers WHERE id = @pid');
}

/* ------------------------------------------------------------
   Helper: run `work(tx)` in one transaction. A foreign-key
   conflict (error 547) becomes a readable 409 instead of a raw
   500 error page.
   ------------------------------------------------------------ */
async function inTransaction(pool, res, work, what) {
  const tx = pool.transaction();
  await tx.begin();
  try {
    await work(tx);
    await tx.commit();
    return true;
  } catch (err) {
    try { await tx.rollback(); } catch (_) { /* already rolled back */ }

    if (err.number === 547) {
      console.error(`[super-admin] ${what} blocked by FK:`, err.message);
      res.status(409).json({
        error: `This ${what} still has linked records in another table and cannot be removed yet.`,
        detail: err.message,
      });
      return false;
    }
    throw err;
  }
}

/* ============================================================
   ADMINS
   ============================================================ */

router.get('/admins', async (req, res, next) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(
      'SELECT id, full_name, email, role, created_at FROM Admins ORDER BY id'
    );
    res.json({ data: r.recordset });
  } catch (err) { next(err); }
});

router.post('/admins', async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'name, email, and password are required.' });
    }

    const hash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const pool = await getPool();

    // Prevent duplicate emails
    const dup = await pool.request()
      .input('email', email.trim().toLowerCase())
      .query('SELECT id FROM Admins WHERE LOWER(email) = @email');
    if (dup.recordset.length) {
      return res.status(409).json({ error: 'An admin with that email already exists.' });
    }

    const r = await pool.request()
      .input('full_name', name.trim())
      .input('email',     email.trim().toLowerCase())
      .input('hash',      hash)
      .query(`INSERT INTO Admins (full_name, email, password_hash, must_change_password, role)
              OUTPUT INSERTED.id, INSERTED.full_name, INSERTED.email
              VALUES (@full_name, @email, @hash, 0, 'admin')`);

    res.status(201).json({ admin: r.recordset[0] });
  } catch (err) { next(err); }
});

router.delete('/admins/:id', async (req, res, next) => {
  try {
    const pool = await getPool();
    await pool.request().input('id', req.params.id)
      .query('DELETE FROM Admins WHERE id = @id');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/* ============================================================
   CATEGORIES — full CRUD
   ============================================================ */

router.get('/categories', async (req, res, next) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(
      'SELECT id, label, icon FROM Categories ORDER BY id'
    );
    res.json({ data: r.recordset });
  } catch (err) { next(err); }
});

router.post('/categories', async (req, res, next) => {
  try {
    const { label, icon } = req.body;
    if (!label || !label.trim()) {
      return res.status(400).json({ error: 'Label is required.' });
    }

    const pool = await getPool();

    // Prevent duplicate labels (case-insensitive)
    const dup = await pool.request()
      .input('label', label.trim())
      .query('SELECT id FROM Categories WHERE LOWER(label) = LOWER(@label)');
    if (dup.recordset.length) {
      return res.status(409).json({ error: 'A category with that label already exists.' });
    }

    const r = await pool.request()
      .input('label', label.trim())
      .input('icon',  icon || null)
      .query(`INSERT INTO Categories (label, icon)
              OUTPUT INSERTED.id, INSERTED.label, INSERTED.icon
              VALUES (@label, @icon)`);

    res.status(201).json({ category: r.recordset[0] });
  } catch (err) { next(err); }
});

router.patch('/categories/:id', async (req, res, next) => {
  try {
    const { label, icon } = req.body;
    const pool = await getPool();

    const sets = [];
    const request = pool.request().input('id', req.params.id);

    if (label !== undefined) {
      if (!label || !label.trim()) {
        return res.status(400).json({ error: 'Label cannot be empty.' });
      }
      sets.push('label = @label');
      request.input('label', label.trim());
    }

    if (icon !== undefined) {
      sets.push('icon = @icon');
      request.input('icon', icon || null);
    }

    if (!sets.length) {
      return res.status(400).json({ error: 'Nothing to update.' });
    }

    await request.query(
      `UPDATE Categories SET ${sets.join(', ')} WHERE id = @id`
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
});

router.delete('/categories/:id', async (req, res, next) => {
  try {
    const pool = await getPool();
    const inUse = await pool.request()
      .input('id', req.params.id)
      .query('SELECT COUNT(*) AS n FROM Providers WHERE category_id = @id');

    if (inUse.recordset[0].n > 0) {
      return res.status(409).json({
        error: `Cannot delete: ${inUse.recordset[0].n} provider(s) still use this category.`
      });
    }

    await pool.request().input('id', req.params.id)
      .query('DELETE FROM Categories WHERE id = @id');
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/* ============================================================
   PROVIDERS
   ============================================================ */

router.get('/providers', async (req, res, next) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(
      'SELECT id, name, category_id, phone, verified, rating, avatar FROM Providers ORDER BY id'
    );
    res.json({ data: r.recordset });
  } catch (err) { next(err); }
});

router.delete('/providers/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });

    const pool = await getPool();
    const done = await inTransaction(
      pool, res, (tx) => deleteProviderRecords(tx, id), 'provider'
    );
    if (done) res.json({ ok: true });
  } catch (err) { next(err); }
});

/* ============================================================
   RESIDENTS
   ============================================================ */

router.get('/residents', async (req, res, next) => {
  try {
    const pool = await getPool();
    const r = await pool.request().query(
      'SELECT id, full_name, phone, email, court_id, house_number, verified FROM Residents ORDER BY id'
    );
    res.json({ data: r.recordset });
  } catch (err) { next(err); }
});

/* Removes the resident AND every record that points at them, in one
   transaction (all or nothing). Order matters because of foreign keys:
   payments -> AHEWA contributions -> invoices -> resident. */
router.delete('/residents/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ error: 'Invalid id' });

    const pool = await getPool();

    const exists = await pool.request().input('id', id)
      .query('SELECT id, phone FROM Residents WHERE id = @id');
    if (!exists.recordset.length) {
      return res.status(404).json({ error: 'Resident not found' });
    }

    const residentPhone = exists.recordset[0].phone;

    const done = await inTransaction(pool, res, async (tx) => {
      const run = (sql) => tx.request().input('rid', id).query(sql);

      // 1. Vendor profile (if any) and its dependents
      const vendors = await run('SELECT id FROM Providers WHERE resident_id = @rid');
      for (const v of vendors.recordset) {
        await deleteProviderRecords(tx, v.id);
      }

      // 2. Bookings use resident_phone, not resident_id
      await tx.request().input('phone', residentPhone)
        .query('DELETE FROM Bookings WHERE resident_phone = @phone');

      // 3. Money records
      await run(`
        DELETE FROM payments
        WHERE resident_id = @rid
           OR invoice_id IN (SELECT id FROM invoices WHERE resident_id = @rid)
      `);
      await run(`
        DELETE FROM AhewaContributions
        WHERE resident_id = @rid
           OR invoice_id IN (SELECT id FROM invoices WHERE resident_id = @rid)
      `);
      await run('DELETE FROM invoices WHERE resident_id = @rid');

      // 4. M-Pesa checkout records finalised for this resident
      await run('DELETE FROM mpesa_pending WHERE resident_id = @rid');

      // 5. The resident
      await run('DELETE FROM Residents WHERE id = @rid');
    }, 'resident');

    if (done) res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;