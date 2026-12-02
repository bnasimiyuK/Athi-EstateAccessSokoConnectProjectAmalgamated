/* ============================================================
   billing.js — resident invoices, payments, self-report, and M-Pesa.
   ============================================================ */

"use strict";

const BILLING_PHONE_KEY = "billing:lastMpesaPhone";
const BILLING_POLL_INTERVAL_MS = 3000;
const BILLING_POLL_TIMEOUT_MS = 90000;

let billingRegisteredPhone = "";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function billingToast(message, type) {
  if (typeof window.toast === "function") {
    window.toast(message);
    return;
  }

  const region = document.getElementById("billing-toast-region");
  if (!region) {
    console.warn("[billing]", message);
    return;
  }

  const toast = document.createElement("div");
  toast.className = "billing-toast" + (type === "error" ? " billing-toast--error" : type === "success" ? " billing-toast--success" : "");
  toast.textContent = String(message);
  region.appendChild(toast);

  window.setTimeout(function () {
    toast.remove();
  }, 5000);
}

function normalizeKenyanPhone(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";

  if (digits.startsWith("0")) digits = "254" + digits.slice(1);
  else if (digits.startsWith("7") || digits.startsWith("1")) digits = "254" + digits;

  if (!/^254[17]\d{8}$/.test(digits)) return null;
  return digits;
}

function readRememberedPhone() {
  try {
    return normalizeKenyanPhone(localStorage.getItem(BILLING_PHONE_KEY) || "") || "";
  } catch (_) {
    return "";
  }
}

function rememberPhone(phone) {
  if (!phone) return;
  try {
    localStorage.setItem(BILLING_PHONE_KEY, phone);
  } catch (_) {
    // Storage can be unavailable in private browsing; payment can still proceed.
  }
}

function invBadge(status) {
  const badges = {
    paid: '<span class="badge badge--verified">Paid</span>',
    unpaid: '<span class="badge badge--unpaid">Unpaid</span>',
    partial: '<span class="badge badge--partial">Partial</span>',
    overdue: '<span class="badge badge--overdue">Overdue</span>',
  };
  return badges[String(status || "").toLowerCase()] || escapeHtml(status || "Unknown");
}

function payBadge(status) {
  const badges = {
    pending: '<span class="badge badge--unpaid">Pending verification</span>',
    verified: '<span class="badge badge--verified">Verified</span>',
    rejected: '<span class="badge badge--overdue">Rejected</span>',
  };
  return badges[String(status || "").toLowerCase()] || escapeHtml(status || "Unknown");
}

function typeLabel(type) {
  return ({
    SERVICE: "Monthly service",
    AHEWA_EVENT: "AHEWA event",
    AHE_REG: "AHE registration",
    AHEWA_REG: "AHEWA registration",
  }[String(type || "").toUpperCase()] || type || "—");
}

function formatMoney(value) {
  const amount = Number(value);
  return (Number.isFinite(amount) ? amount : 0).toLocaleString("en-KE");
}

function setModalOpen(modal, open) {
  if (!modal) return;
  modal.classList.toggle("is-open", open);
  modal.setAttribute("aria-hidden", open ? "false" : "true");
}

async function loadSettings() {
  try {
    const settings = await Api.getBillingSettings();
    const business = document.getElementById("pb-business");
    const amount = document.getElementById("pb-amount");
    const name = document.getElementById("pb-name");

    if (business) business.textContent = settings.paybillNumber || "—";
    if (amount) amount.textContent = "KSh " + formatMoney(settings.monthlyFee);
    if (name) name.textContent = settings.paybillAccountName || "Estate paybill account";
  } catch (error) {
    console.error("[billing] Could not load billing settings:", error);
  }
}

