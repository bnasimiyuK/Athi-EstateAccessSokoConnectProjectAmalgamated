/* ============================================================
   dashboard.js — resident booking list
   Server-side search, filtering, sorting, and pagination.
   ============================================================ */

"use strict";

/* ---------- Fallback helpers ---------- */
if (typeof window.formatDate !== "function") {
  window.formatDate = function (value) {
    if (!value) return "—";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);

    return date.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  };
}

if (typeof window.toast !== "function") {
  window.toast = function (message) {
    let element = document.getElementById("__global_toast");

    if (!element) {
      element = document.createElement("div");
      element.id = "__global_toast";
      element.className = "toast";
      document.body.appendChild(element);
    }

    element.textContent = message;
    element.classList.add("toast--visible");
    clearTimeout(element.__timer);
    element.__timer = setTimeout(
      () => element.classList.remove("toast--visible"),
      2600
    );
  };
}

/* ---------- State ---------- */
let reviewTargetBooking = null;
let searchTimer = null;
let renderSequence = 0;

const DEFAULT_PAGE_SIZE = 10;
const bookingsState = {
  page: 1,
  limit: DEFAULT_PAGE_SIZE,
  total: 0,
  totalPages: 1,
  search: "",
  status: "",
  paymentStatus: "",
  dateFrom: "",
  dateTo: "",
  sort: "job_newest",
};

/* Escape values rendered into HTML text or attributes. */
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

/* ------------------------------------------------------------
   Status badge
   ------------------------------------------------------------ */
function getStatusBadge(status) {
  const labels = {
    requested: "Requested",
    confirmed: "Confirmed",
    in_progress: "In progress",
    completed: "Completed",
    cancelled: "Cancelled",
  };

  const colors = {
    requested: "#f39c12",
    confirmed: "#3498db",
    in_progress: "#9b59b6",
    completed: "#27ae60",
    cancelled: "#e74c3c",
  };

  const safeStatus = String(status || "");
  const label = labels[safeStatus] || safeStatus || "Unknown";
  const color = colors[safeStatus] || "#667085";

  return (
    '<span class="badge" style="background:' +
    color +
    ';color:#fff;padding:4px 8px;border-radius:4px;">' +
    escapeHtml(label) +
    "</span>"
  );
}

