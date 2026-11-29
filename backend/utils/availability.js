/* ============================================================
   utils/availability.js
   Puts providers back to "available" automatically once their
   "unavailable until" time has passed.

   Rule:  is_available = 0  AND  unavailable_until is set  AND  it has passed
          -> is_available = 1, unavailable_until = NULL
   (A provider who is unavailable with NO end time stays unavailable
    until they switch themselves back on.)

   It runs
     1) every 30 seconds in the background (starts by itself when this
        file is first required - no change to server.js needed), and
     2) right before the provider list / stats are read, so a page
        never shows someone as unavailable after their time is up.
   ============================================================ */
const { getPool } = require("../db");

const MIN_GAP_MS = 5000;     // don't hit the database more than once per 5 s from page loads
let lastRun = 0;
let running = null;
let timer = null;

async function releaseExpiredUnavailability({ force = false } = {}) {
  if (running) return running;
  if (!force && Date.now() - lastRun < MIN_GAP_MS) return 0;
  lastRun = Date.now();

  running = (async () => {
    try {
      const pool = await getPool();
      // "now" is sent as a JS date, the same way unavailable_until is saved,
      // so it works whatever time zone the database server uses.
      const r = await pool.request().input("now", new Date()).query(`
        UPDATE Providers
           SET is_available = 1,
               unavailable_until = NULL
         WHERE is_available = 0
           AND unavailable_until IS NOT NULL
           AND unavailable_until <= @now
      `);
      const n = (r.rowsAffected && r.rowsAffected[0]) || 0;
      if (n) console.log("[availability] " + n + " provider(s) are available again");
      return n;
    } catch (err) {
      console.error("[availability] sweep failed:", err.message);
      return 0;
    } finally {
      running = null;
    }
  })();
  return running;
}

function startAvailabilitySweeper(intervalMs = 30000) {
  if (timer) return;
  timer = setInterval(() => releaseExpiredUnavailability({ force: true }), intervalMs);
  if (timer.unref) timer.unref();
  releaseExpiredUnavailability({ force: true });
}

startAvailabilitySweeper();

module.exports = { releaseExpiredUnavailability, startAvailabilitySweeper };