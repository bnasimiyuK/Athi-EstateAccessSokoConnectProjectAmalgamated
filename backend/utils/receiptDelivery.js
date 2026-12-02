/* ============================================================
   utils/receiptDelivery.js
   Builds the receipt once, then sends it to the customer and the
   vendor by email and WhatsApp. Every (recipient, channel) result is
   stored in BookingReceiptDeliveries, so:
     - an automatic send never sends the same thing twice
     - a failed channel can be retried on its own
     - "Resend receipt" (force) sends everything again
   ============================================================ */
"use strict";

const { sendMail } = require("./mailer");
const { sendWhatsApp, configured: whatsappConfigured } = require("./whatsapp");
const {
  loadReceiptData,
  buildReceiptPdf,
  receiptLink,
  money,
  publicBaseUrl,
} = require("./receipt");

/* WhatsApp only for now. Set RECEIPT_EMAIL_ENABLED=true to switch email on later. */
const EMAIL_ENABLED = String(process.env.RECEIPT_EMAIL_ENABLED || "false").toLowerCase() === "true";

async function existingDeliveries(pool, bookingId) {
  const q = await pool
    .request()
    .input("id", bookingId)
    .query("SELECT recipient, channel, status FROM BookingReceiptDeliveries WHERE booking_id = @id");
  const map = {};
  q.recordset.forEach((r) => { map[r.recipient + ":" + r.channel] = r.status; });
  return map;
}

async function record(pool, bookingId, recipient, channel, target, status, error) {
  await pool
    .request()
    .input("b", bookingId)
    .input("r", recipient)
    .input("c", channel)
    .input("t", String(target || "").slice(0, 200))
    .input("s", status)
    .input("e", error ? String(error).slice(0, 500) : null)
    .query(`
      MERGE BookingReceiptDeliveries AS x
      USING (SELECT @b AS booking_id, @r AS recipient, @c AS channel) AS s
        ON x.booking_id = s.booking_id AND x.recipient = s.recipient AND x.channel = s.channel
      WHEN MATCHED THEN UPDATE SET
        target = @t, status = @s, error = @e,
        attempts = x.attempts + 1,
        sent_at = CASE WHEN @s = 'sent' THEN SYSUTCDATETIME() ELSE x.sent_at END,
        updated_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT
        (booking_id, recipient, channel, target, status, error, attempts, sent_at)
        VALUES (@b, @r, @c, @t, @s, @e, 1,
                CASE WHEN @s = 'sent' THEN SYSUTCDATETIME() ELSE NULL END);
    `);
}

function emailBody(d, who, link) {
  const greeting = "Hello " + who.name + ",";
  const text =
    `${greeting}\n\nPayment of ${money(d.amount)} for booking #${d.id} (${d.service}) ` +
    `has been confirmed.\nReceipt: ${d.receiptNumber}\nM-Pesa reference: ${d.mpesaReceipt || "n/a"}\n\n` +
    `The receipt is attached as a PDF. You can also open it here:\n${link}\n\nAthi Soko Connect`;
  const html =
    `<p>${greeting}</p>` +
    `<p>Payment of <b>${money(d.amount)}</b> for booking #${d.id} (${d.service}) has been confirmed.</p>` +
    `<p>Receipt: <b>${d.receiptNumber}</b><br>M-Pesa reference: <b>${d.mpesaReceipt || "n/a"}</b></p>` +
    `<p>The receipt is attached as a PDF. You can also <a href="${link}">open it online</a>.</p>` +
    `<p>Athi Soko Connect</p>`;
  return { text, html };
}

function whatsappBody(d, who, link) {
  return (
    `Athi Soko Connect\nHello ${who.name}, payment of ${money(d.amount)} for booking #${d.id} ` +
    `(${d.service}) is confirmed.\nReceipt ${d.receiptNumber} · M-Pesa ${d.mpesaReceipt || "n/a"}\n` +
    `View / download: ${link}`
  );
}

/**
 * @param {object} opts  { force: boolean }  force = send again even if already sent
 * @returns {Promise<{results: Array, sent: number, failed: number, skipped: number}>}
 */
