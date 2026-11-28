/* ============================================================
   admin-house-numbers.js - assign {CourtName}-{A|B}{NN}
   Dropdown-based, with 15 houses per side (A01-A15, B01-B15).
   ============================================================ */

const HN_PER_PAGE = 20;
const HN_HOUSES_PER_SIDE = 15; // 15 on each side = 30 houses per court

const hnState = {
  page: 1,
  limit: HN_PER_PAGE,
  total: 0,
  totalPages: 1,
  status: "unassigned",
  phase: "",
  courtId: "",
  q: "",
};

let HN_ALL_COURTS = [];
let HN_FILTERED_COURTS = [];
let HN_COURT_NAMES = new Map();
let HN_ASSIGNED = new Map(); // houseNumber -> residentId

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* Generate 30 possible house numbers for a court. */
function houseOptionsFor(courtName) {
  const out = [];

  for (let i = 1; i <= HN_HOUSES_PER_SIDE; i++) {
    const nn = String(i).padStart(2, "0");
    out.push(`${courtName} A${nn}`);
    out.push(`${courtName} B${nn}`);
  }

  return out;
}

/* ------------------------------------------------------------
   Load courts and phases
   ------------------------------------------------------------ */
async function setupHNFilters() {
  const phaseSel = document.getElementById("filter-phase");
  if (!phaseSel) return;

  try {
    HN_ALL_COURTS = await Api.getCourts();
  } catch (err) {
    console.error("[admin-house-numbers] courts failed:", err);
    phaseSel.innerHTML = `<option value="">Failed to load</option>`;
    return;
  }

  for (const court of HN_ALL_COURTS) {
    HN_COURT_NAMES.set(String(court.id), court.name);
  }

  const phases = [...new Set(HN_ALL_COURTS.map((court) => String(court.phase)))]
    .filter(Boolean)
    .sort();

  phaseSel.innerHTML =
    `<option value="">All phases</option>` +
    phases.map((phase) => `<option value="${escapeHtml(phase)}">Phase ${escapeHtml(phase)}</option>`).join("");

  phaseSel.disabled = false;
  HN_FILTERED_COURTS = HN_ALL_COURTS.slice();

  renderHNCourtList("");
  enableHNCourtSearch(true);

  phaseSel.addEventListener("change", () => {
    const phase = phaseSel.value;

    hnState.phase = phase;
    hnState.courtId = "";
    hnState.page = 1;

    HN_FILTERED_COURTS = phase
      ? HN_ALL_COURTS.filter((court) => String(court.phase) === String(phase))
      : HN_ALL_COURTS.slice();

    clearHNCourtSelection();
    renderHNCourtList("");
  });
}

function enableHNCourtSearch(enabled) {
  const search = document.getElementById("filter-court-search");
  if (!search) return;

  search.disabled = !enabled;
  search.placeholder = enabled
    ? "All courts - type to search..."
    : "Select phase first...";
}

function clearHNCourtSelection() {
  const search = document.getElementById("filter-court-search");
  const hidden = document.getElementById("filter-court");
  const list = document.getElementById("filter-court-list");

  if (search) search.value = "";
  if (hidden) hidden.value = "";
  if (list) list.style.display = "none";

  hnState.courtId = "";
}

function renderHNCourtList(query) {
  const listEl = document.getElementById("filter-court-list");
  if (!listEl) return;

  const q = String(query || "").toLowerCase().trim();
  const matches = HN_FILTERED_COURTS.filter((court) =>
    court.name.toLowerCase().includes(q)
  );

  listEl.innerHTML = "";

  if (!matches.length) {
    listEl.innerHTML =
      `<div style="padding:10px 12px;color:var(--ink-70);font-size:0.9rem;">No matches</div>`;
    listEl.style.display = "block";
    return;
  }

  for (const court of matches) {
    const row = document.createElement("div");
    row.textContent = court.name;
    row.style.cssText =
      "padding:10px 12px;cursor:pointer;font-size:0.95rem;border-bottom:1px solid var(--line);";

    row.addEventListener("mouseenter", () => {
      row.style.background = "var(--paper-dim)";
    });
    row.addEventListener("mouseleave", () => {
      row.style.background = "";
    });
    row.addEventListener("click", () => selectHNCourt(court));

    listEl.appendChild(row);
  }

  listEl.style.display = "block";
}

function selectHNCourt(court) {
  const search = document.getElementById("filter-court-search");
  const hidden = document.getElementById("filter-court");
  const list = document.getElementById("filter-court-list");

  if (hidden) hidden.value = court.id;
  if (search) search.value = court.name;
  if (list) list.style.display = "none";

  hnState.courtId = String(court.id);
  hnState.page = 1;

  loadHNResidents();
}

/* ------------------------------------------------------------
   Load assigned house numbers
   ------------------------------------------------------------ */
async function loadAssigned() {
  try {
    const rows = await Api.getAssignedHouseNumbers();

    HN_ASSIGNED = new Map();
    for (const row of rows) {
      HN_ASSIGNED.set(row.house_number, row.resident_id);
    }
  } catch (err) {
    console.error("[admin-house-numbers] assigned numbers failed:", err);
    HN_ASSIGNED = new Map();
  }
}

