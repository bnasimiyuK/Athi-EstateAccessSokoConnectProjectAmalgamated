/* ============================================================
   ahewa.js — Welfare Portal home
   Renders: signatories strip, member roster, events list,
            and the "Create event" modal.

   Access control:
     - Signatories, admins, super-admins see the full roster.
     - Regular AHEWA members see ONLY their own financial row
       and personal stats. The create-event button is hidden.
   ============================================================ */

/* API base is resolved asynchronously by api.js at page load. */
let API = null;
const eventCache = new Map();

if (window.__apiReady) {
  window.__apiReady.then((base) => { API = base; });
}

/* ------------------------------------------------------------ */
async function authFetch(path, options = {}) {
  if (!API && typeof window.discoverApiBase === "function") {
    API = await window.discoverApiBase();
  }

  const token = localStorage.getItem("asc_token");
  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + (token || ""),
    ...(options.headers || {}),
  };

  const res = await fetch(API + path, { ...options, headers });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${text || res.statusText}`);
  }

  // DELETE may successfully return HTTP 204 with no JSON body.
  if (res.status === 204) return null;
  return res.json();
}

/* ---------------- identity helpers ---------------- */
function getCurrentUser() {
  try {
    const raw = localStorage.getItem("asc_user");
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function normaliseRole(role) {
  return String(role || "").toLowerCase().replace(/[_\s]/g, "-");
}

function isAdminUser(user) {
  const r = normaliseRole(user && user.role);
  return r === "admin" || r === "super-admin";
}

/**
 * Try to find this user's AHEWA member record.
 * We try several common identifiers so this works whether the
 * backend exposes resident_id, user_id, phone, or just a name.
 */
function findMyMember(members, user) {
  if (!user || !Array.isArray(members)) return null;

  // Preferred: match by stable id fields
  if (user.residentId != null) {
    const m = members.find(x =>
      String(x.resident_id ?? x.residentId) === String(user.residentId));
    if (m) return m;
  }
  if (user.id != null) {
    const m = members.find(x =>
      String(x.user_id ?? x.userId ?? x.id) === String(user.id));
    if (m) return m;
  }

  // Fallback: phone
  if (user.phone) {
    const digits = String(user.phone).replace(/\D/g, "");
    const m = members.find(x => {
      const p = String(x.phone || "").replace(/\D/g, "");
      return p && p === digits;
    });
    if (m) return m;
  }

  // Last resort: name match (case-insensitive)
  if (user.name) {
    const n = String(user.name).trim().toLowerCase();
    const m = members.find(x =>
      String(x.full_name || "").trim().toLowerCase() === n);
    if (m) return m;
  }

  return null;
}

/**
 * Privileged = admin / super-admin, OR the matched member is a
 * designated signatory (chairperson, secretary, treasurer).
 */
function isPrivileged(user, myMember) {
  if (isAdminUser(user)) return true;
  return !!(myMember && myMember.is_signatory);
}

/* ---------------- formatting ---------------- */
function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-KE", {
    year: "numeric", month: "short", day: "numeric",
  });
}

function fmtMoney(n) {
  return "KSh " + Number(n || 0).toLocaleString();
}

/* ============================================================
   SIGNATORIES STRIP — visible to all AHEWA members
   ============================================================ */
async function loadSignatories(members) {
  const el = document.getElementById("signatories-strip");
  if (!el) return;
  const sigs = members.filter(m => m.is_signatory);

  if (!sigs.length) {
    el.innerHTML = `<div class="empty-state">No signatories designated.</div>`;
    return;
  }

  el.innerHTML = sigs.map(s => `
    <div class="signatory-pill">
      <div class="signatory-pill_role">${escapeHtml(s.signatory_role || "Signatory")}</div>
      <div class="signatory-pill_name">${escapeHtml(s.full_name)}</div>
      <div class="signatory-pill_house">${escapeHtml(s.house_number || "—")}</div>
    </div>
  `).join("");
}

/* ============================================================
   MEMBERS TABLE
   ------------------------------------------------------------
   viewAll = true   → full roster + group totals (privileged)
   viewAll = false  → only the signed-in member's own row +
                      personal stats
   ============================================================ */
function renderMembers(members, viewAll, myMember) {
  const el = document.getElementById("members-table-wrap");
  if (!el) return;

  /* ---------- stat tiles ---------- */
  const tileMembers     = document.getElementById("stat-members");
  const tileCollected   = document.getElementById("stat-collected");
  const tileOutstanding = document.getElementById("stat-outstanding");
  const tileEvents      = document.getElementById("stat-events");

  const labelMembers     = tileMembers     && tileMembers.parentElement.querySelector(".stat-tile__label");
  const labelCollected   = tileCollected   && tileCollected.parentElement.querySelector(".stat-tile__label");
  const labelOutstanding = tileOutstanding && tileOutstanding.parentElement.querySelector(".stat-tile__label");

  if (viewAll) {
    /* -------- privileged: group-wide totals -------- */
    const totalCollected   = members.reduce((s, m) => s + Number(m.total_contributed || 0), 0);
    const totalOutstanding = members.reduce((s, m) => s + Number(m.outstanding || 0), 0);

    if (tileMembers)     tileMembers.textContent     = members.length;
    if (tileCollected)   tileCollected.textContent   = totalCollected.toLocaleString();
    if (tileOutstanding) tileOutstanding.textContent = totalOutstanding.toLocaleString();
    if (labelMembers)     labelMembers.textContent     = "Total members";
    if (labelCollected)   labelCollected.textContent   = "Total collected (KSh)";
    if (labelOutstanding) labelOutstanding.textContent = "Total outstanding (KSh)";
  } else {
    /* -------- regular member: personal stats -------- */
    if (!myMember) {
      if (tileMembers)     tileMembers.textContent     = "—";
      if (tileCollected)   tileCollected.textContent   = "—";
      if (tileOutstanding) tileOutstanding.textContent = "—";
      if (labelMembers)     labelMembers.textContent     = "My membership";
      if (labelCollected)   labelCollected.textContent   = "My contribution (KSh)";
      if (labelOutstanding) labelOutstanding.textContent = "My outstanding (KSh)";
    } else {
      if (tileMembers)     tileMembers.textContent     = 1;
      if (tileCollected)   tileCollected.textContent   = Number(myMember.total_contributed || 0).toLocaleString();
      if (tileOutstanding) tileOutstanding.textContent = Number(myMember.outstanding || 0).toLocaleString();
      if (labelMembers)     labelMembers.textContent     = "My membership";
      if (labelCollected)   labelCollected.textContent   = "My contribution (KSh)";
      if (labelOutstanding) labelOutstanding.textContent = "My outstanding (KSh)";
    }
  }

  /* ---------- table rows ---------- */
  const rows = viewAll
    ? members
    : (myMember ? [myMember] : []);

  if (!rows.length) {
    el.innerHTML = `<div class="empty-state">You are not registered as an AHEWA member yet.</div>`;
    return;
  }

  el.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Name</th>
          <th>House</th>
          <th>Court</th>
          <th>Joined</th>
          <th>Role</th>
          <th>Contributed</th>
          <th>Outstanding</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((m, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(m.full_name)}</td>
            <td>${escapeHtml(m.house_number || "—")}</td>
            <td>${escapeHtml(m.court_name || "—")}${m.phase ? ` · Phase ${m.phase}` : ""}</td>
            <td>${fmtDate(m.joined_at)}</td>
            <td>${m.is_signatory
              ? `<span class="badge badge--verified">${escapeHtml(m.signatory_role || "Signatory")}</span>`
              : `<span class="meta">Member</span>`}</td>
            <td>${fmtMoney(m.total_contributed)}</td>
            <td>${Number(m.outstanding) > 0
              ? `<span style="color:var(--clay); font-weight:600;">${fmtMoney(m.outstanding)}</span>`
              : `<span style="color:var(--teal);">—</span>`}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

/* ============================================================
   EVENTS TABLE
   ------------------------------------------------------------
   Community-wide welfare events are shown to everyone (this
   is a mutual-aid ledger, not private data), but only privileged
   users can create new ones. The "View →" link is available to
   all so members can see the event they are contributing to.
   ============================================================ */
function renderEvents(events, canManage) {
  const el = document.getElementById("events-table-wrap");
  if (!el) return;

  eventCache.clear();
  events.forEach((event) => eventCache.set(String(event.id), event));

  const tileEvents = document.getElementById("stat-events");
  if (tileEvents) {
    tileEvents.textContent = events.filter((event) => !event.is_closed).length;
  }

  if (!events.length) {
    el.innerHTML = `<div class="empty-state">No welfare events yet.</div>`;
    return;
  }

  el.innerHTML = `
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
          <th>Actions</th>
        </tr>
      </thead>
      <tbody>
        ${events.map((event) => {
          const expected = Number(event.expected || 0);
          const collected = Number(event.collected || 0);
          const pct = expected ? Math.round((collected / expected) * 100) : 0;
          const typeLabel =
            event.event_type === "PRINCIPAL" ? "Principal" : "Dependant";

          const statusBadge = event.is_disbursed
            ? `<span class="badge" style="background:#d1fae5;color:#065f46;">Disbursed</span>`
            : (event.approvals_count >= 3
              ? `<span class="badge" style="background:#fef3c7;color:#92400e;">Approved — pending disbursement</span>`
              : `<span class="badge badge--pending">Open</span>`);

          const manageButtons = canManage
            ? `
              <button
                class="btn btn--ghost btn--small"
                type="button"
                data-edit-event="${escapeHtml(event.id)}">
                Edit
              </button>
              <button
                class="btn btn--ghost btn--small"
                type="button"
                data-delete-event="${escapeHtml(event.id)}">
                Delete
              </button>
            `
            : "";

          return `
            <tr>
              <td>${fmtDate(event.event_date)}</td>
              <td>${escapeHtml(event.event_title)}</td>
              <td>
                ${escapeHtml(event.affected_member_name)}
                <span class="meta">(${escapeHtml(event.affected_member_house || "—")})</span>
              </td>
              <td>${typeLabel}</td>
              <td>${fmtMoney(event.contribution_amount)}</td>
              <td>${Number(event.members_paid || 0)} / ${Number(event.members_billed || 0)}</td>
              <td>${fmtMoney(collected)}
                <span class="meta">of ${fmtMoney(expected)} (${pct}%)</span>
              </td>
              <td>${statusBadge}</td>
              <td>
                <a class="btn btn--ghost btn--small"
                   href="ahewa-event.html?id=${encodeURIComponent(event.id)}">
                  View →
                </a>
                ${manageButtons}
              </td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  `;
}
/* ============================================================
   CREATE EVENT MODAL — only wired for privileged users
   ============================================================ */
function setupCreateModal(members, canManage) {
  const modal = document.getElementById("modal-new-event");
  const openBtn = document.getElementById("btn-new-event");
  const closeBtn = document.getElementById("btn-cancel-event");
  const form = document.getElementById("form-new-event");
  const affectedSel = document.getElementById("ev-affected");
  const typeSel = document.getElementById("ev-type");
  const titleInput = document.getElementById("ev-title");
  const dateInput = document.getElementById("ev-date");
  const descriptionInput = document.getElementById("ev-description");
  const preview = document.getElementById("ev-preview");
  const eventIdInput = document.getElementById("ev-id");
  const modalTitle = document.getElementById("ev-modal-title");
  const submitButton = document.getElementById("btn-submit-event");

  if (!canManage) {
    if (openBtn) openBtn.style.display = "none";
    if (modal) modal.classList.remove("is-open");
    return;
  }

  if (!modal || !openBtn || !form || !affectedSel) return;

  openBtn.style.display = "";
  affectedSel.innerHTML =
    `<option value="">Select AHEWA member…</option>` +
    members.map((member) =>
      `<option value="${escapeHtml(member.id)}">${escapeHtml(member.full_name)} — ${escapeHtml(member.house_number || "—")}</option>`
    ).join("");

  const setCreateMode = () => {
    form.reset();
    eventIdInput.value = "";
    affectedSel.disabled = false;
    if (modalTitle) modalTitle.textContent = "Create welfare event";
    if (submitButton) submitButton.textContent = "Create & invoice members";
    if (dateInput) dateInput.value = new Date().toISOString().slice(0, 10);
    if (preview) preview.style.display = "none";
    modal.classList.add("is-open");
  };

  const setEditMode = (event) => {
    form.reset();
    eventIdInput.value = event.id;
    affectedSel.value = String(event.affected_member_id || "");
    affectedSel.disabled = true; // Editing the billed member set is not supported.
    typeSel.value = event.event_type || "";
    titleInput.value = event.event_title || "";
    titleInput.dataset.autofilled = "0";
    descriptionInput.value = event.description || "";
    dateInput.value = event.event_date
      ? String(event.event_date).slice(0, 10)
      : "";

    if (modalTitle) modalTitle.textContent = "Edit welfare event";
    if (submitButton) submitButton.textContent = "Save event changes";
    if (preview) preview.style.display = "none";
    modal.classList.add("is-open");
  };

  openBtn.addEventListener("click", setCreateMode);

  if (closeBtn) {
    closeBtn.addEventListener("click", () => {
      modal.classList.remove("is-open");
    });
  }

  modal.addEventListener("click", (event) => {
    if (event.target === modal) modal.classList.remove("is-open");
  });

  function updatePreview() {
    const affectedId = parseInt(affectedSel.value, 10);
    const type = typeSel.value;

    if (!affectedId || !type) {
      if (preview) preview.style.display = "none";
      return;
    }

    // Testing fees: PRINCIPAL KSh 2, DEPENDANT KSh 1.
    const amount = type === "PRINCIPAL" ? 2 : 1;
    const billingCount = Math.max(0, members.length - 1);
    const total = amount * billingCount;
    const selectedText =
      affectedSel.options[affectedSel.selectedIndex].textContent;

    if (!titleInput.value || titleInput.dataset.autofilled === "1") {
      const memberName = selectedText.split(" — ")[0];
      titleInput.value =
        `AHEWA Welfare contributions update for ${memberName}`;
      titleInput.dataset.autofilled = "1";
    }

    if (preview) {
      preview.style.display = "block";
      preview.innerHTML = `
        <b>Preview:</b> ${billingCount} members billed × ${fmtMoney(amount)} =
        <b>${fmtMoney(total)}</b> expected.
        <br><small>Affected member (${escapeHtml(selectedText)}) is excluded.</small>
      `;
    }
  }

  affectedSel.addEventListener("change", updatePreview);
  typeSel.addEventListener("change", updatePreview);
  titleInput.addEventListener("input", () => {
    titleInput.dataset.autofilled = "0";
  });

  // One delegated handler keeps edit/delete working after the table rerenders.
  document.addEventListener("click", async (event) => {
    const editButton = event.target.closest("[data-edit-event]");
    const deleteButton = event.target.closest("[data-delete-event]");

    if (editButton) {
      const eventRecord = eventCache.get(editButton.dataset.editEvent);
      if (eventRecord) setEditMode(eventRecord);
      return;
    }

    if (deleteButton) {
      const eventRecord = eventCache.get(deleteButton.dataset.deleteEvent);
      if (!eventRecord) return;

      const confirmed = window.confirm(
        `Delete "${eventRecord.event_title}" and its unpaid invoices? ` +
        "This cannot be undone. Events with payments cannot be deleted."
      );
      if (!confirmed) return;

      deleteButton.disabled = true;
      try {
        await authFetch(`/ahewa/events/${encodeURIComponent(eventRecord.id)}`, {
          method: "DELETE",
        });
        if (typeof window.toast === "function") {
          window.toast("Event deleted.");
        }
        await loadAll();
      } catch (error) {
        alert("Could not delete event: " + error.message);
      } finally {
        deleteButton.disabled = false;
      }
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const id = eventIdInput.value;
    const button = submitButton;
    button.disabled = true;
    button.textContent = id ? "Saving…" : "Creating…";

    try {
      const payload = {
        event_type: typeSel.value,
        event_title: titleInput.value.trim(),
        description: descriptionInput.value.trim() || null,
        event_date: dateInput.value,
      };

      let response;

      if (id) {
        response = await authFetch(`/ahewa/events/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      } else {
        payload.affected_member_id = parseInt(affectedSel.value, 10);
        response = await authFetch("/ahewa/events", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      modal.classList.remove("is-open");
      if (typeof window.toast === "function") {
        window.toast(id ? "Event updated." : "Event created.");
      }
      await loadAll();
      return response;
    } catch (error) {
      alert(`Could not ${id ? "update" : "create"} event: ${error.message}`);
    } finally {
      button.disabled = false;
      button.textContent = eventIdInput.value
        ? "Save event changes"
        : "Create & invoice members";
      affectedSel.disabled = false;
    }
  });
}
/* ============================================================
   MAIN LOAD
   ============================================================ */
async function loadAll() {
  const user = getCurrentUser();

  try {
    const [members, events] = await Promise.all([
      authFetch("/ahewa/members"),
      authFetch("/ahewa/events"),
    ]);

    /* Identify the logged-in user's own member record + permissions */
    const myMember  = findMyMember(members, user);
    const viewAll   = isPrivileged(user, myMember);

    /* Signatories strip is fine to show to everyone */
    await loadSignatories(members);

    /* Roster: full for privileged users, single-row for members */
    renderMembers(members, viewAll, myMember);

    /* Events ledger stays visible to everyone */
    renderEvents(events, viewAll);

    /* Only privileged users can create new events.
       Non-privileged users get the button hidden and no listeners. */
    const createBtn = document.getElementById("btn-new-event");
    if (createBtn && !viewAll) createBtn.style.display = "none";

    /* Keep the affected-member dropdown fresh (only populated for
       privileged users — regular members have no modal). */
    if (viewAll) {
      const affectedSel = document.getElementById("ev-affected");
      if (affectedSel) {
        const current = affectedSel.value;
        affectedSel.innerHTML =
          `<option value="">Select AHEWA member…</option>` +
          members.map(m =>
            `<option value="${m.id}">${escapeHtml(m.full_name)} — ${escapeHtml(m.house_number || "—")}</option>`
          ).join("");
        affectedSel.value = current;
      }
    }
  } catch (err) {
    console.error("[ahewa] load failed:", err);
    const wrap = document.getElementById("members-table-wrap");
    if (wrap) {
      wrap.innerHTML =
        `<div class="empty-state" style="color:var(--clay);">Failed to load: ${escapeHtml(err.message)}</div>`;
    }
  }
}

/* ============================================================
   INIT
   ------------------------------------------------------------
   Access control (who can open this page at all) is enforced
   by access.js via <body data-requires="auth ahewa">.
   Per-user visibility of member data is enforced here.
   ============================================================ */
document.addEventListener("DOMContentLoaded", async () => {
  try {
    const user = getCurrentUser();
    const members = await authFetch("/ahewa/members");
    const myMember = findMyMember(members, user);
    const canCreate = isPrivileged(user, myMember);

    setupCreateModal(members, canCreate);
  } catch (err) {
    console.error("[ahewa] init failed:", err);
    // Even if init partially fails, loadAll() below can still
    // render whatever the user is allowed to see.
  }

  await loadAll();
});