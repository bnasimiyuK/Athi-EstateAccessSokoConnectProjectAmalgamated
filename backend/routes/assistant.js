const express = require("express");
const router = express.Router();
const { GoogleGenAI } = require("@google/genai");
const { getPool } = require("../db");
const { releaseExpiredUnavailability } = require("../utils/availability");

// Model name lives in .env so a retired model never needs a code change:
//   GEMINI_MODEL=gemini-3.7-flash
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
// If a model is overloaded (503) or slow, the next one in this list is tried automatically
const FALLBACK_MODELS = ["gemini-3.7-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"];
const MODELS = [MODEL, ...FALLBACK_MODELS.filter((m) => m !== MODEL)];
const TIMEOUT_MS = 18000;       // per model attempt
const TOTAL_BUDGET_MS = 50000;  // after this we answer straight from the database instead
const MAX_TOOL_ROUNDS = 3;
let preferred = null;           // the model that answered last time is tried first next time

const SYSTEM_PROMPT =
  "You are the Athi Soko Connect Assistant for Athi Highway Estate. " +
  "Help residents find verified service providers and navigate the portal. " +
  "ALWAYS use the search_providers tool for questions about which providers or vendors exist, " +
  "how many are available, their categories, prices or hours. " +
  "For 'available now' questions set available_only to true. " +
  "Only state facts the tool returned (total_matches is the real count). " +
  "Never give out phone numbers; tell residents to use the Book button. " +
  "Keep answers short and friendly.";

const searchProvidersDecl = {
  name: "search_providers",
  description:
    "Search verified estate service providers (vendors). Returns total_matches and up to 10 providers " +
    "with name, category, price, hours, rating and whether they are available now.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Search term, e.g. 'plumber' or 'cleaning'. Leave empty to match everyone." },
      available_only: { type: "boolean", description: "true to count/list only providers available right now" },
    },
  },
};

// Created lazily so a missing key gives a clear answer instead of crashing the server at start-up
let client = null;
function getClient() {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!key) return null;
  if (!client) client = new GoogleGenAI({ apiKey: key });
  return client;
}

function withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error("The AI service took too long to answer.")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

// Try each model in turn; move on when one is busy, missing or too slow
async function generate(ai, contents, config, deadline) {
  let lastErr;
  const order = preferred ? [preferred, ...MODELS.filter((m) => m !== preferred)] : MODELS;
  for (const model of order) {
    if (Date.now() > deadline) break;
    try {
      const response = await withTimeout(ai.models.generateContent({ model, contents, config }), TIMEOUT_MS);
      preferred = model;
      return response;
    } catch (err) {
      lastErr = err;
      const msg = String(err && err.message);
      const retryable = /503|429|500|UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|404|took too long/i.test(msg);
      console.warn("[assistant] " + model + " failed" + (retryable ? ", trying next model: " : ": ") + msg.slice(0, 160));
      if (!retryable) break;
    }
  }
  throw lastErr || new Error("The AI service took too long to answer.");
}

/* ------------------------------------------------------------------
   Provider search — built from the real columns of the Providers table.
   AVAILABILITY is decided HERE (see AVAILABLE_SQL below):
     is_available = 1  (expired 'unavailable until' times are cleared by utils/availability.js)
   ------------------------------------------------------------------ */
const PRIVATE_COLUMNS = /pass|hash|token|secret|pin\b|phone|email|id_?number|national|otp|salt|avatar|photo|image|created|updated/i;
let schemaCache = null;

async function getSchema(pool) {
  if (schemaCache) return schemaCache;
  const r = await pool.request().query(`
    SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS d
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_NAME IN ('Providers', 'Categories')
  `);
  const cols = (t) => r.recordset.filter((x) => x.t === t);
  const prov = cols("Providers");
  if (!prov.length) throw new Error("Table Providers not found");
  const has = (t, c) => cols(t).some((x) => x.c.toLowerCase() === c);
  const q = (c) => "[" + c.replace(/]/g, "]]") + "]";

  const visible = prov.filter((x) => !PRIVATE_COLUMNS.test(x.c) && !/^id$|_id$/i.test(x.c));
  const text = visible.filter((x) => /char|text/i.test(x.d));
  const joinCat = has("Providers", "category_id") && has("Categories", "id") && has("Categories", "name");

  // ---- availability rule (same as the homepage: is_available = 1) ----
  // Providers whose "unavailable until" time has passed are switched back on by
  // utils/availability.js, so this column alone tells the truth.
  const availableSql = has("Providers", "is_available") ? "p.is_available = 1" : "";

  const select = visible.map((x) => "p." + q(x.c));
  const search = text.map((x) => "p." + q(x.c) + " LIKE @q");
  let from = "FROM Providers p";
  if (joinCat) { from += " LEFT JOIN Categories c ON c.id = p.category_id"; select.push("c.name AS category_name"); search.push("c.name LIKE @q"); }
  if (availableSql) select.push("CASE WHEN " + availableSql + " THEN 'yes' ELSE 'no' END AS available_now");
  if (!select.length || !search.length) throw new Error("No searchable Providers columns found");

  schemaCache = {
    select: select.join(", "),
    from,
    search: "(" + search.join(" OR ") + ")",
    verified: has("Providers", "verified") ? "p.verified = 1" : "",
    availableSql,
  };
  console.log("[assistant] provider search built from columns:", prov.map((x) => x.c).join(", "));
  console.log("[assistant] availability rule:", availableSql || "(no is_available column found)");
  return schemaCache;
}

