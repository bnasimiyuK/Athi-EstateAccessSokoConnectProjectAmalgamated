(function () {
  "use strict";

  if (window.__tableToolsLoaded) return;
  window.__tableToolsLoaded = true;

  function initTable(table) {
    if (table.dataset.tableToolsReady) return;
    if (table.closest(".modal, [role='dialog']")) return;

    const thead = table.querySelector("thead");
    if (!thead) return;

    const headers = [...thead.querySelectorAll("th")];
    if (!headers.length) return;

    table.dataset.tableToolsReady = "1";

    const toolbar = document.createElement("div");
    toolbar.className = "table-tools";
    toolbar.style.cssText =
      "display:grid;grid-template-columns:1fr auto;gap:10px;" +
      "margin:0 0 10px;padding:12px;border:1px solid #ddd;" +
      "border-radius:8px;background:#f7f8fa;";

    toolbar.innerHTML =
      '<input type="search" class="table-tools-search" ' +
      'placeholder="Search table…" ' +
      'style="width:100%;padding:9px;border:1px solid #ccc;border-radius:6px">' +
      '<select class="table-tools-page-size" ' +
      'style="padding:9px;border:1px solid #ccc;border-radius:6px">' +
      '<option value="10">10 rows</option>' +
      '<option value="25">25 rows</option>' +
      '<option value="50">50 rows</option>' +
      '<option value="all">All</option></select>' +
      '<div class="table-tools-az" ' +
      'style="grid-column:1/-1;display:flex;flex-wrap:wrap;gap:5px"></div>';

    table.before(toolbar);

    const az = toolbar.querySelector(".table-tools-az");
    ["All", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].forEach((letter) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = letter;
      button.dataset.letter = letter === "All" ? "ALL" : letter;
      button.style.cssText =
        "padding:5px 8px;border:1px solid #bbb;border-radius:4px;" +
        "background:#fff;color:#0759a6;cursor:pointer;";
      az.appendChild(button);
    });

    const search = toolbar.querySelector(".table-tools-search");
    const pageSize = toolbar.querySelector(".table-tools-page-size");
    let selectedLetter = "ALL";

    function apply() {
      const query = search.value.trim().toLowerCase();
      const rows = [...table.querySelectorAll("tbody tr")];

      rows.forEach((row) => {
        const text = row.innerText.toLowerCase();
        const textMatch = !query || text.includes(query);

        let azMatch = true;
        if (selectedLetter !== "ALL") {
          azMatch = [...row.cells].some((cell) =>
            cell.innerText.trim().toUpperCase().startsWith(selectedLetter)
          );
        }

        row.hidden = !(textMatch && azMatch);
      });
    }

    search.addEventListener("input", apply);

    az.addEventListener("click", (event) => {
      const button = event.target.closest("[data-letter]");
      if (!button) return;
      selectedLetter = button.dataset.letter;

      az.querySelectorAll("[data-letter]").forEach((item) => {
        item.style.background =
          item.dataset.letter === selectedLetter ? "#0759a6" : "#fff";
        item.style.color =
          item.dataset.letter === selectedLetter ? "#fff" : "#0759a6";
      });

      apply();
    });

    headers.forEach((header, columnIndex) => {
      if (/^(actions?|select|manage|edit|delete|remove|view)$/i.test(
        header.textContent.trim()
      )) return;

      header.style.cursor = "pointer";
      header.title = "Click to sort";

      header.addEventListener("click", () => {
        const tbody = table.querySelector("tbody");
        if (!tbody) return;

        const rows = [...tbody.querySelectorAll("tr")];
        const ascending =
          table.dataset.sortColumn !== String(columnIndex) ||
          table.dataset.sortDirection === "desc";

        table.dataset.sortColumn = String(columnIndex);
        table.dataset.sortDirection = ascending ? "asc" : "desc";

        rows.sort((a, b) => {
          const aText = a.children[columnIndex]?.innerText.trim() || "";
          const bText = b.children[columnIndex]?.innerText.trim() || "";
          return aText.localeCompare(bText, undefined, {
            numeric: true,
            sensitivity: "base",
          }) * (ascending ? 1 : -1);
        });

        rows.forEach((row) => tbody.appendChild(row));
      });
    });

    pageSize.addEventListener("change", apply);
  }

  function scan() {
    document.querySelectorAll("main table").forEach(initTable);
  }

  function start() {
    scan();
    new MutationObserver(scan).observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();