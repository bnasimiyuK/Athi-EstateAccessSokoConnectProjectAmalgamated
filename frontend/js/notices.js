/* ============================================================
   notices.js — Estate notice board
   Reads + writes /api/notices.
   Admin/super can create/edit/delete. Everyone can read.
   Polls for new notices and displays them in the notification bell.
   Safe on other pages — bails out if the notice-board UI is absent.
   ============================================================ */

const NOTICES_PER_PAGE = 20;
const NOTICE_POLL_INTERVAL_MS = 30_000;
const NOTIFICATION_STORAGE_KEY = "asc_notice_notifications_v1";
const SEEN_NOTICE_STORAGE_KEY = "asc_seen_notice_ids_v1";
const MAX_STORED_NOTIFICATIONS = 50;
const MAX_SEEN_NOTICE_IDS = 200;

const noticesState = {
  page: 1,
  limit: NOTICES_PER_PAGE,
  total: 0,
  totalPages: 1,
  filters: { q: "", category: "" },
};

let editingNoticeId = null;
let noticePollTimer = null;
let knownNoticeIds = new Set();
let savedNotifications = [];
let notificationPollInitialized = false;

const CATEGORY_META = {
  utility:   { label: "Utility",   icon: "💧" },
  security:  { label: "Security",  icon: "🛡️" },
  rules:     { label: "Rules",     icon: "📋" },
  event:     { label: "Event",     icon: "🎉" },
  billing:   { label: "Billing",   icon: "🧾" },
  service:   { label: "Service",   icon: "🛠️" },
  community: { label: "Community", icon: "🏘️" },
};

/* ------------------------------------------------------------
   Role helpers
   ------------------------------------------------------------ */
function getRoleFromToken() {
  try {
    const token = typeof getToken === "function" ? getToken() : null;
    if (!token) return null;

    const payload = JSON.parse(atob(token.split(".")[1]));
    return payload && payload.role ? payload.role : null;
  } catch {
    return null;
  }
}

function getCurrentRole() {
  try {
    const user = typeof getCurrentUser === "function"
      ? getCurrentUser()
      : null;

    if (user && user.role) return user.role;
  } catch {
    // Fall back to the token role.
  }

  return getRoleFromToken();
}

function isAdmin() {
  const role = getCurrentRole();
  return role === "admin" || role === "super" || role === "super-admin";
}

function isSuperAdmin() {
  const role = getCurrentRole();
  return role === "super" || role === "super-admin";
}

/* ------------------------------------------------------------
   Helpers
   ------------------------------------------------------------ */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[character]));
}

function relativeTime(value) {
  if (!value) return "";

  const timestamp = new Date(value).getTime();
  if (Number.isNaN(timestamp)) return "";

  const difference = Date.now() - timestamp;
  const minutes = Math.floor(difference / 60_000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Date(value).toLocaleDateString();
}

function readLocalJson(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn("[notices] could not save notification data:", error);
  }
}

function getNoticeId(notice) {
  return notice && notice.id != null ? String(notice.id) : "";
}

function getNoticeText(notice) {
  return notice?.text ?? notice?.body ?? "";
}

function getNoticeCreatedAt(notice) {
  return notice?.created_at ?? notice?.createdAt ?? null;
}

function toastMessage(message) {
  if (typeof window.toast === "function") {
    window.toast(message);
  } else {
    console.log("[notices]", message);
  }
}

/* ------------------------------------------------------------
   Header — only on pages that contain the notice-board UI
   ------------------------------------------------------------ */
