/* ============================================================
   provider-dashboard.js - vendor view of incoming bookings
   Table layout (matches "My bookings"): filters, A-Z, search,
   sort, date range, pagination, CSV / PDF export.
   Renders into #provider-bookings.
   ============================================================ */
(function () {
  "use strict";

  /* ---------------- helpers ---------------- */
  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatDate(d) {
    if (!d) return "-";
    try {
      const x = new Date(d);
      if (isNaN(x)) return "-";
      return x.toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" });
    } catch { return "-"; }
  }

  const pad = (n) => String(n).padStart(2, "0");
  /* yyyy-mm-dd for the date filters (date-only strings are kept as-is to avoid timezone shifts) */
  function dayKey(v) {
    if (!v) return "";
    const s = String(v);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(v);
    if (isNaN(d)) return "";
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  const kes = (n) => "KES " + Number(n).toLocaleString("en-KE");

  const STATUS_LABEL = {
    requested:   "Requested",
    confirmed:   "Confirmed",
    in_progress: "In progress",
    completed:   "Completed",
    cancelled:   "Cancelled",
  };
  const STATUS_RANK = { requested: 0, confirmed: 1, in_progress: 2, completed: 3, cancelled: 4 };

  const PAY_LABEL = {
    paid: "Paid", pending: "Awaiting M-Pesa", unpaid: "Not yet paid", quoted: "Quoted", none: "No amount",
  };

  /* Ask the vendor for the price of the job. Returns a number or null (cancelled/invalid). */
  function askAmount(message, existing) {
    const input = prompt(message, existing || "");
    if (input === null) return null;
    const amount = Number(String(input).replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0 || amount > 150000) {
      toast("Enter an amount between 1 and 150,000.");
      return null;
    }
    return amount;
  }

  function getUser() {
    try { return JSON.parse(localStorage.getItem("asc_user") || "null"); }
    catch { return null; }
  }

  /* ------------------------------------------------------------
     State
     ------------------------------------------------------------ */
  let all = [];
  let vendorName = "Service provider";   /* set at init; used on receipts if the API omits providerName */
  const DEFAULTS = { q: "", status: "", pay: "", sort: "priority", from: "", to: "", letter: "", page: 1 };
  const state = Object.assign({ size: 10 }, DEFAULTS);

  function payInfo(b) {
    const amt = Number(b.amount) || 0;
    if (!amt) return { key: "none", text: "—" };
    if (b.paymentStatus === "paid")
      return { key: "paid", text: `Paid ${kes(amt)}${b.mpesaReceipt ? " · " + b.mpesaReceipt : ""}` };
    if (b.paymentStatus === "pending")
      return { key: "pending", text: `${kes(amt)} · Awaiting M-Pesa PIN` };
    if (b.status === "completed")
      return { key: "unpaid", text: `${kes(amt)} · Not yet paid` };
    return { key: "quoted", text: `Quoted ${kes(amt)}` };
  }

  function normalise(b) {
    const name = String(b.residentName || "Unknown resident").trim();
    let letter = name.charAt(0).toUpperCase();
    if (!/[A-Z]/.test(letter)) letter = "#";
    const status = STATUS_LABEL[b.status] ? b.status : "requested";
    const pay = payInfo(Object.assign({}, b, { status }));
    return {
      raw: b,
      id: Number(b.id) || 0,
      status, name, letter, pay,
      service: String(b.service || "").trim(),
      ts: Date.parse(b.date) || 0,
      day: dayKey(b.date),
      hay: [b.id, name, b.residentPhone, b.service, b.notes, b.mpesaReceipt]
        .filter(Boolean).join(" ").toLowerCase(),
    };
  }

  /* ------------------------------------------------------------
     Row
     ------------------------------------------------------------ */
  function actionsFor(n) {
    const id = n.raw.id;
    if (n.status === "requested") {
      return `<button class="btn btn--accent btn--small" data-confirm="${id}">Accept &amp; quote</button>
              <button class="btn btn--ghost btn--small" data-decline="${id}">Decline</button>`;
    }
    if (n.status === "confirmed") {
      return `<button class="btn btn--accent btn--small" data-start="${id}">Start work</button>
              <button class="btn btn--ghost btn--small" data-decline="${id}">Cancel</button>`;
    }
    if (n.status === "in_progress") {
      return `<button class="btn btn--accent btn--small" data-complete="${id}">Mark completed</button>
              <button class="btn btn--ghost btn--small" data-decline="${id}">Cancel</button>`;
    }
    const b = n.raw;
    /* Paid: vendor can view / resend the receipt (needs js/booking-pay.js) */
    if (b.paymentStatus === "paid" && window.BookingPay) {
      const receiptBtns = window.BookingPay.receiptButtonsHtml(
        Object.assign({ providerName: vendorName }, b)
      );
      const stars = b.rating
        ? `<span class="stars" title="Resident rating">${"★".repeat(b.rating)}${"☆".repeat(5 - b.rating)}</span>`
        : "";
      return receiptBtns + stars;
    }
    if (n.status === "cancelled" && b.cancellationReason) {
      return `<span class="muted">Reason: ${escapeHtml(b.cancellationReason)}</span>`;
    }
    if (b.rating) return `<span class="stars" title="Resident rating">${"★".repeat(b.rating)}${"☆".repeat(5 - b.rating)}</span>`;
    return `<span class="muted">—</span>`;
  }

  function rowHtml(n) {
    const b = n.raw;
    return `
      <tr>
        <td data-label="Resident">
          <b>${escapeHtml(n.name)}</b>
          ${b.residentPhone ? `<span class="sub">${escapeHtml(b.residentPhone)}</span>` : ""}
          <span class="sub">Booking #${escapeHtml(b.id)}</span>
        </td>
        <td data-label="Service">
          ${escapeHtml(b.service || "-")}
          ${b.notes ? `<span class="sub" title="${escapeHtml(b.notes)}">Note: ${escapeHtml(b.notes)}</span>` : ""}
        </td>
        <td data-label="Date">${escapeHtml(formatDate(b.date))}</td>
        <td data-label="Status"><span class="pill pill--${n.status}">${STATUS_LABEL[n.status]}</span></td>
        <td data-label="Payment"><span class="pay pay--${n.pay.key}">${escapeHtml(n.pay.text)}</span></td>
        <td data-label="Action" class="col-action">${actionsFor(n)}</td>
      </tr>`;
  }

  /* ------------------------------------------------------------
     Shell (built once so inputs keep focus while typing)
     ------------------------------------------------------------ */
  const opt = (v, l) => `<option value="${v}">${l}</option>`;

  function mount(el) {
    el.innerHTML = `
      <section class="filter-panel" aria-label="Filter bookings">
        <div class="fp-row">
          <label class="fp-field fp-grow">Search resident or service
            <input type="search" id="f-q" placeholder="e.g. Virginia or laundry" autocomplete="off" />
          </label>
          <label class="fp-field">Booking status
            <select id="f-status">
              ${opt("", "All statuses")}${Object.keys(STATUS_LABEL).map((k) => opt(k, STATUS_LABEL[k])).join("")}
            </select>
          </label>
          <label class="fp-field">Payment status
            <select id="f-pay">
              ${opt("", "All payments")}${Object.keys(PAY_LABEL).map((k) => opt(k, PAY_LABEL[k])).join("")}
            </select>
          </label>
          <label class="fp-field">Sort by
            <select id="f-sort">
              ${opt("priority", "Action required first")}
              ${opt("newest", "Booking date: newest first")}
              ${opt("oldest", "Booking date: oldest first")}
              ${opt("az", "Resident: A → Z")}
              ${opt("za", "Resident: Z → A")}
              ${opt("svc", "Service: A → Z")}
              ${opt("svcz", "Service: Z → A")}
            </select>
          </label>
          <label class="fp-field fp-narrow">Rows per page
            <select id="f-size">${[5, 10, 20, 50].map((n) => opt(n, n)).join("")}</select>
          </label>
        </div>
        <div class="fp-row">
          <label class="fp-field">From date<input type="date" id="f-from" /></label>
          <label class="fp-field">To date<input type="date" id="f-to" /></label>
          <button type="button" class="btn btn--ghost btn--small fp-clear" id="f-clear">Clear filters</button>
        </div>
      </section>

      <div class="export-bar">
        <button type="button" class="btn btn--ghost btn--small" id="x-csv"><i class="fas fa-file-csv"></i> Download CSV</button>
        <button type="button" class="btn btn--ghost btn--small" id="x-pdf"><i class="fas fa-file-pdf"></i> Download PDF</button>
      </div>

      <section class="table-card">
        <div class="tc-tools">
          <input type="search" id="t-q" class="tc-search" placeholder="Search table…" autocomplete="off" />
          <select id="t-size" class="tc-size" aria-label="Rows per page">${[5, 10, 20, 50].map((n) => opt(n, n + " rows")).join("")}</select>
        </div>
        <div class="az" id="az" aria-label="Filter by first letter of resident name"></div>

        <div class="table-wrap">
          <table class="bk-table">
            <thead>
              <tr>
                <th>Resident</th><th>Service</th><th>Date</th><th>Status</th><th>Payment</th><th class="col-action">Action</th>
              </tr>
            </thead>
            <tbody id="bk-body"></tbody>
          </table>
        </div>

        <div class="tc-foot">
          <span id="bk-range"></span>
          <div class="pager-nav" id="bk-nav"></div>
        </div>
      </section>`;

    const $ = (id) => document.getElementById(id);
    const sync = () => {
      $("f-q").value = state.q; $("t-q").value = state.q;
      $("f-status").value = state.status; $("f-pay").value = state.pay; $("f-sort").value = state.sort;
      $("f-size").value = String(state.size); $("t-size").value = String(state.size);
      $("f-from").value = state.from; $("f-to").value = state.to;
    };
    sync();

    let t;
    const onSearch = (e) => {
      const v = e.target.value;
      $("f-q").value = v; $("t-q").value = v;
      clearTimeout(t);
      t = setTimeout(() => { state.q = v.trim().toLowerCase(); state.page = 1; render(); }, 150);
    };
    $("f-q").addEventListener("input", onSearch);
    $("t-q").addEventListener("input", onSearch);

    const bind = (id, key, after) => $(id).addEventListener("change", (e) => {
      state[key] = e.target.value; state.page = 1; if (after) after(); render();
    });
    bind("f-status", "status"); bind("f-pay", "pay"); bind("f-sort", "sort");
    bind("f-from", "from");     bind("f-to", "to");
    const onSize = (e) => {
      state.size = parseInt(e.target.value, 10) || 10; state.page = 1;
      $("f-size").value = String(state.size); $("t-size").value = String(state.size);
      render();
    };
    $("f-size").addEventListener("change", onSize);
    $("t-size").addEventListener("change", onSize);

    $("f-clear").addEventListener("click", () => { Object.assign(state, DEFAULTS); sync(); render(); });

    $("az").addEventListener("click", (e) => {
      const b = e.target.closest("[data-letter]");
      if (!b) return;
      const L = b.dataset.letter;
      state.letter = (L === "" || state.letter === L) ? "" : L;
      state.page = 1; render();
    });
    $("bk-nav").addEventListener("click", (e) => {
      const b = e.target.closest("[data-page]");
      if (!b || b.disabled) return;
      state.page = parseInt(b.dataset.page, 10);
      render(true);
    });
    $("bk-body").addEventListener("click", onActionClick);
    $("x-csv").addEventListener("click", exportCsv);
    $("x-pdf").addEventListener("click", exportPdf);
  }

  /* ------------------------------------------------------------
     Filtering / sorting
     ------------------------------------------------------------ */
  function matches(n, ignoreLetter) {
    if (state.q && n.hay.indexOf(state.q) === -1) return false;
    if (state.status && n.status !== state.status) return false;
    if (state.pay && n.pay.key !== state.pay) return false;
    if (state.from && (!n.day || n.day < state.from)) return false;
    if (state.to && (!n.day || n.day > state.to)) return false;
    if (!ignoreLetter && state.letter && n.letter !== state.letter) return false;
    return true;
  }

  function sorted(arr) {
    const by = {
      priority: (a, b) => (STATUS_RANK[a.status] - STATUS_RANK[b.status]) || (b.ts - a.ts) || (b.id - a.id),
      newest:   (a, b) => (b.ts - a.ts) || (b.id - a.id),
      oldest:   (a, b) => (a.ts - b.ts) || (a.id - b.id),
      az:       (a, b) => a.name.localeCompare(b.name) || a.service.localeCompare(b.service) || (b.id - a.id),
      za:       (a, b) => b.name.localeCompare(a.name) || b.service.localeCompare(a.service) || (b.id - a.id),
      svc:      (a, b) => a.service.localeCompare(b.service) || a.name.localeCompare(b.name) || (b.id - a.id),
      svcz:     (a, b) => b.service.localeCompare(a.service) || a.name.localeCompare(b.name) || (b.id - a.id),
    };
    return arr.slice().sort(by[state.sort] || by.priority);
  }

  const currentList = () => sorted(all.filter((n) => matches(n)));

  /* ------------------------------------------------------------
     Render from state (no fetch)
     ------------------------------------------------------------ */
  function render(scroll) {
    if (!document.getElementById("bk-body")) return;

    /* A-Z boxes: all stay clickable; letters that have bookings are darker */
    const have = {};
    all.filter((n) => matches(n, true)).forEach((n) => { have[n.letter] = true; });
    document.getElementById("az").innerHTML =
      `<button type="button" data-letter=""${state.letter ? "" : ' class="is-active"'}>All</button>` +
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((L) =>
        `<button type="button" data-letter="${L}" class="${have[L] ? "has" : ""}${state.letter === L ? " is-active" : ""}">${L}</button>`
      ).join("");

    const list = currentList();
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / state.size));
    if (state.page > pages) state.page = pages;
    const start = (state.page - 1) * state.size;
    const visible = list.slice(start, start + state.size);

    document.getElementById("bk-body").innerHTML = visible.length
      ? visible.map(rowHtml).join("")
      : `<tr class="empty-row"><td colspan="6">
           <b>No bookings match</b><br>Try a different search, status or letter.
           <br><button type="button" class="btn btn--ghost btn--small" id="empty-clear" style="margin-top:10px;">Clear filters</button>
         </td></tr>`;
    const ec = document.getElementById("empty-clear");
    if (ec) ec.addEventListener("click", () => document.getElementById("f-clear").click());

    document.getElementById("bk-range").textContent = total
      ? `Showing ${start + 1}–${start + visible.length} of ${total}`
      : "No results";
    document.getElementById("bk-nav").innerHTML = total > state.size ? pagerHtml(pages) : "";

    if (scroll) {
      const tc = document.querySelector(".table-card");
      if (tc) tc.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function pagerHtml(pages) {
    const btn = (label, page, o = {}) =>
      `<button type="button" data-page="${page}"${o.disabled ? " disabled" : ""}${o.active ? ' class="is-active" aria-current="page"' : ""}${o.aria ? ` aria-label="${o.aria}"` : ""}>${label}</button>`;
    let html = btn("‹", state.page - 1, { disabled: state.page === 1, aria: "Previous page" });
    let last = 0;
    for (let p = 1; p <= pages; p++) {
      if (p === 1 || p === pages || Math.abs(p - state.page) <= 1) {
        if (last && p - last > 1) html += `<span class="gap">…</span>`;
        html += btn(String(p), p, { active: p === state.page, aria: "Page " + p });
        last = p;
      }
    }
    html += btn("›", state.page + 1, { disabled: state.page === pages, aria: "Next page" });
    return html;
  }

  /* ------------------------------------------------------------
     Export (everything that matches the filters, not just this page)
     ------------------------------------------------------------ */
  function exportCsv() {
    const list = currentList();
    if (!list.length) { toast("Nothing to export."); return; }
    const head = ["Booking #", "Resident", "Phone", "Service", "Date", "Status", "Amount (KES)", "Payment", "M-Pesa receipt", "Notes"];
    const cell = (v) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const rows = list.map((n) => [
      n.raw.id, n.name, n.raw.residentPhone || "", n.raw.service || "", n.day || "",
      STATUS_LABEL[n.status], Number(n.raw.amount) || "", PAY_LABEL[n.pay.key],
      n.raw.mpesaReceipt || "", n.raw.notes || "",
    ]);
    const csv = "﻿" + [head].concat(rows).map((r) => r.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = "incoming-bookings-" + dayKey(new Date()) + ".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportPdf() {
    const list = currentList();
    if (!list.length) { toast("Nothing to export."); return; }
    const w = window.open("", "_blank");
    if (!w) { toast("Allow pop-ups to download the PDF."); return; }
    const title = (document.getElementById("page-title") || {}).textContent || "Incoming bookings";
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
      <style>body{font:12px Arial,sans-serif;color:#16233f;margin:24px}h1{font-size:18px;margin:0 0 4px}
      p{margin:0 0 14px;color:#555}table{border-collapse:collapse;width:100%}
      th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f1eee6}</style></head><body>
      <h1>${escapeHtml(title)}</h1><p>${list.length} booking(s) · generated ${escapeHtml(formatDate(new Date()))}</p>
      <table><thead><tr><th>#</th><th>Resident</th><th>Service</th><th>Date</th><th>Status</th><th>Payment</th></tr></thead><tbody>
      ${list.map((n) => `<tr><td>${escapeHtml(n.raw.id)}</td><td>${escapeHtml(n.name)}<br>${escapeHtml(n.raw.residentPhone || "")}</td>
        <td>${escapeHtml(n.raw.service || "")}</td><td>${escapeHtml(formatDate(n.raw.date))}</td>
        <td>${STATUS_LABEL[n.status]}</td><td>${escapeHtml(n.pay.text)}</td></tr>`).join("")}
      </tbody></table></body></html>`);
    w.document.close(); w.focus();
    setTimeout(() => w.print(), 250);   // choose "Save as PDF" in the print dialog
  }

  /* ------------------------------------------------------------
     Fetch all bookings once
     ------------------------------------------------------------ */
  async function loadBookings() {
    const el = document.getElementById("provider-bookings");
    if (!el) { console.warn("[provider-dashboard] #provider-bookings not found"); return; }
    if (!el.querySelector("#bk-body")) {
      el.innerHTML = `<div class="empty-state">Loading bookings…</div>`;
    }

    try {
      const result = await Api.getBookings();
      const list = Array.isArray(result) ? result : (result.data || []);
      all = list.map(normalise);
    } catch (err) {
      console.error("[provider-dashboard] load failed:", err);
      el.innerHTML = `<div class="empty-state">Could not load bookings.</div>`;
      return;
    }

    if (!all.length) {
      el.innerHTML = `<div class="empty-state">
        No bookings yet. When residents request your services, they'll appear here.
      </div>`;
      return;
    }

    if (!el.querySelector("#bk-body")) mount(el);
    render();
  }

  /* ------------------------------------------------------------
     Actions (event delegation on the table body)
     ------------------------------------------------------------ */
  function onActionClick(e) {
    const btn = e.target.closest("button");
    if (!btn) return;
    const d = btn.dataset;

    if (d.confirm) {
      const amount = askAmount("Amount you will charge for this job (KES):");
      if (amount === null) return;
      updateStatus(d.confirm, "confirmed", null, { amount });
    } else if (d.start) {
      updateStatus(d.start, "in_progress");
    } else if (d.complete) {
      const b = all.find((x) => String(x.id) === String(d.complete));
      const quoted = b && b.raw.amount;
      const amount = quoted
        ? askAmount("Final amount for this job (KES). Quoted: " + kes(quoted), quoted)
        : askAmount("Final amount for this job (KES):");
      if (amount === null) return;
      updateStatus(d.complete, "completed", null, { amount });
    } else if (d.decline) {
      const reason = prompt("Please provide a reason for declining/cancelling this booking:");
      if (reason !== null && reason.trim() !== "") {
        updateStatus(d.decline, "cancelled", reason);
      } else if (reason !== null) {
        toast("A reason is required to cancel or decline a booking.");
      }
    }
  }

  async function updateStatus(id, status, reason = null, extra = {}) {
    try {
      const payload = { status, ...extra };
      if (reason) payload.cancellationReason = reason;
      await Api.updateBooking(id, payload);
      await loadBookings();   // refresh: items move between statuses, filters are kept
    } catch (err) {
      console.error("[provider-dashboard] update failed:", err);
      toast(err.message || "Could not update booking.");
    }
  }

  /* ------------------------------------------------------------
     Init
     ------------------------------------------------------------ */
  document.addEventListener("DOMContentLoaded", async () => {
    const user = getUser();

    const role = String(user?.role || "").toLowerCase().replace(/[_\s]+/g, "-");
    const isVendor = role === "vendor" || role === "provider";
    const isAdmin  = role === "admin" || role === "super-admin";

    // Guest / resident / security → login once
    if (!user || (!isVendor && !isAdmin)) {
      if (!/\/login\.html$/.test(location.pathname)) {
        window.location.replace("login.html?next=" + encodeURIComponent(location.pathname));
      }
      return;
    }

    // Admin / super-admin → read-only view
    if (isAdmin) {
      const root = document.getElementById("provider-bookings")
                || document.querySelector(".dx-main")
                || document.body;
      root.innerHTML = `
        <div class="empty-state" style="text-align:left; padding:28px;">
          <h2 style="margin-top:0;">Read-only view</h2>
          <p style="color:var(--ink-70); max-width:52ch;">
            You are signed in as <strong>${escapeHtml(role)}</strong>.
            This page is where providers accept and manage their own bookings.
            To manage all providers and bookings, use the admin tools:
          </p>
          <p style="margin:18px 0 0; display:flex; gap:10px; flex-wrap:wrap;">
            <a href="super-admin.html" class="btn btn--primary">Super Admin dashboard</a>
            <a href="admin.html" class="btn btn--ghost">Admin dashboard</a>
            <a href="provider-dashboard.html" class="btn btn--ghost" onclick="return false;">You're already here</a>
          </p>
        </div>`;
      const title = document.getElementById("page-title");
      if (title) title.textContent = "Incoming bookings — read-only";
      return;
    }

    // Vendor / provider → normal flow
    if (user.name) vendorName = user.name;
    if (window.BookingPay) window.BookingPay.bind();   // View / Resend receipt clicks
    if (user.name) {
      const title = document.getElementById("page-title");
      if (title) title.textContent = `Incoming bookings — ${user.name}`;
    }
    await loadBookings();
  });
})();