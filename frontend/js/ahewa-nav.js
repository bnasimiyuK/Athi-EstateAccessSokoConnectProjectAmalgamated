/* ============================================================
   ahewa-nav.js
   Displays the AHEWA sidebar links:
   - Always on notices.html.
   - On other pages for AHEWA members and admins.
   ============================================================ */

(function () {
  "use strict";

  function readUser() {
    try {
      if (typeof getUser === "function") {
        const user = getUser();
        if (user) return user;
      }
    } catch {
      // Try local storage below.
    }

    try {
      const raw = localStorage.getItem("asc_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function showAhewaLinks() {
    const page = window.location.pathname
      .split("/")
      .pop()
      .toLowerCase();

    const user = readUser();
    const role = String(user?.role || "")
      .toLowerCase()
      .replace(/[_\s]+/g, "-");

    const isAdmin = role === "admin" || role === "super-admin";
    const hasAhewa =
      user?.ahewa === true ||
      user?.ahewa === 1 ||
      String(user?.ahewa).toLowerCase() === "true";

    // Show AHEWA links on the notice board for all visitors.
    // Other AHEWA pages should enforce their own access permissions.
    const showOnNoticeBoard = page === "notices.html";

    if (!showOnNoticeBoard && !isAdmin && !hasAhewa) return;

    document.querySelectorAll("[data-ahewa-only]").forEach((link) => {
      link.hidden = false;
      link.removeAttribute("hidden");
      link.style.removeProperty("display");
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", showAhewaLinks, {
      once: true,
    });
  } else {
    showAhewaLinks();
  }
})();