async function sendReceipt(pool, bookingId, opts = {}) {
  const force = Boolean(opts.force);

  const data = await loadReceiptData(pool, bookingId);
  if (!data) throw new Error("Booking not found.");
  if (data.paymentStatus !== "paid") {
    throw new Error("A receipt can be sent only after payment is confirmed.");
  }

  const pdf = await buildReceiptPdf(data);
  const link = receiptLink(bookingId);
  const done = force ? {} : await existingDeliveries(pool, bookingId);

  const people = [
    { role: "customer", ...data.customer },
    { role: "vendor", ...data.vendor },
  ];

  const results = [];

  for (const who of people) {
    /* WhatsApp number comes straight from the database (see loadReceiptData). */
    const waTarget = who.phone;
    /* ---- email (off unless RECEIPT_EMAIL_ENABLED=true in .env) ---- */
    if (EMAIL_ENABLED) {
      const key = who.role + ":email";
      if (done[key] === "sent") {
        results.push({ recipient: who.role, channel: "email", status: "already-sent" });
      } else if (!who.email) {
        await record(pool, bookingId, who.role, "email", "", "skipped", "No email on file");
        results.push({ recipient: who.role, channel: "email", status: "skipped", error: "No email on file" });
      } else {
        try {
          const body = emailBody(data, who, link);
          const mail = await sendMail({
            to: who.email,
            subject: `Payment receipt ${data.receiptNumber} — Athi Soko Connect`,
            text: body.text,
            html: body.html,
            attachments: [{ filename: data.receiptNumber + ".pdf", content: pdf, contentType: "application/pdf" }],
          });
          if (mail && mail.sent === false) {
            /* MAIL_MODE=console: printed to the terminal, not delivered */
            const why = "Mail is in console mode (set MAIL_MODE=smtp)";
            await record(pool, bookingId, who.role, "email", who.email, "skipped", why);
            results.push({ recipient: who.role, channel: "email", status: "skipped", error: why });
          } else {
            await record(pool, bookingId, who.role, "email", who.email, "sent");
            results.push({ recipient: who.role, channel: "email", status: "sent" });
          }
        } catch (err) {
          console.error("[receipt] email failed:", who.role, err.message);
          await record(pool, bookingId, who.role, "email", who.email, "failed", err.message);
          results.push({ recipient: who.role, channel: "email", status: "failed", error: err.message });
        }
      }
    }

    /* ---- WhatsApp ---- */
    {
      const key = who.role + ":whatsapp";
      if (done[key] === "sent") {
        results.push({ recipient: who.role, channel: "whatsapp", status: "already-sent" });
      } else if (!waTarget) {
        await record(pool, bookingId, who.role, "whatsapp", "", "skipped", "No phone on file");
        results.push({ recipient: who.role, channel: "whatsapp", status: "skipped", error: "No phone on file" });
      } else if (!whatsappConfigured()) {
        await record(pool, bookingId, who.role, "whatsapp", waTarget, "skipped", "WhatsApp not configured");
        results.push({ recipient: who.role, channel: "whatsapp", status: "skipped", error: "WhatsApp not configured" });
      } else {
        try {
          await sendWhatsApp({
            to: waTarget,
            body: whatsappBody(data, who, link),
            mediaUrl: /^https:\/\//i.test(publicBaseUrl()) ? link : null,
          });
          await record(pool, bookingId, who.role, "whatsapp", waTarget, "sent");
          results.push({ recipient: who.role, channel: "whatsapp", status: "sent" });
        } catch (err) {
          console.error("[receipt] whatsapp failed:", who.role, err.message);
          await record(pool, bookingId, who.role, "whatsapp", waTarget, "failed", err.message);
          results.push({ recipient: who.role, channel: "whatsapp", status: "failed", error: err.message });
        }
      }
    }
  }

  const count = (s) => results.filter((r) => r.status === s).length;
  if (count("sent") > 0) {
    await pool
      .request()
      .input("id", bookingId)
      .query("UPDATE Bookings SET receipt_sent_at = SYSUTCDATETIME() WHERE id = @id");
  }

  return { results, sent: count("sent"), failed: count("failed"), skipped: count("skipped") };
}

module.exports = { sendReceipt };