async function loadMe() {
  try {
    const response = await Api.me();
    const me = response && response.user ? response.user : response;
    billingRegisteredPhone = normalizeKenyanPhone(me.phone || "") || "";

    const house = document.getElementById("my-house");
    const account = document.getElementById("pb-account");

    if (house) house.textContent = me.houseNumber || "Not assigned";
    if (account) account.textContent = me.houseNumber || "(assigned by admin)";

    const phoneInput = document.getElementById("pay-phone");
    if (phoneInput && billingRegisteredPhone) {
      phoneInput.placeholder = "Blank uses registered number (" + me.phone + ")";
    }
  } catch (error) {
    console.error("[billing] Could not load resident details:", error);
  }
}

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
        const description = payable.map(function (item) {
          return item.label + " (KSh " + formatMoney(item.amount) + ")";
        }).join(" · ");

        summary.textContent = "You have " + payable.length + " outstanding item" +
          (payable.length === 1 ? ": " : "s: ") + description;
        summary.style.color = Number(state.overdueOutstanding || 0) > 0 ? "var(--clay)" : "var(--ink-70)";
      }
    }

    const house = document.getElementById("my-house");
    if (house) house.textContent = state.houseNumber || "Not assigned";

    const total = Number(state.totalOutstanding || 0);
    const overdue = Number(state.overdueOutstanding || 0);
    const status = document.getElementById("my-status");
    const statusTile = document.getElementById("my-status-tile");
    const balance = document.getElementById("my-balance");
    const balanceTile = balance ? balance.closest(".stat-tile") : null;

    if (status && statusTile) {
      statusTile.className = "stat-tile " +
        (overdue > 0 ? "stat-tile--danger" : total > 0 ? "stat-tile--warn" : "stat-tile--ok");
      status.textContent = overdue > 0 ? "Overdue" : total > 0 ? "Outstanding" : "Paid up";
    }

    if (balance) balance.textContent = formatMoney(total);

    [statusTile, balanceTile].forEach(function (tile) {
      if (!tile) return;
      tile.style.cursor = total > 0 ? "pointer" : "";
      tile.title = total > 0 ? "Open M-Pesa payment options" : "";
      tile.onclick = total > 0 ? function () { openPayModal(); } : null;
    });
  } catch (error) {
    console.warn("[billing] Could not load outstanding balance:", error);
  }
}

function waitForStkStatus(checkoutRequestId, options) {
  const settings = options || {};
  const statusElement = settings.statusElement;
  const actionsElement = settings.actionsElement;
  const checkButton = settings.checkButton;
  const stopButton = settings.stopButton;
  const timeoutMs = settings.timeoutMs || BILLING_POLL_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  return new Promise(function (resolve) {
    let finished = false;
    let checking = false;
    let forceCheck = false;
    let stopped = false;
    let timerId = null;

    function finish(result) {
      if (finished) return;
      finished = true;
      if (timerId) window.clearTimeout(timerId);
      if (checkButton) checkButton.removeEventListener("click", onCheck);
      if (stopButton) stopButton.removeEventListener("click", onStop);
      if (actionsElement) actionsElement.hidden = true;
      resolve(result);
    }

    function onCheck() {
      forceCheck = true;
      if (statusElement) statusElement.textContent = "Checking payment status…";
    }

    function onStop() {
      stopped = true;
      finish({ status: "pending", stopped: true });
    }

    if (checkButton) checkButton.addEventListener("click", onCheck);
    if (stopButton) stopButton.addEventListener("click", onStop);
    if (actionsElement) actionsElement.hidden = false;

    async function poll() {
      if (finished || stopped) return;

      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        finish({ status: "timeout" });
        return;
      }

      if (statusElement) {
        const seconds = Math.ceil(remainingMs / 1000);
        statusElement.textContent = "Confirming payment… You can check again or stop waiting. " +
          "Waiting up to " + seconds + " seconds. If still pending, do not pay again; check this payment later.";
      }

      if (!forceCheck && checking) {
        timerId = window.setTimeout(poll, 500);
        return;
      }

      forceCheck = false;
      checking = true;

      try {
        const result = await Api.stkQuery(checkoutRequestId);
        if (result && (result.status === "paid" || result.status === "failed")) {
          finish(result);
          return;
        }
      } catch (error) {
        console.warn("[billing] M-Pesa status check failed:", error.message);
      } finally {
        checking = false;
      }

      if (!finished && !stopped) {
        timerId = window.setTimeout(poll, BILLING_POLL_INTERVAL_MS);
      }
    }

    poll();
  });
}

