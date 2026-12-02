/* ============================================================
   booking-pay.js — M-Pesa payments and booking receipts

   Include after api.js and ui-kit.js, and before dashboard.js.

   Receipts are generated only from booking data returned by the
   authenticated bookings API. A receipt button is shown only
   when the backend says paymentStatus === "paid".

   UX notes:
   - Uses UiKit dialogs/toasts (falls back to alert/prompt if ui-kit.js
     is not loaded).
   - Payment shows a live progress dialog instead of a blocking alert.
   - When a payment is confirmed the page is NOT reloaded. A cancelable
     "bookingpay:paid" event is fired on document; a dashboard can listen,
     refresh its own rows and call event.preventDefault(). If nobody
     handles it, the pay button is swapped for the paid badge in place.
   ============================================================ */
(function () {
  "use strict";

  const bookingCache = new Map();

  const POLL_INTERVAL_MS = 4000;
  const POLL_WINDOW_MS = 80000;

  /* ---------- notifications / dialogs (with graceful fallbacks) ---------- */

  function notify(message, type) {
    if (window.UiKit && typeof window.UiKit.toast === "function") {
      window.UiKit.toast(message, type || "info");
      return;
    }
    window.alert(message);
  }

  async function askPhoneNumber(booking) {
    if (window.UiKit && typeof window.UiKit.askPhone === "function") {
      return window.UiKit.askPhone({
        title: "Pay with M-Pesa",
        lead:
          "Enter the Safaricom number that will receive the PIN prompt" +
          (booking && booking.amount ? " for " + money(booking.amount) + "." : "."),
        blankHint: "Leave blank to use the number on your booking.",
        confirmLabel: "Send prompt",
      });
    }

    const entered = window.prompt(
      "M-Pesa number to charge (leave blank to use your booking number):",
      ""
    );
    return entered === null ? null : entered.trim();
  }

  async function askAmount(title, label, existingAmount) {
    if (window.UiKit && typeof window.UiKit.askAmount === "function") {
      return window.UiKit.askAmount({
        title: title,
        label: label,
        initial: existingAmount || "",
        min: 1,
        max: 150000,
      });
    }

    const value = window.prompt(label, existingAmount || "");
    if (value === null) return null;

    const amount = Number(String(value).replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 150000) {
      window.alert("Enter an amount between 1 and 150,000.");
      return null;
    }

    return amount;
  }

  /* ---------- API ---------- */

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

  /* ---------- formatting helpers ---------- */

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

  /* ---------- row HTML builders ---------- */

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
          '">View receipt</button> ' +
          '<button class="btn btn--ghost btn--small" type="button" ' +
            'data-resend-receipt="' + escapeHtml(id) + '">Resend receipt</button>' +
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

  /* Vendor-side payment cell + actions for paid bookings.
     Use in the vendor dashboard row instead of the plain "PAID ..." text:
       BookingPay.vendorPaidHtml(booking)  -> returns "" if not paid */
  function vendorPaidHtml(booking) {
    if (!booking || typeof booking !== "object") return "";
    if (booking.paymentStatus !== "paid") return "";

    const id = safeBookingId(booking.id || booking._id);
    if (!id) return "";

    bookingCache.set(id, booking);

    return (
      '<div class="pay-paid-actions">' +
        '<span class="badge badge--ok">Paid ' +
        escapeHtml(money(booking.amount)) +
        (booking.mpesaReceipt
          ? " · " + escapeHtml(booking.mpesaReceipt)
          : "") +
        "</span> " +
        '<button class="btn btn--ghost btn--small" type="button" ' +
          'data-view-receipt="' + escapeHtml(id) + '">View receipt</button> ' +
        '<button class="btn btn--ghost btn--small" type="button" ' +
          'data-resend-receipt="' + escapeHtml(id) + '">Resend receipt</button>' +
      "</div>"
    );
  }

  /* Buttons only (no badge), for table Action columns where the
     Payment column already shows the paid amount. "" if not paid. */
  function receiptButtonsHtml(booking) {
    if (!booking || typeof booking !== "object") return "";
    if (booking.paymentStatus !== "paid") return "";

    const id = safeBookingId(booking.id || booking._id);
    if (!id) return "";

    bookingCache.set(id, booking);

    return (
      '<button class="btn btn--ghost btn--small" type="button" ' +
        'data-view-receipt="' + escapeHtml(id) + '">View receipt</button>' +
      '<button class="btn btn--ghost btn--small" type="button" ' +
        'data-resend-receipt="' + escapeHtml(id) + '">Resend receipt</button>'
    );
  }

  /* ---------- receipt ---------- */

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

  /* Pop-up blockers (and some Android WebViews) block window.open.
     Fall back to showing the receipt inside a dialog. */
  function showReceiptInDialog(booking) {
    const frame = document.createElement("iframe");
    frame.title = "Payment receipt";
    frame.setAttribute("sandbox", "allow-modals allow-scripts");
    frame.style.cssText =
      "width:100%;height:70vh;border:1px solid #d7dce3;border-radius:8px;background:#fff;";
    frame.srcdoc = receiptDocument(booking);

    window.UiKit.openModal({
      title: "Payment receipt",
      content: frame,
      wide: true,
      actions: [{ label: "Close", primary: true, value: null }],
    });
  }

  function openReceipt(booking) {
    if (!booking || booking.paymentStatus !== "paid") {
      notify("A receipt is available only after payment is confirmed.", "warn");
      return;
    }

    const id = safeBookingId(booking.id || booking._id);
    if (!id) {
      notify("Could not identify this booking.", "error");
      return;
    }

    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      if (window.UiKit && typeof window.UiKit.openModal === "function") {
        showReceiptInDialog(booking);
      } else {
        notify("Allow pop-ups to open the receipt.", "warn");
      }
      return;
    }

    printWindow.opener = null;
    printWindow.document.open();
    printWindow.document.write(receiptDocument(booking));
    printWindow.document.close();
  }

  /* ---------- resend receipt: report each channel honestly ---------- */

  /* The backend may return either:
       { message: "..." }
     or, preferably, per-channel results:
       { channels: { email: { ok: true }, whatsapp: { ok: false, error: "..." } } }
     Per-channel results let the UI say exactly what was and was not sent. */
  function reportResendResult(result) {
    const channels = result && typeof result.channels === "object" ? result.channels : null;

    if (!channels) {
      notify((result && result.message) || "Receipt request sent.", "success");
      return;
    }

    const labels = { email: "email", whatsapp: "WhatsApp", sms: "SMS" };
    const sent = [];
    const failed = [];

    Object.keys(channels).forEach(function (key) {
      const info = channels[key] || {};
      const label = labels[key] || key;
      if (info.ok) sent.push(label);
      else failed.push(label + (info.error ? " (" + info.error + ")" : ""));
    });

    if (sent.length && !failed.length) {
      notify("Receipt sent by " + sent.join(" and ") + ".", "success");
    } else if (sent.length) {
      notify(
        "Receipt sent by " + sent.join(" and ") + ". Not sent: " + failed.join(", ") + ".",
        "warn"
      );
    } else {
      notify("Receipt could not be sent: " + failed.join(", ") + ".", "error");
    }
  }

  /* ---------- payment progress ---------- */

  function showCheckButton(button, bookingId) {
    if (!button || !button.isConnected) return;
    button.disabled = false;
    button.textContent = "Check payment";
    button.classList.remove("btn--accent");
    button.classList.add("btn--ghost");
    button.removeAttribute("data-pay");
    button.setAttribute("data-pay-check", bookingId);
  }

  function delay(ctrl, milliseconds) {
    return new Promise(function (resolve) {
      const timer = window.setTimeout(done, milliseconds);

      function done() {
        window.clearTimeout(timer);
        ctrl.wake = null;
        resolve();
      }

      ctrl.wake = done;
    });
  }

  /* Polls the backend until paid, failed (4 reports), timeout or cancel. */
  async function poll(bookingId, ctrl) {
    let failedChecks = 0;
    ctrl.deadline = Date.now() + POLL_WINDOW_MS;

    while (!ctrl.cancelled) {
      let status = null;

      try {
        status = await call(
          "/booking-payments/" +
            encodeURIComponent(bookingId) +
            "/status",
          "GET"
        );
      } catch (error) {
        console.error("[booking-pay] status check failed:", error);
      }

      if (ctrl.cancelled) break;

      if (status) {
        if (status.paymentStatus === "paid") {
          return { state: "paid", status: status };
        }

        if (status.paymentStatus === "failed") {
          failedChecks += 1;
          if (failedChecks >= 4) return { state: "failed", status: status };
        }
      }

      if (Date.now() >= ctrl.deadline) return { state: "timeout" };

      await delay(ctrl, POLL_INTERVAL_MS);
    }

    return { state: "cancelled" };
  }

  /* Builds the progress dialog. Falls back to a no-op controller when
     ui-kit.js is not loaded (the toasts/alerts still report the outcome). */
  function createProgress(config, ctrl) {
    const noop = {
      setStatus: function () {},
      finish: function () {},
      close: function () {},
      stopTimer: function () {},
    };

    if (!window.UiKit || typeof window.UiKit.openModal !== "function") return noop;

    const h = window.UiKit.h;
    const labels = config.checkOnly
      ? ["Looking up your payment", "Confirming with Safaricom"]
      : [
          config.phone ? "Prompt sent to +" + config.phone : "Prompt sent to your phone",
          "Enter your M-Pesa PIN on the phone",
          "Confirming payment",
        ];

    const steps = labels.map(function (label, index) {
      const dot = h("span", { class: "uik-step__dot", "aria-hidden": "true" });
      const item = h("li", { class: "uik-step" }, [dot, h("span", { text: label })]);
      return { item: item, dot: dot, index: index };
    });

    const stepList = h("ol", { class: "uik-steps" }, steps.map(function (s) { return s.item; }));
    const status = h("p", { class: "uik-status", role: "status", "aria-live": "polite" });
    const content = h("div", {}, [
      config.amount ? h("p", { text: "Amount: " + config.amount }) : null,
      stepList,
      status,
    ]);

    function setStep(activeIndex, failed) {
      steps.forEach(function (s) {
        s.item.className = "uik-step";
        s.dot.textContent = "";
        if (s.index < activeIndex) {
          s.item.classList.add("is-done");
          s.dot.textContent = "\u2713";
        } else if (s.index === activeIndex) {
          if (failed) {
            s.item.classList.add("is-failed");
            s.dot.textContent = "!";
          } else {
            s.item.classList.add("is-active");
          }
        }
      });
    }

    function setStatus(text, tone) {
      status.textContent = text;
      status.className = "uik-status" + (tone ? " uik-status--" + tone : "");
    }

    // Step 0 (prompt sent / lookup) is already done; step 1 is what we wait on.
    const waitingStep = 1;
    setStep(waitingStep, false);

    let timer = null;

    function tick() {
      const remaining = Math.max(0, Math.ceil(((ctrl.deadline || 0) - Date.now()) / 1000));
      setStatus(
        (config.checkOnly ? "Checking payment status\u2026 " : "Waiting for you to enter your PIN\u2026 ") +
          remaining + "s left. You can close this and check again later.",
        ""
      );
    }

    setStatus("Starting\u2026", "");
    timer = window.setInterval(tick, 1000);

    const modal = window.UiKit.openModal({
      title: config.title,
      content: content,
      actions: [
        {
          label: "Check now",
          onClick: function () {
            if (ctrl.wake) ctrl.wake();
            return false;
          },
        },
        { label: "Close", primary: true, value: null },
      ],
      onClose: function () {
        window.clearInterval(timer);
        ctrl.cancelled = true;
        if (ctrl.wake) ctrl.wake();
      },
    });

    return {
      setStatus: setStatus,
      stopTimer: function () { window.clearInterval(timer); },
      close: function () { modal.close(null); },
      finish: function (outcome) {
        window.clearInterval(timer);

        if (outcome.tone === "ok") {
          setStep(steps.length, false);
        } else {
          setStep(waitingStep, outcome.tone === "error");
        }

        setStatus(outcome.message, outcome.tone);

        const actions = [];
        if (outcome.receiptBooking) {
          actions.push({
            label: "View receipt",
            onClick: function () {
              openReceipt(outcome.receiptBooking);
              return false;
            },
          });
        }
        actions.push({ label: "Done", primary: true, value: null });
        modal.setActions(actions);

        const primary = modal.foot.querySelector(".uik-btn--primary");
        if (primary) primary.focus();
      },
    };
  }

  /* Swap the button for the paid state without reloading the page. */
  function markPaid(bookingId, button, status) {
    const previous = bookingCache.get(bookingId) || { id: Number(bookingId) };

    const updated = Object.assign({}, previous, {
      paymentStatus: "paid",
      mpesaReceipt: (status && status.receipt) || previous.mpesaReceipt || "",
      paidAt: (status && status.paidAt) || previous.paidAt || new Date().toISOString(),
    });

    bookingCache.set(bookingId, updated);

    const event = new CustomEvent("bookingpay:paid", {
      cancelable: true,
      detail: { bookingId: bookingId, booking: updated, status: status },
    });

    // dispatchEvent returns false when a listener called preventDefault(),
    // meaning the dashboard refreshed its own rows.
    const handledByDashboard = !document.dispatchEvent(event);

    if (!handledByDashboard && button && button.isConnected) {
      button.outerHTML = buttonHtml(updated);
    }

    return updated;
  }

  async function watchPayment(bookingId, button, options) {
    const opts = options || {};
    const booking = bookingCache.get(bookingId) || {};
    const ctrl = { cancelled: false, wake: null, deadline: Date.now() + POLL_WINDOW_MS };

    const progress = createProgress(
      {
        title: opts.checkOnly ? "Checking payment" : "Pay with M-Pesa",
        amount: booking.amount ? money(booking.amount) : "",
        phone: opts.phone || "",
        checkOnly: Boolean(opts.checkOnly),
      },
      ctrl
    );

    if (button) {
      button.disabled = true;
      button.textContent = opts.checkOnly ? "Checking\u2026" : "Waiting for PIN\u2026";
    }

    const outcome = await poll(bookingId, ctrl);
    progress.stopTimer();

    if (outcome.state === "paid") {
      const status = outcome.status || {};
      const updated = markPaid(bookingId, button, status);

      progress.finish({
        tone: "ok",
        message:
          "Payment confirmed." +
          (status.receipt
            ? " M-Pesa receipt: " + status.receipt + "."
            : " Check your M-Pesa message for the receipt."),
        receiptBooking: updated,
      });
      notify("Payment confirmed.", "success");
      return;
    }

    showCheckButton(button, bookingId);

    if (outcome.state === "failed") {
      progress.finish({
        tone: "error",
        message:
          "Safaricom reported this attempt as failed. If you received an M-Pesa " +
          'confirmation message, do not pay again yet. Press "Check payment" ' +
          "or verify the receipt with your M-Pesa statement.",
      });
      return;
    }

    if (outcome.state === "timeout") {
      progress.finish({
        tone: "warn",
        message:
          "We have not received a confirmation yet. If you entered your PIN, " +
          'wait a minute and press "Check payment". Do not pay again until you have checked.',
      });
      return;
    }

    // cancelled: the user closed the dialog
    progress.close();
    notify('Stopped waiting. Press "Check payment" to look again.', "info");
  }

  /* ---------- event wiring ---------- */

  function bind(root) {
    (root || document).addEventListener("click", async function (event) {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;

      const receiptButton = target.closest("[data-view-receipt]");
      if (receiptButton) {
        const bookingId = safeBookingId(receiptButton.dataset.viewReceipt);
        const booking = bookingCache.get(bookingId);

        if (!booking) {
          notify(
            "Booking details are no longer available on this page. Reload and try again.",
            "warn"
          );
          return;
        }

        openReceipt(booking);
        return;
      }

      const resendButton = target.closest("[data-resend-receipt]");
      if (resendButton) {
        const bookingId = safeBookingId(resendButton.dataset.resendReceipt);
        if (!bookingId) return;

        const originalText = resendButton.textContent;
        resendButton.disabled = true;
        resendButton.textContent = "Sending\u2026";

        try {
          const result = await call(
            "/booking-payments/" +
              encodeURIComponent(bookingId) +
              "/receipt/send",
            "POST",
            {}
          );
          reportResendResult(result);
        } catch (error) {
          console.error("[booking-pay] resend receipt failed:", error);
          notify(error.message || "Could not send the receipt.", "error");
        } finally {
          resendButton.disabled = false;
          resendButton.textContent = originalText;
        }
        return;
      }

      const payButton = target.closest("[data-pay]");
      const checkButton = target.closest("[data-pay-check]");

      if (!payButton && !checkButton) return;

      const activeButton = payButton || checkButton;
      const originalHtml = activeButton.innerHTML;

      try {
        if (payButton) {
          const bookingId = safeBookingId(payButton.dataset.pay);
          if (!bookingId) throw new Error("Invalid booking ID.");

          const booking = bookingCache.get(bookingId) || {};
          const phone = await askPhoneNumber(booking);

          if (phone === null) return;

          payButton.disabled = true;
          payButton.textContent = "Sending prompt\u2026";

          await call(
            "/booking-payments/" +
              encodeURIComponent(bookingId) +
              "/pay",
            "POST",
            phone ? { phone: phone } : {}
          );

          await watchPayment(bookingId, payButton, {
            phone: /^254\d{9}$/.test(phone) ? phone : "",
          });
          return;
        }

        const bookingId = safeBookingId(checkButton.dataset.payCheck);
        if (!bookingId) throw new Error("Invalid booking ID.");

        await watchPayment(bookingId, checkButton, { checkOnly: true });
      } catch (error) {
        console.error("[booking-pay] payment request failed:", error);
        notify(error.message || "The payment request failed.", "error");

        if (activeButton.isConnected) {
          activeButton.disabled = false;
          activeButton.innerHTML = originalHtml;
        }
      }
    });
  }

  /* ---------- vendor amount entry ---------- */

  async function confirmWithAmount(bookingId, existingAmount) {
    const id = safeBookingId(bookingId);
    if (!id) throw new Error("Invalid booking ID.");

    const amount = await askAmount(
      "Confirm booking and quote",
      "Amount you will charge for this job (KES)",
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
      "Complete job",
      "Final amount for this job (KES)",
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
    vendorPaidHtml: vendorPaidHtml,
    receiptButtonsHtml: receiptButtonsHtml,
    bind: bind,
    confirmWithAmount: confirmWithAmount,
    completeWithAmount: completeWithAmount,
    openReceipt: openReceipt,
  };
})();