/* ============================================================
   ahewa-events.js — AHEWA events list
   ============================================================ */

let API = null;
if (window.__apiReady) {
  window.__apiReady.then((base) => {
    API = base;
  });
}

let ALL_EVENTS = [];
let ALL_MEMBERS = [];

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtDate(value) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleDateString("en-KE", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function fmtMoney(value) {
  return "KSh " + Number(value || 0).toLocaleString("en-KE");
}

async function authFetch(path, options = {}) {
  if (!API && typeof window.discoverApiBase === "function") {
    API = await window.discoverApiBase();
  }

  if (!API) {
    throw new Error("The API base URL has not been discovered.");
  }

  const token = localStorage.getItem("asc_token");

  const response = await fetch(API + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + (token || ""),
      ...(options.headers || {}),
    },
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status}: ${text || response.statusText}`);
  }

  if (response.status === 204) return null;
  return response.json();
}

function currentRole() {
  try {
    const token = localStorage.getItem("asc_token");
    if (!token) return null;

    const parts = token.split(".");
    if (parts.length < 2) return null;

    const payload = JSON.parse(atob(parts[1]));
    return payload.role || null;
  } catch {
    return null;
  }
}

function getEventId(event) {
  if (!event || typeof event !== "object") return null;

  const raw =
    event.id ??
    event.event_id ??
    event.welfare_event_id ??
    event.eventId ??
    event.ID ??
    event.event?.id ??
    null;

  if (raw == null || String(raw).trim() === "") return null;
  return String(raw).trim();
}

function openEventDetail(eventId) {
  const id = String(eventId).trim();
  sessionStorage.setItem("ahewa_selected_event_id", id);

  const url = new URL("ahewa-event.html", window.location.href);
  url.searchParams.set("id", id);
  window.location.assign(url.toString());
}

function applyFilters(events) {
  const statusSelect = document.getElementById("filter-status");
  const searchInput = document.getElementById("filter-search");

  const status = statusSelect ? statusSelect.value : "";
  const query = String(searchInput ? searchInput.value : "")
    .toLowerCase()
    .trim();

  return events.filter((event) => {
    const approved = Number(event.approvals_count || 0) >= 3;

    if (status === "open" && (event.is_disbursed || approved)) {
      return false;
    }

    if (status === "approved" && (!approved || event.is_disbursed)) {
      return false;
    }

    if (status === "disbursed" && !event.is_disbursed) {
      return false;
    }

    if (query) {
      const searchable =
        String(event.event_title || "") +
        " " +
        String(event.affected_member_name || "") +
        " " +
        String(event.affected_member_house || "");

      if (!searchable.toLowerCase().includes(query)) {
        return false;
      }
    }

    return true;
  });
}

function renderEvents() {
  const element = document.getElementById("events-table-wrap");
  if (!element) return;

  if (!ALL_EVENTS.length) {
    element.innerHTML =
      `<div class="empty-state">
        No welfare events yet. Click "Create welfare event" to start.
      </div>`;
    return;
  }

  const events = applyFilters(ALL_EVENTS);

  if (!events.length) {
    element.innerHTML =
      `<div class="empty-state">No events match your filters.</div>`;
    return;
  }

  element.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Date</th>
          <th>Event</th>
          <th>Affected member</th>
          <th>Type</th>
          <th>Per member</th>
          <th>Billed / Paid</th>
          <th>Collected</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${events
          .map((event) => {
            const eventId = getEventId(event);

            if (!eventId) {
              console.error("[ahewa-events] Event object has no ID:", event);
              return "";
            }

            const detailHref =
              "ahewa-event.html?id=" + encodeURIComponent(eventId);

            const expected = Number(event.expected || 0);
            const collected = Number(event.collected || 0);
            const percentage =
              expected > 0 ? Math.round((collected / expected) * 100) : 0;

            const typeLabel =
              event.event_type === "PRINCIPAL" ? "Principal" : "Dependant";

            let statusBadge = `<span class="badge badge--pending">Open</span>`;

            if (event.is_disbursed) {
              statusBadge =
                `<span class="badge" style="background:#d1fae5;color:#065f46;">
                  Disbursed
                </span>`;
            } else if (Number(event.approvals_count || 0) >= 3) {
              statusBadge =
                `<span class="badge" style="background:#fef3c7;color:#92400e;">
                  Approved
                </span>`;
            }

            return `
              <tr class="clickable-row"
                  data-event-id="${escapeHtml(eventId)}"
                  style="cursor:pointer;">
                <td>${fmtDate(event.event_date)}</td>
                <td>${escapeHtml(event.event_title)}</td>
                <td>
                  ${escapeHtml(event.affected_member_name)}
                  <span class="meta">
                    (${escapeHtml(event.affected_member_house || "—")})
                  </span>
                </td>
                <td>${typeLabel}</td>
                <td>${fmtMoney(event.contribution_amount)}</td>
                <td>
                  ${Number(event.members_paid || 0)} /
                  ${Number(event.members_billed || 0)}
                </td>
                <td>
                  ${fmtMoney(collected)}
                  <span class="meta">
                    of ${fmtMoney(expected)} (${percentage}%)
                  </span>
                </td>
                <td>${statusBadge}</td>
                <td>
                  <a class="btn btn--ghost btn--small"
                     href="${escapeHtml(detailHref)}"
                     data-view-event="${escapeHtml(eventId)}">
                    View →
                  </a>
                </td>
              </tr>
            `;
          })
          .join("")}
      </tbody>
    </table>
  `;

  element.querySelectorAll(".clickable-row").forEach((row) => {
    row.addEventListener("click", (clickEvent) => {
      if (clickEvent.target.closest("a")) return;
      const eventId = row.dataset.eventId;
      if (eventId) {
        openEventDetail(eventId);
      }
    });
  });

  element.querySelectorAll("[data-view-event]").forEach((link) => {
    link.addEventListener("click", (clickEvent) => {
      clickEvent.preventDefault();
      clickEvent.stopPropagation();
      const eventId = link.dataset.viewEvent;
      if (eventId) {
        openEventDetail(eventId);
      }
    });
  });
}

