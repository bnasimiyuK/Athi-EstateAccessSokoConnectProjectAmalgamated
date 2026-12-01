(function () {
  "use strict";

  const esc = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const money = (value) => {
    const amount = Number(value) || 0;
    return "KES " + amount.toLocaleString("en-KE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const dateLabel = (value) => {
    if (!value) return "-";
    const date = new Date(value);
    return Number.isNaNa(date)
      ? "-"
      : date.toLocaleString("en-KE", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
  };

  function openReceipt(r) {
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      alert("Allow pop-ups to open the receipt.");
      return;
    }

    const receiptNumber =
      "ASC-" + String(r.id).padStart(6, "0");

    printWindow.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Receipt ${esc(receiptNumber)}</title>
  <style>
    body {
      margin: 0;
      background: #eef1f5;
      color: #16233f;
      font-family: Arial, Helvetica, sans-serif;
    }

    .sheet {
      width: 210mm;
      min-height: 297mm;
      margin: 0 auto;
      padding: 18mm;
      box-sizing: border-box;
      background: #fff;
    }

    .header {
      display: flex;
      justify-content: space-between;
      border-bottom: 3px solid #16233f;
      padding-bottom: 12px;
    }

    h1 { margin: 4px 0; font-size: 26px; }
    h2 { margin: 0; font-size: 16px; }
    .muted { color: #667085; font-size: 12px; }

    .badge {
      display: inline-block;
      margin-top: 8px;
      padding: 6px 10px;
      border-radius: 999px;
      background: #e7f7ef;
      color: #157347;
      font-weight: bold;
      font-size: 12px;
    }

    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 20px;
      margin: 20px 0;
    }

    .box {
      border: 1px solid #d7dce3;
      border-radius: 8px;
      padding: 14px;
      line-height: 1.6;
      font-size: 13px;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 16px;
    }

    th, td {
      border: 1px solid #d7dce3;
      padding: 10px;
      text-align: left;
    }

    th {
      background: #f2f4f7;
      font-size: 12px;
      text-transform: uppercase;
    }

    .amount { text-align: right; white-space: nowrap; }
    .totals td { border: 0; }
    .totals td:first-child { text-align: right; }
    .total {
      font-size: 18px;
      font-weight: bold;
      border-top: 2px solid #16233f;
      padding-top: 12px;
    }

    .verified {
      border-left: 4px solid #1b6b5a;
      background: #edf7f4;
      padding: 12px 14px;
      margin-top: 20px;
      font-size: 12px;
      line-height: 1.5;
    }

    .actions {
      text-align: right;
      margin-bottom: 12px;
    }

    button {
      border: 0;
      border-radius: 6px;
      background: #16233f;
      color: #fff;
      padding: 10px 16px;
      cursor: pointer;
    }

    @media print {
      body { background: #fff; }
      .sheet { width: auto; min-height: auto; margin: 0; padding: 10mm; }
      .actions { display: none; }
    }

    @media (max-width: 800px) {
      .sheet { width: 100%; min-height: auto; padding: 16px; }
      .header, .grid { display: block; }
      .grid .box { margin-bottom: 12px; }
    }
  </style>
</head>
<body>
  <main class="sheet">
    <div class="actions">
      <button onclick="window.print()">Print / Save as PDF</button>
    </div>

    <header class="header">
      <div>
        <h1>Athi Soko Connect</h1>
        <div class="muted">Service delivery payment receipt</div>
      </div>
      <div style="text-align:right">
        <h2>${esc(receiptNumber)}</h2>
        <div class="muted">Booking #${esc(r.id)}</div>
        <span class="badge">PAID</span>
      </div>
    </header>

    <section class="grid">
      <div class="box">
        <b>CUSTOMER</b><br>
        ${esc(r.resident_name || "-")}<br>
        ${esc(r.resident_phone || "")}
      </div>

      <div class="box">
        <b>SERVICE PROVIDER</b><br>
        ${esc(r.provider_name || "-")}<br>
        ${esc(r.provider_phone || "")}<br>
        ${esc(r.provider_address || "")}
      </div>
    </section>

    <table>
      <thead>
        <tr>
          <th>Service</th>
          <th>Status</th>
          <th class="amount">Amount</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>
            ${esc(r.service || "-")}
            ${r.notes ? "<br><span class='muted'>" + esc(r.notes) + "</span>" : ""}
          </td>
          <td>Completed</td>
          <td class="amount">${esc(money(r.amount))}</td>
        </tr>
      </tbody>
    </table>

    <table class="totals">
      <tbody>
        <tr>
          <td>Subtotal</td>
          <td class="amount">${esc(money(r.amount))}</td>
        </tr>
        <tr>
          <td>Tax / VAT</td>
          <td class="amount">${esc(money(0))}</td>
        </tr>
        <tr>
          <td class="total">Total paid</td>
          <td class="amount total">${esc(money(r.amount))}</td>
        </tr>
      </tbody>
    </table>

    <section class="grid">
      <div class="box">
        <b>PAYMENT DETAILS</b><br>
        Method: M-Pesa<br>
        Reference: ${esc(r.mpesa_receipt || "-")}<br>
        Paid: ${esc(dateLabel(r.paid_at))}
      </div>

      <div class="box">
        <b>SERVICE DETAILS</b><br>
        Booking date: ${esc(dateLabel(r.job_date))}<br>
        Completed: ${esc(r.status === "completed" ? dateLabel(r.paid_at) : "-")}<br>
        Booking #${esc(r.id)}
      </div>
    </section>

    <div class="verified">
      <b>Digitally verified</b><br>
      This receipt was generated by Athi Soko Connect after M-Pesa payment
      confirmation was recorded by the system.
    </div>
  </main>
</body>
</html>`);

    printWindow.document.close();
  }

  window.openBookingReceipt = openReceipt;
})();