/* ------------------------------------------------------------
   Load summary tiles
   ------------------------------------------------------------ */
async function loadHNSummary() {
  try {
    const summary = await Api.getHouseNumberSummary();
    const assigned = document.getElementById("tile-assigned");
    const unassigned = document.getElementById("tile-unassigned");
    const total = document.getElementById("tile-total");

    if (assigned) assigned.textContent = summary.assigned;
    if (unassigned) unassigned.textContent = summary.unassigned;
    if (total) total.textContent = summary.total;
  } catch (err) {
    console.error("[admin-house-numbers] summary failed:", err);
  }
}

/* ------------------------------------------------------------
   Build the dropdown for one resident
   ------------------------------------------------------------ */
function houseSelectHtml(resident) {
  const courtName = resident.courtName || "";
  const options = houseOptionsFor(courtName);
  const current = resident.houseNumber || "";

  const opts = options.map((houseNumber) => {
    const owner = HN_ASSIGNED.get(houseNumber);
    const taken = owner != null && owner !== resident.id;

    const selected = houseNumber === current ? " selected" : "";
    const disabled = taken && houseNumber !== current ? " disabled" : "";
    const suffix = taken && houseNumber !== current ? " (taken)" : "";

    return `<option value="${escapeHtml(houseNumber)}"${selected}${disabled}>${escapeHtml(houseNumber)}${suffix}</option>`;
  }).join("");

  return `
    <select class="input hn-select" data-id="${escapeHtml(resident.id)}" style="min-width:220px;">
      <option value="">- select -</option>
      ${opts}
    </select>
  `;
}

/* ------------------------------------------------------------
   Load residents
   ------------------------------------------------------------ */
