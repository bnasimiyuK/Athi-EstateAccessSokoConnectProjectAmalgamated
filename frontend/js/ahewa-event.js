/* ============================================================
   ahewa-event.js — AHEWA event detail page
   ============================================================ */

let API = null;

if (window.__apiReady) {
  window.__apiReady.then((base) => {
    API = base;
  });
}

let CAN_UPLOAD_PHOTOS = false;
let PHOTOS = [];

function normalizeBackButton() {
  const links = Array.from(document.querySelectorAll('a[href="ahewa.html"]'));
  for (const link of links) {
    if (/back to ahewa dashboard/i.test(link.textContent || "")) {
      link.textContent = "← Back to AHEWA Dashboard";
    }
  }
}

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

function fmtDateTime(value) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleString("en-KE", {
    dateStyle: "medium",
    timeStyle: "short",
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
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + (token || ""),
    ...(options.headers || {}),
  };

  const response = await fetch(API + path, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status}: ${text || response.statusText}`);
  }

  if (response.status === 204) return null;
  return response.json();
}

function getEventId() {
  const params = new URLSearchParams(window.location.search);
  const fromQuery =
    params.get("id") ||
    params.get("event_id") ||
    params.get("welfare_event_id");

  if (fromQuery && String(fromQuery).trim() !== "") {
    const clean = String(fromQuery).trim();
    sessionStorage.setItem("ahewa_selected_event_id", clean);
    return clean;
  }

  // Fallback if the local dev server strips query strings during redirects
  const fromStorage = sessionStorage.getItem("ahewa_selected_event_id");
  if (fromStorage && String(fromStorage).trim() !== "") {
    return String(fromStorage).trim();
  }

  return null;
}

function getPhotoGalleryElements() {
  const targets = new Set();

  const knownIds = [
    "photo-gallery",
    "photos-list",
    "event-photos",
    "gallery-wrap",
    "photos-wrap",
    "ahewa-photos",
    "gallery",
    "photos-grid",
    "ahewa-photo-gallery",
  ];

  for (const id of knownIds) {
    const el = document.getElementById(id);
    if (el) targets.add(el);
  }

  const allEls = Array.from(document.querySelectorAll("div, section, ul, ol"));
  for (const el of allEls) {
    const text = (el.textContent || "").trim();
    if (
      /loading photos/i.test(text) &&
      el.querySelectorAll("div, section, ul, ol").length === 0
    ) {
      targets.add(el);
    }
  }

  const headings = Array.from(
    document.querySelectorAll("h1, h2, h3, h4, h5, h6, label, p")
  );
  const galleryHeading = headings.find((h) =>
    /event photo gallery/i.test((h.textContent || "").trim())
  );
  if (galleryHeading && galleryHeading.nextElementSibling) {
    const next = galleryHeading.nextElementSibling;
    if (!next.id || !next.id.includes("export")) {
      targets.add(next);
    }
  }

  return Array.from(targets);
}

function resolvePhotoSrc(photo) {
  if (!photo) return "";
  if (typeof photo === "string") return photo;

  const raw =
    photo.url ||
    photo.photo_url ||
    photo.image_url ||
    photo.file_url ||
    photo.path ||
    photo.filename ||
    "";

  if (!raw) return "";
  if (
    /^https?:\/\//i.test(raw) ||
    raw.startsWith("data:") ||
    raw.startsWith("blob:")
  ) {
    return raw;
  }

  if (API) {
    const cleanBase = String(API).replace(/\/+$/, "");
    const cleanPath = String(raw).startsWith("/") ? raw : `/${raw}`;
    return cleanBase + cleanPath;
  }

  return raw;
}

function decodeTokenPayload() {
  try {
    const token = localStorage.getItem("asc_token");
    if (!token) return null;

    const parts = token.split(".");
    if (parts.length < 2) return null;

    return JSON.parse(atob(parts[1]));
  } catch {
    return null;
  }
}

function currentUserId() {
  const payload = decodeTokenPayload();
  return payload && payload.id != null ? payload.id : null;
}

function currentUserRole() {
  const payload = decodeTokenPayload();
  return payload && payload.role ? payload.role : null;
}

function sameId(left, right) {
  return left != null && right != null && String(left) === String(right);
}

function renderHeader(details) {
  const event = details.event;
  const element = document.getElementById("event-header");

  if (!element || !event) return;

  const typeLabel =
    event.event_type === "PRINCIPAL"
      ? "Deceased principal"
      : "Deceased dependant";

  let statusBadge = "";

  if (details.access === "full") {
    statusBadge = event.is_disbursed
      ? `<span class="badge" style="background:#d1fae5;color:#065f46;">Disbursed</span>`
      : details.is_fully_approved
      ? `<span class="badge" style="background:#fef3c7;color:#92400e;">Approved — pending disbursement</span>`
      : `<span class="badge badge--pending">Open</span>`;
  }

  element.innerHTML = `
    <div class="page-head page-head--with-actions" style="padding-top:0;">
      <div class="page-head__text">
        <h1 style="font-size:1.6rem;margin-bottom:4px;">
          ${escapeHtml(event.event_title)}
        </h1>
        <p style="margin:0;">
          ${escapeHtml(typeLabel)} ·
          ${fmtMoney(event.contribution_amount)} per member ·
          Event date: ${fmtDate(event.event_date)}
          <br>
          <small style="color:var(--ink-70);">
            Affected member:
            <b>${escapeHtml(event.affected_member_name)}</b>
            (${escapeHtml(event.affected_member_house || "—")}${
              event.affected_member_court
                ? ` · ${escapeHtml(event.affected_member_court)}`
                : ""
            })
          </small>
        </p>
        ${
          event.description
            ? `<p style="margin-top:8px;">${escapeHtml(event.description)}</p>`
            : ""
        }
      </div>
      <div style="flex-shrink:0;">${statusBadge}</div>
    </div>
  `;
}

function renderLimitedView(details) {
  const approvals = document.getElementById("approvals-panel");
  if (approvals && approvals.parentElement) {
    approvals.parentElement.style.display = "none";
  }

  const exportsSection = document.getElementById("exports-section");
  if (exportsSection) {
    exportsSection.style.display = "none";
  }

  const stats = document.getElementById("contrib-stats");
  const table = document.getElementById("contrib-table");
  const contribution = details.my_contribution;

  if (!contribution) {
    if (stats) stats.innerHTML = "";

    if (table) {
      table.innerHTML = `
        <div class="empty-state" style="padding:40px;">
          <b>You are not required to contribute to this event.</b>
          <br><br>
          ${
            details.is_affected_member
              ? "This event was created for you — you are the affected member."
              : "You are not currently an AHEWA member or were not part of AHEWA when this event was created."
          }
        </div>
      `;
    }

    return;
  }

  const due = Number(contribution.amount_due || 0);
  const paid = Number(contribution.amount_paid || 0);
  const remaining = Math.max(0, due - paid);

  const statusBadge =
    contribution.status === "paid"
      ? `<span class="badge badge--verified">Paid</span>`
      : contribution.status === "partial"
      ? `<span class="badge badge--partial">Partial</span>`
      : `<span class="badge badge--overdue">Unpaid</span>`;

  if (stats) {
    stats.innerHTML = `
      <div class="stat-tile stat-tile--info">
        <div class="stat-tile__value">${fmtMoney(due)}</div>
        <div class="stat-tile__label">Your contribution</div>
      </div>
      <div class="stat-tile ${
        contribution.status === "paid" ? "stat-tile--ok" : "stat-tile--warn"
      }">
        <div class="stat-tile__value">${fmtMoney(paid)}</div>
        <div class="stat-tile__label">Amount paid</div>
      </div>
      <div class="stat-tile ${
        remaining > 0 ? "stat-tile--danger" : "stat-tile--ok"
      }">
        <div class="stat-tile__value">${fmtMoney(remaining)}</div>
        <div class="stat-tile__label">Outstanding</div>
      </div>
    `;
  }

  if (table) {
    table.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Event</th>
            <th>Your share</th>
            <th>Paid</th>
            <th>Status</th>
            <th>Paid on</th>
            <th>Receipt</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>${escapeHtml(details.event.event_title)}</td>
            <td>${fmtMoney(due)}</td>
            <td>${fmtMoney(paid)}</td>
            <td>${statusBadge}</td>
            <td>${contribution.paid_at ? fmtDate(contribution.paid_at) : "—"}</td>
            <td>${escapeHtml(contribution.last_receipt || "—")}</td>
          </tr>
        </tbody>
      </table>
    `;

    if (remaining > 0) {
      const payRow = document.createElement("div");
      payRow.style.marginTop = "20px";
      payRow.innerHTML = `
        <a href="billing.html"
           class="btn btn--accent"
           style="display:inline-flex;gap:8px;">
          Pay ${fmtMoney(remaining)} via M-Pesa
        </a>
        <p style="color:var(--ink-70);font-size:0.85rem;margin-top:8px;">
          You will be redirected to your billing page to complete the payment.
        </p>
      `;
      table.insertAdjacentElement("afterend", payRow);
    }
  }
}

