/* ============================================================
   notice-bell.js — shared estate notice notifications

   Shows a notification bell to logged-in residents, vendors and admins.
   When the profile chip (name + role) is on the page, the bell sits at the
   very start of it, before the avatar initials. Pages without a chip keep the bell fixed in the corner.
   Creates the bell markup if the current page doesn't contain it.
   Checks for new notices every 30 seconds while the page is open.

   Requires auth.js and api.js to be loaded first.
   ============================================================ */

(function () {
  "use strict";

  const POLL_INTERVAL_MS = 30_000;
  const MAX_NOTIFICATIONS = 50;
  const MAX_SEEN_IDS = 200;

  const CATEGORY_ICONS = {
    utility: "💧",
    security: "🛡️",
    rules: "📋",
    event: "🎉",
    billing: "🧾",
    service: "🛠️",
    community: "🏘️",
  };

  let notificationsKey = "";
  let seenIdsKey = "";
  let notifications = [];
  let knownIds = new Set();
  let firstPoll = true;
  let pollingTimer = null;
  let initialized = false;

  function currentUser() {
    try {
      if (typeof getUser === "function") {
        const user = getUser();
        if (user) return user;
      }
    } catch {
      // Fall back to the stored user.
    }

    try {
      const raw = localStorage.getItem("asc_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function normalizeRole(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[_\s]/g, "-");
  }

  function currentRole(user) {
    if (user?.role) return normalizeRole(user.role);

    try {
      const token =
        (typeof getToken === "function" ? getToken() : null) ||
        localStorage.getItem("asc_token");

      if (!token) return "";

      const payload = JSON.parse(atob(token.split(".")[1]));
      return normalizeRole(payload?.role);
    } catch {
      return "";
    }
  }

  function isEligibleRole(role) {
    return [
      "resident", "vendor", "provider",
      "admin", "super-admin", "super_admin", "superadmin", "super"
    ].includes(role);
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[character]));
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn("[notice-bell] Could not store notification data:", error);
    }
  }

  function noticeId(notice) {
    return notice?.id == null ? "" : String(notice.id);
  }

  function noticeCreatedAt(notice) {
    return notice?.created_at ?? notice?.createdAt ?? null;
  }

  function noticeBody(notice) {
    return notice?.text ?? notice?.body ?? "";
  }

  function timeAgo(value) {
    if (!value) return "";

    const timestamp = new Date(value).getTime();
    if (Number.isNaN(timestamp)) return "";

    const minutes = Math.floor((Date.now() - timestamp) / 60_000);

    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;

    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;

    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;

    return new Date(value).toLocaleDateString();
  }

  function rowsFromResponse(result) {
    if (Array.isArray(result)) return result;
    if (Array.isArray(result?.data)) return result.data;
    if (Array.isArray(result?.items)) return result.items;
    if (Array.isArray(result?.rows)) return result.rows;
    return [];
  }

  function ensureStylesheet() {
    if (document.querySelector("[data-notice-bell-stylesheet]")) return;

    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/css/notice-bell.css";
    stylesheet.dataset.noticeBellStylesheet = "true";
    document.head.appendChild(stylesheet);
  }

  function ensureBellMarkup() {
    let container = document.getElementById("discover-notice-center");

    // If a page already includes the bell, reuse its markup.
    if (container && document.getElementById("notice-bell")) {
      return container;
    }

    // Reuse a manually added bell if it exists but has another wrapper.
    const existingBell = document.getElementById("notice-bell");
    if (existingBell) {
      container =
        existingBell.closest(".discover-notice-center") ||
        existingBell.parentElement;

      if (container) {
        container.classList.add("discover-notice-center");
        container.id = "discover-notice-center";
        return container;
      }
    }

    container = document.createElement("div");
    container.className = "discover-notice-center";
    container.id = "discover-notice-center";

    container.innerHTML = `
      <button
        id="notice-bell"
        class="discover-notice-bell"
        type="button"
        aria-label="Notifications"
        aria-controls="notice-notification-panel"
        aria-expanded="false">
        <i class="fas fa-bell" aria-hidden="true"></i>
        <span
          id="notice-bell-count"
          class="discover-notice-bell__count"
          aria-label="Unread notices"
          hidden>0</span>
      </button>

      <section
        id="notice-notification-panel"
        class="discover-notice-panel"
        aria-label="Notice notifications"
        hidden>
        <header class="discover-notice-panel__head">
          <h2>New notices</h2>
          <button type="button" id="mark-notifications-read">
            Mark all read
          </button>
        </header>

        <div class="discover-notice-panel__settings">
          <button type="button" id="enable-browser-notifications">
            Enable browser alerts
          </button>
        </div>

        <div id="notice-notification-list">
          <p class="notice-notification-empty">
            Checking for new notices…
          </p>
        </div>
      </section>
    `;

    document.body.appendChild(container);
    return container;
  }

  /* ---------- place the bell next to the profile name ---------- */

  // main.js builds .auth-chip__name, sidebar.js builds .auth-chip_name.
  const NAME_SELECTOR = ".auth-chip__name, .auth-chip_name";
  let chipObserver = null;
  let placeQueued = false;

  function ensureChipStyles() {
    if (document.getElementById("notice-bell-chip-styles")) return;

    const style = document.createElement("style");
    style.id = "notice-bell-chip-styles";
    style.textContent = `
      .discover-notice-center.is-in-chip {
        position: relative !important;
        inset: auto !important;
        display: inline-flex;
        align-items: center;
        vertical-align: middle;
        margin: 0 8px;
        transform: none !important;
        z-index: auto !important;
      }
      .discover-notice-center.is-in-chip .discover-notice-bell {
        position: relative !important;
        inset: auto !important;
      }
      .discover-notice-center.is-in-chip .discover-notice-panel {
        position: fixed !important;
        width: min(340px, calc(100vw - 16px)) !important;
        max-height: min(70vh, 480px);
        overflow: auto;
        z-index: 10050 !important;
      }
    `;
    document.head.appendChild(style);
  }

  function placeBellNextToName(container) {
    if (!container) return;

    ensureChipStyles();

    const place = () => {
      placeQueued = false;

      const name = document.querySelector(NAME_SELECTOR);
      if (!name || !name.parentElement) return;

      // The chip is the wrapper holding avatar, name, role and logout.
      const chip = name.closest(".auth-chip") || name.parentElement;

      // Already in the right spot (first item in the chip, before the initials).
      if (container.parentElement === chip && chip.firstElementChild === container) {
        return;
      }

      chip.prepend(container);
      container.classList.add("is-in-chip");
    };

    place();

    // The chip can be drawn after this script runs, or redrawn later.
    if (chipObserver) chipObserver.disconnect();
    chipObserver = new MutationObserver(() => {
      if (placeQueued) return;
      placeQueued = true;
      window.requestAnimationFrame(place);
    });
    chipObserver.observe(document.body, { childList: true, subtree: true });
  }

  // Keep the dropdown on screen when the bell lives inside the chip.
  function alignPanel() {
    const container = document.getElementById("discover-notice-center");
    const bell = document.getElementById("notice-bell");
    const panel = document.getElementById("notice-notification-panel");

    if (!container || !bell || !panel) return;
    if (!container.classList.contains("is-in-chip")) return;

    const bellRect = bell.getBoundingClientRect();
    const panelWidth = panel.offsetWidth || 340;
    const maxLeft = Math.max(8, window.innerWidth - panelWidth - 8);
    const left = Math.min(Math.max(8, bellRect.right - panelWidth), maxLeft);

    panel.style.top = `${Math.round(bellRect.bottom + 8)}px`;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  }

  function saveNotifications() {
    notifications = notifications.slice(0, MAX_NOTIFICATIONS);
    writeJson(notificationsKey, notifications);
    renderNotifications();
  }

  function renderNotifications() {
    const badge = document.getElementById("notice-bell-count");
    const list = document.getElementById("notice-notification-list");

    const unreadCount = notifications.filter(
      (notification) => !notification.read
    ).length;

    if (badge) {
      badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
      badge.hidden = unreadCount === 0;
    }

    if (!list) return;

    if (!notifications.length) {
      list.innerHTML = `
        <p class="notice-notification-empty">
          No new notices yet. This panel updates automatically.
        </p>
      `;
      return;
    }

    list.innerHTML = notifications.map((notification) => `
      <button
        type="button"
        class="notice-notification${notification.read ? "" : " is-unread"}"
        data-notification-id="${escapeHtml(notification.id)}">
        <span class="notice-notification__icon" aria-hidden="true">
          ${CATEGORY_ICONS[notification.category] || "📌"}
        </span>
        <span class="notice-notification__content">
          <strong>${escapeHtml(notification.title || "New estate notice")}</strong>
          <small>${escapeHtml(timeAgo(notification.createdAt))}</small>
        </span>
        ${notification.read
          ? ""
          : `<span class="notice-notification__dot" aria-label="Unread"></span>`}
      </button>
    `).join("");
  }

  function showBrowserNotification(notice) {
    if (!("Notification" in window)) return;
    if (Notification.permission !== "granted") return;

    try {
      const browserNotification = new Notification(
        notice.title || "New estate notice",
        {
          body: String(noticeBody(notice)).slice(0, 180) ||
            "A new notice has been posted to the estate notice board.",
          tag: `estate-notice-${noticeId(notice)}`,
        }
      );

      browserNotification.onclick = () => {
        window.focus();
        window.location.href = "/notices.html";
      };
    } catch (error) {
      console.warn("[notice-bell] Browser notification failed:", error);
    }
  }

  function addNotification(notice) {
    const id = noticeId(notice);
    if (!id) return;

    if (notifications.some((item) => String(item.id) === id)) return;

    notifications.unshift({
      id,
      title: notice.title || "New estate notice",
      category: notice.category || "service",
      createdAt: noticeCreatedAt(notice),
      read: false,
    });

    saveNotifications();
    showBrowserNotification(notice);
  }

  function updateBrowserAlertButton() {
    const button =
      document.getElementById("enable-browser-notifications");

    if (!button) return;

    if (!("Notification" in window)) {
      button.hidden = true;
      return;
    }

    if (Notification.permission === "granted") {
      button.hidden = true;
      return;
    }

    button.hidden = false;
    button.disabled = Notification.permission === "denied";

    if (Notification.permission === "denied") {
      button.textContent = "Browser alerts are blocked in browser settings";
    }
  }

  async function enableBrowserNotifications() {
    if (!("Notification" in window)) return;

    try {
      const permission = await Notification.requestPermission();

      if (
        permission === "granted" &&
        typeof window.toast === "function"
      ) {
        window.toast("Browser alerts enabled for new notices.");
      }
    } catch (error) {
      console.warn(
        "[notice-bell] Could not request notification permission:",
        error
      );
    }

    updateBrowserAlertButton();
  }

  function setPanelOpen(open) {
    const panel = document.getElementById("notice-notification-panel");
    const bell = document.getElementById("notice-bell");

    if (!panel || !bell) return;

    panel.hidden = !open;
    bell.setAttribute("aria-expanded", open ? "true" : "false");

    if (open) alignPanel();

    if (open) {
      notifications = notifications.map((item) => ({
        ...item,
        read: true,
      }));
      saveNotifications();
    }
  }

  function openNotice(notification) {
    notification.read = true;
    saveNotifications();
    window.location.href = "/notices.html";
  }

  function wireBell() {
    const bell = document.getElementById("notice-bell");
    const panel = document.getElementById("notice-notification-panel");
    const list = document.getElementById("notice-notification-list");
    const markReadButton =
      document.getElementById("mark-notifications-read");
    const browserAlertsButton =
      document.getElementById("enable-browser-notifications");

    if (!bell || !panel || bell.dataset.wired === "true") return;
    bell.dataset.wired = "true";

    bell.addEventListener("click", (event) => {
      event.stopPropagation();
      setPanelOpen(panel.hidden);
    });

    panel.addEventListener("click", (event) => {
      event.stopPropagation();
    });

    document.addEventListener("click", (event) => {
      if (!event.target.closest(".discover-notice-center")) {
        setPanelOpen(false);
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") setPanelOpen(false);
    });

    window.addEventListener("resize", () => {
      if (!panel.hidden) alignPanel();
    });

    if (markReadButton) {
      markReadButton.addEventListener("click", () => {
        notifications = notifications.map((item) => ({
          ...item,
          read: true,
        }));
        saveNotifications();
      });
    }

    if (browserAlertsButton) {
      browserAlertsButton.addEventListener(
        "click",
        enableBrowserNotifications
      );
    }

    if (list) {
      list.addEventListener("click", (event) => {
        const button = event.target.closest("[data-notification-id]");
        if (!button) return;

        const notification = notifications.find(
          (item) => String(item.id) === String(button.dataset.notificationId)
        );

        if (notification) openNotice(notification);
      });
    }

    updateBrowserAlertButton();
    renderNotifications();
  }

  async function checkForNewNotices() {
    if (
      typeof Api === "undefined" ||
      typeof Api.getNotices !== "function"
    ) {
      return;
    }

    try {
      const result = await Api.getNotices({ page: 1, limit: 100 });
      const rows = rowsFromResponse(result);
      const currentIds = rows.map(noticeId).filter(Boolean);

      if (firstPoll) {
        const storedIds = readJson(seenIdsKey, null);

        if (Array.isArray(storedIds)) {
          knownIds = new Set(storedIds.map(String));

          const missedNotices = rows.filter((notice) => {
            const id = noticeId(notice);
            return id && !knownIds.has(id);
          });

          // API results are newest-first; reverse so newest is inserted last/top.
          missedNotices.reverse().forEach(addNotification);
          currentIds.forEach((id) => knownIds.add(id));
        } else {
          // First time for this account: establish a baseline without alerts.
          knownIds = new Set(currentIds);
        }

        firstPoll = false;
      } else {
        const newNotices = rows.filter((notice) => {
          const id = noticeId(notice);
          return id && !knownIds.has(id);
        });

        newNotices.reverse().forEach(addNotification);
        currentIds.forEach((id) => knownIds.add(id));
      }

      const trimmedIds = Array.from(knownIds).slice(-MAX_SEEN_IDS);
      knownIds = new Set(trimmedIds);
      writeJson(seenIdsKey, trimmedIds);
    } catch (error) {
      console.warn("[notice-bell] Could not check for new notices:", error);
    }
  }

  async function initNoticeBell() {
    if (initialized) return;

    const user = currentUser();
    const role = currentRole(user);

    // Keep the bell hidden for guests and other account types.
    if (!user || !isEligibleRole(role)) return;

    ensureStylesheet();

    const bellContainer = ensureBellMarkup();
    if (!bellContainer) return;

    bellContainer.hidden = false;

    // Put the bell beside the profile name when the page has the chip.
    placeBellNextToName(bellContainer);

    const userIdentity = String(
      user.id || user.email || user.name || user.fullName || role
    ).toLowerCase().replace(/[^a-z0-9._-]/g, "_");

    notificationsKey = `asc_notice_notifications_v1_${userIdentity}`;
    seenIdsKey = `asc_seen_notice_ids_v1_${userIdentity}`;

    const storedNotifications = readJson(notificationsKey, []);
    notifications = Array.isArray(storedNotifications)
      ? storedNotifications
      : [];

    wireBell();
    initialized = true;

    try {
      if (window.__apiReady) await window.__apiReady;
    } catch (error) {
      console.warn("[notice-bell] API initialization failed:", error);
    }

    await checkForNewNotices();

    pollingTimer = window.setInterval(
      checkForNewNotices,
      POLL_INTERVAL_MS
    );

    window.addEventListener("beforeunload", () => {
      if (pollingTimer) window.clearInterval(pollingTimer);
    });
  }

  // This also works when this file is loaded dynamically after DOMContentLoaded.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initNoticeBell, { once: true });
  } else {
    initNoticeBell();
  }
})();