async function loadHNResidents() {
  const wrap = document.getElementById("hn-table-wrap");
  if (!wrap) return;

  wrap.innerHTML = `<div class="empty-state">Loading residents...</div>`;

  let result;

  try {
    await loadAssigned();
    result = await Api.getHouseNumberResidents({
      q: hnState.q,
      courtId: hnState.courtId,
      status: hnState.status,
      page: hnState.page,
      limit: hnState.limit,
    });
  } catch (err) {
    wrap.innerHTML =
      `<div class="empty-state" style="color:var(--clay)">Could not load: ${escapeHtml(err.message)}</div>`;
    return;
  }

  hnState.total = result.total;
  hnState.page = result.page;
  hnState.totalPages = result.totalPages;

  if (!result.data.length) {
    wrap.innerHTML = `<div class="empty-state">No residents match this filter.</div>`;
    renderHNPagination();
    return;
  }

  wrap.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Resident</th>
          <th>Phone</th>
          <th>Phase</th>
          <th>Court</th>
          <th>House number</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        ${result.data.map((resident) => `
          <tr data-id="${escapeHtml(resident.id)}">
            <td>${escapeHtml(resident.fullName)}</td>
            <td>${escapeHtml(resident.phone)}</td>
            <td>Phase ${escapeHtml(resident.phase)}</td>
            <td>${escapeHtml(resident.courtName)}</td>
            <td>${houseSelectHtml(resident)}</td>
            <td>
              <button class="btn btn--accent btn--small" data-save="${escapeHtml(resident.id)}">Save</button>
            </td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;

  wrap.querySelectorAll("[data-save]").forEach((button) => {
    button.addEventListener("click", () => saveHN(button.dataset.save, button));
  });

  renderHNPagination();
}

async function saveHN(id, button) {
  const select = document.querySelector(`.hn-select[data-id="${id}"]`);
  if (!select) return;

  const value = select.value.trim();

  if (!value) {
    toast("Pick a house number first.");
    return;
  }

  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Saving...";

  try {
    await Api.setResidentHouseNumber(id, value);
    toast(`House number set: ${value}`);
    await loadHNSummary();
    await loadHNResidents();
  } catch (err) {
    toast(err.message || "Could not save.");
    button.disabled = false;
    button.textContent = original;
  }
}

/* ------------------------------------------------------------
   Pagination
   ------------------------------------------------------------ */
function renderHNPagination() {
  const el = document.getElementById("hn-pagination");
  if (!el) return;

  const { page, limit, total, totalPages } = hnState;

  if (!total) {
    el.innerHTML = "";
    return;
  }

  const startRow = (page - 1) * limit + 1;
  const endRow = Math.min(page * limit, total);

  el.innerHTML = `
    <div class="pagination" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:18px;padding:12px 4px;border-top:1px solid var(--line);">
      <div style="font-size:0.9rem;color:var(--ink-70);">
        Showing <b>${startRow}-${endRow}</b> of <b>${total}</b>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn btn--ghost btn--small" data-hn-page="prev" ${page <= 1 ? "disabled" : ""}>&lt;&lt; Prev</button>
        <span style="font-size:0.9rem;color:var(--ink-70);padding:0 4px;">Page <b>${page}</b> of <b>${totalPages}</b></span>
        <button class="btn btn--ghost btn--small" data-hn-page="next" ${page >= totalPages ? "disabled" : ""}>Next &gt;&gt;</button>
      </div>
    </div>
  `;

  el.querySelectorAll("[data-hn-page]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.hnPage === "prev" && hnState.page > 1) {
        hnState.page--;
      }
      if (button.dataset.hnPage === "next" && hnState.page < hnState.totalPages) {
        hnState.page++;
      }

      loadHNResidents();
    });
  });
}

/* ------------------------------------------------------------
   CSV template and upload
   ------------------------------------------------------------ */
function downloadCSVTemplate() {
  const csv =
    "phone,houseNumber\n+254720689389,Riverside A01\n+254715408527,Riverside B01\n";

  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = "house-numbers-template.csv";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function parseCSV(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];

  const header = lines.shift().split(",").map((value) => value.trim().toLowerCase());
  const phoneIdx = header.indexOf("phone");
  const houseNumberIdx = header.indexOf("housenumber");

  if (phoneIdx === -1 || houseNumberIdx === -1) {
    throw new Error("CSV must have 'phone' and 'houseNumber' columns.");
  }

  return lines.map((line) => {
    const columns = line.split(",").map((value) => value.trim());
    return {
      phone: columns[phoneIdx] || "",
      houseNumber: columns[houseNumberIdx] || "",
    };
  });
}

async function uploadCSV(file) {
  const text = await file.text();
  let rows;

  try {
    rows = parseCSV(text);
  } catch (err) {
    toast(err.message);
    return;
  }

  if (!rows.length) {
    toast("CSV is empty.");
    return;
  }

  if (!confirm(`Upload ${rows.length} row(s)?`)) return;

  try {
    const result = await Api.bulkAssignHouseNumbers(rows);

    await loadHNSummary();
    await loadHNResidents();

    const summary = [
      `Assigned: ${result.ok}`,
      result.notFound.length ? `Phone not found: ${result.notFound.length}` : "",
      result.invalid.length ? `Invalid: ${result.invalid.length}` : "",
      result.duplicate.length ? `Duplicates: ${result.duplicate.length}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    toast(summary);
  } catch (err) {
    toast(err.message || "Upload failed.");
  }
}

/* ------------------------------------------------------------
   Init
   ------------------------------------------------------------ */
document.addEventListener("DOMContentLoaded", async () => {
  await window.__apiReady;

  if (
    typeof requireRole === "function" &&
    !requireRole("admin", "super-admin")
  ) {
    return;
  }

  await setupHNFilters();
  await loadHNSummary();
  await loadHNResidents();

  /* Search and filter wiring */

  // Form submit (Enter key or Search button).
  on("hn-filter", "submit", (event) => {
    event.preventDefault();

    const queryEl = document.getElementById("filter-q");
    hnState.q = queryEl ? queryEl.value.trim() : "";
    hnState.page = 1;

    loadHNResidents();
  });

  // Live search with a 250 ms debounce.
  let hnSearchTimer = null;

  on("filter-q", "input", (event) => {
    clearTimeout(hnSearchTimer);

    hnSearchTimer = setTimeout(() => {
      hnState.q = event.target.value.trim();
      hnState.page = 1;
      loadHNResidents();
    }, 250);
  });

  // Status filter.
  on("filter-status", "change", (event) => {
    hnState.status = event.target.value;
    hnState.page = 1;
    loadHNResidents();
  });

  // Clear filters.
  on("filter-clear", "click", () => {
    const queryEl = document.getElementById("filter-q");
    const statusEl = document.getElementById("filter-status");
    const phaseEl = document.getElementById("filter-phase");

    if (queryEl) queryEl.value = "";
    if (statusEl) statusEl.value = "unassigned";
    if (phaseEl) phaseEl.value = "";

    clearHNCourtSelection();
    HN_FILTERED_COURTS = HN_ALL_COURTS.slice();
    renderHNCourtList("");

    hnState.status = "unassigned";
    hnState.phase = "";
    hnState.courtId = "";
    hnState.q = "";
    hnState.page = 1;

    loadHNResidents();
  });

  // Court search input.
  on("filter-court-search", "input", (event) => {
    renderHNCourtList(event.target.value);
  });

  // Click outside the court search to hide its dropdown.
  document.addEventListener("click", (event) => {
    if (
      !event.target.closest("#filter-court-search") &&
      !event.target.closest("#filter-court-list")
    ) {
      const list = document.getElementById("filter-court-list");
      if (list) list.style.display = "none";
    }
  });

  // Download CSV template.
  on("btn-download-template", "click", downloadCSVTemplate);

  // Upload CSV by opening the hidden input.
  on("btn-upload-csv", "click", () => {
    const input = document.getElementById("csv-input");
    if (input) input.click();
  });

  // Handle the selected CSV file.
  on("csv-input", "change", (event) => {
    const file = event.target.files[0];
    if (file) uploadCSV(file);
    event.target.value = "";
  });
});