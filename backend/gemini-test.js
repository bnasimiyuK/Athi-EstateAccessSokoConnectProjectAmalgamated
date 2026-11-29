// Run from the backend folder:  node gemini-test.js
// Tests Gemini on its own (no database, no Express) and prints how long each step takes.
require("dotenv").config();
const { GoogleGenAI } = require("@google/genai");

const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
console.log("API key found:", key ? "yes (" + key.length + " characters)" : "NO - add GEMINI_API_KEY to .env");
console.log("Model:", MODEL);
if (!key) process.exit(1);

const ai = new GoogleGenAI({ apiKey: key });

function timed(label, promise, ms) {
  const t0 = Date.now();
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("no answer after " + ms / 1000 + "s")), ms); });
  return Promise.race([promise, timeout])
    .then((r) => { console.log("OK  ", label, "(" + (Date.now() - t0) + " ms)"); return r; })
    .catch((e) => { console.log("FAIL", label, "(" + (Date.now() - t0) + " ms):", e.message); return null; })
    .finally(() => clearTimeout(timer));
}

(async () => {
  // 1. Can we reach Google and is the key accepted? (fast, no model work)
  const pager = await timed("list models", ai.models.list({ config: { pageSize: 50 } }), 15000);
  if (pager) {
    const names = [];
    for await (const m of pager) { names.push(m.name); if (names.length >= 50) break; }
    const flash = names.filter((n) => /flash/i.test(n));
    console.log("Flash models your key can use:\n  " + (flash.join("\n  ") || "(none listed)"));
  }

  // 2. Ask the chosen model one tiny question
  const r = await timed("generateContent", ai.models.generateContent({
    model: MODEL,
    contents: "Reply with the single word: pong",
  }), 40000);
  if (r) console.log("Answer:", r.text);
})();