function renderHeader() {
  const role = getCurrentRole();

  if (role) {
    const chip = document.getElementById("user-chip");
    const nameElement = document.getElementById("chip-name");
    const roleElement = document.getElementById("chip-role");
    const loginLink = document.getElementById("login-link");
    const logoutButton = document.getElementById("logoutBtn");

    if (chip) chip.style.display = "";
    if (loginLink) loginLink.style.display = "none";
    if (logoutButton) logoutButton.style.display = "";

    try {
      const user = getCurrentUser();
      if (nameElement && user) {
        nameElement.textContent =
          user.fullName || user.name || "Member";
      }
    } catch {
      // Ignore unavailable user details.
    }

    if (roleElement) {
      roleElement.textContent = role.toUpperCase();
      roleElement.style.background =
        role === "super" || role === "super-admin"
          ? "var(--ink)"
          : "var(--ochre)";
    }
  }

  if (isAdmin()) {
    const adminMenu = document.getElementById("admin-menu-slot");
    const adminActions = document.getElementById("admin-actions");

    if (adminMenu) adminMenu.style.display = "";
    if (adminActions) adminActions.style.display = "";

    document.querySelectorAll("[data-super-only]").forEach((element) => {
      element.style.display = isSuperAdmin() ? "" : "none";
    });
  }

  document.querySelectorAll(".nav-dropdown > a").forEach((toggle) => {
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();

      const menu = toggle.nextElementSibling;
      if (!menu) return;

      document.querySelectorAll(".dropdown-menu.show").forEach((item) => {
        if (item !== menu) item.classList.remove("show");
      });

      menu.classList.toggle("show");
    });
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".nav-dropdown")) {
      document.querySelectorAll(".dropdown-menu.show")
        .forEach((menu) => menu.classList.remove("show"));
    }
  });
}

/* ------------------------------------------------------------
   Notice list loading and rendering
   ------------------------------------------------------------ */
async function loadNotices() {
  const element = document.getElementById("notices-list");
  if (!element) return;

  element.innerHTML = `<div class="empty-state">Loading notices…</div>`;

  let result;

  try {
    const params = {
      page: noticesState.page,
      limit: noticesState.limit,
      ...(noticesState.filters.q
        ? { q: noticesState.filters.q }
        : {}),
      ...(noticesState.filters.category
        ? { category: noticesState.filters.category }
        : {}),
    };

    result = await Api.getNotices(params);
  } catch (error) {
    console.error("[notices] load failed:", error);

    element.innerHTML = `
      <div class="empty-state" style="color:var(--clay)">
        Could not load notices: ${escapeHtml(error.message)}
      </div>
    `;
    return;
  }

  const rows = Array.isArray(result)
    ? result
    : Array.isArray(result?.data)
      ? result.data
      : [];

  noticesState.total = result?.total ?? rows.length;
  noticesState.page = result?.page ?? noticesState.page;
  noticesState.totalPages = result?.totalPages ?? 1;

  setText("hero-total", noticesState.total);

  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  setText(
    "hero-recent",
    rows.filter((notice) => {
      const createdAt = getNoticeCreatedAt(notice);
      return createdAt && new Date(createdAt).getTime() > sevenDaysAgo;
    }).length
  );

  setText(
    "hero-pinned",
    rows.filter((notice) => notice.pinned).length
  );

  setText(
    "results-count",
    `Showing ${rows.length} of ${noticesState.total} notices`
  );

  if (!rows.length) {
    element.innerHTML =
      `<div class="empty-state">No notices match your filters.</div>`;

    const pager = document.getElementById("pagination");
    if (pager) pager.innerHTML = "";
    return;
  }

  element.innerHTML = `
    <div class="notice-list">
      ${rows.map(renderNoticeItem).join("")}
    </div>
  `;

  wireActions();
  renderPagination();
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function renderNoticeItem(notice) {
  const category = CATEGORY_META[notice.category] || {
    label: notice.category || "Notice",
    icon: "📌",
  };

  const adminUser = isAdmin();
  const pinnedClass = notice.pinned ? " is-pinned" : "";
  const body = getNoticeText(notice);
  const createdAt = getNoticeCreatedAt(notice);
  const author = notice.author_name ?? notice.author ?? null;
  const noticeId = getNoticeId(notice);

  const safeCategoryClass = String(notice.category || "service")
    .replace(/[^a-zA-Z0-9_-]/g, "");

  const actions = adminUser
    ? `
      <div class="notice-item__actions">
        <button class="btn btn--ghost btn--small"
                type="button"
                data-edit="${escapeHtml(noticeId)}"
                title="Edit notice">
          Edit
        </button>
        <button class="btn btn--danger btn--small"
                type="button"
                data-delete="${escapeHtml(noticeId)}"
                title="Delete notice">
          Delete
        </button>
      </div>
    `
    : "";

  return `
    <article class="notice-item${pinnedClass}"
             id="notice-${escapeHtml(noticeId)}"
             data-notice-id="${escapeHtml(noticeId)}">
      <div class="notice-item__icon notice-item__icon--${safeCategoryClass}">
        ${category.icon}
      </div>
      <div>
        <div class="notice-item__head">
          ${notice.pinned
            ? `<span class="notice-item__badge notice-item__pinned-badge">📌 Pinned</span>`
            : ""}
          <span class="notice-item__badge">
            ${escapeHtml(category.label)}
          </span>
          <h3 class="notice-item__title">
            ${escapeHtml(notice.title)}
          </h3>
        </div>
        <p class="notice-item__body">${escapeHtml(body)}</p>
        <div class="notice-item__meta">
          <span>${escapeHtml(relativeTime(createdAt))}</span>
          ${author
            ? `<span>· by ${escapeHtml(author)}</span>`
            : ""}
        </div>
      </div>
      ${actions}
    </article>
  `;
}

function wireActions() {
  document.querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", async () => {
      const id = button.dataset.delete;

      if (!confirm("Delete this notice? This cannot be undone.")) return;

      button.disabled = true;
      button.textContent = "Deleting…";

      try {
        await Api.deleteNotice(id);
        toastMessage("Notice deleted.");
        await loadNotices();
      } catch (error) {
        console.error("[notices] delete failed:", error);
        toastMessage(error.message || "Could not delete notice.");
        button.disabled = false;
        button.textContent = "Delete";
      }
    });
  });

  document.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", () => {
      openComposeForEdit(button.dataset.edit);
    });
  });
}

