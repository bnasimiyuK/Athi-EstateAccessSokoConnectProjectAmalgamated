/* ============================================================
   billing.js — resident invoices, payments, self-report, and M-Pesa.

   Phone number behavior:
   - Leave the optional phone field blank to use the registered number.
   - Enter another Kenyan mobile number to receive the STK prompt there.
   - The backend must also be updated as shown below.
   ============================================================ */

"use strict";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function billingToast(message) {
  if (typeof window.toast === "function") {
    window.toast(message);
    return;
  }
  window.alert(message);
}

function invBadge(status) {
  const badges = {
    paid: '<span class="badge badge--verified">Paid</span>',
    unpaid: '<span class="badge badge--unpaid">Unpaid</span>',
    partial: '<span class="badge badge--partial">Partial</span>',
    overdue: '<span class="badge badge--overdue">Overdue</span>',
  };

  return badges[String(status || "").toLowerCase()] ||
    escapeHtml(status || "Unknown");
}

function payBadge(status) {
  const badges = {
    pending: '<span class="badge badge--unpaid">Pending verification</span>',
    verified: '<span class="badge badge--verified">Verified</span>',
    rejected: '<span class="badge badge--overdue">Rejected</span>',
  };

  return badges[String(status || "").toLowerCase()] ||
    escapeHtml(status || "Unknown");
}

function typeLabel(type) {
  return (
    {
      SERVICE: "Monthly service",
      AHEWA_EVENT: "AHEWA event",
      AHE_REG: "AHE registration",
      AHEWA_REG: "AHEWA registration",
    }[String(type || "").toUpperCase()] ||
    type ||
    "—"
  );
}

function formatMoney(value) {
  const amount = Number(value);
  return (Number.isFinite(amount) ? amount : 0).toLocaleString("en-KE");
}

async function loadSettings() {
  try {
    const settings = await Api.getBillingSettings();
    const business = document.getElementById("pb-business");
    const amount = document.getElementById("pb-amount");
    const name = document.getElementById("pb-name");

    if (business) business.textContent = settings.paybillNumber || "—";
    if (amount) {
      amount.textContent =
        "KSh " + formatMoney(settings.monthlyFee);
    }
    if (name) {
      name.textContent =
        settings.paybillAccountName || "Estate paybill account";
    }
  } catch (error) {
    console.error("[billing] Could not load billing settings:", error);
  }
}

async function loadMe() {
  try {
    const response = await Api.me();
    const me = response && response.user ? response.user : response;

    const house = document.getElementById("my-house");
    const account = document.getElementById("pb-account");

    if (house) house.textContent = me.houseNumber || "Not assigned";
    if (account) {
      account.textContent = me.houseNumber || "(assigned by admin)";
    }

    const phoneInput = document.getElementById("pay-phone");
    if (phoneInput && me.phone) {
      // Show the registered number as a helpful example, but keep the
      // optional field blank so the backend default is used unless changed.
      phoneInput.placeholder =
        "Blank uses registered number (" + me.phone + ")";
    }
  } catch (error) {
    console.error("[billing] Could not load resident details:", error);
  }
}

/* Outstanding banner and tiles. */
async function loadOutstandingBanner() {
  try {
    const state = await Api.getMyOutstanding();
    const summary = document.getElementById("billing-summary");
    const payable = Array.isArray(state.payable) ? state.payable : [];

    if (summary) {
      if (!payable.length) {
        summary.textContent = "You're fully paid up. Thank you.";
        summary.style.color = "var(--teal)";
      } else {
        const description = payable
          .map(function (item) {
            return (
              item.label +
              " (KSh " +
              formatMoney(item.amount) +
              ")"
            );
          })
          .join(" · ");

        summary.textContent =
          "You have " +
          payable.length +
          " outstanding item" +
          (payable.length === 1 ? ": " : "s: ") +
          description;

        summary.style.color =
          Number(state.overdueOutstanding || 0) > 0
            ? "var(--clay)"
            : "var(--ink-70)";
      }
    }

    const house = document.getElementById("my-house");
    if (house) {
      house.textContent = state.houseNumber || "Not assigned";
    }

    const total = Number(state.totalOutstanding || 0);
    const overdue = Number(state.overdueOutstanding || 0);
    const status = document.getElementById("my-status");
    const statusTile = document.getElementById("my-status-tile");
    const balance = document.getElementById("my-balance");
    const balanceTile = balance
      ? balance.closest(".stat-tile")
      : null;

    if (status && statusTile) {
      statusTile.className =
        "stat-tile " +
        (overdue > 0
          ? "stat-tile--danger"
          : total > 0
            ? "stat-tile--warn"
            : "stat-tile--ok");

      status.textContent =
        overdue > 0
          ? "Overdue"
          : total > 0
            ? "Outstanding"
            : "Paid up";
    }

    if (balance) balance.textContent = formatMoney(total);

    [statusTile, balanceTile].forEach(function (tile) {
      if (!tile) return;

      tile.style.cursor = total > 0 ? "pointer" : "";
      tile.title = total > 0 ? "Open M-Pesa payment options" : "";
      tile.onclick =
        total > 0
          ? function () {
              openPayModal();
            }
          : null;
    });
  } catch (error) {
    console.warn("[billing] Could not load outstanding balance:", error);
  }
}