function updatePhoneValidation(input, help) {
  if (!input || !help) return false;

  const value = input.value.trim();
  if (!value) {
    input.removeAttribute("aria-invalid");
    help.textContent = "Use a number beginning 07, 01, or 254.";
    help.classList.remove("is-error", "is-valid");
    return true;
  }

  const normalized = normalizeKenyanPhone(value);
  if (normalized) {
    input.setAttribute("aria-invalid", "false");
    help.textContent = "Valid number. It will be sent as " + normalized + ".";
    help.classList.remove("is-error");
    help.classList.add("is-valid");
    return true;
  }

  input.setAttribute("aria-invalid", "true");
  help.textContent = "Enter a valid Kenyan number, for example 0712345678 or 254712345678.";
  help.classList.remove("is-valid");
  help.classList.add("is-error");
  return false;
}

function askForPaymentPhone() {
  return new Promise(function (resolve) {
    const modal = document.getElementById("phone-modal");
    const form = document.getElementById("phone-form");
    const input = document.getElementById("phone-modal-input");
    const help = document.getElementById("phone-modal-help");
    const cancel = document.getElementById("phone-modal-cancel");

    if (!modal || !form || !input || !help || !cancel) {
      resolve(null);
      return;
    }

    const remembered = readRememberedPhone();
    const initialPhone = remembered || billingRegisteredPhone;
    input.value = initialPhone || "";
    input.removeAttribute("aria-invalid");
    help.textContent = initialPhone
      ? "Using " + initialPhone + ". You can change this number."
      : "Use a number beginning 07, 01, or 254.";
    help.classList.remove("is-error", "is-valid");

    setModalOpen(modal, true);
    window.setTimeout(function () { input.focus(); }, 0);

    let settled = false;

    function cleanup(value) {
      if (settled) return;
      settled = true;
      form.removeEventListener("submit", onSubmit);
      cancel.removeEventListener("click", onCancel);
      input.removeEventListener("input", onInput);
      modal.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKeyDown);
      setModalOpen(modal, false);
      resolve(value);
    }

    function onInput() {
      updatePhoneValidation(input, help);
    }

    function onSubmit(event) {
      event.preventDefault();
      const entered = input.value.trim();
      const normalized = normalizeKenyanPhone(entered);

      if (normalized === null || (!normalized && !billingRegisteredPhone)) {
        updatePhoneValidation(input, help);
        if (!entered && !billingRegisteredPhone) {
          help.textContent = "Enter a phone number; no registered number is available.";
          help.classList.add("is-error");
        }
        input.focus();
        return;
      }

      const phone = normalized || billingRegisteredPhone;
      rememberPhone(phone);
      cleanup(phone);
    }

    function onCancel() {
      cleanup(null);
    }

    function onBackdrop(event) {
      if (event.target === modal) onCancel();
    }

    function onKeyDown(event) {
      if (event.key === "Escape") onCancel();
    }

    form.addEventListener("submit", onSubmit);
    cancel.addEventListener("click", onCancel);
    input.addEventListener("input", onInput);
    modal.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKeyDown);
  });
}

function addInvoiceStatusElement(button) {
  const cell = button.closest("td");
  if (!cell) return null;

  let status = cell.querySelector(".billing-invoice-status");
  if (!status) {
    status = document.createElement("div");
    status.className = "billing-invoice-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    cell.appendChild(status);
  }
  return status;
}

