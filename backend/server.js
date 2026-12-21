/* ============================================================
   server.js — AthiEstateAccessSokoConnectProjectAmalgamated backend
   ============================================================ */

require("dotenv").config();

console.log("🔧 ALLOW_ORIGIN =", process.env.ALLOW_ORIGIN || "(not set)");
console.log("🔧 WHATSAPP_WEBHOOK =", process.env.WHATSAPP_VERIFY_TOKEN ? "configured" : "(not set)");

const express = require("express");
const cors = require("cors");
const path = require("path");

const categoriesRouter   = require("./routes/categories");
const providersRouter    = require("./routes/providers");
const reviewsRouter      = require("./routes/reviews");
const bookingsRouter     = require("./routes/bookings");
const reportsRouter      = require("./routes/reports");
const residentsRouter    = require("./routes/residents");
const courtsRouter       = require("./routes/courts");
const authRouter         = require("./routes/auth");
const adminRouter        = require("./routes/admin");
const invoicesRouter     = require("./routes/invoices");
const paymentsRouter     = require("./routes/payments");
const houseNumbersRouter = require("./routes/house-numbers");
const visitorsRouter     = require("./routes/visitors");
const noticesRouter      = require("./routes/notices");
const discoverRoutes     = require("./routes/discover");
const poolingRouter      = require("./routes/pooling");
const { startReconciler } = require("./jobs/reconcilePending");

// Load the estate routes and tenant middleware
const estateRouter = require("./routes/estate");
const { resolveTenant } = require("./middleware/tenant");

// WhatsApp webhook router (auto-feedback on incoming chats)
const whatsappRouter = require("./routes/whatsapp");

const app = express();
const PORT = process.env.PORT || 4050;
const FRONTEND_DIR = path.join(__dirname, "..", "frontend");

const allowedOrigins = (process.env.ALLOW_ORIGIN || "http://localhost:3000")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes("*")) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      console.warn(`🚫 CORS blocked: ${origin}`);
      return callback(new Error(`CORS: origin ${origin} not allowed`));
    },
    credentials: true,
  })
);

app.use(express.json());

/* ---------- Apply Tenant Middleware ---------- */
app.use("/api", (req, res, next) => {
  // Skip tenant resolution for Meta callbacks & WhatsApp webhook
  if (
    req.path.startsWith("/mpesa/callback") ||
    req.path.startsWith("/whatsapp/webhook")
  ) {
    return next();
  }
  return resolveTenant(req, res, next);
});

/* ---------- API routes ---------- */
app.use("/api/auth",         authRouter);
app.use("/api/categories",   categoriesRouter);
app.use("/api/providers",    providersRouter);
app.use("/api/reviews",      reviewsRouter);
app.use("/api/bookings",     bookingsRouter);
app.use("/api/reports",      reportsRouter);
app.use("/api/residents",    residentsRouter);
app.use("/api/courts",       courtsRouter);
app.use("/api/admin",        adminRouter);
app.use("/api/super-admin",  require("./routes/super-admin"));
app.use("/api/admin/health", require("./routes/adminHealth"));
app.use("/api/invoices",     invoicesRouter);
app.use("/api/payments",     paymentsRouter);
app.use("/api/house-numbers", houseNumbersRouter);
app.use("/api/visitors",     visitorsRouter);
app.use("/api/notices",      noticesRouter);
app.use("/api/events",       require("./routes/events"));
app.use("/api/mpesa",        require("./routes/mpesa"));
app.use("/api/ahewa",        require("./routes/ahewa"));
app.use("/api/pooling",      poolingRouter);
app.use("/api/booking-payments", require("./routes/booking-payments"));
app.use("/api/assistant",    require("./routes/assistant"));
app.use("/api/contact", require("./routes/contact"));
// Mount WhatsApp webhook router (single mount)
app.use("/api/whatsapp",     whatsappRouter);

// Mount the estate router
app.use("/api/estate",       estateRouter);

// Legacy discover routes
app.use("/api",              discoverRoutes);

/* ---------- Uploads ---------- */
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

/* ---------- Google auth (mounted at /auth) ---------- */
app.use("/auth", require("./routes/google-auth"));

/* ---------- Static frontend ---------- */
app.use(express.static(FRONTEND_DIR));

/* ---------- Friendly 404 for API ---------- */
app.use("/api", (req, res) => {
  res.status(404).json({ error: `No API route for ${req.method} ${req.originalUrl}` });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Athi Soko Connect backend running at http://localhost:${PORT}`);
  console.log(`Serving frontend from ${FRONTEND_DIR}`);
  startReconciler(60 * 1000);
});