async function pollStkStatus(checkoutRequestId, maxMs) {
  const timeoutMs = maxMs || 90000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await new Promise(function (resolve) {
      window.setTimeout(resolve, 3000);
    });

    try {
      const result = await Api.stkQuery(checkoutRequestId);
      if (result.status === "paid" || result.status === "failed") {
        return result;
      }
    } catch (error) {
      console.warn("[billing] M-Pesa status check failed:", error.message);
    }
  }

  return { status: "timeout" };
}

/*
 * Ask for an optional alternate number.
 * Returning an empty string means: use the registered number.
 */
function askForPaymentPhone() {
  const phone = window.prompt(
    "M-Pesa number to receive the payment prompt.\n" +
      "Leave blank to use your registered number:",
    ""
  );

  if (phone === null) return null;
  return phone.trim();
}

async function payInvoice(invoiceId, amount, button) {
  const originalLabel = button.innerHTML;
  const phone = askForPaymentPhone();

  if (phone === null) return;

  button.disabled = true;
  button.textContent = "Sending prompt…";

  try {
    const payload = { invoiceId: invoiceId };
    if (phone) payload.phone = phone;

    const response = await Api.payInvoice(payload);

    if (!response || !response.ok) {
      throw new Error(
        (response && response.error) || "Could not send M-Pesa prompt."
      );
    }

    button.textContent = "Waiting for PIN…";
    billingToast(
      "STK prompt sent for KSh " +
        formatMoney(amount) +
        ". Enter your M-Pesa PIN on the phone receiving the prompt."
    );

    const result = await pollStkStatus(response.checkoutRequestId);

    if (result.status === "paid") {
      billingToast("Payment received. Refreshing your billing details.");
      await Promise.all([
        loadInvoices(),
        loadPayments(),
        loadOutstandingBanner(),
      ]);
    } else if (result.status === "failed") {
      billingToast(
        "Safaricom reported this payment attempt as failed. Check your M-Pesa message before trying again."
      );
    } else {
      billingToast(
        "Still waiting for confirmation. Check the phone that received the prompt, then refresh or check again."
      );
    }
  } catch (error) {
    console.error("[billing] Invoice payment failed:", error);
    billingToast(error.message || "Could not pay this invoice.");
  } finally {
    button.disabled = false;
    button.innerHTML = originalLabel;
  }
}

async function openPayModal() {
  const modal = document.getElementById("pay-modal");
  const list = document.getElementById("pay-items-list");
  const submit = document.getElementById("pay-submit");
  const status = document.getElementById("pay-status");
  const totalLabel = document.getElementById("pay-total");

  if (!modal || !list || !submit || !status || !totalLabel) return;

  modal.style.display = "flex";
  list.innerHTML = '<div class="empty-state">Loading…</div>';
  status.hidden = true;
  submit.disabled = true;
  totalLabel.textContent = "KSh 0";

  try {
    const results = await Promise.all([
      Api.getMyOutstanding(),
      Api.me(),
    ]);

    const state = results[0] || {};
    const response = results[1] || {};
    const me = response.user || response;
    const items = (Array.isArray(state.payable) ? state.payable : [])
      .map(function (item) {
        return {
          id: String(item.type || ""),
          label: String(item.label || item.type || "Payment"),
          amount: Number(item.amount || 0),
          invoiceId: item.invoiceId || "",
        };
      })
      .filter(function (item) {
        return item.amount > 0;
      });

    if (!items.length) {
      list.innerHTML =
        '<div class="empty-state" style="padding:20px;text-align:center;">' +
        "<strong>Nothing to pay right now.</strong>" +
        '<p style="margin:8px 0 0;color:var(--ink-70);">' +
        "Your outstanding items will appear here." +
        "</p></div>";
      return;
    }

    list.innerHTML = items
      .map(function (item, index) {
        return (
          '<label style="display:flex;align-items:center;gap:10px;' +
          "padding:11px 12px;border:1px solid var(--line);" +
          'border-radius:8px;cursor:pointer;background:var(--paper);">' +
          '<input type="checkbox" data-item="' +
          escapeHtml(item.id) +
          '" data-amount="' +
          item.amount +
          '" data-invoice="' +
          escapeHtml(item.invoiceId) +
          '"' +
          (index === 0 || items.length > 1 ? " checked" : "") +
          " />" +
          '<span style="flex:1;">' +
          escapeHtml(item.label) +
          "</span>" +
          "<strong>KSh " +
          formatMoney(item.amount) +
          "</strong></label>"
        );
      })
      .join("");

    const recomputeTotal = function () {
      const checked = Array.from(
        list.querySelectorAll('input[type="checkbox"]:checked')
      );

      const total = checked.reduce(function (sum, checkbox) {
        return sum + Number(checkbox.dataset.amount || 0);
      }, 0);

      totalLabel.textContent = "KSh " + formatMoney(total);
      submit.disabled = total <= 0;
    };

    list
      .querySelectorAll('input[type="checkbox"]')
      .forEach(function (checkbox) {
        checkbox.addEventListener("change", recomputeTotal);
      });

    recomputeTotal();

    const phoneInput = document.getElementById("pay-phone");
    if (phoneInput && me.phone) {
      phoneInput.placeholder =
        "Blank uses registered number (" + me.phone + ")";
    }
  } catch (error) {
    console.error("[billing] Could not prepare payment:", error);
    list.innerHTML =
      '<div class="empty-state" style="color:var(--clay);">' +
      "Could not load payment options: " +
      escapeHtml(error.message) +
      "</div>";
  }
}

