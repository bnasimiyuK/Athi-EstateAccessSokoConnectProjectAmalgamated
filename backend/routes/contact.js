/* ============================================================
   routes/contact.js — Sends contact form messages to AHE email
   Supports role routing:
     general  -> athi.highway@gmail.com (or CONTACT_EMAIL)
     admin    -> admin.athi.highway@gmail.com
     ahewa    -> ahewa.athi.highway@gmail.com
     security -> security.athi.highway@gmail.com
   ============================================================ */
"use strict";

const express = require("express");
const nodemailer = require("nodemailer");

const router = express.Router();

// Map role -> recipient email
function getRecipientForRole(role) {
  const r = String(role || "general").toLowerCase().trim();
  const map = {
    general: process.env.CONTACT_EMAIL || process.env.SMTP_USER,
    admin: process.env.ADMIN_CONTACT_EMAIL || "admin.athi.highway@gmail.com",
    ahewa: process.env.AHEWA_CONTACT_EMAIL || "ahewa.athi.highway@gmail.com",
    security: process.env.SECURITY_CONTACT_EMAIL || "security.athi.highway@gmail.com",
    ahe: process.env.AHE_CONTACT_EMAIL || "ahe.athi.highway@gmail.com"
  };
  return map[r] || map.general;
}

router.post("/", async (req, res) => {
  const { name, email, subject, message, role } = req.body || {};

  if (!name || !email || !message) {
    return res.status(400).json({ error: "Name, email and message are required." });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Invalid email address." });
  }

  const to = getRecipientForRole(role);

  if (!to) {
    return res.status(500).json({ error: "No recipient configured for this role." });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 587,
      secure: false,
      auth: {
        user: process.env.SMTP_USER,  // athi.highway@gmail.com
        pass: process.env.SMTP_PASS   // 16-char app password, no spaces
      }
    });

    const roleLabel = role ? String(role).toUpperCase() : "GENERAL";

    await transporter.sendMail({
      from: `"Athi Soko Connect" <${process.env.SMTP_USER}>`,
      to,
      replyTo: email,
      subject: subject || `[${roleLabel}] Website message from ${name}`,
      text:
        `New contact form message — Athi Highway Estate\n\n` +
        `Target Department: ${roleLabel}\n` +
        `Name: ${name}\n` +
        `Email: ${email}\n` +
        `Subject: ${subject || "(none)"}\n\n` +
        `Message:\n${message}\n`
    });

    console.log(`📨 Contact email sent from ${email} to ${to} (role: ${roleLabel})`);
    res.json({ ok: true, to, role: roleLabel });
  } catch (err) {
    console.error("❌ Contact email failed:", err.message);
    res.status(500).json({ error: "Could not send message. Please try again later." });
  }
});

module.exports = router;