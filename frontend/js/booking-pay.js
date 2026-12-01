/* ============================================================
   booking-pay.js — M-Pesa payments and booking receipts

   Include after api.js and before dashboard.js.

   Receipts are generated only from booking data returned by the
   authenticated bookings API. A receipt button is shown only
   when the backend says paymentStatus === "paid".
   ============================================================ */
(function () {
  "use strict";

  const bookingCache = new Map();

  function apiRoot() {
    const configured = String(
      window.BOOKING_PAYMENTS_API_BASE || ""
    ).trim();

    if (configured) {
      const base = configured.replace(/\/+$/, "");
      return /\/api$/i.test(base) ? base : base + "/api";
    }

    const host = window.location.hostname;
    const isLocal =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1";

    if (isLocal && window.location.port !== "4050") {
      return window.location.protocol + "//" + host + ":4050/api";
    }

    const existing =
      window.API_BASE ||
      window.API_URL ||
      (window.Api &&
        (window.Api.BASE_URL || window.Api.baseUrl || window.Api.base)) ||
      "";

    const base = String(existing).trim().replace(/\/+$/, "");
    if (!base) return "/api";
    return /\/api$/i.test(base) ? base : base + "/api";
  }

  function token() {
    try {
      const user = JSON.parse(localStorage.getItem("asc_user") || "null");
      if (user && user.token) return user.token;
    } catch (_) {
      // Ignore invalid local storage data.
    }

    return (
      localStorage.getItem("asc_token") ||
      localStorage.getItem("token") ||
      sessionStorage.getItem("asc_token") ||
      sessionStorage.getItem("token") ||
      ""
    );
  }

  async function call(path, method, body) {
    const headers = { Accept: "application/json" };
    const authToken = token();

    if (authToken) {
      headers.Authorization = "Bearer " + authToken;
    }

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(apiRoot() + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const data = await response.json().catch(function () {
      return {};
    });

    if (!response.ok) {
      throw new Error(
        data.error ||
          "Request failed (" +
            response.status +
            "). Check the API at " +
            apiRoot()
      );
    }

    return data;
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, function (character) {
      const replacements = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      };
      return replacements[character];
    });
  }

  function safeBookingId(value) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? String(id) : "";
  }

  function money(amount) {
    const value = Number(amount);
    return (
      "KES " +
      (Number.isFinite(value) ? value : 0).toLocaleString("en-KE", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }

  function formatDate(value) {
    if (!value) return "—";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";

    return date.toLocaleString("en-KE", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function buttonHtml(booking) {
    if (!booking || typeof booking !== "object") return "";

    const id = safeBookingId(booking.id || booking._id);
    if (!id) return "";

    bookingCache.set(id, booking);

    if (booking.paymentStatus === "paid") {
      return (
        '<div class="pay-paid-actions">' +
          '<span class="badge badge--ok">Paid ' +
          escapeHtml(money(booking.amount)) +
          (booking.mpesaReceipt
            ? " · " + escapeHtml(booking.mpesaReceipt)
            : "") +
          "</span> " +
          '<button class="btn btn--ghost btn--small" ' +
            'type="button" data-view-receipt="' +
            escapeHtml(id) +
          '">View receipt</button>' +
        "</div>"
      );
    }

    if (
      booking.status === "confirmed" ||
      booking.status === "in_progress"
    ) {
      return booking.amount
        ? '<span class="muted">Quoted ' +
            escapeHtml(money(booking.amount)) +
            " · pay when the job is done</span>"
        : "";
    }

    if (booking.status !== "completed") return "";

    if (!booking.amount || Number(booking.amount) <= 0) {
      return '<span class="muted">Waiting for the vendor to set the amount</span>';
    }

    if (booking.paymentStatus === "pending") {
      return (
        '<button class="btn btn--ghost" type="button" data-pay-check="' +
        escapeHtml(id) +
        '">Check payment</button>'
      );
    }

    return (
      '<button class="btn btn--accent" type="button" data-pay="' +
      escapeHtml(id) +
      '">Pay ' +
      escapeHtml(money(booking.amount)) +
      " with M-Pesa</button>" +
      (booking.paymentStatus === "failed"
        ? ' <span class="muted">Last attempt failed. Check your M-Pesa messages before retrying.</span>'
        : "")
    );
  }

  function receiptDocument(booking) {
    const id = safeBookingId(booking.id || booking._id);
    const receiptNumber = "ASC-BK-" + id.padStart(6, "0");
    const paid = booking.paymentStatus === "paid";
    const completed = booking.status === "completed";
    const reviewed = Boolean(booking.reviewed);

    const receiptReference = booking.mpesaReceipt
      ? escapeHtml(booking.mpesaReceipt)
      : "Not provided by payment confirmation";

    const providerName = booking.providerName || "Service provider";
    const residentName = booking.residentName || "Resident";
    const residentPhone = booking.residentPhone || "";

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Payment receipt ${escapeHtml(receiptNumber)}</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #16233f;
      --muted: #667085;
      --line: #d7dce3;
      --paper: #f5f6f8;
      --green: #157347;
      --green-bg: #e7f7ef;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      padding: 24px;
      background: var(--paper);
      color: var(--ink);
      font: 14px/1.5 Arial, Helvetica, sans-serif;
    }

    .receipt {
      width: min(100%, 850px);
      margin: 0 auto;
      padding: 40px;
      background: #fff;
      border: 1px solid var(--line);
      border-radius: 12px;
      box-shadow: 0 8px 30px rgba(22, 35, 63, .08);
    }

    .toolbar {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-bottom: 20px;
    }

    .toolbar button {
      border: 0;
      border-radius: 6px;
      padding: 10px 15px;
      background: var(--ink);
      color: #fff;
      font-weight: 700;
      cursor: pointer;
    }

    .toolbar button.secondary { background: #eef0f4; color: var(--ink); }

    .header {
      display: flex;
      justify-content: space-between;
      gap: 24px;
      padding-bottom: 18px;
      border-bottom: 3px solid var(--ink);
    }

    h1 { margin: 0 0 4px; font-size: 25px; }
    h2 { margin: 0; font-size: 16px; }
    p { margin: 4px 0; }
    .muted { color: var(--muted); font-size: 12px; }

    .paid {
      display: inline-block;
      margin-top: 8px;
      padding: 5px 10px;
      border-radius: 20px;
      background: var(--green-bg);
      color: var(--green);
      font-size: 12px;
      font-weight: 700;
    }

    .not-paid {
      display: inline-block;
      margin-top: 8px;
      padding: 5px 10px;
      border-radius: 20px;
      background: #fff1f0;
      color: #b42318;
      font-size: 12px;
      font-weight: 700;
    }

    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      margin: 20px 0;
    }

    .box {
      min-width: 0;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 8px;
      overflow-wrap: anywhere;
    }

    .box-title {
      margin-bottom: 7px;
      color: var(--muted);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: .06em;
    }

    table {
      width: 100%;
      margin: 18px 0;
      border-collapse: collapse;
    }

    th, td {
      padding: 11px 10px;
      border: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
    }

    th {
      background: #f2f4f7;
      font-size: 11px;
      letter-spacing: .04em;
      text-transform: uppercase;
    }

    .amount { text-align: right; white-space: nowrap; }

    .total-row td {
      border-right: 0;
      border-left: 0;
      border-bottom: 0;
      font-size: 17px;
      font-weight: 700;
    }

    .verification {
      margin-top: 20px;
      padding: 13px 15px;
      border-left: 4px solid #1b6b5a;
      background: #edf7f4;
      font-size: 12px;
    }

    .disclaimer {
      margin-top: 22px;
      padding-top: 12px;
      border-top: 1px solid var(--line);
      color: var(--muted);
      font-size: 11px;
    }

    @media (max-width: 600px) {
      body { padding: 10px; }
      .receipt { padding: 20px 15px; }
      .header { display: block; }
      .header-right { margin-top: 15px; text-align: left !important; }
      .grid { grid-template-columns: 1fr; }
      th, td { padding: 8px 6px; font-size: 12px; }
    }

    @media print {
      body { padding: 0; background: #fff; }
      .receipt {
        width: 100%;
        margin: 0;
        padding: 10mm;
        border: 0;
        border-radius: 0;
        box-shadow: none;
      }
      .toolbar { display: none; }
      .paid, .not-paid, .box, th, td, .verification {
        print-color-adjust: exact;
        -webkit-print-color-adjust: exact;
      }
    }
  </style>
</head>
<body>
  <main class="receipt">
    <div class="toolbar">
      <button class="secondary" type="button" onclick="window.close()">Close</button>
      <button type="button" onclick="window.print()">Print / Save PDF</button>
    </div>

    <header class="header">
      <div>
        <h1>Athi Soko Connect</h1>
        <div class="muted">Service payment receipt</div>
      </div>
      <div class="header-right" style="text-align:right">
        <h2>Receipt ${escapeHtml(receiptNumber)}</h2>
        <div class="muted">Booking #${escapeHtml(id)}</div>
        ${paid
          ? '<span class="paid">PAYMENT CONFIRMED</span>'
          : '<span class="not-paid">PAYMENT NOT CONFIRMED</span>'}
      </div>
    </header>

    <section class="grid">
      <div class="box">
        <div class="box-title">CUSTOMER</div>
        <strong>${escapeHtml(residentName)}</strong>
        ${residentPhone
          ? "<br>" + escapeHtml(residentPhone)
          : ""}
      </div>

      <div class="box">
        <div class="box-title">SERVICE PROVIDER</div>
        <strong>${escapeHtml(providerName)}</strong>
      </div>
    </section>

    <table>
      <thead>
        <tr>
          <th>Booking</th>
          <th>Service</th>
          <th>Status</th>
          <th class="amount">Amount</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>#${escapeHtml(id)}</td>
          <td>${escapeHtml(booking.service || "Service")}</td>
          <td>${completed ? "Completed" : escapeHtml(booking.status || "Unknown")}</td>
          <td class="amount">${escapeHtml(money(booking.amount))}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr class="total-row">
          <td colspan="3" class="amount">Total ${paid ? "paid" : "due"}</td>
          <td class="amount">${escapeHtml(money(booking.amount))}</td>
        </tr>
      </tfoot>
    </table>

    <section class="grid">
      <div class="box">
        <div class="box-title">PAYMENT DETAILS</div>
        Method: M-Pesa<br>
        Payment status: ${paid ? "Paid" : "Not confirmed"}<br>
        M-Pesa reference: <strong>${receiptReference}</strong><br>
        Payment date: ${escapeHtml(formatDate(booking.paidAt))}
      </div>

      <div class="box">
        <div class="box-title">SERVICE DETAILS</div>
        Booking date: ${escapeHtml(formatDate(booking.date))}<br>
        Service status: ${completed ? "Completed" : escapeHtml(booking.status || "Unknown")}<br>
        Customer review: ${reviewed ? "Reviewed in the portal" : "No review recorded"}
      </div>
    </section>

    <div class="verification">
      <strong>Digital record</strong><br>
      ${paid
        ? "Payment is shown as confirmed because the Athi Soko Connect system recorded this booking as paid."
        : "Payment has not been confirmed by the Athi Soko Connect system. This document is not proof of payment."}
    </div>

    <div class="disclaimer">
      This is a service payment record generated from booking and payment information
      stored in Athi Soko Connect. It is not a KRA/eTIMS tax invoice.
    </div>
  </main>
</body>
</html>`;
  }

  function openReceipt(booking) {
    if (!booking || booking.paymentStatus !== "paid") {
      window.alert("A receipt is available only after payment is confirmed.");
      return;
    }

    const id = safeBookingId(booking.id || booking._id);
    if (!id) {
      window.alert("Could not identify this booking.");
      return;
    }

    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      window.alert("Allow pop-ups to open the receipt.");
      return;
    }

    printWindow.opener = null;
    printWindow.document.open();
    printWindow.document.write(receiptDocument(booking));
    printWindow.document.close();
  }

  function showCheckButton(button, bookingId) {
    if (!button) return;
    button.disabled = false;
    button.textContent = "Check payment";
    button.removeAttribute("data-pay");
    button.setAttribute("data-pay-check", bookingId);
  }

  function delay(milliseconds) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, milliseconds);
    });
  }

  async function poll(bookingId, button, tries) {
    let attempt = Number(tries) || 0;
    let failedChecks = 0;

    while (true) {
      let status;

      try {
        status = await call(
          "/booking-payments/" +
            encodeURIComponent(bookingId) +
            "/status",
          "GET"
        );
      } catch (error) {
        console.error("[booking-pay] status check failed:", error);

        if (attempt >= 20) {
          showCheckButton(button, bookingId);
          return;
        }

        attempt += 1;
        await delay(4000);
        continue;
      }

      if (status.paymentStatus === "paid") {
        window.alert(
          "Payment confirmed." +
            (status.receipt
              ? " M-Pesa receipt: " + status.receipt
              : " Check your M-Pesa message for the receipt.")
        );
        window.location.reload();
        return;
      }

      if (status.paymentStatus === "failed") {
        failedChecks += 1;

        if (failedChecks >= 4) {
          showCheckButton(button, bookingId);
          window.alert(
            "Safaricom has reported this attempt as failed. If you received " +
              "an M-Pesa confirmation message, do not pay again yet. Press " +
              '"Check payment" or verify the receipt with your M-Pesa statement.'
          );
          return;
        }

        await delay(4000);
        continue;
      }

      if (attempt >= 20) {
        showCheckButton(button, bookingId);
        return;
      }

      attempt += 1;
      await delay(4000);
    }
  }

  function bind(root) {
    (root || document).addEventListener("click", async function (event) {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;

      const receiptButton = target.closest("[data-view-receipt]");
      if (receiptButton) {
        const bookingId = safeBookingId(receiptButton.dataset.viewReceipt);
        const booking = bookingCache.get(bookingId);

        if (!booking) {
          window.alert(
            "Booking details are no longer available on this page. Reload and try again."
          );
          return;
        }

        openReceipt(booking);
        return;
      }

      const payButton = target.closest("[data-pay]");
      const checkButton = target.closest("[data-pay-check]");

      if (!payButton && !checkButton) return;

      try {
        if (payButton) {
          const bookingId = safeBookingId(payButton.dataset.pay);
          if (!bookingId) throw new Error("Invalid booking ID.");

          const phone = window.prompt(
            "M-Pesa number to charge (leave blank to use your booking number):",
            ""
          );

          if (phone === null) return;

          payButton.disabled = true;
          payButton.textContent = "Sending prompt…";

          const result = await call(
            "/booking-payments/" +
              encodeURIComponent(bookingId) +
              "/pay",
            "POST",
            phone.trim() ? { phone: phone.trim() } : {}
          );

          window.alert(
            result.message ||
              "Check your phone and enter your M-Pesa PIN."
          );

          payButton.textContent = "Waiting for PIN…";
          await poll(bookingId, payButton, 0);
          return;
        }

        const bookingId = safeBookingId(checkButton.dataset.payCheck);
        if (!bookingId) throw new Error("Invalid booking ID.");

        checkButton.disabled = true;
        checkButton.textContent = "Checking…";
        await poll(bookingId, checkButton, 0);
      } catch (error) {
        console.error("[booking-pay] payment request failed:", error);
        window.alert(error.message || "The payment request failed.");

        if (payButton) {
          payButton.disabled = false;
          payButton.textContent = "Pay with M-Pesa";
        }

        if (checkButton) {
          checkButton.disabled = false;
          checkButton.textContent = "Check payment";
        }
      }
    });
  }

  async function askAmount(label, existingAmount) {
    const value = window.prompt(label, existingAmount || "");
    if (value === null) return null;

    const amount = Number(String(value).replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 150000) {
      window.alert("Enter an amount between 1 and 150,000.");
      return null;
    }

    return amount;
  }

  async function confirmWithAmount(bookingId, existingAmount) {
    const id = safeBookingId(bookingId);
    if (!id) throw new Error("Invalid booking ID.");

    const amount = await askAmount(
      "Amount you will charge for this job (KES):",
      existingAmount
    );
    if (amount === null) return null;

    return call(
      "/bookings/" + encodeURIComponent(id),
      "PATCH",
      {
        status: "confirmed",
        amount: amount,
      }
    );
  }

  async function completeWithAmount(bookingId, existingAmount) {
    const id = safeBookingId(bookingId);
    if (!id) throw new Error("Invalid booking ID.");

    const amount = await askAmount(
      "Final amount for this job (KES):",
      existingAmount
    );
    if (amount === null) return null;

    return call(
      "/bookings/" + encodeURIComponent(id),
      "PATCH",
      {
        status: "completed",
        amount: amount,
      }
    );
  }

  window.BookingPay = {
    buttonHtml: buttonHtml,
    bind: bind,
    confirmWithAmount: confirmWithAmount,
    completeWithAmount: completeWithAmount,
    openReceipt: openReceipt,
  };
})();