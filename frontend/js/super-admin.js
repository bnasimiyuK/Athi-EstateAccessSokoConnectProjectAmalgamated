/* ============================================================
   super-admin.js — logic for super admin pages
   Loaded only on super-admin-*.html
   ============================================================ */
(function () {
  "use strict";

  const API_SUPER_BASE = (function () {
    const host = window.location.hostname;

    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:4050/api/super-admin";
    }

    return "http://" + host + ":4050/api/super-admin";
  })();

  async function getApiBase() {
    if (typeof window.discoverApiBase === "function") {
      return window.discoverApiBase();
    }

    const host = window.location.hostname;
    const protocol = window.location.protocol;

    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:4050/api";
    }

    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return `${protocol}//${host}:4050/api`;
    }

    if (protocol === "https:") {
      return "/api";
    }

    return `http://${host}:4050/api`;
  }

  /* ------------------------------------------------------------
     Authentication
     ------------------------------------------------------------ */
  function currentUser() {
    if (typeof getUser === "function") {
      const user = getUser();
      if (user) return user;
    }

    try {
      const raw = localStorage.getItem("asc_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function requireSuperAdmin() {
    const user = currentUser();

    if (!user || user.role !== "super-admin") {
      window.location.href =
        "login.html?next=" +
        encodeURIComponent(window.location.pathname);
      return false;
    }

    return true;
  }

  /* ------------------------------------------------------------
     Request helpers
     ------------------------------------------------------------ */
  async function fetchJson(url, options = {}) {
    const token =
      (typeof getToken === "function" ? getToken() : null) ||
      localStorage.getItem("asc_token");

    const headers = {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    };

    if (token) {
      headers.Authorization = "Bearer " + token;
    }

    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      let message = body;

      try {
        const parsed = JSON.parse(body);
        if (parsed?.error) message = parsed.error;
        else if (parsed?.message) message = parsed.message;
      } catch {
        // Use the response text as the message if it isn't JSON.
      }

      const error = new Error(message || `HTTP ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }

    if (response.status === 204) return null;

    const contentType = response.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) return null;

    return response.json();
  }

  async function apiFetch(path, options = {}) {
    return fetchJson(API_SUPER_BASE + path, options);
  }

  async function categoryApiFetch(path, options = {}) {
    const base = await getApiBase();
    return fetchJson(base + path, options);
  }

  function unwrapList(result) {
    if (Array.isArray(result)) return result;
    if (!result) return [];
    if (Array.isArray(result.data)) return result.data;
    if (Array.isArray(result.items)) return result.items;
    if (Array.isArray(result.rows)) return result.rows;
    if (Array.isArray(result.results)) return result.results;
    return [];
  }

  /* ------------------------------------------------------------
     Shared helpers
     ------------------------------------------------------------ */
  function esc(value) {
    return String(value == null ? "—" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtDate(value) {
    if (!value) return "—";

    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? "—"
      : date.toLocaleDateString();
  }

  function yesNo(value) {
    return value ? "Yes" : "No";
  }

  function emptyState(message) {
    return `<div class="empty-state">${esc(message)}</div>`;
  }

  function showToast(message) {
    if (typeof window.toast === "function") {
      window.toast(message);
    } else {
      console.log("[super-admin]", message);
    }
  }

  /* ============================================================
     ADMINS
     ============================================================ */
  async function loadAdminsPage() {
    const element = document.getElementById("admins-list");
    if (!element) return;

    element.innerHTML = emptyState("Loading admins…");

    try {
      const admins = unwrapList(await apiFetch("/admins"));

      if (!admins.length) {
        element.innerHTML = emptyState("No admins yet.");
        return;
      }

      element.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th><th>Name</th><th>Email</th>
                <th>Created</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${admins.map((admin) => `
                <tr>
                  <td>${esc(admin.id)}</td>
                  <td>${esc(admin.full_name || admin.name)}</td>
                  <td>${esc(admin.email)}</td>
                  <td>${esc(fmtDate(admin.created_at))}</td>
                  <td class="row-actions">
                    <button class="btn btn--small btn--danger"
                            type="button"
                            data-admin-delete="${esc(admin.id)}">
                      Remove
                    </button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;

      element.querySelectorAll("[data-admin-delete]").forEach((button) => {
        button.addEventListener("click", async () => {
          if (!confirm("Remove this admin? They will lose access immediately.")) return;

          button.disabled = true;

          try {
            await apiFetch(
              "/admins/" + encodeURIComponent(button.dataset.adminDelete),
              { method: "DELETE" }
            );
            showToast("Admin removed.");
            await loadAdminsPage();
          } catch (error) {
            console.error("[super-admin] remove admin failed:", error);
            showToast(error.message || "Could not remove admin.");
            button.disabled = false;
          }
        });
      });
    } catch (error) {
      console.error("[super-admin] admins load failed:", error);
      element.innerHTML = emptyState("Could not load admins.");
    }
  }

  function wireNewAdminButton() {
    const button = document.getElementById("btn-new-admin");
    if (!button) return;

    button.addEventListener("click", async () => {
      const name = prompt("Full name:");
      if (!name) return;

      const email = prompt("Email address:");
      if (!email) return;

      const password = prompt("Temporary password (min 8 chars):");
      if (!password) return;

      try {
        await apiFetch("/admins", {
          method: "POST",
          body: JSON.stringify({ name, email, password }),
        });

        showToast("Admin created.");
        await loadAdminsPage();
      } catch (error) {
        console.error("[super-admin] create admin failed:", error);
        showToast(error.message || "Could not create admin.");
      }
    });
  }

  /* ============================================================
     CATEGORIES — search, A–Z filter, pagination, CRUD, CSV import
     ============================================================ */
  let categoryCache = [];
  let categoryFilterText = "";
  let categoryFilterLetter = "ALL";
  let categoryCurrentPage = 1;
  const CATEGORY_PAGE_SIZE = 10;
  let editingCategoryId = null;
  let pendingCategoryIconUpdates = [];

  function getFilteredCategories() {
    let filtered = categoryCache;

    const query = categoryFilterText.trim().toLowerCase();
    if (query) {
      filtered = filtered.filter((category) =>
        String(category.label || "").toLowerCase().includes(query)
      );
    }

    if (categoryFilterLetter !== "ALL") {
      filtered = filtered.filter((category) =>
        String(category.label || "")
          .trim()
          .toUpperCase()
          .startsWith(categoryFilterLetter)
      );
    }

    return filtered;
  }

  function ensureCategoryPaginationElement() {
    let pagination = document.getElementById("categories-pagination");
    const list = document.getElementById("categories-list");

    if (!pagination && list) {
      pagination = document.createElement("div");
      pagination.id = "categories-pagination";
      list.insertAdjacentElement("afterend", pagination);
    }

    return pagination;
  }

  async function loadCategoriesPage() {
    const element = document.getElementById("categories-list");
    if (!element) return;

    element.innerHTML = emptyState("Loading categories…");

    try {
      categoryCache = unwrapList(
        await categoryApiFetch("/categories")
      );

      buildAzFilters();
      renderCategoriesTable();
    } catch (error) {
      console.error("[super-admin] categories load failed:", error);
      element.innerHTML = emptyState("Could not load categories.");

      const pagination = ensureCategoryPaginationElement();
      if (pagination) pagination.innerHTML = "";
    }
  }

  function buildAzFilters() {
    const container = document.getElementById("cat-az-filters");
    if (!container || container.dataset.built === "1") return;

    container.dataset.built = "1";

    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "az-btn";
      button.dataset.letter = letter;
      button.textContent = letter;
      button.setAttribute("aria-label", `Filter categories starting with ${letter}`);
      button.style.cssText =
        "padding:4px 8px;background:#fff;color:#0066cc;" +
        "border:1px solid #ccc;border-radius:4px;cursor:pointer;" +
        "font-size:.85rem;";

      button.addEventListener("click", () => {
        categoryFilterLetter = letter;
        categoryCurrentPage = 1;
        updateAzButtonStyles();
        renderCategoriesTable();
      });

      container.appendChild(button);
    }

    updateAzButtonStyles();
  }

  function updateAzButtonStyles() {
    document.querySelectorAll("#cat-az-filters .az-btn").forEach((button) => {
      const active = button.dataset.letter === categoryFilterLetter;

      button.style.background = active ? "#0066cc" : "#fff";
      button.style.color = active ? "#fff" : "#0066cc";
      button.style.borderColor = active ? "#0066cc" : "#ccc";
      button.style.fontWeight = active ? "600" : "normal";
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function renderCategoriesTable() {
    const element = document.getElementById("categories-list");
    if (!element) return;

    const filtered = getFilteredCategories();
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / CATEGORY_PAGE_SIZE));

    categoryCurrentPage = Math.min(categoryCurrentPage, totalPages);
    categoryCurrentPage = Math.max(categoryCurrentPage, 1);

    if (!total) {
      element.innerHTML = emptyState(
        categoryCache.length
          ? "No categories match your filters."
          : "No categories yet."
      );
      renderCategoryPagination(0, 1);
      return;
    }

    const startIndex = (categoryCurrentPage - 1) * CATEGORY_PAGE_SIZE;
    const pageCategories = filtered.slice(
      startIndex,
      startIndex + CATEGORY_PAGE_SIZE
    );

    element.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>Icon</th>
              <th>Label</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${pageCategories.map((category) => `
              <tr>
                <td>${esc(category.id)}</td>
                <td style="font-size:1.5rem;text-align:center;
                           font-family:'Segoe UI Emoji','Apple Color Emoji',
                                        'Noto Color Emoji',sans-serif;">
                  ${esc(category.icon || "—")}
                </td>
                <td>${esc(category.label)}</td>
                <td class="row-actions">
                  <button class="btn btn--small btn--ghost"
                          type="button"
                          data-category-edit="${esc(category.id)}">
                    <i class="fas fa-pen" aria-hidden="true"></i> Edit
                  </button>
                  <button class="btn btn--small btn--danger"
                          type="button"
                          data-category-delete="${esc(category.id)}">
                    <i class="fas fa-trash" aria-hidden="true"></i> Delete
                  </button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    element.querySelectorAll("[data-category-delete]").forEach((button) => {
      button.addEventListener("click", async () => {
        const id = button.dataset.categoryDelete;
        const category = categoryCache.find(
          (item) => String(item.id) === String(id)
        );

        if (!confirm(
          `Delete category "${category ? category.label : id}"?`
        )) return;

        button.disabled = true;

        try {
          await categoryApiFetch(
            "/categories/" + encodeURIComponent(id),
            { method: "DELETE" }
          );

          showToast("Category deleted.");
          await loadCategoriesPage();
        } catch (error) {
          console.error("[super-admin] delete category failed:", error);
          showToast(
            error.status === 409
              ? "Cannot delete — providers still use this category."
              : error.message || "Could not delete category."
          );
          button.disabled = false;
        }
      });
    });

    element.querySelectorAll("[data-category-edit]").forEach((button) => {
      button.addEventListener("click", () => {
        const category = categoryCache.find(
          (item) => String(item.id) === String(button.dataset.categoryEdit)
        );

        if (category) openCategoryModal(category);
      });
    });

    renderCategoryPagination(total, totalPages);
  }

  function renderCategoryPagination(total, totalPages) {
    const element = ensureCategoryPaginationElement();
    if (!element) return;

    if (!total) {
      element.innerHTML = "";
      return;
    }

    const start = (categoryCurrentPage - 1) * CATEGORY_PAGE_SIZE + 1;
    const end = Math.min(
      categoryCurrentPage * CATEGORY_PAGE_SIZE,
      total
    );

    element.innerHTML = `
      <nav class="category-pagination"
           aria-label="Category pages"
           style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px;padding:12px 4px;">
        <span style="color:var(--ink-70);font-size:.9rem;">
          Showing <b>${start}–${end}</b> of <b>${total}</b> categories
        </span>
        <div style="display:flex;align-items:center;gap:8px;">
          <button type="button"
                  class="btn btn--ghost btn--small"
                  data-category-page="prev"
                  ${categoryCurrentPage <= 1 ? "disabled" : ""}>
            ← Previous
          </button>
          <span aria-live="polite" style="font-size:.9rem;">
            Page <b>${categoryCurrentPage}</b> of <b>${totalPages}</b>
          </span>
          <button type="button"
                  class="btn btn--ghost btn--small"
                  data-category-page="next"
                  ${categoryCurrentPage >= totalPages ? "disabled" : ""}>
            Next →
          </button>
        </div>
      </nav>
    `;

    const previous = element.querySelector('[data-category-page="prev"]');
    const next = element.querySelector('[data-category-page="next"]');

    if (previous) {
      previous.addEventListener("click", () => {
        if (categoryCurrentPage > 1) {
          categoryCurrentPage--;
          renderCategoriesTable();
        }
      });
    }

    if (next) {
      next.addEventListener("click", () => {
        if (categoryCurrentPage < totalPages) {
          categoryCurrentPage++;
          renderCategoriesTable();
        }
      });
    }
  }

  function wireCategoryFilters() {
    const searchInput = document.getElementById("cat-search");
    const clearButton = document.getElementById("cat-search-clear");
    const allButton =
      document.querySelector('#cat-az-filters .az-btn[data-letter="ALL"]');

    if (searchInput) {
      searchInput.addEventListener("input", (event) => {
        categoryFilterText = event.target.value;
        categoryCurrentPage = 1;
        renderCategoriesTable();
      });
    }

    if (clearButton) {
      clearButton.addEventListener("click", () => {
        categoryFilterText = "";
        categoryFilterLetter = "ALL";
        categoryCurrentPage = 1;

        if (searchInput) searchInput.value = "";

        updateAzButtonStyles();
        renderCategoriesTable();
      });
    }

    if (allButton) {
      allButton.addEventListener("click", () => {
        categoryFilterLetter = "ALL";
        categoryCurrentPage = 1;
        updateAzButtonStyles();
        renderCategoriesTable();
      });
    }
  }

  /* ------------------------------------------------------------
     Category modal
     ------------------------------------------------------------ */
  function openCategoryModal(category) {
    editingCategoryId = category ? category.id : null;

    const backdrop = document.getElementById("cat-modal-backdrop");
    const title = document.getElementById("cat-modal-title");
    const labelInput = document.getElementById("cat-label");
    const iconInput = document.getElementById("cat-icon");

    if (!backdrop || !title || !labelInput || !iconInput) return;

    title.textContent = category ? "Edit category" : "New category";
    labelInput.value = category ? category.label || "" : "";
    iconInput.value = category ? category.icon || "" : "";

    backdrop.style.display = "flex";
    labelInput.focus();
  }

  function closeCategoryModal() {
    const backdrop = document.getElementById("cat-modal-backdrop");
    if (backdrop) backdrop.style.display = "none";
    editingCategoryId = null;
  }

  function wireCategoryModal() {
    const backdrop = document.getElementById("cat-modal-backdrop");
    if (!backdrop) return;

    const newButton = document.getElementById("btn-new-category");
    const saveButton = document.getElementById("cat-save");
    const cancelButton = document.getElementById("cat-cancel");
    const clearIconButton = document.getElementById("cat-icon-clear");
    const iconInput = document.getElementById("cat-icon");

    if (newButton) {
      newButton.addEventListener("click", () => openCategoryModal(null));
    }

    if (cancelButton) {
      cancelButton.addEventListener("click", closeCategoryModal);
    }

    if (clearIconButton && iconInput) {
      clearIconButton.addEventListener("click", () => {
        iconInput.value = "";
        iconInput.focus();
      });
    }

    backdrop.addEventListener("click", (event) => {
      if (event.target === backdrop) closeCategoryModal();
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && backdrop.style.display === "flex") {
        closeCategoryModal();
      }
    });

    if (!saveButton) return;

    saveButton.addEventListener("click", async () => {
      const labelInput = document.getElementById("cat-label");
      const iconField = document.getElementById("cat-icon");
      const label = labelInput ? labelInput.value.trim() : "";
      const icon = iconField ? iconField.value.trim() : "";

      if (!label) {
        showToast("Label is required.");
        if (labelInput) labelInput.focus();
        return;
      }

      saveButton.disabled = true;
      const originalText = saveButton.textContent;
      saveButton.textContent = "Saving…";

      try {
        if (editingCategoryId !== null) {
          await categoryApiFetch(
            "/categories/" + encodeURIComponent(editingCategoryId),
            {
              method: "PATCH",
              body: JSON.stringify({ label, icon }),
            }
          );
          showToast("Category updated.");
        } else {
          await categoryApiFetch("/categories", {
            method: "POST",
            body: JSON.stringify({ label, icon }),
          });
          showToast("Category created.");
        }

        closeCategoryModal();
        await loadCategoriesPage();
      } catch (error) {
        console.error("[super-admin] save category failed:", error);
        showToast(error.message || "Could not save category.");
      } finally {
        saveButton.disabled = false;
        saveButton.textContent = originalText;
      }
    });
  }

  /* ------------------------------------------------------------
     CSV import for category icons
     Supports CSV headers: label,icon or id,icon
     ------------------------------------------------------------ */
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;

    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      const next = text[index + 1];

      if (char === '"' && quoted && next === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = !quoted;
      } else if (char === "," && !quoted) {
        row.push(field);
        field = "";
      } else if ((char === "\n" || char === "\r") && !quoted) {
        if (char === "\r" && next === "\n") index++;

        row.push(field);
        field = "";

        if (row.some((cell) => cell.trim() !== "")) {
          rows.push(row);
        }
        row = [];
      } else {
        field += char;
      }
    }

    row.push(field);
    if (row.some((cell) => cell.trim() !== "")) rows.push(row);

    if (quoted) {
      throw new Error("CSV contains an unclosed quoted field.");
    }

    return rows;
  }

  function prepareCategoryIconImport(csvText) {
    const rows = parseCsv(String(csvText).replace(/^\uFEFF/, ""));

    if (rows.length < 2) {
      throw new Error("CSV needs a header and at least one data row.");
    }

    const headers = rows[0].map((header) =>
      header.trim().toLowerCase()
    );

    const idIndex = headers.indexOf("id");
    const labelIndex = headers.indexOf("label");
    const iconIndex = headers.indexOf("icon");

    if (iconIndex === -1 || (idIndex === -1 && labelIndex === -1)) {
      throw new Error(
        "CSV must have an icon column and either an id or label column."
      );
    }

    const byId = new Map(
      categoryCache.map((category) => [
        String(category.id),
        category,
      ])
    );

    const byLabel = new Map(
      categoryCache.map((category) => [
        String(category.label || "").trim().toLowerCase(),
        category,
      ])
    );

    const seenIds = new Set();
    const valid = [];
    const errors = [];

    rows.slice(1).forEach((cells, rowIndex) => {
      const line = rowIndex + 2;
      const idValue =
        idIndex < 0 ? "" : String(cells[idIndex] || "").trim();
      const labelValue =
        labelIndex < 0 ? "" : String(cells[labelIndex] || "").trim();
      const icon =
        String(cells[iconIndex] || "").trim();

      const category = idValue
        ? byId.get(idValue)
        : byLabel.get(labelValue.toLowerCase());

      if (!category) {
        errors.push(
          `Line ${line}: category not found (ID "${idValue}", label "${labelValue}").`
        );
        return;
      }

      const categoryId = String(category.id);

      if (seenIds.has(categoryId)) {
        errors.push(
          `Line ${line}: "${category.label}" is listed more than once.`
        );
        return;
      }

      if (icon.length > 20) {
        errors.push(
          `Line ${line}: icon for "${category.label}" exceeds 20 characters.`
        );
        return;
      }

      seenIds.add(categoryId);
      valid.push({
        id: category.id,
        label: category.label,
        oldIcon: category.icon || "",
        icon,
      });
    });

    return { valid, errors };
  }

  function showCategoryIconImportPreview(result) {
    const status = document.getElementById("cat-icon-import-status");
    const preview = document.getElementById("cat-icon-import-preview");
    const applyButton = document.getElementById("cat-icon-apply");

    if (!status || !preview || !applyButton) return;

    pendingCategoryIconUpdates = result.valid;

    status.textContent =
      `${result.valid.length} category update(s) ready; ` +
      `${result.errors.length} row error(s).`;

    applyButton.disabled =
      result.valid.length === 0 || result.errors.length > 0;

    const errorsHtml = result.errors.length
      ? `<div style="color:var(--clay);margin-bottom:12px;">
           <b>Fix these CSV rows before applying:</b>
           <ul>${result.errors.map((message) =>
             `<li>${esc(message)}</li>`
           ).join("")}</ul>
         </div>`
      : "";

    const rowsHtml = result.valid.map((item) => `
      <tr>
        <td>${esc(item.id)}</td>
        <td>${esc(item.label)}</td>
        <td>${esc(item.oldIcon || "—")}</td>
        <td style="font-size:1.4rem;">${esc(item.icon || "—")}</td>
      </tr>
    `).join("");

    preview.innerHTML = `
      ${errorsHtml}
      ${result.valid.length
        ? `<table>
             <thead>
               <tr>
                 <th>ID</th><th>Category</th>
                 <th>Current icon</th><th>New icon</th>
               </tr>
             </thead>
             <tbody>${rowsHtml}</tbody>
           </table>`
        : ""}
    `;

    preview.style.display = "block";
  }

  function downloadCategoryCsvTemplate() {
    const csv = [
      "label,icon",
      "Agro vet,🌾",
      "Bicycle repairs,🚲",
      "Butchery,🥩",
      "Car wash,🚗",
      "Carpenter,🪚",
      "Clinic,🏥",
      "Cobbler,👞",
      "Exhauster,🚛",
      "Grocery,🛒",
      "Hospital,🏥",
      "Mason,🧱",
      "Mechanic,🔧",
      "Poshomill,🌽",
      "Restaurant,🍽️",
      "School,🏫",
      "Supermarket,🏪",
      "Water vendor,💧",
    ].join("\r\n");

    const blob = new Blob(
      ["\uFEFF" + csv],
      { type: "text/csv;charset=utf-8" }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "category-icons-template.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function wireCategoryIconImport() {
    const fileInput = document.getElementById("cat-icon-csv");
    const templateButton = document.getElementById("cat-icon-template");
    const previewButton = document.getElementById("cat-icon-preview");
    const applyButton = document.getElementById("cat-icon-apply");
    const status = document.getElementById("cat-icon-import-status");
    const preview = document.getElementById("cat-icon-import-preview");

    if (!fileInput || !templateButton || !previewButton ||
        !applyButton || !status || !preview) {
      return;
    }

    templateButton.addEventListener(
      "click",
      downloadCategoryCsvTemplate
    );

    fileInput.addEventListener("change", () => {
      pendingCategoryIconUpdates = [];
      applyButton.disabled = true;
      preview.style.display = "none";
      preview.innerHTML = "";
      status.textContent = "";
    });

    previewButton.addEventListener("click", async () => {
      const file = fileInput.files && fileInput.files[0];

      if (!file) {
        status.textContent = "Choose a CSV file first.";
        applyButton.disabled = true;
        return;
      }

      try {
        const result = prepareCategoryIconImport(await file.text());
        showCategoryIconImportPreview(result);
      } catch (error) {
        pendingCategoryIconUpdates = [];
        applyButton.disabled = true;
        preview.style.display = "none";
        status.textContent =
          error.message || "Could not read the CSV file.";
      }
    });

    applyButton.addEventListener("click", async () => {
      if (!pendingCategoryIconUpdates.length) {
        status.textContent = "Preview a valid CSV before applying.";
        return;
      }

      if (!confirm(
        `Apply icons to ${pendingCategoryIconUpdates.length} categories?`
      )) return;

      applyButton.disabled = true;
      previewButton.disabled = true;
      status.textContent = "Applying category icons…";

      try {
        const result = await categoryApiFetch(
          "/categories/bulk-icons",
          {
            method: "POST",
            body: JSON.stringify({
              updates: pendingCategoryIconUpdates.map((item) => ({
                id: item.id,
                icon: item.icon,
              })),
            }),
          }
        );

        const updated = Number(result?.updated) ||
          pendingCategoryIconUpdates.length;

        status.textContent = `Updated ${updated} category icon(s).`;
        pendingCategoryIconUpdates = [];
        fileInput.value = "";
        preview.innerHTML = "";
        preview.style.display = "none";

        await loadCategoriesPage();
      } catch (error) {
        console.error("[super-admin] bulk icon import failed:", error);
        status.textContent =
          error.message || "Could not apply category icons.";
      } finally {
        applyButton.disabled = true;
        previewButton.disabled = false;
      }
    });
  }

  /* ============================================================
     PROVIDERS
     ============================================================ */
  async function loadProvidersPage() {
    const element = document.getElementById("providers-list");
    if (!element) return;

    element.innerHTML = emptyState("Loading providers…");

    if (!categoryCache.length) {
      try {
        categoryCache = unwrapList(
          await categoryApiFetch("/categories")
        );
      } catch {
        // Continue rendering without category labels if unavailable.
      }
    }

    try {
      const providers = unwrapList(await apiFetch("/providers"));

      if (!providers.length) {
        element.innerHTML = emptyState("No providers.");
        return;
      }

      const categoryLabel = (id) => {
        const category = categoryCache.find(
          (item) => String(item.id) === String(id)
        );

        return category
          ? (category.icon ? category.icon + " " : "") + category.label
          : id == null ? "—" : id;
      };

      element.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th><th>Name</th><th>Category</th>
                <th>Phone</th><th>Verified</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${providers.map((provider) => `
                <tr>
                  <td>${esc(provider.id)}</td>
                  <td>${esc(provider.name)}</td>
                  <td>${esc(categoryLabel(provider.category_id))}</td>
                  <td>${esc(provider.phone)}</td>
                  <td>${esc(yesNo(provider.verified))}</td>
                  <td class="row-actions">
                    <button class="btn btn--small btn--danger"
                            type="button"
                            data-provider-delete="${esc(provider.id)}">
                      Remove
                    </button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;

      element.querySelectorAll("[data-provider-delete]").forEach((button) => {
        button.addEventListener("click", async () => {
          if (!confirm("Remove this provider?")) return;

          button.disabled = true;

          try {
            await apiFetch(
              "/providers/" +
                encodeURIComponent(button.dataset.providerDelete),
              { method: "DELETE" }
            );
            showToast("Provider removed.");
            await loadProvidersPage();
          } catch (error) {
            console.error("[super-admin] remove provider failed:", error);
            showToast(error.message || "Could not remove provider.");
            button.disabled = false;
          }
        });
      });
    } catch (error) {
      console.error("[super-admin] providers load failed:", error);
      element.innerHTML = emptyState("Could not load providers.");
    }
  }

  /* ============================================================
     RESIDENTS
     ============================================================ */
  async function loadResidentsPage() {
    const element = document.getElementById("residents-list");
    if (!element) return;

    element.innerHTML = emptyState("Loading residents…");

    try {
      const residents = unwrapList(await apiFetch("/residents"));

      if (!residents.length) {
        element.innerHTML = emptyState("No residents.");
        return;
      }

      element.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th><th>Name</th><th>Phone</th><th>Email</th>
                <th>House #</th><th>Verified</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${residents.map((resident) => `
                <tr>
                  <td>${esc(resident.id)}</td>
                  <td>${esc(resident.full_name || resident.name)}</td>
                  <td>${esc(resident.phone)}</td>
                  <td>${esc(resident.email)}</td>
                  <td>${esc(resident.house_number)}</td>
                  <td>${esc(yesNo(resident.verified))}</td>
                  <td class="row-actions">
                    <button class="btn btn--small btn--danger"
                            type="button"
                            data-resident-delete="${esc(resident.id)}">
                      Remove
                    </button>
                  </td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      `;

      element.querySelectorAll("[data-resident-delete]").forEach((button) => {
        button.addEventListener("click", async () => {
          if (!confirm("Remove this resident?")) return;

          button.disabled = true;

          try {
            await apiFetch(
              "/residents/" +
                encodeURIComponent(button.dataset.residentDelete),
              { method: "DELETE" }
            );
            showToast("Resident removed.");
            await loadResidentsPage();
          } catch (error) {
            console.error("[super-admin] remove resident failed:", error);
            showToast(error.message || "Could not remove resident.");
            button.disabled = false;
          }
        });
      });
    } catch (error) {
      console.error("[super-admin] residents load failed:", error);
      element.innerHTML = emptyState("Could not load residents.");
    }
  }

  /* ============================================================
     Init
     ============================================================ */
  document.addEventListener("DOMContentLoaded", () => {
    if (!requireSuperAdmin()) return;

    if (document.getElementById("admins-list")) {
      loadAdminsPage();
      wireNewAdminButton();
    }

    if (document.getElementById("categories-list")) {
      buildAzFilters();
      wireCategoryModal();
      wireCategoryFilters();
      wireCategoryIconImport();
      loadCategoriesPage();
    }

    if (document.getElementById("providers-list")) {
      loadProvidersPage();
    }

    if (document.getElementById("residents-list")) {
      loadResidentsPage();
    }
  });
})();