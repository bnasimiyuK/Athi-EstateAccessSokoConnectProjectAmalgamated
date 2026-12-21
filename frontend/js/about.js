/* ============================================================
   js/about.js — About AHE page interactions
   - Autoplay the hero background video
   - Full-name validation on the contact form (letters only)
   - Live feedback while typing
   - Sends the contact form to the backend (/api/contact)
     including the selected role (general / admin / ahewa / security)
   ============================================================ */

(function () {
  "use strict";

  function ready(fn) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", fn);
    } else {
      fn();
    }
  }

  // Resolve backend origin ONLY (never include /api here)
  function apiBase() {
    if (typeof window !== "undefined" && window.API_BASE) {
      return String(window.API_BASE)
        .replace(/\/api\/?$/i, "")
        .replace(/\/+$/, "");
    }
    return "http://localhost:4050";
  }

  ready(function () {

    /* ---------- 1. Autoplay the hero video ---------- */
    document.querySelectorAll("video.vp-hero_bg").forEach(function (v) {
      v.play().catch(function () {
        /* Some browsers block autoplay; poster will show instead */
      });
    });

    /* ---------- 2. Contact form validation ---------- */
    const form      = document.getElementById("contact-form");
    const nameInput = document.getElementById("contact-name");
    const nameError = document.getElementById("contact-name-error");
    const roleInput = document.getElementById("contact-role");

    if (!form || !nameInput) return;

    // Pre-select role from URL query, e.g. about.html?role=security
    try {
      const params = new URLSearchParams(window.location.search);
      const roleParam = (params.get("role") || "").toLowerCase();
      if (roleInput && ["general", "admin", "ahewa", "security"].includes(roleParam)) {
        roleInput.value = roleParam;
      }
    } catch (_) { /* ignore */ }

    const NAME_REGEX  = /^[A-Za-z][A-Za-z '\-]*$/;
    const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    function showError(msg) {
      if (!nameError) return;
      nameError.textContent = msg;
      nameError.hidden = false;
      nameInput.classList.add("is-invalid");
    }

    function clearError() {
      if (!nameError) return;
      nameError.hidden = true;
      nameError.textContent = "";
      nameInput.classList.remove("is-invalid");
    }

    // Live validation as the user types
    nameInput.addEventListener("input", function () {
      const v = nameInput.value;

      if (!v) { clearError(); return; }

      if (v.length < 2) {
        showError("Name must be at least 2 characters.");
      } else if (!NAME_REGEX.test(v)) {
        showError("Name can only contain letters, spaces, apostrophes and hyphens.");
      } else {
        clearError();
      }
    });

    // Block invalid characters from being typed at all
    nameInput.addEventListener("keypress", function (e) {
      const ch = e.key;
      if (ch.length === 1 && !/[A-Za-z '\-]/.test(ch)) {
        e.preventDefault();
      }
    });

    // Validate & submit
    form.addEventListener("submit", function (e) {
      e.preventDefault();

      const v = nameInput.value.trim();

      if (!v) {
        showError("Please enter your full name.");
        nameInput.focus();
        return;
      }
      if (v.length < 2) {
        showError("Name must be at least 2 characters.");
        nameInput.focus();
        return;
      }
      if (!NAME_REGEX.test(v)) {
        showError("Name can only contain letters, spaces, apostrophes and hyphens.");
        nameInput.focus();
        return;
      }

      clearError();

      const emailInput   = form.querySelector('input[name="email"]');
      const subjectInput = form.querySelector('input[name="subject"]');
      const messageInput = form.querySelector('textarea[name="message"]');

      const payload = {
        name: v,
        email: emailInput ? emailInput.value.trim() : "",
        role: roleInput ? roleInput.value : "general",
        subject: subjectInput ? subjectInput.value.trim() : "",
        message: messageInput ? messageInput.value.trim() : ""
      };

      if (!payload.email || !EMAIL_REGEX.test(payload.email)) {
        alert("Please enter a valid email address.");
        if (emailInput) emailInput.focus();
        return;
      }
      if (!payload.message || payload.message.length < 10) {
        alert("Please write a message (at least 10 characters).");
        if (messageInput) messageInput.focus();
        return;
      }

      const submitBtn = form.querySelector('button[type="submit"]');
      const originalHTML = submitBtn ? submitBtn.innerHTML : "";
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = 'Sending... <i class="fas fa-spinner fa-spin"></i>';
      }

      // Build URL safely: base has no /api, then append /api/contact once
      const url = apiBase() + "/api/contact";

      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      })
        .then(async function (res) {
          const data = await res.json().catch(function () { return {}; });
          if (!res.ok) throw new Error(data.error || ("Request failed (" + res.status + ")"));
          return data;
        })
        .then(function () {
          alert("Thank you, " + v + "! Your message has been sent to Athi Highway Estate.");
          form.reset();
          clearError();
        })
        .catch(function (err) {
          console.error("Contact form error:", err);
          alert("Could not send message: " + err.message);
        })
        .finally(function () {
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = originalHTML;
          }
        });
    });
  });
})();