/* Read the values currently selected in the filter controls. */
function readFiltersFromPage() {
  const search = document.getElementById("booking-search");
  const status = document.getElementById("booking-status");
  const payment = document.getElementById("booking-payment");
  const dateFrom = document.getElementById("booking-from");
  const dateTo = document.getElementById("booking-to");
  const sort = document.getElementById("booking-sort");
  const limit = document.getElementById("booking-limit");

  bookingsState.search = search ? search.value.trim() : "";
  bookingsState.status = status ? status.value : "";
  bookingsState.paymentStatus = payment ? payment.value : "";
  bookingsState.dateFrom = dateFrom ? dateFrom.value : "";
  bookingsState.dateTo = dateTo ? dateTo.value : "";
  bookingsState.sort = sort ? sort.value : "job_newest";
  bookingsState.limit = limit
    ? Math.max(1, parseInt(limit.value, 10) || DEFAULT_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE;
}

function requestParams() {
  return {
    page: bookingsState.page,
    limit: bookingsState.limit,
    search: bookingsState.search,
    status: bookingsState.status,
    paymentStatus: bookingsState.paymentStatus,
    dateFrom: bookingsState.dateFrom,
    dateTo: bookingsState.dateTo,
    sort: bookingsState.sort,
  };
}

/* ------------------------------------------------------------
   Render the booking list
   ------------------------------------------------------------ */
async function renderBookings() {
  const list = document.getElementById("booking-list");
  if (!list) return;

  const currentRender = ++renderSequence;
  list.innerHTML = '<div class="empty-state">Loading bookings…</div>';

  let result;

  try {
    result = await Api.getBookings(requestParams());
  } catch (error) {
    if (currentRender !== renderSequence) return;

    console.error("[dashboard] Could not load bookings:", error);
    list.innerHTML =
      '<div class="empty-state">Couldn’t load bookings. Please check your connection and try again.</div>';
    return;
  }

  // A newer search/filter request started while this one was in flight.
  if (currentRender !== renderSequence) return;

  const bookings = Array.isArray(result)
    ? result
    : result.data || result.items || [];

  bookingsState.total = Number(result.total ?? bookings.length);
  bookingsState.page = Number(result.page ?? bookingsState.page);
  bookingsState.limit = Number(result.limit ?? bookingsState.limit);
  bookingsState.totalPages = Number(result.totalPages ?? 1);

  if (!bookings.length) {
    const hasFilters =
      bookingsState.search ||
      bookingsState.status ||
      bookingsState.paymentStatus ||
      bookingsState.dateFrom ||
      bookingsState.dateTo;

    list.innerHTML = hasFilters
      ? '<div class="empty-state booking-empty">No bookings match these filters. Try changing or clearing your filters.</div>'
      : '<div class="empty-state booking-empty">No bookings yet. <a href="index.html">Find a provider</a> to get started.</div>';

    return;
  }

  list.innerHTML = `
    <div class="table-wrap">
      <table class="booking-table">
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">Service</th>
            <th scope="col">Date</th>
            <th scope="col">Status</th>
            <th scope="col">Payment</th>
            <th scope="col">Action</th>
          </tr>
        </thead>
        <tbody>${bookings.map(bookingRow).join("")}</tbody>
      </table>
    </div>
    ${bookingsPaginationHtml()}
  `;

  wireBookingsPagination();
  wireBookingRowActions(bookings);
}

/* ------------------------------------------------------------
   Payment cell
   ------------------------------------------------------------ */
function paymentCell(booking) {
  if (!window.BookingPay) return "—";
  return window.BookingPay.buttonHtml(booking) || "—";
}

/* ------------------------------------------------------------
   Booking row
   ------------------------------------------------------------ */
function bookingRow(booking) {
  const bookingId = booking.id || booking._id;
  const safeId = escapeHtml(bookingId);

  let action = "";

  if (booking.status === "requested") {
    action =
      '<button class="btn btn--ghost btn--small" data-cancel="' +
      safeId +
      '">Cancel request</button>';
  } else if (booking.status === "confirmed") {
    action =
      '<button class="btn btn--ghost btn--small" data-cancel="' +
      safeId +
      '">Cancel</button>';
  } else if (booking.status === "in_progress") {
    action =
      '<span class="meta" style="color:#9b59b6;">Work in progress…</span>';
  } else if (booking.status === "completed" && !booking.reviewed) {
    action =
      '<button class="btn btn--accent btn--small" data-review="' +
      safeId +
      '">Leave a review</button>';
  } else if (booking.reviewed) {
    action = '<span class="meta">Reviewed</span>';
  } else if (booking.status === "cancelled") {
    action = '<span class="meta" style="color:#e74c3c;">Cancelled</span>';
  }

  let reasonHtml = "";
  if (booking.status === "cancelled" && booking.cancellationReason) {
    reasonHtml =
      '<div class="meta" style="color:var(--clay);font-size:.85em;margin-top:4px;">Reason: ' +
      escapeHtml(booking.cancellationReason) +
      "</div>";
  }

  return `
    <tr>
      <td>${escapeHtml(booking.providerName || "—")}</td>
      <td>${escapeHtml(booking.service || "—")}</td>
      <td>${escapeHtml(window.formatDate(booking.date))}</td>
      <td>${getStatusBadge(booking.status)}</td>
      <td>${paymentCell(booking)}</td>
      <td>${action} ${reasonHtml}</td>
    </tr>
  `;
}

/* ------------------------------------------------------------
   Pagination
   ------------------------------------------------------------ */
function bookingsPaginationHtml() {
  const { page, limit, total, totalPages } = bookingsState;
  const startRow = total ? (page - 1) * limit + 1 : 0;
  const endRow = Math.min(page * limit, total);
  const prevDisabled = page <= 1 ? "disabled" : "";
  const nextDisabled = page >= totalPages ? "disabled" : "";

  return `
    <div style="display:flex;justify-content:space-between;align-items:center;
                gap:12px;flex-wrap:wrap;margin-top:18px;padding:12px 4px;
                border-top:1px solid var(--line);">
      <div style="font-size:.9rem;color:var(--ink-70);">
        Showing <b>${startRow}-${endRow}</b> of <b>${total}</b>
        booking${total === 1 ? "" : "s"}
      </div>

      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn btn--ghost btn--small"
                type="button"
                data-bookings-page="prev"
                ${prevDisabled}>« Prev</button>
        <span style="font-size:.9rem;color:var(--ink-70);padding:0 4px;">
          Page <b>${page}</b> of <b>${totalPages}</b>
        </span>
        <button class="btn btn--ghost btn--small"
                type="button"
                data-bookings-page="next"
                ${nextDisabled}>Next »</button>
      </div>
    </div>
  `;
}

function wireBookingsPagination() {
  const list = document.getElementById("booking-list");
  if (!list) return;

  list.querySelectorAll("[data-bookings-page]").forEach((button) => {
    button.addEventListener("click", async function () {
      const direction = button.dataset.bookingsPage;

      if (direction === "prev" && bookingsState.page > 1) {
        bookingsState.page -= 1;
      } else if (
        direction === "next" &&
        bookingsState.page < bookingsState.totalPages
      ) {
        bookingsState.page += 1;
      } else {
        return;
      }

      await renderBookings();
      list.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

/* ------------------------------------------------------------
   Filters
   ------------------------------------------------------------ */
function resetToFirstPageAndRender() {
  readFiltersFromPage();
  bookingsState.page = 1;
  renderBookings();
}

function wireBookingFilters() {
  const search = document.getElementById("booking-search");
  const filters = document.getElementById("booking-filters");
  const reset = document.getElementById("booking-reset");

  if (!filters) return;

  if (search) {
    search.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(resetToFirstPageAndRender, 300);
    });
  }

  filters
    .querySelectorAll("select, input:not([type='search'])")
    .forEach((control) => {
      control.addEventListener("change", resetToFirstPageAndRender);
    });

  if (reset) {
    reset.addEventListener("click", function () {
      filters.querySelectorAll("input").forEach((input) => {
        input.value = "";
      });

      const status = document.getElementById("booking-status");
      const payment = document.getElementById("booking-payment");
      const sort = document.getElementById("booking-sort");
      const limit = document.getElementById("booking-limit");

      if (status) status.value = "";
      if (payment) payment.value = "";
      if (sort) sort.value = "job_newest";
      if (limit) limit.value = String(DEFAULT_PAGE_SIZE);

      bookingsState.page = 1;
      readFiltersFromPage();
      renderBookings();
    });
  }
}

/* ------------------------------------------------------------
   Booking actions
   ------------------------------------------------------------ */
function wireBookingRowActions(bookings) {
  const list = document.getElementById("booking-list");
  if (!list) return;

  list.querySelectorAll("[data-review]").forEach((button) => {
    button.addEventListener("click", function () {
      openReview(button.dataset.review, bookings);
    });
  });

  list.querySelectorAll("[data-cancel]").forEach((button) => {
    button.addEventListener("click", function () {
      cancelBooking(button.dataset.cancel);
    });
  });
}

async function cancelBooking(id) {
  const reason = window.prompt(
    "Please provide a reason for cancelling this booking:"
  );

  if (reason === null) return;

  if (!reason.trim()) {
    window.toast("A reason is required to cancel a booking.");
    return;
  }

  try {
    await Api.updateBooking(id, {
      status: "cancelled",
      cancellationReason: reason.trim(),
    });
    window.toast("Booking cancelled.");
    await renderBookings();
  } catch (error) {
    console.error("[dashboard] Could not cancel booking:", error);
    window.toast(error.message || "Couldn’t cancel the booking.");
  }
}

/* ------------------------------------------------------------
   Review modal
   ------------------------------------------------------------ */
function openReview(bookingId, bookings) {
  reviewTargetBooking = bookings.find(
    (booking) =>
      String(booking.id) === String(bookingId) ||
      String(booking._id) === String(bookingId)
  );

  if (!reviewTargetBooking) {
    window.toast("Could not find booking details.");
    return;
  }

  const target = document.getElementById("review-target");
  const modal = document.getElementById("review-modal");

  if (target) {
    target.textContent =
      (reviewTargetBooking.providerName || "Provider") +
      " — " +
      (reviewTargetBooking.service || "Service");
  }
  if (modal) modal.classList.add("is-open");
}

async function handleReviewSubmit(event) {
  event.preventDefault();
  if (!reviewTargetBooking) return;

  const targetId = reviewTargetBooking.id || reviewTargetBooking._id;

  try {
    await Api.addReview({
      providerId: reviewTargetBooking.providerId,
      bookingId: targetId,
      author: "You",
      rating: Number(document.getElementById("review-rating").value),
      text: document.getElementById("review-text").value,
    });

    await Api.updateBooking(targetId, { reviewed: true });

    document.getElementById("review-modal").classList.remove("is-open");
    document.getElementById("review-form").reset();
    window.toast("Thanks — your review helps other residents.");
    await renderBookings();
  } catch (error) {
    console.error("[dashboard] Could not submit review:", error);
    window.toast(error.message || "Couldn’t submit the review.");
  }
}

/* ------------------------------------------------------------
   Page initialization
   ------------------------------------------------------------ */
document.addEventListener("DOMContentLoaded", function () {
  let user = null;

  try {
    user = JSON.parse(localStorage.getItem("asc_user") || "null");
  } catch (_) {
    user = null;
  }

  const role = String(user?.role || "")
    .toLowerCase()
    .replace(/[_\s]+/g, "-");

  const isVendor = role === "vendor" || role === "provider";
  const isAdmin = role === "admin" || role === "super-admin";
  const isResident = role === "resident";

  if (isVendor) {
    window.location.replace("provider-dashboard.html");
    return;
  }

  if (!user || (!isResident && !isAdmin)) {
    if (!/\/login\.html$/.test(window.location.pathname)) {
      window.location.replace(
        "login.html?next=" + encodeURIComponent(window.location.pathname)
      );
    }
    return;
  }

  if (isAdmin) {
    const root =
      document.getElementById("booking-list") ||
      document.querySelector(".dx-main") ||
      document.body;

    root.innerHTML = `
      <div class="empty-state" style="text-align:left;padding:28px;">
        <h2 style="margin-top:0;">Read-only view</h2>
        <p style="color:var(--ink-70);max-width:52ch;">
          This page shows a resident’s own bookings. Use the admin tools to
          manage bookings across the estate.
        </p>
        <p style="margin:18px 0 0;display:flex;gap:10px;flex-wrap:wrap;">
          <a href="super-admin.html" class="btn btn--primary">Super Admin dashboard</a>
          <a href="admin.html" class="btn btn--ghost">Admin dashboard</a>
          <a href="index.html" class="btn btn--ghost">Go to Discover</a>
        </p>
      </div>
    `;
    return;
  }

  wireBookingFilters();

  if (window.BookingPay) {
    window.BookingPay.bind(document);
  }

  renderBookings();

  const reviewForm = document.getElementById("review-form");
  if (reviewForm) {
    reviewForm.addEventListener("submit", handleReviewSubmit);
  }

  const cancelButton = document.getElementById("review-cancel");
  if (cancelButton) {
    cancelButton.addEventListener("click", function () {
      document.getElementById("review-modal").classList.remove("is-open");
    });
  }
});