/* ------------------------------------------------------------
   Pagination
   ------------------------------------------------------------ */
function renderPagination() {
  const element = document.getElementById("pagination");
  if (!element) return;

  if (noticesState.totalPages <= 1) {
    element.innerHTML = "";
    return;
  }

  const previousDisabled =
    noticesState.page <= 1 ? "disabled" : "";
  const nextDisabled =
    noticesState.page >= noticesState.totalPages ? "disabled" : "";

  element.innerHTML = `
    <div class="pagination"
         style="display:flex;justify-content:space-between;align-items:center;
                gap:12px;margin-top:18px;padding:12px 4px;
                border-top:1px solid var(--line);">
      <div style="font-size:.9rem;color:var(--ink-70);">
        Page <b>${noticesState.page}</b> of
        <b>${noticesState.totalPages}</b>
      </div>
      <div style="display:flex;gap:8px;">
        <button class="btn btn--ghost btn--small"
                type="button"
                data-page="prev"
                ${previousDisabled}>
          « Prev
        </button>
        <button class="btn btn--ghost btn--small"
                type="button"
                data-page="next"
                ${nextDisabled}>
          Next »
        </button>
      </div>
    </div>
  `;

  element.querySelectorAll("[data-page]").forEach((button) => {
    button.addEventListener("click", () => {
      if (button.dataset.page === "prev" && noticesState.page > 1) {
        noticesState.page--;
      }

      if (
        button.dataset.page === "next" &&
        noticesState.page < noticesState.totalPages
      ) {
        noticesState.page++;
      }

      loadNotices();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
}

/* ------------------------------------------------------------
   Notification bell
   ------------------------------------------------------------ */
function loadSavedNotifications() {
  const saved = readLocalJson(NOTIFICATION_STORAGE_KEY, []);
  savedNotifications = Array.isArray(saved) ? saved : [];
}

function saveNotifications() {
  savedNotifications = savedNotifications
    .slice(0, MAX_STORED_NOTIFICATIONS);

  writeLocalJson(NOTIFICATION_STORAGE_KEY, savedNotifications);
  renderNotificationCenter();
}

function renderNotificationCenter() {
  const badge = document.getElementById("notice-bell-count");
  const list = document.getElementById("notice-notification-list");
  const permissionButton =
    document.getElementById("enable-browser-notifications");

  const unreadCount = savedNotifications.filter(
    (notification) => !notification.read
  ).length;

  if (badge) {
    badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
    badge.hidden = unreadCount === 0;
  }

  if (permissionButton) {
    const supported = "Notification" in window;
    permissionButton.hidden =
      !supported || Notification.permission === "granted";

    if (supported && Notification.permission === "denied") {
      permissionButton.textContent = "Browser alerts are blocked";
      permissionButton.disabled = true;
    } else {
      permissionButton.textContent = "Enable browser alerts";
      permissionButton.disabled = false;
    }
  }

  if (!list) return;

  if (!savedNotifications.length) {
    list.innerHTML = `
      <p class="notice-notification-empty">
        No new notices yet. This panel updates automatically.
      </p>
    `;
    return;
  }

  list.innerHTML = savedNotifications.map((notification) => `
    <button
      type="button"
      class="notice-notification${notification.read ? "" : " is-unread"}"
      data-notification-id="${escapeHtml(notification.id)}">
      <span class="notice-notification__icon" aria-hidden="true">
        ${CATEGORY_META[notification.category]?.icon || "📌"}
      </span>
      <span class="notice-notification__content">
        <strong>${escapeHtml(notification.title || "New notice")}</strong>
        <small>${escapeHtml(relativeTime(notification.createdAt))}</small>
      </span>
      ${notification.read
        ? ""
        : `<span class="notice-notification__dot" aria-label="Unread"></span>`}
    </button>
  `).join("");
}

function addNoticeNotification(notice) {
  const id = getNoticeId(notice);
  if (!id) return;

  if (savedNotifications.some(
    (notification) => String(notification.id) === id
  )) {
    return;
  }

  const notification = {
    id,
    title: notice.title || "New estate notice",
    category: notice.category || "service",
    createdAt: getNoticeCreatedAt(notice),
    read: false,
  };

  savedNotifications.unshift(notification);
  saveNotifications();
  sendBrowserNotification(notice);
}

function sendBrowserNotification(notice) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;

  const notification = new Notification(
    notice.title || "New estate notice",
    {
      body: getNoticeText(notice).slice(0, 180) ||
        "A new notice has been posted to the estate notice board.",
      tag: `estate-notice-${getNoticeId(notice)}`,
      icon: "/favicon.ico",
    }
  );

  notification.onclick = () => {
    window.focus();
    openNoticeFromNotification(notice);
    notification.close();
  };
}

async function enableBrowserNotifications() {
  if (!("Notification" in window)) {
    toastMessage("Browser notifications are not supported here.");
    return;
  }

  try {
    const permission = await Notification.requestPermission();

    if (permission === "granted") {
      toastMessage("Browser alerts enabled for new notices.");
    } else if (permission === "denied") {
      toastMessage(
        "Browser alerts are blocked. You can enable them in browser settings."
      );
    } else {
      toastMessage("Browser alert permission was not granted.");
    }
  } catch (error) {
    console.error("[notices] notification permission failed:", error);
    toastMessage("Could not enable browser alerts.");
  }

  renderNotificationCenter();
}

function markNotificationsRead() {
  if (!savedNotifications.some((notification) => !notification.read)) return;

  savedNotifications = savedNotifications.map((notification) => ({
    ...notification,
    read: true,
  }));

  saveNotifications();
}

function toggleNotificationPanel(forceOpen) {
  const panel = document.getElementById("notice-notification-panel");
  const button = document.getElementById("notice-bell");

  if (!panel || !button) return;

  const shouldOpen = typeof forceOpen === "boolean"
    ? forceOpen
    : panel.hidden;

  panel.hidden = !shouldOpen;
  button.setAttribute("aria-expanded", shouldOpen ? "true" : "false");

  if (shouldOpen) markNotificationsRead();
}

function openNoticeFromNotification(notice) {
  const title = String(notice.title || "").trim();
  if (!title) return;

  const search = document.getElementById("filter-search");
  const category = document.getElementById("filter-category");

  if (search) search.value = title;
  if (category) category.value = "";

  noticesState.filters.q = title;
  noticesState.filters.category = "";
  noticesState.page = 1;

  toggleNotificationPanel(false);

  loadNotices().then(() => {
    const target = document.getElementById(
      `notice-${getNoticeId(notice)}`
    );

    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      const list = document.getElementById("notices-list");
      if (list) list.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
}

function wireNotificationCenter() {
  const button = document.getElementById("notice-bell");
  const panel = document.getElementById("notice-notification-panel");
  const permissionButton =
    document.getElementById("enable-browser-notifications");
  const list = document.getElementById("notice-notification-list");
  const markReadButton =
    document.getElementById("mark-notifications-read");

  if (!button || !panel) return;

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleNotificationPanel();
  });

  panel.addEventListener("click", (event) => {
    event.stopPropagation();
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".notice-notification-center")) {
      toggleNotificationPanel(false);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") toggleNotificationPanel(false);
  });

  if (permissionButton) {
    permissionButton.addEventListener(
      "click",
      enableBrowserNotifications
    );
  }

  if (markReadButton) {
    markReadButton.addEventListener("click", markNotificationsRead);
  }

  if (list) {
    list.addEventListener("click", (event) => {
      const item = event.target.closest("[data-notification-id]");
      if (!item) return;

      const notification = savedNotifications.find(
        (saved) =>
          String(saved.id) === String(item.dataset.notificationId)
      );

      if (!notification) return;

      notification.read = true;
      saveNotifications();

      const search = document.getElementById("filter-search");
      const category = document.getElementById("filter-category");

      if (search) search.value = notification.title;
      if (category) category.value = "";

      noticesState.filters.q = notification.title;
      noticesState.filters.category = "";
      noticesState.page = 1;

      toggleNotificationPanel(false);

      loadNotices().then(() => {
        const target = document.getElementById(
          `notice-${notification.id}`
        );

        if (target) {
          target.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        } else {
          const notices = document.getElementById("notices-list");
          if (notices) {
            notices.scrollIntoView({
              behavior: "smooth",
              block: "start",
            });
          }
        }
      });
    });
  }

  renderNotificationCenter();
}

async function pollForNewNotices() {
  try {
    const result = await Api.getNotices({ page: 1, limit: 100 });
    const rows = Array.isArray(result)
      ? result
      : Array.isArray(result?.data)
        ? result.data
        : [];

    const currentIds = rows
      .map(getNoticeId)
      .filter(Boolean);

    if (!notificationPollInitialized) {
      const storedIds = readLocalJson(SEEN_NOTICE_STORAGE_KEY, null);

      if (Array.isArray(storedIds)) {
        knownNoticeIds = new Set(storedIds.map(String));

        const missedNotices = rows.filter((notice) => {
          const id = getNoticeId(notice);
          return id && !knownNoticeIds.has(id);
        });

        missedNotices.reverse().forEach(addNoticeNotification);
      } else {
        // First visit: establish a baseline without notifying for old posts.
        knownNoticeIds = new Set(currentIds);
      }

      notificationPollInitialized = true;
    } else {
      const newNotices = rows.filter((notice) => {
        const id = getNoticeId(notice);
        return id && !knownNoticeIds.has(id);
      });

      // The API is newest-first; reverse so the newest ends up at the top.
      newNotices.reverse().forEach(addNoticeNotification);

      currentIds.forEach((id) => knownNoticeIds.add(id));
    }

    const trimmedIds = Array.from(knownNoticeIds)
      .slice(-MAX_SEEN_NOTICE_IDS);

    knownNoticeIds = new Set(trimmedIds);
    writeLocalJson(SEEN_NOTICE_STORAGE_KEY, trimmedIds);
  } catch (error) {
    console.warn("[notices] notification check failed:", error);
  }
}

/* ------------------------------------------------------------
   Compose modal
   ------------------------------------------------------------ */
function openCompose() {
  editingNoticeId = null;

  const title = document.getElementById("compose-title");
  const submit = document.getElementById("compose-submit");
  const form = document.getElementById("compose-form");
  const error = document.getElementById("compose-error");
  const modal = document.getElementById("compose-modal");
  const titleInput = document.getElementById("n-title");

  if (title) title.textContent = "New notice";
  if (submit) submit.textContent = "Publish";
  if (form) form.reset();
  if (error) error.hidden = true;
  if (modal) modal.classList.add("is-open");
  if (titleInput) titleInput.focus();
}

async function openComposeForEdit(id) {
  try {
    const result = await Api.getNotices({ page: 1, limit: 100 });
    const rows = Array.isArray(result)
      ? result
      : Array.isArray(result?.data)
        ? result.data
        : [];

    const notice = rows.find(
      (item) => String(item.id) === String(id)
    );

    if (!notice) {
      toastMessage("Could not find that notice.");
      return;
    }

    editingNoticeId = id;

    const title = document.getElementById("compose-title");
    const submit = document.getElementById("compose-submit");
    const error = document.getElementById("compose-error");
    const modal = document.getElementById("compose-modal");
    const titleInput = document.getElementById("n-title");
    const categoryInput = document.getElementById("n-category");
    const bodyInput = document.getElementById("n-body");
    const pinnedInput = document.getElementById("n-pinned");

    if (title) title.textContent = "Edit notice";
    if (submit) submit.textContent = "Save changes";
    if (error) error.hidden = true;

    if (titleInput) titleInput.value = notice.title || "";
    if (categoryInput) {
      categoryInput.value = notice.category || "service";
    }
    if (bodyInput) bodyInput.value = getNoticeText(notice);
    if (pinnedInput) pinnedInput.checked = !!notice.pinned;

    if (modal) modal.classList.add("is-open");
    if (titleInput) titleInput.focus();
  } catch (error) {
    console.error("[notices] could not load notice for editing:", error);
    toastMessage("Could not load that notice.");
  }
}

function closeCompose() {
  const modal = document.getElementById("compose-modal");
  const title = document.getElementById("compose-title");
  const submit = document.getElementById("compose-submit");

  if (modal) modal.classList.remove("is-open");

  editingNoticeId = null;

  if (title) title.textContent = "New notice";
  if (submit) submit.textContent = "Publish";
}

async function submitCompose(event) {
  event.preventDefault();

  const errorElement = document.getElementById("compose-error");
  if (errorElement) errorElement.hidden = true;

  const titleInput = document.getElementById("n-title");
  const categoryInput = document.getElementById("n-category");
  const bodyInput = document.getElementById("n-body");
  const pinnedInput = document.getElementById("n-pinned");

  const payload = {
    title: titleInput ? titleInput.value.trim() : "",
    category: categoryInput ? categoryInput.value : "service",
    text: bodyInput ? bodyInput.value.trim() : "",
    pinned: pinnedInput ? pinnedInput.checked : false,
  };

  if (!payload.title || !payload.text) {
    if (errorElement) {
      errorElement.textContent = "Title and message are required.";
      errorElement.hidden = false;
    }
    return;
  }

  const button = document.getElementById("compose-submit");

  if (button) {
    button.disabled = true;
    button.dataset.originalLabel = button.textContent;
    button.textContent = editingNoticeId ? "Saving…" : "Publishing…";
  }

  try {
    if (editingNoticeId) {
      await Api.updateNotice(editingNoticeId, payload);
      toastMessage("Notice updated.");
    } else {
      await Api.createNotice(payload);
      toastMessage("Notice published.");
    }

    closeCompose();
    await loadNotices();
    await pollForNewNotices();
  } catch (error) {
    console.error("[notices] save failed:", error);

    if (errorElement) {
      errorElement.textContent =
        error.message || "Could not save notice.";
      errorElement.hidden = false;
    }
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = button.dataset.originalLabel || "Publish";
    }
  }
}

/* ------------------------------------------------------------
   Init — safely exits on pages without the notice board
   ------------------------------------------------------------ */
document.addEventListener("DOMContentLoaded", async () => {
  const listElement = document.getElementById("notices-list");
  if (!listElement) return;

  renderHeader();
  loadSavedNotifications();
  wireNotificationCenter();

  const applyButton = document.getElementById("apply-filters");
  const resetButton = document.getElementById("reset-filters");
  const searchInput = document.getElementById("filter-search");
  const categoryInput = document.getElementById("filter-category");

  if (applyButton) {
    applyButton.addEventListener("click", () => {
      noticesState.filters.q = searchInput
        ? searchInput.value.trim()
        : "";
      noticesState.filters.category = categoryInput
        ? categoryInput.value
        : "";
      noticesState.page = 1;
      loadNotices();
    });
  }

  if (resetButton) {
    resetButton.addEventListener("click", () => {
      if (searchInput) searchInput.value = "";
      if (categoryInput) categoryInput.value = "";

      noticesState.filters = { q: "", category: "" };
      noticesState.page = 1;
      loadNotices();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && applyButton) {
        applyButton.click();
      }
    });
  }

  const newNoticeButton = document.getElementById("btn-new-notice");
  if (newNoticeButton) {
    newNoticeButton.addEventListener("click", openCompose);
  }

  const cancelButton = document.getElementById("compose-cancel");
  if (cancelButton) {
    cancelButton.addEventListener("click", closeCompose);
  }

  const composeForm = document.getElementById("compose-form");
  if (composeForm) {
    composeForm.addEventListener("submit", submitCompose);
  }

  const composeModal = document.getElementById("compose-modal");
  if (composeModal) {
    composeModal.addEventListener("click", (event) => {
      if (event.target.id === "compose-modal") closeCompose();
    });
  }

  await loadNotices();
  await pollForNewNotices();

  noticePollTimer = window.setInterval(
    pollForNewNotices,
    NOTICE_POLL_INTERVAL_MS
  );

  window.addEventListener("beforeunload", () => {
    if (noticePollTimer) {
      window.clearInterval(noticePollTimer);
    }
  });
});