async function monitorInvoicePayment(button, checkoutRequestId, amount, statusElement) {
  button.disabled = true;
  button.textContent = "Waiting for payment…";

  const result = await waitForStkStatus(checkoutRequestId, {
    statusElement: statusElement,
    actionsElement: null,
    timeoutMs: BILLING_POLL_TIMEOUT_MS,
  });

  if (result.status === "paid") {
    statusElement.textContent = "Payment received. Updating your billing details…";
    statusElement.classList.remove("is-pending", "is-error");
    statusElement.classList.add("is-success");
    billingToast("Payment received for KSh " + formatMoney(amount) + ".", "success");
    await Promise.all([loadInvoices(), loadPayments(), loadOutstandingBanner()]);
    return;
  }

  if (result.status === "failed") {
    statusElement.textContent = "Safaricom reported this payment attempt as failed. Check your M-Pesa message before trying again.";
    statusElement.classList.remove("is-pending", "is-success");
    statusElement.classList.add("is-error");
    delete button.dataset.checkoutRequestId;
    button.disabled = false;
    button.textContent = "Try payment again — KSh " + formatMoney(amount);
    return;
  }

  statusElement.textContent = "Payment is still pending. Do not pay again. Use “Check payment” to check this same request.";
  statusElement.classList.add("is-pending");
  button.disabled = false;
  button.textContent = "Check payment status";
  button.dataset.checkoutRequestId = checkoutRequestId;
}