async function loadInvoices() {
  const wrap = document.getElementById("my-invoices");
  if (!wrap) return;

  wrap.innerHTML = '<div class="empty-state">Loading invoices…</div>';

  let invoices;
  try {
    invoices = await Api.getMyInvoices();
  } catch (error) {
    wrap.innerHTML =
      '<div class="empty-state" style="color:var(--clay);">' +
      "Could not load invoices: " +
      escapeHtml(error.message) +
      "</div>";
    return;
  }

  if (!Array.isArray(invoices) || !invoices.length) {
    wrap.innerHTML =
      '<div class="empty-state">No invoices yet. Admin will generate them.</div>';
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Type</th>
          <th>Month</th>
          <th>Amount due</th>
          <th>Amount paid</th>
          <th>Balance</th>
          <th>Due date</th>
          <th>Status</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        ${invoices
          .map(function (invoice) {
            const remaining = Number(invoice.balance || 0);
            const payable =
              remaining > 0 && String(invoice.status).toLowerCase() !== "paid";

            return `
              <tr>
                <td>${escapeHtml(typeLabel(invoice.type || "SERVICE"))}</td>
                <td><strong>${escapeHtml(invoice.billingMonth || "—")}</strong></td>
                <td>KSh ${formatMoney(invoice.amountDue)}</td>
                <td>KSh ${formatMoney(invoice.amountPaid)}</td>
                <td>KSh ${formatMoney(remaining)}</td>
                <td>${escapeHtml(String(invoice.dueDate || "—").slice(0, 10))}</td>
                <td>${invBadge(invoice.status)}</td>
                <td>
                  ${
                    payable
                      ? `<button class="btn btn--accent btn-pay-invoice"
                                 type="button"
                                 data-id="${escapeHtml(invoice.id)}"
                                 data-amount="${remaining}">
                           Pay KSh ${formatMoney(remaining)}
                         </button>`
                      : "—"
                  }
                </td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll(".btn-pay-invoice").forEach(function (button) {
    button.addEventListener("click", function () {
      payInvoice(
        Number(button.dataset.id),
        Number(button.dataset.amount),
        button
      );
    });
  });
}

async function loadPayments() {
  const wrap = document.getElementById("my-payments");
  if (!wrap) return;

  wrap.innerHTML = '<div class="empty-state">Loading payments…</div>';

  let payments;
  try {
    payments = await Api.getMyPayments();
  } catch (error) {
    wrap.innerHTML =
      '<div class="empty-state" style="color:var(--clay);">' +
      "Could not load payments: " +
      escapeHtml(error.message) +
      "</div>";
    return;
  }

  if (!Array.isArray(payments) || !payments.length) {
    wrap.innerHTML =
      '<div class="empty-state">No payments recorded yet.</div>';
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Purpose</th>
          <th>Amount</th>
          <th>Receipt</th>
          <th>For month</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        ${payments
          .map(function (payment) {
            return `
              <tr>
                <td>${escapeHtml(String(payment.paymentDate || "—").slice(0, 10))}</td>
                <td>${escapeHtml(typeLabel(payment.type))}</td>
                <td>KSh ${formatMoney(payment.amount)}</td>
                <td>${escapeHtml(payment.mpesaReceipt || "—")}</td>
                <td>${escapeHtml(payment.invoiceMonth || "—")}</td>
                <td>${payBadge(payment.status)}</td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (modal) modal.style.display = "none";
}

document.addEventListener("DOMContentLoaded", async function () {
  if (typeof window.requireAuth === "function" && !window.requireAuth()) {
    return;
  }

  await Promise.all([loadSettings(), loadMe()]);
  await loadOutstandingBanner();
  await Promise.all([loadInvoices(), loadPayments()]);

  const reportModal = document.getElementById("report-modal");
  const payModal = document.getElementById("pay-modal");

  const reportButton = document.getElementById("btn-report-payment");
  if (reportButton) {
    reportButton.addEventListener("click", function () {
      if (reportModal) reportModal.style.display = "flex";
      const dateInput = document.getElementById("rp-date");
      if (dateInput) {
        dateInput.value = new Date().toISOString().slice(0, 10);
      }
    });
  }

  const payButton = document.getElementById("btn-pay-now");
  if (payButton) {
    payButton.addEventListener("click", openPayModal);
  }

  const payCancel = document.getElementById("pay-cancel");
  if (payCancel) {
    payCancel.addEventListener("click", function () {
      closeModal("pay-modal");
    });
  }

  const payForm = document.getElementById("pay-form");
  if (payForm) {
    payForm.addEventListener("submit", async function (event) {
      event.preventDefault();

      const statusElement = document.getElementById("pay-status");
      const submit = document.getElementById("pay-submit");
      const checked = Array.from(
        document.querySelectorAll(
          '#pay-items-list input[type="checkbox"]:checked'
        )
      );

      if (!checked.length) {
        billingToast("Select at least one item to pay.");
        return;
      }

      const items = checked.map(function (checkbox) {
        return checkbox.dataset.item;
      });

      const eventItem = checked.find(function (checkbox) {
        return checkbox.dataset.item === "AHEWA_EVENT";
      });

      const phoneInput = document.getElementById("pay-phone");
      const phone = phoneInput ? phoneInput.value.trim() : "";

      const payload = { items: items };
      if (eventItem && eventItem.dataset.invoice) {
        payload.invoiceId = Number(eventItem.dataset.invoice);
      }
      if (phone) {
        payload.phone = phone;
      }

      submit.disabled = true;
      statusElement.hidden = false;
      statusElement.textContent = "Sending M-Pesa prompt…";

      try {
        const response = await Api.payFor(payload);

        if (!response || !response.ok) {
          throw new Error(
            (response && response.error) || "Could not send the prompt."
          );
        }

        statusElement.textContent =
          "Prompt sent. Enter your PIN on the phone receiving the prompt.";

        const result = await pollStkStatus(response.checkoutRequestId);

        if (result.status === "paid") {
          statusElement.textContent = "Payment received.";
          await Promise.all([
            loadInvoices(),
            loadPayments(),
            loadOutstandingBanner(),
          ]);
          closeModal("pay-modal");
        } else if (result.status === "failed") {
          statusElement.textContent =
            "Safaricom reported this attempt as failed. Check your M-Pesa message before trying again.";
        } else {
          statusElement.textContent =
            "Still waiting for confirmation. Check the phone that received the prompt.";
        }
      } catch (error) {
        console.error("[billing] Pay-for request failed:", error);
        statusElement.textContent =
          error.message || "Could not start the payment.";
      } finally {
        submit.disabled = false;
      }
    });
  }

  const reportCancel = document.getElementById("rp-cancel");
  if (reportCancel) {
    reportCancel.addEventListener("click", function () {
      closeModal("report-modal");
      const form = document.getElementById("report-form");
      if (form) form.reset();
    });
  }

  const reportForm = document.getElementById("report-form");
  if (reportForm) {
    reportForm.addEventListener("submit", async function (event) {
      event.preventDefault();

      const submit = document.getElementById("rp-submit");
      submit.disabled = true;
      submit.textContent = "Submitting…";

      try {
        await Api.selfReportPayment({
          amount: Number(document.getElementById("rp-amount").value),
          mpesaReceipt: document
            .getElementById("rp-receipt")
            .value.trim(),
          mpesaPhone:
            document.getElementById("rp-phone").value.trim() || null,
          paymentDate:
            document.getElementById("rp-date").value || null,
        });

        billingToast("Payment reported. Admin will verify it.");
        closeModal("report-modal");
        reportForm.reset();

        await Promise.all([loadInvoices(), loadPayments()]);
      } catch (error) {
        billingToast(error.message || "Could not report payment.");
      } finally {
        submit.disabled = false;
        submit.textContent = "Submit";
      }
    });
  }
});