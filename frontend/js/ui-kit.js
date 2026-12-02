/* ============================================================
   ui-kit.js — small shared UI helpers (no dependencies)

   Replaces window.prompt() / window.alert() with accessible,
   styleable dialogs and toasts.

   Include BEFORE booking-pay.js and billing.js:
     <script src="js/ui-kit.js"></script>

   API (window.UiKit):
     toast(message, type?, ms?)      type: "info" | "success" | "warn" | "error"
     openModal(options)              low-level dialog, returns a controller
     askPhone(options?)              -> Promise<string|null>
                                       null = cancelled, "" = use default number,
                                       otherwise a normalised 2547XXXXXXXX string
     askAmount(options?)             -> Promise<number|null>
     normalizeKenyanPhone(value)     -> "2547XXXXXXXX" | "" (empty) | null (invalid)

   If no window.toast exists yet, this file defines it, so existing
   code that calls window.toast(...) picks up the new toasts.
   ============================================================ */
(function () {
  "use strict";

  if (window.UiKit) return;

  var LAST_PHONE_KEY = "asc_last_mpesa_phone";

  /* ---------- styles (injected once, themeable via your CSS vars) ---------- */

  var CSS = [
    ".uik-toasts{position:fixed;z-index:10001;right:16px;bottom:16px;display:flex;flex-direction:column;gap:8px;max-width:min(380px,calc(100vw - 32px));pointer-events:none}",
    ".uik-toast{pointer-events:auto;padding:12px 14px;border-radius:10px;background:var(--ink,#16233f);color:#fff;font:14px/1.45 Arial,Helvetica,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.2);border-left:4px solid #8aa0c8;opacity:0;transform:translateY(8px);transition:opacity .2s,transform .2s}",
    ".uik-toast.is-in{opacity:1;transform:none}",
    ".uik-toast--success{border-left-color:#2fb37a}",
    ".uik-toast--warn{border-left-color:#e0a030}",
    ".uik-toast--error{border-left-color:#e5584b}",
    ".uik-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.55)}",
    ".uik-dialog{width:min(440px,100%);max-height:calc(100vh - 32px);overflow:auto;background:var(--paper,#fff);color:var(--ink,#16233f);border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,.3);font:14px/1.5 Arial,Helvetica,sans-serif}",
    ".uik-dialog--wide{width:min(860px,100%)}",
    ".uik-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 18px 0}",
    ".uik-title{margin:0;font-size:17px}",
    ".uik-x{border:0;background:transparent;font-size:22px;line-height:1;cursor:pointer;color:inherit;padding:4px 8px;border-radius:6px}",
    ".uik-body{padding:12px 18px}",
    ".uik-foot{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:6px 18px 18px}",
    ".uik-btn{border:1px solid var(--line,#d7dce3);background:transparent;color:inherit;border-radius:8px;padding:9px 14px;font:inherit;font-weight:700;cursor:pointer}",
    ".uik-btn--primary{background:var(--ink,#16233f);border-color:var(--ink,#16233f);color:#fff}",
    ".uik-btn[disabled]{opacity:.55;cursor:not-allowed}",
    ".uik-btn:focus-visible,.uik-x:focus-visible,.uik-input:focus-visible{outline:3px solid #6aa7ff;outline-offset:2px}",
    ".uik-label{display:block;font-weight:700;margin-bottom:6px}",
    ".uik-input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line,#d7dce3);border-radius:8px;font:inherit;background:#fff;color:#16233f}",
    ".uik-input[aria-invalid=true]{border-color:#d92d20}",
    ".uik-hint{margin:6px 0 0;font-size:12px;color:var(--ink-70,#667085);min-height:18px}",
    ".uik-hint.is-error{color:#b42318}",
    ".uik-hint.is-ok{color:#157347}",
    ".uik-steps{list-style:none;margin:8px 0 12px;padding:0}",
    ".uik-step{display:flex;gap:10px;align-items:flex-start;padding:6px 0;color:#667085}",
    ".uik-step__dot{flex:none;width:22px;height:22px;border-radius:50%;border:2px solid #c3cad6;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700}",
    ".uik-step.is-active{color:var(--ink,#16233f);font-weight:700}",
    ".uik-step.is-active .uik-step__dot{border-color:#2f6fed;border-top-color:transparent;animation:uik-spin 1s linear infinite}",
    ".uik-step.is-done{color:var(--ink,#16233f)}",
    ".uik-step.is-done .uik-step__dot{background:#157347;border-color:#157347;color:#fff}",
    ".uik-step.is-failed .uik-step__dot{background:#d92d20;border-color:#d92d20;color:#fff}",
    ".uik-status{margin:4px 0 0;padding:10px 12px;border-radius:8px;background:#f2f4f7;font-size:13px}",
    ".uik-status--ok{background:#e7f7ef;color:#0b5132}",
    ".uik-status--error{background:#fff1f0;color:#912018}",
    ".uik-status--warn{background:#fff8e6;color:#7a4b00}",
    "@keyframes uik-spin{to{transform:rotate(360deg)}}",
    "@media (prefers-reduced-motion:reduce){.uik-toast{transition:none}.uik-step.is-active .uik-step__dot{animation:none}}"
  ].join("\n");

  function injectCss() {
    if (document.getElementById("uik-css")) return;
    var style = document.createElement("style");
    style.id = "uik-css";
    style.textContent = CSS;
    document.head.appendChild(style);
  }

  /* ---------- tiny DOM helper ---------- */

  function h(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === false || value === null || value === undefined) return;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value === true ? "" : value);
    });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined) return;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    });
    return node;
  }

  var idCounter = 0;
  function uid(prefix) {
    idCounter += 1;
    return prefix + "-" + idCounter;
  }

  /* ---------- phone helpers ---------- */

  // "" -> "" (blank), valid -> "2547XXXXXXXX", invalid -> null
  function normalizeKenyanPhone(value) {
    var digits = String(value || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.indexOf("0") === 0) digits = "254" + digits.slice(1);
    else if (digits.indexOf("7") === 0 || digits.indexOf("1") === 0) digits = "254" + digits;
    return /^254[17]\d{8}$/.test(digits) ? digits : null;
  }

  function readLastPhone() {
    try { return localStorage.getItem(LAST_PHONE_KEY) || ""; } catch (_) { return ""; }
  }

  function saveLastPhone(value) {
    try { localStorage.setItem(LAST_PHONE_KEY, value); } catch (_) { /* ignore */ }
  }

  /* ---------- toasts ---------- */

  function toastHost() {
    var host = document.getElementById("uik-toasts");
    if (host) return host;
    host = h("div", { id: "uik-toasts", class: "uik-toasts", role: "status", "aria-live": "polite" });
    document.body.appendChild(host);
    return host;
  }

  function toast(message, type, ms) {
    injectCss();
    var kind = ["success", "warn", "error"].indexOf(type) >= 0 ? type : "info";
    var node = h("div", { class: "uik-toast uik-toast--" + kind, text: String(message || "") });
    toastHost().appendChild(node);

    window.requestAnimationFrame(function () { node.classList.add("is-in"); });

    var lifetime = ms || (kind === "error" ? 7000 : 4500);
    window.setTimeout(function () {
      node.classList.remove("is-in");
      window.setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 250);
    }, lifetime);
  }

  /* ---------- modal ---------- */

  /*
    openModal({
      title, content (Node), wide, dismissible (default true),
      actions: [{ label, primary, id, onClick(controller) }],
      onClose(value)
    })
    -> { el, body, foot, close(value), result: Promise, setActions(actions) }
    Buttons close the dialog with their `value` unless onClick returns false.
  */
  function openModal(options) {
    injectCss();
    var opts = options || {};
    var dismissible = opts.dismissible !== false;
    var previouslyFocused = document.activeElement;
    var titleId = uid("uik-title");
    var closed = false;
    var resolveResult;
    var result = new Promise(function (resolve) { resolveResult = resolve; });

    var closeButton = dismissible
      ? h("button", { class: "uik-x", type: "button", "aria-label": "Close", text: "\u00d7" })
      : null;

    var body = h("div", { class: "uik-body" }, opts.content ? [opts.content] : []);
    var foot = h("div", { class: "uik-foot" });

    var dialog = h("div", {
      class: "uik-dialog" + (opts.wide ? " uik-dialog--wide" : ""),
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId
    }, [
      h("div", { class: "uik-head" }, [h("h2", { class: "uik-title", id: titleId, text: opts.title || "" }), closeButton]),
      body,
      foot
    ]);

    var overlay = h("div", { class: "uik-overlay" }, [dialog]);

    var controller = { el: dialog, body: body, foot: foot, result: result };

    function close(value) {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeydown, true);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      document.documentElement.style.overflow = overflowBefore;
      if (previouslyFocused && typeof previouslyFocused.focus === "function") {
        try { previouslyFocused.focus(); } catch (_) { /* ignore */ }
      }
      if (typeof opts.onClose === "function") opts.onClose(value);
      resolveResult(value === undefined ? null : value);
    }
    controller.close = close;

    controller.setActions = function (actions) {
      foot.textContent = "";
      (actions || []).forEach(function (action) {
        var button = h("button", {
          type: "button",
          class: "uik-btn" + (action.primary ? " uik-btn--primary" : ""),
          id: action.id
        }, [action.label]);
        button.addEventListener("click", function () {
          var keepOpen = typeof action.onClick === "function" ? action.onClick(controller) === false : false;
          if (!keepOpen) close(action.value === undefined ? null : action.value);
        });
        foot.appendChild(button);
      });
    };

    function focusables() {
      return Array.prototype.slice.call(
        dialog.querySelectorAll('button:not([disabled]),input:not([disabled]),select,textarea,a[href],iframe,[tabindex]:not([tabindex="-1"])')
      );
    }

    function onKeydown(event) {
      if (event.key === "Escape" && dismissible) {
        event.stopPropagation();
        close(null);
        return;
      }
      if (event.key !== "Tab") return;
      var items = focusables();
      if (!items.length) return;
      var first = items[0];
      var last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }

    if (closeButton) closeButton.addEventListener("click", function () { close(null); });
    if (dismissible) {
      overlay.addEventListener("mousedown", function (event) { if (event.target === overlay) close(null); });
    }

    controller.setActions(opts.actions || []);

    var overflowBefore = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.addEventListener("keydown", onKeydown, true);
    document.body.appendChild(overlay);

    var autofocus = dialog.querySelector("[data-autofocus]") || foot.querySelector(".uik-btn--primary") || closeButton;
    if (autofocus) window.setTimeout(function () { autofocus.focus(); }, 0);

    return controller;
  }

  /* ---------- ready-made dialogs ---------- */

  function askPhone(options) {
    var opts = options || {};
    var allowBlank = opts.allowBlank !== false;
    var inputId = uid("uik-phone");
    var hintId = uid("uik-hint");

    var input = h("input", {
      id: inputId,
      class: "uik-input",
      type: "tel",
      inputmode: "tel",
      autocomplete: "tel",
      placeholder: "0712 345 678",
      "data-autofocus": true,
      "aria-describedby": hintId
    });
    input.value = opts.initial || readLastPhone();

    var hint = h("p", { class: "uik-hint", id: hintId });

    var content = h("div", {}, [
      h("p", { text: opts.lead || "Enter the Safaricom number that will receive the M-Pesa PIN prompt." }),
      h("label", { class: "uik-label", for: inputId, text: opts.label || "M-Pesa number" }),
      input,
      hint
    ]);

    var primary;

    function validate() {
      var raw = input.value.trim();
      var normalized = normalizeKenyanPhone(raw);

      if (!raw) {
        if (allowBlank) {
          hint.className = "uik-hint";
          hint.textContent = opts.blankHint || "Leave blank to use the number on your account.";
          input.removeAttribute("aria-invalid");
          return { ok: true, value: "" };
        }
        hint.className = "uik-hint is-error";
        hint.textContent = "Enter a phone number.";
        return { ok: false };
      }

      if (normalized === null) {
        hint.className = "uik-hint is-error";
        hint.textContent = "Use a Kenyan mobile number such as 0712345678 or 254712345678.";
        input.setAttribute("aria-invalid", "true");
        return { ok: false };
      }

      hint.className = "uik-hint is-ok";
      hint.textContent = "Prompt will be sent to +" + normalized;
      input.removeAttribute("aria-invalid");
      return { ok: true, value: normalized };
    }

    var modal = openModal({
      title: opts.title || "M-Pesa number",
      content: content,
      actions: [
        { label: "Cancel", value: null },
        {
          label: opts.confirmLabel || "Send prompt",
          primary: true,
          id: uid("uik-ok"),
          onClick: function (controller) {
            var check = validate();
            if (!check.ok) { input.focus(); return false; }
            if (check.value) saveLastPhone(check.value);
            controller.close(check.value);
            return false;
          }
        }
      ]
    });

    primary = modal.foot.querySelector(".uik-btn--primary");
    input.addEventListener("input", validate);
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { event.preventDefault(); if (primary) primary.click(); }
    });
    validate();

    return modal.result;
  }

  function askAmount(options) {
    var opts = options || {};
    var min = opts.min === undefined ? 1 : opts.min;
    var max = opts.max === undefined ? 150000 : opts.max;
    var inputId = uid("uik-amount");
    var hintId = uid("uik-hint");

    var input = h("input", {
      id: inputId,
      class: "uik-input",
      type: "text",
      inputmode: "decimal",
      autocomplete: "off",
      placeholder: "e.g. 1,500",
      "data-autofocus": true,
      "aria-describedby": hintId
    });
    input.value = opts.initial ? String(opts.initial) : "";

    var hint = h("p", { class: "uik-hint", id: hintId, text: "Between KES " + min.toLocaleString("en-KE") + " and KES " + max.toLocaleString("en-KE") + "." });

    var content = h("div", {}, [
      opts.lead ? h("p", { text: opts.lead }) : null,
      h("label", { class: "uik-label", for: inputId, text: opts.label || "Amount (KES)" }),
      input,
      hint
    ]);

    function parse() {
      var value = Number(String(input.value).replace(/,/g, "").trim());
      if (!Number.isFinite(value) || value < min || value > max) {
        hint.className = "uik-hint is-error";
        hint.textContent = "Enter an amount between KES " + min.toLocaleString("en-KE") + " and KES " + max.toLocaleString("en-KE") + ".";
        input.setAttribute("aria-invalid", "true");
        return null;
      }
      hint.className = "uik-hint is-ok";
      hint.textContent = "KES " + value.toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      input.removeAttribute("aria-invalid");
      return value;
    }

    var modal = openModal({
      title: opts.title || "Enter amount",
      content: content,
      actions: [
        { label: "Cancel", value: null },
        {
          label: opts.confirmLabel || "Save",
          primary: true,
          onClick: function (controller) {
            var value = parse();
            if (value === null) { input.focus(); return false; }
            controller.close(value);
            return false;
          }
        }
      ]
    });

    var primary = modal.foot.querySelector(".uik-btn--primary");
    input.addEventListener("input", function () { if (input.value.trim()) parse(); });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter") { event.preventDefault(); if (primary) primary.click(); }
    });

    return modal.result;
  }

  window.UiKit = {
    toast: toast,
    openModal: openModal,
    askPhone: askPhone,
    askAmount: askAmount,
    normalizeKenyanPhone: normalizeKenyanPhone,
    h: h
  };

  // Let existing code that calls window.toast(...) use these toasts.
  if (typeof window.toast !== "function") {
    window.toast = function (message, type) { toast(message, type); };
  }
})();