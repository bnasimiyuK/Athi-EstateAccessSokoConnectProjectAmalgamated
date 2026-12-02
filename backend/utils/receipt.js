/* ============================================================
   utils/receipt.js
   - loadReceiptData(pool, bookingId): one source of truth for the receipt
   - buildReceiptPdf(data): PDF buffer (same document for everyone)
   - signed download links (so email / WhatsApp recipients can open the
     PDF without logging in)

   Needs:  npm install pdfkit
   ENV:    RECEIPT_SIGNING_SECRET  (falls back to JWT_SECRET)
           PUBLIC_BASE_URL         (e.g. https://your-ngrok-url)
   ============================================================ */
"use strict";

const crypto = require("crypto");
const PDFDocument = require("pdfkit");

const SECRET =
  process.env.RECEIPT_SIGNING_SECRET || process.env.JWT_SECRET || "";
const LINK_TTL_DAYS = 30;

/* ---------------- formatting ---------------- */
function money(n) {
  const v = Number(n);
  return (
    "KES " +
    (Number.isFinite(v) ? v : 0).toLocaleString("en-KE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

function when(value) {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-KE", {
    timeZone: "Africa/Nairobi",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function receiptNumber(id) {
  return "ASC-BK-" + String(id).padStart(6, "0");
}

/* ---------------- data ---------------- */
async function loadReceiptData(pool, bookingId) {
  const bq = await pool
    .request()
    .input("id", bookingId)
    .query("SELECT * FROM Bookings WHERE id = @id");
  const b = bq.recordset[0];
  if (!b) return null;

  let provider = {};
  if (b.provider_id) {
    const pq = await pool
      .request()
      .input("id", b.provider_id)
      .query("SELECT * FROM Providers WHERE id = @id");
    provider = pq.recordset[0] || {};
  }

  let resident = {};
  if (b.resident_phone) {
    const rq = await pool
      .request()
      .input("phone", b.resident_phone)
      .query("SELECT TOP 1 * FROM Residents WHERE phone = @phone");
    resident = rq.recordset[0] || {};
  }

  return {
    id: b.id,
    receiptNumber: receiptNumber(b.id),
    service: b.service || "Service",
    status: b.status,
    amount: b.amount,
    paymentStatus: b.payment_status,
    mpesaReceipt: b.mpesa_receipt || null,
    paidAt: b.paid_at || null,
    /* column name for the booking date varies; first one found wins */
    bookingDate: b.date || b.booking_date || b.scheduled_at || b.created_at || null,
    reviewed: Boolean(b.rating || b.reviewed),
    customer: {
      name: resident.full_name || b.resident_name || "Resident",
      phone: b.resident_phone || resident.phone || "",
      email: resident.email || b.resident_email || "",
    },
    vendor: {
      name: provider.name || "Service provider",
      phone: provider.phone || provider.contact_phone || provider.whatsapp || "",
      email: provider.email || provider.contact_email || "",
    },
  };
}

/* ---------------- PDF ---------------- */
function buildReceiptPdf(d) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const INK = "#16233f";
    const MUTED = "#667085";
    const LINE = "#d7dce3";
    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;
    const paid = d.paymentStatus === "paid";

    /* header */
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(22)
      .text("Athi Soko Connect", left, 50);
    doc.fillColor(MUTED).font("Helvetica").fontSize(9)
      .text("Service payment receipt", left, 76);

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(13)
      .text("Receipt " + d.receiptNumber, left, 50, { width, align: "right" });
    doc.fillColor(MUTED).font("Helvetica").fontSize(9)
      .text("Booking #" + d.id, left, 68, { width, align: "right" });
    doc.fillColor(paid ? "#157347" : "#b42318").font("Helvetica-Bold").fontSize(9)
      .text(paid ? "PAYMENT CONFIRMED" : "PAYMENT NOT CONFIRMED", left, 82, {
        width, align: "right",
      });

    doc.moveTo(left, 102).lineTo(right, 102).lineWidth(2).strokeColor(INK).stroke();

    /* boxes */
    function box(x, y, w, h, title, lines) {
      doc.roundedRect(x, y, w, h, 4).lineWidth(0.7).strokeColor(LINE).stroke();
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5)
        .text(title, x + 10, y + 10);
      let ly = y + 24;
      lines.forEach((l, i) => {
        doc.fillColor(INK).font(i === 0 && l.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(10).text(l.text, x + 10, ly, { width: w - 20 });
        ly += 15;
      });
    }
    const half = (width - 14) / 2;

    box(left, 120, half, 70, "CUSTOMER", [
      { text: d.customer.name, bold: true },
      { text: d.customer.phone || " " },
    ]);
    box(left + half + 14, 120, half, 70, "SERVICE PROVIDER", [
      { text: d.vendor.name, bold: true },
    ]);

    /* table */
    let y = 215;
    const cols = [
      { x: left, w: 80, label: "BOOKING" },
      { x: left + 80, w: 170, label: "SERVICE" },
      { x: left + 250, w: 110, label: "STATUS" },
      { x: left + 360, w: width - 360, label: "AMOUNT", align: "right" },
    ];
    doc.rect(left, y, width, 24).fillColor("#f2f4f7").fill();
    cols.forEach((c) => {
      doc.fillColor(MUTED).font("Helvetica-Bold").fontSize(7.5)
        .text(c.label, c.x + 8, y + 8, { width: c.w - 16, align: c.align || "left" });
    });
    y += 24;
    const status = d.status === "completed" ? "Completed" : String(d.status || "Unknown");
    const row = ["#" + d.id, d.service, status, money(d.amount)];
    cols.forEach((c, i) => {
      doc.fillColor(INK).font("Helvetica").fontSize(10)
        .text(row[i], c.x + 8, y + 9, { width: c.w - 16, align: c.align || "left" });
    });
    doc.rect(left, y, width, 30).lineWidth(0.7).strokeColor(LINE).stroke();
    y += 44;

    doc.fillColor(INK).font("Helvetica-Bold").fontSize(13)
      .text(paid ? "Total paid" : "Total due", left, y, { width: width - 130, align: "right" });
    doc.text(money(d.amount), left, y, { width, align: "right" });
    y += 40;

    /* details */
    box(left, y, half, 96, "PAYMENT DETAILS", [
      { text: "Method: M-Pesa" },
      { text: "Payment status: " + (paid ? "Paid" : "Not confirmed") },
      { text: "M-Pesa reference: " + (d.mpesaReceipt || "Not provided") },
      { text: "Payment date: " + when(d.paidAt) },
    ]);
    box(left + half + 14, y, half, 96, "SERVICE DETAILS", [
      { text: "Booking date: " + when(d.bookingDate) },
      { text: "Service status: " + status },
      { text: "Customer review: " + (d.reviewed ? "Reviewed in the portal" : "No review recorded") },
    ]);
    y += 116;

    /* digital record note */
    doc.rect(left, y, width, 44).fillColor("#edf7f4").fill();
    doc.rect(left, y, 3, 44).fillColor("#1b6b5a").fill();
    doc.fillColor(INK).font("Helvetica-Bold").fontSize(9).text("Digital record", left + 14, y + 8);
    doc.font("Helvetica").fontSize(8.5).text(
      paid
        ? "Payment is shown as confirmed because the Athi Soko Connect system recorded this booking as paid."
        : "Payment has not been confirmed by the Athi Soko Connect system. This document is not proof of payment.",
      left + 14, y + 22, { width: width - 28 }
    );
    y += 64;

    doc.moveTo(left, y).lineTo(right, y).lineWidth(0.7).strokeColor(LINE).stroke();
    doc.fillColor(MUTED).font("Helvetica").fontSize(8).text(
      "This is a service payment record generated from booking and payment information stored in Athi Soko Connect. It is not a KRA/eTIMS tax invoice.",
      left, y + 8, { width }
    );

    doc.end();
  });
}

/* ---------------- signed links ---------------- */
function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}
function sign(payload) {
  return crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
}

function makeToken(bookingId) {
  if (!SECRET) throw new Error("Set RECEIPT_SIGNING_SECRET (or JWT_SECRET) in .env");
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL_DAYS * 86400;
  const payload = b64url(bookingId + "." + exp);
  return payload + "." + sign(payload);
}

/* returns bookingId (number) or null */
function verifyToken(token) {
  if (!SECRET || typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;

  const expected = sign(payload);
  const a = Buffer.from(sig);
  const e = Buffer.from(expected);
  if (a.length !== e.length || !crypto.timingSafeEqual(a, e)) return null;

  const [id, exp] = Buffer.from(payload, "base64url").toString().split(".");
  if (!id || Number(exp) < Date.now() / 1000) return null;
  const n = Number.parseInt(id, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function publicBaseUrl() {
  return String(process.env.PUBLIC_BASE_URL || "http://localhost:4050").replace(/\/+$/, "");
}

function receiptLink(bookingId) {
  return (
    publicBaseUrl() +
    "/api/booking-payments/receipt/" +
    makeToken(bookingId) +
    ".pdf"
  );
}

module.exports = {
  loadReceiptData,
  buildReceiptPdf,
  receiptLink,
  verifyToken,
  money,
  when,
  publicBaseUrl,
};