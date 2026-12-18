/* ============================================================
   estate-picker.js
   - Remembers the chosen estate (localStorage)
   - Sends X-Estate-Slug on every /api request
   - Shows estate + association in the sidebar
   - "Change estate" search modal
   Load this FIRST on every page, before auth.js.
   ============================================================ */
(function () {
  "use strict";

  const STORAGE_KEY = "asc_estate_slug";
  const DEFAULT_SLUG = "athi-highway";

  function safeGet() {
    try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
  }
  function safeSet(v) {
    try { localStorage.setItem(STORAGE_KEY, v); } catch {}
  }

  function currentSlug() {
    const stored = safeGet();
    if (stored) return stored;
    const host = window.location.hostname;
    if (host !== "localhost" && host !== "127.0.0.1") {
      const first = host.split(".")[0].toLowerCase();
      if (first && first !== "www" && first !== "app") return first;
    }
    return DEFAULT_SLUG;
  }

  function backendUrl() {
    return window.location.port === "3000" ? "http://localhost:4050" : "";
  }

  /* ---------- 1. Add X-Estate-Slug to every /api request ---------- */
  const originalFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.indexOf("/api/") !== -1) {
        const headers = new Headers(
          (init && init.headers) ||
          (input instanceof Request ? input.headers : undefined)
        );
        if (!headers.has("X-Estate-Slug")) {
          headers.set("X-Estate-Slug", currentSlug());
        }
        init = Object.assign({}, init, { headers });
      }
    } catch (e) { /* never block a request */ }
    return originalFetch(input, init);
  };

  /* ---------- 2. Sidebar label ---------- */
  function labelEl() {
    return (
      document.getElementById("ui-estate-name") ||
      document.querySelector(".side-rail__brand-text small")
    );
  }

  async function loadBranding() {
    const el = labelEl();
    try {
      const res = await fetch(backendUrl() + "/api/estate/current", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();

      if (el && data.estate_name) {
        el.style.whiteSpace = "normal";
        el.style.overflow = "visible";
        el.style.textOverflow = "clip";
        el.style.lineHeight = "1.3";
        el.textContent = data.estate_name;

        if (data.association_name) {
          const assoc = document.createElement("span");
          assoc.textContent = data.association_name;
          assoc.style.cssText =
            "display:block;font-size:.62rem;font-weight:500;" +
            "text-transform:none;letter-spacing:0;opacity:.85;" +
            "margin-top:2px;white-space:normal;";
          el.appendChild(assoc);
        }
      }

      if (data.estate_name && !document.title.includes(data.estate_name)) {
        document.title = document.title.replace(
          "Athi Soko Connect",
          data.estate_name + " · Athi Soko Connect"
        );
      }
    } catch (err) {
      console.error("[estate-picker] branding failed:", err);
    }
  }

  /* ---------- 3. Picker modal ---------- */
  function injectStyles() {
    const css = `
      .ep-btn{display:flex;align-items:center;gap:8px;width:calc(100% - 24px);
        margin:8px 12px 0;padding:8px 10px;border:1px dashed #c8862a;
        border-radius:8px;background:transparent;color:inherit;
        font:600 .75rem/1.2 inherit;cursor:pointer;text-align:left}
      .ep-btn:hover{background:rgba(200,134,42,.12)}
      .ep-backdrop{position:fixed;inset:0;z-index:10000;display:none;
        align-items:center;justify-content:center;background:rgba(10,18,36,.55);padding:16px}
      .ep-backdrop.is-open{display:flex}
      .ep-modal{background:#fff;color:#16233f;width:100%;max-width:460px;
        max-height:80vh;display:flex;flex-direction:column;border-radius:14px;
        box-shadow:0 20px 50px rgba(0,0,0,.3);overflow:hidden}
      .ep-head{padding:16px 18px 10px}
      .ep-head h3{margin:0 0 4px;font-size:1.05rem}
      .ep-head p{margin:0 0 10px;font-size:.8rem;opacity:.7}
      .ep-search{width:100%;box-sizing:border-box;padding:10px 12px;
        border:1px solid #cfd6e4;border-radius:8px;font-size:.9rem}
      .ep-list{overflow:auto;padding:6px 10px 12px;flex:1}
      .ep-item{display:block;width:100%;text-align:left;padding:10px 12px;
        margin:4px 0;border:1px solid #e3e8f2;border-radius:10px;
        background:#fff;color:inherit;cursor:pointer}
      .ep-item:hover{border-color:#c8862a;background:#fff8ee}
      .ep-item.is-current{border-color:#16233f;background:#eef2fb}
      .ep-item b{display:block;font-size:.9rem}
      .ep-item small{display:block;margin-top:2px;font-size:.75rem;opacity:.7}
      .ep-empty{padding:18px;text-align:center;font-size:.85rem;opacity:.7}
      .ep-foot{padding:10px 18px;border-top:1px solid #e3e8f2;text-align:right}
      .ep-close{padding:7px 14px;border:0;border-radius:8px;background:#16233f;
        color:#fff;cursor:pointer;font-size:.8rem}
    `;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
  }

  let estates = [];
  let modal, listEl, searchEl;

  function renderList() {
    const q = searchEl.value.trim().toLowerCase();
    const cur = currentSlug();
    listEl.textContent = "";

    const matches = estates.filter((e) =>
      [e.name, e.association_name, e.county, e.slug]
        .filter(Boolean).join(" ").toLowerCase().includes(q)
    );

    if (!matches.length) {
      const empty = document.createElement("div");
      empty.className = "ep-empty";
      empty.textContent = "No estate or association matches your search.";
      listEl.appendChild(empty);
      return;
    }

    matches.forEach((e) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ep-item" + (e.slug === cur ? " is-current" : "");

      const name = document.createElement("b");
      name.textContent = e.name;
      const sub = document.createElement("small");
      sub.textContent = [e.association_name, e.county].filter(Boolean).join(" · ");
      btn.appendChild(name);
      btn.appendChild(sub);

      btn.addEventListener("click", () => {
        safeSet(e.slug);
        window.location.reload();
      });
      listEl.appendChild(btn);
    });
  }

  async function openPicker() {
    modal.classList.add("is-open");
    searchEl.value = "";
    searchEl.focus();
    listEl.textContent = "Loading…";
    try {
      const res = await fetch(backendUrl() + "/api/estate/list", { cache: "no-store" });
      estates = res.ok ? await res.json() : [];
    } catch { estates = []; }
    renderList();
  }

  function closePicker() { modal.classList.remove("is-open"); }

  function buildPicker() {
    injectStyles();

    modal = document.createElement("div");
    modal.className = "ep-backdrop";
    modal.innerHTML =
      '<div class="ep-modal" role="dialog" aria-modal="true" aria-label="Choose estate">' +
        '<div class="ep-head">' +
          "<h3>Choose your estate</h3>" +
          "<p>Search by estate, association or county.</p>" +
          '<input class="ep-search" type="search" placeholder="e.g. Syokimau or Mavoko" autocomplete="off">' +
        "</div>" +
        '<div class="ep-list"></div>' +
        '<div class="ep-foot"><button type="button" class="ep-close">Close</button></div>' +
      "</div>";
    document.body.appendChild(modal);

    listEl = modal.querySelector(".ep-list");
    searchEl = modal.querySelector(".ep-search");
    searchEl.addEventListener("input", renderList);
    modal.querySelector(".ep-close").addEventListener("click", closePicker);
    modal.addEventListener("click", (e) => { if (e.target === modal) closePicker(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePicker(); });

    // "Change estate" button under the sidebar logo
    const brand = document.querySelector(".side-rail__brand");
    if (brand) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ep-btn";
      btn.innerHTML = '<i class="fas fa-search" aria-hidden="true"></i> Change estate';
      btn.addEventListener("click", openPicker);
      brand.insertAdjacentElement("afterend", btn);
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    buildPicker();
    loadBranding();
  });
})();