function renderFullView(details) {
  const contributions = Array.isArray(details.contributions)
    ? details.contributions
    : [];

  const billed = contributions.length;
  const paidCount = contributions.filter(
    (item) => item.status === "paid"
  ).length;

  const collected = contributions.reduce(
    (sum, item) => sum + Number(item.amount_paid || 0),
    0
  );

  const expected = contributions.reduce(
    (sum, item) => sum + Number(item.amount_due || 0),
    0
  );

  const outstanding = Math.max(0, expected - collected);
  const stats = document.getElementById("contrib-stats");

  if (stats) {
    stats.innerHTML = `
      <div class="stat-tile stat-tile--info">
        <div class="stat-tile__value">${billed}</div>
        <div class="stat-tile__label">Members billed</div>
      </div>
      <div class="stat-tile stat-tile--ok">
        <div class="stat-tile__value">${paidCount} / ${billed}</div>
        <div class="stat-tile__label">Paid</div>
      </div>
      <div class="stat-tile stat-tile--ok">
        <div class="stat-tile__value">${collected.toLocaleString("en-KE")}</div>
        <div class="stat-tile__label">Collected (KSh)</div>
      </div>
      <div class="stat-tile stat-tile--warn">
        <div class="stat-tile__value">${outstanding.toLocaleString("en-KE")}</div>
        <div class="stat-tile__label">Outstanding (KSh)</div>
      </div>
    `;
  }

  const table = document.getElementById("contrib-table");

  if (table) {
    table.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Member</th>
            <th>House</th>
            <th>Amount due</th>
            <th>Amount paid</th>
            <th>Status</th>
            <th>Paid on</th>
            <th>Receipt</th>
          </tr>
        </thead>
        <tbody>
          ${contributions
            .map((contribution, index) => {
              const badge =
                contribution.status === "paid"
                  ? `<span class="badge badge--verified">Paid</span>`
                  : contribution.status === "partial"
                  ? `<span class="badge badge--partial">Partial</span>`
                  : `<span class="badge badge--overdue">Unpaid</span>`;

              return `
                <tr>
                  <td>${index + 1}</td>
                  <td>${escapeHtml(contribution.full_name)}</td>
                  <td>${escapeHtml(contribution.house_number || "—")}</td>
                  <td>${fmtMoney(contribution.amount_due)}</td>
                  <td>${fmtMoney(contribution.amount_paid)}</td>
                  <td>${badge}</td>
                  <td>${
                    contribution.paid_at ? fmtDate(contribution.paid_at) : "—"
                  }</td>
                  <td>${escapeHtml(contribution.last_receipt || "—")}</td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    `;
  }

  renderApprovals(details);
}

function currentRoleFor(details, userId) {
  const signatories = Array.isArray(details.all_signatories)
    ? details.all_signatories
    : [];

  const signatory = signatories.find((item) =>
    sameId(item.resident_id, userId)
  );

  return signatory ? signatory.role : "Signatory";
}

function renderApprovals(details) {
  const element = document.getElementById("approvals-panel");
  if (!element) return;

  const signatories = Array.isArray(details.all_signatories)
    ? details.all_signatories
    : [];

  const approvals = Array.isArray(details.approvals) ? details.approvals : [];

  if (!signatories.length) {
    element.innerHTML = `<div class="empty-state">No signatories designated.</div>`;
    return;
  }

  const userId = currentUserId();
  const role = currentUserRole();
  const isResident = role === "resident";

  const iAmSignatory =
    isResident &&
    signatories.some((item) => sameId(item.resident_id, userId));

  const iAlreadyApproved =
    isResident &&
    approvals.some((item) => sameId(item.signatory_id, userId));

  const signatoryRows = signatories
    .map((signatory) => {
      const approval = approvals.find((item) =>
        sameId(item.signatory_id, signatory.resident_id)
      );

      const isMe = isResident && sameId(signatory.resident_id, userId);

      return `
        <div class="signatory-pill"
             style="border-left-color:${
               approval ? "var(--teal)" : "var(--ochre)"
             };">
          <div class="signatory-pill_role">
            ${escapeHtml(signatory.role)}${isMe ? " (you)" : ""}
          </div>
          <div class="signatory-pill_name">
            ${escapeHtml(signatory.full_name)}
          </div>
          <div style="margin-top:6px;font-size:0.8rem;">
            ${
              approval
                ? `<span style="color:var(--teal);font-weight:600;">
                     Approved ${fmtDateTime(approval.approved_at)}
                   </span>`
                : `<span style="color:var(--ochre-dark);font-weight:600;">
                     Awaiting approval
                   </span>`
            }
          </div>
        </div>
      `;
    })
    .join("");

  const canApprove =
    iAmSignatory && !iAlreadyApproved && !details.event.is_disbursed;

  const canMarkDisbursed =
    details.is_fully_approved &&
    !details.event.is_disbursed &&
    (role === "admin" || role === "super-admin");

  element.innerHTML = `
    <div class="signatories-strip" style="margin-bottom:20px;">
      ${signatoryRows}
    </div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;">
      ${
        canApprove
          ? `<button class="btn btn--accent" id="btn-approve">
               Approve disbursement (as
               ${escapeHtml(currentRoleFor(details, userId))})
             </button>`
          : iAlreadyApproved && !details.event.is_disbursed
          ? `<div class="notice" style="display:inline-block;padding:10px 16px;">
               You have already approved. Waiting on the other signatories.
             </div>`
          : ""
      }

      ${
        canMarkDisbursed
          ? `<button class="btn btn--primary" id="btn-mark-disbursed">
               Mark as disbursed
             </button>`
          : ""
      }

      ${
        details.event.is_disbursed
          ? `<div class="notice" style="display:inline-block;padding:10px 16px;background:var(--teal-tint);color:var(--teal);">
               Disbursed on ${fmtDate(details.event.disbursed_at)}
             </div>`
          : ""
      }
    </div>
  `;

  const approveButton = document.getElementById("btn-approve");
  if (approveButton) {
    approveButton.addEventListener("click", () => approveDisbursement(details));
  }

  const disbursedButton = document.getElementById("btn-mark-disbursed");
  if (disbursedButton) {
    disbursedButton.addEventListener("click", () => markDisbursed(details));
  }
}

async function approveDisbursement(details) {
  const notes = prompt("Any note for the record? (optional)") || null;

  try {
    await authFetch(`/ahewa/events/${details.event.id}/approve-disbursement`, {
      method: "POST",
      body: JSON.stringify({ notes }),
    });

    if (typeof toast === "function") {
      toast("Approval recorded.");
    }
    await loadEvent();
  } catch (error) {
    alert("Could not record approval: " + error.message);
  }
}

async function markDisbursed(details) {
  const confirmed = confirm(
    "Confirm that the funds have been disbursed to the affected member? " +
      "This is a bookkeeping record — actual payment is external."
  );

  if (!confirmed) return;

  const notes = prompt("Disbursement notes? (optional)") || null;

  try {
    await authFetch(`/ahewa/events/${details.event.id}/mark-disbursed`, {
      method: "POST",
      body: JSON.stringify({ notes }),
    });

    if (typeof toast === "function") {
      toast("Marked as disbursed.");
    }
    await loadEvent();
  } catch (error) {
    alert("Could not mark disbursed: " + error.message);
  }
}

function renderPhotos(emptyMessage = "No photos uploaded yet.") {
  const galleries = getPhotoGalleryElements();
  if (!galleries.length) return;

  const html =
    !Array.isArray(PHOTOS) || !PHOTOS.length
      ? `<div class="empty-state">${escapeHtml(emptyMessage)}</div>`
      : `
        <div class="photo-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px;">
          ${PHOTOS.map((photo) => {
            const src = resolvePhotoSrc(photo);
            const caption = typeof photo === "object" ? photo.caption || "" : "";
            return `
              <figure style="margin:0;">
                ${
                  src
                    ? `<a href="${escapeHtml(src)}" target="_blank" rel="noopener noreferrer">
                         <img src="${escapeHtml(src)}"
                              alt="${escapeHtml(caption || "Event photo")}"
                              style="width:100%;height:140px;object-fit:cover;border-radius:8px;display:block;">
                       </a>`
                    : `<div class="empty-state">Image unavailable</div>`
                }
                ${
                  caption
                    ? `<figcaption style="font-size:0.8rem;color:var(--ink-70);margin-top:4px;">
                         ${escapeHtml(caption)}
                       </figcaption>`
                    : ""
                }
              </figure>
            `;
          }).join("")}
        </div>
      `;

  for (const gallery of galleries) {
    gallery.innerHTML = html;
  }
}

async function loadPhotos(eventId, details = null) {
  const embedded = Array.isArray(details?.photos)
    ? details.photos
    : Array.isArray(details?.event?.photos)
    ? details.event.photos
    : null;

  if (embedded) {
    PHOTOS = embedded;
    renderPhotos();
    return;
  }

  try {
    const data = await authFetch(
      `/ahewa/events/${encodeURIComponent(eventId)}/photos`
    );
    console.log("[ahewa-event] photos response:", data);

    PHOTOS = Array.isArray(data)
      ? data
      : Array.isArray(data?.photos)
      ? data.photos
      : Array.isArray(data?.data)
      ? data.data
      : [];

    renderPhotos();
  } catch (error) {
    console.warn("[ahewa-event] photos fetch error:", error);
    PHOTOS = [];
    renderPhotos("No photos uploaded yet.");
  }
}

async function downloadBlob(response, filename) {
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();

  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportEvent(format, button, originalLabel) {
  const id = getEventId();

  if (!id) {
    alert("Invalid event ID.");
    return;
  }

  try {
    button.disabled = true;
    button.textContent = "Preparing…";

    if (!API && typeof window.discoverApiBase === "function") {
      API = await window.discoverApiBase();
    }

    if (!API) {
      throw new Error("The API base URL has not been discovered.");
    }

    const token = localStorage.getItem("asc_token");
    const response = await fetch(
      `${API}/ahewa/events/${encodeURIComponent(id)}/export.${format}`,
      {
        headers: {
          Authorization: `Bearer ${token || ""}`,
        },
      }
    );

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(`HTTP ${response.status}: ${text || response.statusText}`);
    }

    await downloadBlob(response, `ahewa-event-${id}.${format}`);
  } catch (error) {
    alert("Export failed: " + error.message);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}

function setupExports() {
  const xlsx = document.getElementById("btn-export-xlsx");
  const pdf = document.getElementById("btn-export-pdf");

  if (xlsx) {
    xlsx.addEventListener("click", () => exportEvent("xlsx", xlsx, "Excel"));
  }

  if (pdf) {
    pdf.addEventListener("click", () => exportEvent("pdf", pdf, "PDF"));
  }
}

function clearLoadingPlaceholders(messageHtml) {
  const contribTable = document.getElementById("contrib-table");
  if (contribTable && contribTable.textContent.includes("Loading")) {
    contribTable.innerHTML = messageHtml;
  }

  const approvals = document.getElementById("approvals-panel");
  if (approvals && approvals.textContent.includes("Loading")) {
    approvals.innerHTML = messageHtml;
  }

  renderPhotos("No photos available.");
}

async function loadEvent() {
  const id = getEventId();

  if (!id) {
    const header = document.getElementById("event-header");
    if (header) {
      header.innerHTML = `
        <div class="empty-state" style="color:var(--clay);">
          Invalid event ID. Open this page from
          <a href="ahewa-events.html">AHEWA Events</a>
          by clicking <b>View</b>.
        </div>
      `;
    }
    clearLoadingPlaceholders(
      `<div class="empty-state">No event selected.</div>`
    );
    return false;
  }

  try {
    const details = await authFetch(
      `/ahewa/events/${encodeURIComponent(id)}`
    );

    if (!details || !details.event) {
      throw new Error("The server returned an invalid event response.");
    }

    CAN_UPLOAD_PHOTOS = Boolean(details.can_upload_photos);

    renderHeader(details);

    if (details.access === "full") {
      renderFullView(details);
    } else {
      renderLimitedView(details);
    }

    await loadPhotos(id, details);
    return true;
  } catch (error) {
    console.error("[ahewa-event] load failed:", error);

    const header = document.getElementById("event-header");
    if (header) {
      header.innerHTML = `
        <div class="empty-state" style="color:var(--clay);">
          Failed to load event: ${escapeHtml(error.message)}
        </div>
      `;
    }
    clearLoadingPlaceholders(
      `<div class="empty-state" style="color:var(--clay);">Could not load details.</div>`
    );
    return false;
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  normalizeBackButton();

  if (typeof requireAuth === "function" && !requireAuth()) {
    return;
  }

  setupExports();
  await loadEvent();
  normalizeBackButton();
});