function todayIso() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function setupCreateModal() {
  const modal = document.getElementById("modal-new-event");
  const openButton = document.getElementById("btn-new-event");
  const closeButton = document.getElementById("btn-cancel-event");
  const form = document.getElementById("form-new-event");
  const affectedSelect = document.getElementById("ev-affected");
  const typeSelect = document.getElementById("ev-type");
  const titleInput = document.getElementById("ev-title");
  const dateInput = document.getElementById("ev-date");
  const preview = document.getElementById("ev-preview");

  if (
    !modal ||
    !openButton ||
    !closeButton ||
    !form ||
    !affectedSelect ||
    !typeSelect ||
    !titleInput ||
    !dateInput ||
    !preview
  ) {
    return;
  }

  const role = currentRole();
  if (role !== "admin" && role !== "super-admin") {
    openButton.style.display = "none";
    return;
  }

  affectedSelect.innerHTML =
    `<option value="">Select AHEWA member…</option>` +
    ALL_MEMBERS.map(
      (member) => `
      <option value="${escapeHtml(member.id)}">
        ${escapeHtml(member.full_name)} —
        ${escapeHtml(member.house_number || "—")}
      </option>
    `
    ).join("");

  dateInput.value = todayIso();

  openButton.addEventListener("click", () => {
    form.reset();
    dateInput.value = todayIso();
    titleInput.dataset.autofilled = "0";
    preview.style.display = "none";
    modal.classList.add("is-open");
  });

  closeButton.addEventListener("click", () => {
    modal.classList.remove("is-open");
  });

  modal.addEventListener("click", (event) => {
    if (event.target === modal) {
      modal.classList.remove("is-open");
    }
  });

  function updatePreview() {
    const affectedId = parseInt(affectedSelect.value, 10);
    const eventType = typeSelect.value;

    if (!affectedId || !eventType) {
      preview.style.display = "none";
      return;
    }

    const amount =
      eventType === "PRINCIPAL" ? 1200 : eventType === "DEPENDANT" ? 700 : 0;

    if (!amount) {
      preview.style.display = "none";
      return;
    }

    const billingCount = Math.max(0, ALL_MEMBERS.length - 1);
    const total = amount * billingCount;

    const selectedOption =
      affectedSelect.options[affectedSelect.selectedIndex];

    const affectedName = selectedOption
      ? selectedOption.textContent.trim()
      : "Affected member";

    if (!titleInput.value || titleInput.dataset.autofilled === "1") {
      const firstName = affectedName.split(" — ")[0].trim();
      titleInput.value = `AHEWA Welfare contributions update for ${firstName}`;
      titleInput.dataset.autofilled = "1";
    }

    preview.style.display = "block";
    preview.innerHTML =
      `<b>Preview:</b> ${billingCount} members billed × ` +
      `${fmtMoney(amount)} = <b>${fmtMoney(total)}</b> expected.` +
      `<br><small>Affected member (${escapeHtml(affectedName)}) is excluded.</small>`;
  }

  affectedSelect.addEventListener("change", updatePreview);
  typeSelect.addEventListener("change", updatePreview);

  titleInput.addEventListener("input", () => {
    titleInput.dataset.autofilled = "0";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const submitButton = document.getElementById("btn-submit-event");
    if (!submitButton) return;

    const originalText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = "Creating…";

    try {
      const descriptionInput = document.getElementById("ev-description");

      const payload = {
        affected_member_id: parseInt(affectedSelect.value, 10),
        event_type: typeSelect.value,
        event_title: titleInput.value.trim(),
        description: descriptionInput
          ? descriptionInput.value.trim() || null
          : null,
        event_date: dateInput.value,
      };

      const result = await authFetch("/ahewa/events", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      if (typeof toast === "function") {
        toast(
          `Event created — ${result.members_billed} members billed, ` +
            `${fmtMoney(result.total_expected)} expected.`
        );
      }

      modal.classList.remove("is-open");
      await loadAll();
    } catch (error) {
      console.error("[ahewa-events] create failed:", error);
      alert("Could not create event: " + error.message);
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = originalText || "Create & invoice members";
    }
  });
}

async function loadAll() {
  const element = document.getElementById("events-table-wrap");

  if (element) {
    element.innerHTML = `<div class="empty-state">Loading welfare events…</div>`;
  }

  try {
    const [events, members] = await Promise.all([
      authFetch("/ahewa/events"),
      authFetch("/ahewa/members"),
    ]);

    ALL_EVENTS = Array.isArray(events)
      ? events
      : Array.isArray(events?.events)
      ? events.events
      : [];
    ALL_MEMBERS = Array.isArray(members)
      ? members
      : Array.isArray(members?.members)
      ? members.members
      : [];

    renderEvents();
  } catch (error) {
    console.error("[ahewa-events] load failed:", error);

    if (element) {
      element.innerHTML =
        `<div class="empty-state" style="color:var(--clay);">
          Failed to load: ${escapeHtml(error.message)}
        </div>`;
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  await loadAll();
  setupCreateModal();

  const filterForm = document.getElementById("events-filter");
  if (filterForm) {
    filterForm.addEventListener("submit", (event) => {
      event.preventDefault();
      renderEvents();
    });
  }

  const statusFilter = document.getElementById("filter-status");
  if (statusFilter) {
    statusFilter.addEventListener("change", renderEvents);
  }

  const searchInput = document.getElementById("filter-search");
  let searchTimer = null;
  if (searchInput) {
    searchInput.addEventListener("input", () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(renderEvents, 200);
    });
  }

  const clearButton = document.getElementById("filter-clear");
  if (clearButton) {
    clearButton.addEventListener("click", () => {
      if (statusFilter) statusFilter.value = "";
      if (searchInput) searchInput.value = "";
      renderEvents();
    });
  }
});