const { getPool } = require("../db");

let estateCache = {};
let lastCacheUpdate = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const DEFAULT_SLUG = "athi-highway";

async function loadEstateCache() {
  try {
    const pool = await getPool();
    const result = await pool
      .request()
      .query("SELECT id, slug, name FROM estates WHERE is_active = 1");

    const next = {};
    result.recordset.forEach((e) => {
      next[String(e.slug).toLowerCase()] = e;
    });
    estateCache = next;
    lastCacheUpdate = Date.now();
  } catch (err) {
    console.error("[tenant] Failed to load estate cache:", err.message);
  }
}

async function resolveTenant(req, res, next) {
  try {
    if (
      Date.now() - lastCacheUpdate > CACHE_TTL ||
      Object.keys(estateCache).length === 0
    ) {
      await loadEstateCache();
    }

    // 1. Explicit header always wins (app and picker send this)
    let slug = String(req.headers["x-estate-slug"] || "").toLowerCase();

    // 2. Otherwise check host/subdomain
    if (!slug) {
      const host = (req.get("host") || "").split(":")[0];
      const parts = host.split(".");

      if (
        host === "localhost" ||
        host === "127.0.0.1" ||
        /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
      ) {
        slug = DEFAULT_SLUG;
      } else if (parts.length > 2) {
        const candidate = parts[0].toLowerCase();
        // Only accept subdomain if it matches a real estate in DB
        if (estateCache[candidate]) {
          slug = candidate;
        }
      }
    }

    // 3. Default fallback
    if (!slug || slug === "www" || slug === "app") {
      slug = DEFAULT_SLUG;
    }

    const estate = estateCache[slug];
    if (!estate) {
      return res.status(404).json({ error: `Estate '${slug}' not found.` });
    }

    req.estate = estate;
    next();
  } catch (err) {
    console.error("[tenant] Error:", err);
    res.status(500).json({ error: "Internal server error resolving tenant." });
  }
}

module.exports = { resolveTenant };