async function payInvoice(invoiceId, amount, button) {
  const statusElement = addInvoiceStatusElement(button);

  // A pending checkout is checked again; never create a second prompt from this button.
  if (button.dataset.checkoutRequestId) {
    await monitorInvoicePayment(button, button.dataset.checkoutRequestId, amount, statusElement);
    return;
  }

  const phone = await askForPaymentPhone();
  if (phone === null) return;

  const originalLabel = button.textContent;
  button.disabled = true;
  button.textContent = "Sending prompt…";
  if (statusElement) {
    statusElement.textContent = "Sending M-Pesa prompt…";
    statusElement.classList.remove("is-error", "is-success");
  }

  try {
    const response = await Api.payInvoice({ invoiceId: invoiceId, phone: phone || null });
    if (!response || !response.ok || !response.checkoutRequestId) {
      throw new Error((response && response.error) || "Could not send M-Pesa prompt.");
    }

    button.dataset.checkoutRequestId = response.checkoutRequestId;
    billingToast("M-Pesa prompt sent for KSh " + formatMoney(amount) + ". Enter your PIN on the phone receiving the prompt.");
    await monitorInvoicePayment(button, response.checkoutRequestId, amount, statusElement);
  } catch (error) {
    console.error("[billing] Invoice payment failed:", error);
    billingToast(error.message || "Could not pay this invoice.", "error");
    if (statusElement) {
      statusElement.textContent = error.message || "Could not start the payment.";
      statusElement.classList.add("is-error");
    }
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

async function openPayModal() {
  const modal = document.getElementById("pay-modal");
  const list = document.getElementById("pay-items-list");
  const submit = document.getElementById("pay-submit");
  const status = document.getElementById("pay-status");
  const totalLabel = document.getElementById("pay-total");
  const phoneInput = document.getElementById("pay-phone");
  const phoneHelp = document.getElementById("pay-phone-help");

  if (!modal || !list || !submit || !status || !totalLabel) return;

  setModalOpen(modal, true);
  list.innerHTML = '<div class="empty-state">Loading…</div>';
  status.hidden = true;
  submit.disabled = true;
  totalLabel.textContent = "KSh 0";

  if (phoneInput) {
    phoneInput.value = readRememberedPhone();
    if (phoneInput.value) updatePhoneValidation(phoneInput, phoneHelp);
  }

  try {
    const results = await Promise.all([Api.getMyOutstanding(), Api.me()]);
    const state = results[0] || {};
    const response = results[1] || {};
    const me = response.user || response;

    const items = (Array.isArray(state.payable) ? state.payable : [])
      .map(function (item) {
        const uniqueId = item.invoiceId ? item.type + "-" + item.invoiceId : item.type;
        return {
          id: String(uniqueId),
          type: String(item.type || ""),
          label: String(item.label || item.type || "Payment"),
          amount: Number(item.amount || 0),
          invoiceId: item.invoiceId || "",
        };
      })
      .filter(function (item) { return item.amount > 0; });

    if (!items.length) {
      list.innerHTML = '<div class="empty-state" style="padding:20px;text-align:center;"><strong>Nothing to pay right now.</strong><p style="margin:8px 0 0;color:var(--ink-70);">Your outstanding items will appear here.</p></div>';
      return;
    }

    list.innerHTML = items.map(function (item, index) {
      return '<label style="display:flex;align-items:center;gap:10px;padding:11px 12px;border:1px solid var(--line);border-radius:8px;cursor:pointer;background:var(--paper);">' +
        '<input type="checkbox" data-item="' + escapeHtml(item.id) +
        '" data-amount="' + item.amount +
        '" data-invoice="' + escapeHtml(item.invoiceId) + '"' +
        (index === 0 || items.length > 1 ? " checked" : "") + " />" +
        '<span style="flex:1;">' + escapeHtml(item.label) + "</span>" +
        "<strong>KSh " + formatMoney(item.amount) + "</strong></label>";
    }).join("");

    function recomputeTotal() {
      const checked = Array.from(list.querySelectorAll('input[type="checkbox"]:checked'));
      const total = checked.reduce(function (sum, checkbox) {
        return sum + Number(checkbox.dataset.amount || 0);
      }, 0);
      totalLabel.textContent = "KSh " + formatMoney(total);
      submit.disabled = total <= 0;
    }

    list.querySelectorAll('input[type="checkbox"]').forEach(function (checkbox) {
      checkbox.addEventListener("change", recomputeTotal);
    });
    recomputeTotal();

    if (phoneInput && me.phone) {
      phoneInput.placeholder = "Blank uses registered number (" + me.phone + ")";
    }
  } catch (error) {
    console.error("[billing] Could not prepare payment:", error);
    list.innerHTML = '<div class="empty-state" style="color:var(--clay);">Could not load payment options: ' +
      escapeHtml(error.message) + "</div>";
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
    wrap.innerHTML = '<div class="empty-state" style="color:var(--clay);">Could not load invoices: ' +
      escapeHtml(error.message) + "</div>";
    return;
  }

  if (!Array.isArray(invoices) || !invoices.length) {
    wrap.innerHTML = '<div class="empty-state">No invoices yet. Admin will generate them.</div>';
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr><th>Type</th><th>Month</th><th>Amount due</th><th>Amount paid</th><th>Balance</th><th>Due date</th><th>Status</th><th>Action</th></tr>
      </thead>
      <tbody>
        ${invoices.map(function (invoice) {
          const due = Number(invoice.amountDue || 0);
          const paid = Number(invoice.amountPaid || 0);
          const remaining = due - paid;

          let actualStatus = String(invoice.status || "unpaid").toLowerCase();
          if (remaining > 0) actualStatus = paid > 0 ? "partial" : "unpaid";
          else if (remaining <= 0 && due > 0) actualStatus = "paid";

          const payable = remaining > 0;

          return `
            <tr>
              <td>${escapeHtml(typeLabel(invoice.type || "SERVICE"))}</td>
              <td><strong>${escapeHtml(invoice.billingMonth || "—")}</strong></td>
              <td>KSh ${formatMoney(due)}</td>
              <td>KSh ${formatMoney(paid)}</td>
              <td>KSh ${formatMoney(remaining)}</td>
              <td>${escapeHtml(String(invoice.dueDate || "—").slice(0, 10))}</td>
              <td>${invBadge(actualStatus)}</td>
              <td>
                ${payable
                  ? `<button class="btn btn--accent btn-pay-invoice" type="button" data-id="${escapeHtml(invoice.id)}" data-amount="${remaining}">Pay KSh ${formatMoney(remaining)}</button>`
                  : "—"}
              </td>
            </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll(".btn-pay-invoice").forEach(function (button) {
    button.addEventListener("click", function () {
      payInvoice(Number(button.dataset.id), Number(button.dataset.amount), button);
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
    wrap.innerHTML = '<div class="empty-state" style="color:var(--clay);">Could not load payments: ' +
      escapeHtml(error.message) + "</div>";
    return;
  }

  if (!Array.isArray(payments) || !payments.length) {
    wrap.innerHTML = '<div class="empty-state">No payments recorded yet.</div>';
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr><th>Date</th><th>Purpose</th><th>Amount</th><th>Receipt</th><th>For month</th><th>Status</th></tr>
      </thead>
      <tbody>
        ${payments.map(function (payment) {
          return `
            <tr>
              <td>${escapeHtml(String(payment.paymentDate || "—").slice(0, 10))}</td>
              <td>${escapeHtml(typeLabel(payment.type))}</td>
              <td>KSh ${formatMoney(payment.amount)}</td>
              <td>${escapeHtml(payment.mpesaReceipt || "—")}</td>
              <td>${escapeHtml(payment.invoiceMonth || "—")}</td>
              <td>${payBadge(payment.status)}</td>
            </tr>`;
        }).join("")}
      </tbody>
    </table>
  `;
}

function closeModal(id) {
  setModalOpen(document.getElementById(id), false);
}

function setupPaymentWaitActions() {
  const checkButton = document.getElementById("pay-check-status");
  const stopButton = document.getElementById("pay-stop-waiting");
  const actions = document.getElementById("pay-wait-actions");

  return { checkButton: checkButton, stopButton: stopButton, actionsElement: actions };
}

document.addEventListener("DOMContentLoaded", async function () {
  if (typeof window.requireAuth === "function" && !window.requireAuth()) return;

  await Promise.all([loadSettings(), loadMe()]);
  await loadOutstandingBanner();
  await Promise.all([loadInvoices(), loadPayments()]);

  const reportModal = document.getElementById("report-modal");
  const reportButton = document.getElementById("btn-report-payment");

  if (reportButton) {
    reportButton.addEventListener("click", function () {
      setModalOpen(reportModal, true);
      const dateInput = document.getElementById("rp-date");
      if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
    });
  }

  const payButton = document.getElementById("btn-pay-now");
  if (payButton) payButton.addEventListener("click", openPayModal);

  const payCancel = document.getElementById("pay-cancel");
  if (payCancel) payCancel.addEventListener("click", function () { closeModal("pay-modal"); });

  const phoneInput = document.getElementById("pay-phone");
  const phoneHelp = document.getElementById("pay-phone-help");
  if (phoneInput) {
    phoneInput.addEventListener("input", function () {
      updatePhoneValidation(phoneInput, phoneHelp);
    });
  }

  const payForm = document.getElementById("pay-form");
  if (payForm) {
    payForm.addEventListener("submit", async function (event) {
      event.preventDefault();

      const statusElement = document.getElementById("pay-status");
      const submit = document.getElementById("pay-submit");
      const waitActions = setupPaymentWaitActions();
      const checked = Array.from(document.querySelectorAll('#pay-items-list input[type="checkbox"]:checked'));

      if (!checked.length) {
        billingToast("Select at least one item to pay.", "error");
        return;
      }

      const enteredPhone = phoneInput ? phoneInput.value.trim() : "";
      const normalizedPhone = normalizeKenyanPhone(enteredPhone);

      if (normalizedPhone === null) {
        statusElement.hidden = false;
        statusElement.textContent = "Enter a valid Kenyan mobile number, for example 0712345678 or 254712345678.";
        if (phoneInput) phoneInput.focus();
        return;
      }

      const phone = normalizedPhone || billingRegisteredPhone || null;
      if (!phone) {
        statusElement.hidden = false;
        statusElement.textContent = "Enter a valid Kenyan phone number to receive the M-Pesa prompt.";
        if (phoneInput) phoneInput.focus();
        return;
      }

      rememberPhone(phone);

      // Store a pending checkout so later clicks check it instead of sending a duplicate prompt.
      let checkoutRequestId = payForm.dataset.checkoutRequestId || "";

      submit.disabled = true;
      statusElement.hidden = false;
      statusElement.className = "billing-pay-status is-pending";

      try {
        if (!checkoutRequestId) {
          const items = checked.map(function (checkbox) {
            return checkbox.dataset.item.split("-")[0];
          });

          const eventItem = checked.find(function (checkbox) {
            return checkbox.dataset.item.startsWith("AHEWA_EVENT");
          });

          const payload = { items: items, phone: phone };
          if (eventItem && eventItem.dataset.invoice) {
            payload.invoiceId = Number(eventItem.dataset.invoice);
          }

          statusElement.textContent = "Sending M-Pesa prompt to " + phone + "…";
          const response = await Api.payFor(payload);

          if (!response || !response.ok || !response.checkoutRequestId) {
            throw new Error((response && response.error) || "Could not send the prompt.");
          }

          checkoutRequestId = response.checkoutRequestId;
          payForm.dataset.checkoutRequestId = checkoutRequestId;
          billingToast("Prompt sent. Enter your PIN on the phone receiving the prompt.");
        }

        submit.textContent = "Checking payment…";
        const result = await waitForStkStatus(checkoutRequestId, {
          statusElement: statusElement,
          actionsElement: waitActions.actionsElement,
          checkButton: waitActions.checkButton,
          stopButton: waitActions.stopButton,
        });

        if (result.status === "paid") {
          statusElement.textContent = "Payment received. Updating your billing details…";
          statusElement.className = "billing-pay-status is-success";
          delete payForm.dataset.checkoutRequestId;
          billingToast("Payment received.", "success");
          await Promise.all([loadInvoices(), loadPayments(), loadOutstandingBanner()]);
          closeModal("pay-modal");
        } else if (result.status === "failed") {
          statusElement.textContent = "Safaricom reported this attempt as failed. Check your M-Pesa message before trying again.";
          statusElement.className = "billing-pay-status is-error";
          delete payForm.dataset.checkoutRequestId;
          billingToast("M-Pesa reported that the payment failed.", "error");
        } else {
          statusElement.textContent = "Payment is still pending. Do not send another payment. Use “Check payment” to check this same request.";
          statusElement.className = "billing-pay-status is-pending";
        }
      } catch (error) {
        console.error("[billing] Pay-for request failed:", error);
        statusElement.textContent = error.message || "Could not start the payment.";
        statusElement.className = "billing-pay-status is-error";
        billingToast(error.message || "Could not start the payment.", "error");
      } finally {
        submit.disabled = false;
        submit.textContent = payForm.dataset.checkoutRequestId ? "Check payment status" : "Send STK push";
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
          mpesaReceipt: document.getElementById("rp-receipt").value.trim(),
          mpesaPhone: document.getElementById("rp-phone").value.trim() || null,
          paymentDate: document.getElementById("rp-date").value || null,
        });

        billingToast("Payment reported. Admin will verify it.", "success");
        closeModal("report-modal");
        reportForm.reset();
        await Promise.all([loadInvoices(), loadPayments()]);
      } catch (error) {
        billingToast(error.message || "Could not report payment.", "error");
      } finally {
        submit.disabled = false;
        submit.textContent = "Submit";
      }
    });
  }

  [reportModal, document.getElementById("pay-modal"), document.getElementById("phone-modal")]
    .filter(Boolean)
    .forEach(function (modal) {
      modal.addEventListener("click", function (event) {
        if (event.target === modal) closeModal(modal.id);
      });
    });

  const phoneForm = document.getElementById("phone-form");
  const phoneModal = document.getElementById("phone-modal");
  const phoneModalInput = document.getElementById("phone-modal-input");
  const phoneModalHelp = document.getElementById("phone-modal-help");
  const phoneModalCancel = document.getElementById("phone-modal-cancel");

  if (phoneForm && phoneModalInput && phoneModalHelp) {
    phoneModalInput.addEventListener("input", function () {
      updatePhoneValidation(phoneModalInput, phoneModalHelp);
    });
  }

  if (phoneModalCancel) phoneModalCancel.addEventListener("click", function () { closeModal("phone-modal"); });

  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") {
      ["report-modal", "pay-modal", "phone-modal"].forEach(closeModal);
    }
  });

  // Prevent a phone dialog from being left open by Escape/backdrop without resolving its promise.
  // The dialog's own cancel and submit handlers manage its promise lifecycle.
  if (phoneForm) {
    phoneForm.addEventListener("submit", function (event) {
      // The form's submit is handled by askForPaymentPhone when opened.
      event.preventDefault();
    });
  }
});