/* ============================================================
   js/export-tools.js — "Download CSV / PDF" for any table on the page.

   Add ONE line to a page, before </body>:
       <script src="js/export-tools.js"></script>
   Every <table> that shows up inside <main> (including tables the page
   draws later with JavaScript) gets a small toolbar above it.

   What is exported: exactly the rows visible on screen (so filters and
   search boxes are respected). Action / checkbox columns are left out.

   Options (HTML attributes):
     data-no-export            on a <table>: do not add a toolbar
     data-export-title="..."   on a <table>: title for the file and PDF
   ============================================================ */
(function () {
  "use strict";
  if (window.__exportToolsLoaded) return;
  window.__exportToolsLoaded = true;

  var SKIP_HEADERS = /^(actions?|select|manage|edit|delete|remove|view|details?)$/i;
  var JSPDF_URL = "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js";
  var AUTOTABLE_URL = "https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js";

  /* ---------------- helpers ---------------- */
  function clean(text) {
    return String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  }

  function slug(text) {
    return clean(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "export";
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function currentUserName() {
    try {
      var u = JSON.parse(localStorage.getItem("asc_user") || "null");
      return (u && (u.name || u.fullName)) || "";
    } catch (e) { return ""; }
  }

  function isHidden(el) {
    return !(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function headingFor(table) {
    if (table.dataset.exportTitle) return table.dataset.exportTitle;
    var node = table.closest(".table-wrap") || table;
    var prev = node.previousElementSibling;
    while (prev) {
      if (/^H[1-4]$/.test(prev.tagName)) return clean(prev.textContent);
      prev = prev.previousElementSibling;
    }
    var parent = node.parentElement;
    if (parent && parent.previousElementSibling && /^H[1-4]$/.test(parent.previousElementSibling.tagName)) {
      return clean(parent.previousElementSibling.textContent);
    }
    var h1 = document.querySelector("main h1, h1");
    return h1 ? clean(h1.textContent) : document.title;
  }

  /* Read the table as { headers:[], rows:[[]] }, skipping action columns,
     hidden rows and rows that are just a message ("No data...") */
  function readTable(table) {
    var headRow = table.querySelector("thead tr") || table.querySelector("tr");
    if (!headRow) return { headers: [], rows: [] };
    var headCells = Array.prototype.slice.call(headRow.children);

    var keep = [];
    var headers = [];
    headCells.forEach(function (th, i) {
      var label = clean(th.textContent);
      if (SKIP_HEADERS.test(label)) return;
      if (!label && th.querySelector("input[type=checkbox]")) return;
      keep.push(i);
      headers.push(label || "Column " + (i + 1));
    });

    var bodyRows = table.querySelectorAll("tbody tr");
    if (!bodyRows.length) {
      bodyRows = Array.prototype.filter.call(table.querySelectorAll("tr"), function (r) { return r !== headRow; });
    }

    var rows = [];
    Array.prototype.forEach.call(bodyRows, function (tr) {
      if (isHidden(tr)) return;
      var cells = tr.children;
      if (cells.length === 1 && headCells.length > 1) return;   // "No results" row
      var row = keep.map(function (i) {
        var cell = cells[i];
        return cell ? clean(cell.innerText || cell.textContent) : "";
      });
      if (row.some(function (v) { return v !== ""; })) rows.push(row);
    });

    return { headers: headers, rows: rows };
  }

  /* ---------------- CSV ---------------- */
  function csvCell(value) {
    var v = String(value == null ? "" : value);
    // Stop spreadsheet formulas: values that start with = @ (or +/- when not a plain number/phone)
    if (/^[=@]/.test(v) || (/^[+\-]/.test(v) && !/^[+\-]?[\d][\d\s.,-]*$/.test(v))) v = "'" + v;
    if (/[",\n\r]/.test(v)) v = '"' + v.replace(/"/g, '""') + '"';
    return v;
  }

  function toCsv(data) {
    var lines = [data.headers].concat(data.rows).map(function (r) {
      return r.map(csvCell).join(",");
    });
    return "﻿" + lines.join("\r\n");   // BOM so Excel reads UTF-8 correctly
  }

  function download(filename, blob) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 500);
  }

  /* ---------------- PDF ---------------- */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error("Could not load " + src)); };
      document.head.appendChild(s);
    });
  }

  function ensurePdfLibs() {
    if (window.jspdf && window.jspdf.jsPDF && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable) {
      return Promise.resolve();
    }
    return loadScript(JSPDF_URL).then(function () { return loadScript(AUTOTABLE_URL); });
  }

  /* The built-in PDF font only has Latin characters: drop emoji / symbols */
  function pdfSafe(text) {
    return String(text == null ? "" : text)
      .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/[–—]/g, "-").replace(/…/g, "...")
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, "").trim();
  }

  function makePdf(title, data, filename) {
    var jsPDF = window.jspdf.jsPDF;
    var landscape = data.headers.length > 6;
    var doc = new jsPDF({ orientation: landscape ? "landscape" : "portrait", unit: "pt", format: "a4" });
    var pageW = doc.internal.pageSize.getWidth();
    var pageH = doc.internal.pageSize.getHeight();

    var who = currentUserName();
    var meta = "Generated " + new Date().toLocaleString("en-GB") + (who ? " by " + pdfSafe(who) : "") +
               " | " + data.rows.length + " row" + (data.rows.length === 1 ? "" : "s");

    doc.autoTable({
      head: [data.headers.map(pdfSafe)],
      body: data.rows.map(function (r) { return r.map(pdfSafe); }),
      startY: 78,
      margin: { top: 78, left: 36, right: 36, bottom: 40 },
      styles: { fontSize: 8, cellPadding: 4, overflow: "linebreak" },
      headStyles: { fillColor: [22, 35, 63], textColor: 255 },
      alternateRowStyles: { fillColor: [247, 246, 242] },
      didDrawPage: function () {
        doc.setFontSize(9);
        doc.setTextColor(120);
        doc.text("Athi Soko Connect - Athi Highway Estate", 36, 30);
        doc.setFontSize(15);
        doc.setTextColor(22, 35, 63);
        doc.text(pdfSafe(title), 36, 50);
        doc.setFontSize(8);
        doc.setTextColor(120);
        doc.text(meta, 36, 64);
        var n = doc.internal.getNumberOfPages();
        doc.text("Page " + doc.internal.getCurrentPageInfo().pageNumber, pageW - 36, pageH - 20, { align: "right" });
      },
    });

    doc.save(filename);
  }

  /* Fallback when the PDF libraries cannot be loaded (offline): print dialog -> "Save as PDF" */
  function printFallback(title, data) {
    var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
    var w = window.open("", "_blank");
    if (!w) { alert("Allow pop-ups to print or save this table as PDF."); return; }
    w.document.write(
      "<!doctype html><title>" + esc(title) + "</title>" +
      "<style>body{font:12px Arial,sans-serif;margin:24px}h1{font-size:18px;margin:0 0 4px}" +
      "p{color:#666;margin:0 0 14px}table{border-collapse:collapse;width:100%}" +
      "th{background:#16233f;color:#fff;text-align:left}th,td{border:1px solid #ccc;padding:5px 7px}</style>" +
      "<h1>" + esc(title) + "</h1><p>Athi Soko Connect - Athi Highway Estate | " + esc(new Date().toLocaleString("en-GB")) + "</p>" +
      "<table><thead><tr>" + data.headers.map(function (h) { return "<th>" + esc(h) + "</th>"; }).join("") + "</tr></thead><tbody>" +
      data.rows.map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + esc(c) + "</td>"; }).join("") + "</tr>"; }).join("") +
      "</tbody></table>"
    );
    w.document.close();
    w.focus();
    setTimeout(function () { w.print(); }, 300);
  }

  /* ---------------- toolbar ---------------- */
  function findTargetTable(toolbar) {
    var el = toolbar.nextElementSibling;
    if (!el) return null;
    return el.tagName === "TABLE" ? el : el.querySelector("table");
  }

  function note(toolbar, text) {
    var n = toolbar.querySelector("[data-export-note]");
    if (n) n.textContent = text;
  }

  function onCsv(toolbar) {
    var table = findTargetTable(toolbar);
    if (!table) return;
    var data = readTable(table);
    if (!data.rows.length) { note(toolbar, "Nothing to export."); return; }
    var title = headingFor(table);
    download(slug(title) + "-" + stamp() + ".csv", new Blob([toCsv(data)], { type: "text/csv;charset=utf-8" }));
    note(toolbar, data.rows.length + " rows exported");
  }

  function onPdf(toolbar, button) {
    var table = findTargetTable(toolbar);
    if (!table) return;
    var data = readTable(table);
    if (!data.rows.length) { note(toolbar, "Nothing to export."); return; }
    var title = headingFor(table);
    var label = button.innerHTML;
    button.disabled = true;
    button.textContent = "Preparing…";
    ensurePdfLibs()
      .then(function () { makePdf(title, data, slug(title) + "-" + stamp() + ".pdf"); note(toolbar, data.rows.length + " rows exported"); })
      .catch(function (err) {
        console.warn("[export-tools] PDF library unavailable, using print dialog:", err.message);
        printFallback(title, data);
      })
      .then(function () { button.disabled = false; button.innerHTML = label; });
  }

  function buildToolbar() {
    var bar = document.createElement("div");
    bar.setAttribute("data-export-toolbar", "");
    bar.style.cssText = "display:flex;gap:8px;align-items:center;justify-content:flex-end;flex-wrap:wrap;margin:0 0 8px;";
    bar.innerHTML =
      '<span data-export-note style="font-size:.8rem;color:#777;margin-right:auto;"></span>' +
      '<button type="button" class="btn btn--ghost btn--small" data-export="csv" style="border:1px solid #ccc;">' +
      '<i class="fas fa-file-csv" aria-hidden="true"></i> Download CSV</button>' +
      '<button type="button" class="btn btn--ghost btn--small" data-export="pdf" style="border:1px solid #ccc;">' +
      '<i class="fas fa-file-pdf" aria-hidden="true"></i> Download PDF</button>';
    bar.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-export]");
      if (!btn) return;
      if (btn.dataset.export === "csv") onCsv(bar);
      else onPdf(bar, btn);
    });
    return bar;
  }

  function scan() {
    var root = document.querySelector("main") || document.body;

    // remove toolbars whose table is gone
    Array.prototype.forEach.call(root.querySelectorAll("[data-export-toolbar]"), function (bar) {
      if (!findTargetTable(bar)) bar.remove();
    });

    Array.prototype.forEach.call(root.querySelectorAll("table"), function (table) {
      if (table.hasAttribute("data-no-export")) return;
      if (table.closest(".modal, .modal-backdrop, [role=dialog], [data-export-toolbar]")) return;

      // place the toolbar before the table (or its .table-wrap)
      var anchor = table.parentElement && table.parentElement.classList.contains("table-wrap")
        ? table.parentElement : table;
      var prev = anchor.previousElementSibling;
      if (prev && prev.hasAttribute("data-export-toolbar")) return;   // already has one

      if (!table.querySelector("tbody tr, tr + tr")) return;          // empty table
      anchor.parentNode.insertBefore(buildToolbar(), anchor);
    });
  }

  var timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 150);
  }

  function start() {
    scan();
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();