async function searchProviders({ query, available_only } = {}) {
  await releaseExpiredUnavailability();   // make sure expired "unavailable" times are cleared first
  const pool = await getPool();
  const s = await getSchema(pool);
  const text = String(query || "").trim().slice(0, 80);

  const where = [];
  if (s.verified) where.push(s.verified);
  if (text) where.push(s.search);
  if (available_only && s.availableSql) where.push("(" + s.availableSql + ")");

  const req = pool.request();
  if (text) req.input("q", "%" + text + "%");
  const r = await req.query(
    "SELECT TOP 10 " + s.select + ", COUNT(*) OVER() AS total_matches " + s.from +
    (where.length ? " WHERE " + where.join(" AND ") : "") + " ORDER BY p.[name]"
  );

  let total = r.recordset.length ? r.recordset[0].total_matches : 0;
  const providers = r.recordset.map((row) => { const { total_matches, ...rest } = row; return rest; });
  return { total_matches: total, providers };
}

/* ------------------------------------------------------------------
   Plain answer straight from the database, used when every AI model is
   busy or too slow, so the chat never just goes quiet.
   ------------------------------------------------------------------ */
const STOP = new Set("the and for are you any how many what who can with have has there some now available vendors vendor providers provider service services please need find show list want near me our estate".split(" "));

async function databaseReply(message) {
  const wantsAvailable = /availab|open|free|right now|today/i.test(message);
  const words = message.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w));

  let result = null;
  for (const w of words) {                                   // first keyword that matches something
    const r = await searchProviders({ query: w, available_only: wantsAvailable });
    if (r.total_matches) { result = r; break; }
  }
  if (!result) result = await searchProviders({ query: "", available_only: wantsAvailable });

  const label = wantsAvailable ? "available right now" : "verified";
  if (!result.total_matches) return "I could not find any " + label + " providers for that. Try another service, e.g. cleaning or plumbing.";
  const lines = result.providers.map((p) => {
    const bits = [p.name, p.category_name, p.price_from != null ? "from KES " + p.price_from + (p.price_unit ? " " + p.price_unit : "") : "", p.hours].filter(Boolean);
    return "• " + bits.join(" — ");
  });
  return (
    "There " + (result.total_matches === 1 ? "is 1 provider" : "are " + result.total_matches + " providers") + " " + label +
    (words.length ? ' for "' + words.join(" ") + '"' : "") + ":\n" + lines.join("\n") +
    "\n\n(The AI helper is busy, so this answer came straight from the estate directory. Use the Book button to contact a provider.)"
  );
}

/* ------------------------------------------------------------------ */
router.post("/chat", async (req, res) => {
  let message = "";
  try {
    message = String((req.body && req.body.message) || "").trim();
    if (!message) return res.status(400).json({ error: "Message is required." });

    const ai = getClient();
    if (!ai) {
      console.error("[assistant] GEMINI_API_KEY is not set in .env");
      return res.status(503).json({ error: "The assistant is not configured yet (missing API key)." });
    }

    // Past turns -> Gemini "contents" (user / model), last 10 only
    const history = Array.isArray(req.body.history) ? req.body.history.slice(-10) : [];
    const contents = history
      .filter((m) => m && (m.content || m.text))
      .map((m) => {
        const who = String(m.role || m.sender || "").toLowerCase();
        return { role: who === "user" ? "user" : "model", parts: [{ text: String(m.content || m.text) }] };
      });
    // The current message is usually already inside history; avoid sending it twice
    const last = contents[contents.length - 1];
    if (!(last && last.role === "user" && last.parts[0].text === message)) {
      contents.push({ role: "user", parts: [{ text: message }] });
    }
    // Gemini wants the conversation to start with a user turn
    while (contents.length && contents[0].role !== "user") contents.shift();

    const config = {
      systemInstruction: SYSTEM_PROMPT,
      tools: [{ functionDeclarations: [searchProvidersDecl] }],
    };
    const deadline = Date.now() + TOTAL_BUDGET_MS;

    let response = await generate(ai, contents, config, deadline);

    // Let the model call the database tool (a few rounds at most)
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const calls = response.functionCalls;
      if (!calls || !calls.length) break;

      contents.push(response.candidates[0].content);

      const parts = [];
      for (const call of calls) {
        let result;
        if (call.name === "search_providers") {
          try {
            result = await searchProviders(call.args || {});
          } catch (dbErr) {
            console.error("[assistant] provider search failed:", dbErr.message);
            result = { error: "The provider database could not be searched right now." };
          }
        } else {
          result = { error: "Unknown tool" };
        }
        parts.push({ functionResponse: { name: call.name, response: result } });
      }
      contents.push({ role: "user", parts });

      response = await generate(ai, contents, config, deadline);
    }

    const reply = response.text || "Sorry, I could not come up with an answer. Please try rephrasing.";
    res.json({ reply });
  } catch (error) {
    console.error("\n=== ASSISTANT ERROR ===");
    console.error("models tried:", MODELS.join(", "));
    console.error(error.message);
    console.error("=======================\n");

    // Last resort: answer from the database so the chat is never silent
    try {
      if (message) return res.json({ reply: await databaseReply(message) });
    } catch (dbErr) {
      console.error("[assistant] database fallback failed:", dbErr.message);
    }
    res.status(500).json({ error: "The assistant is currently unavailable." });
  }
});

module.exports = router;