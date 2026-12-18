/* ============================================================
   latest-release.js
   Reads the newest GitHub release and fills in the APK info.
   Works on any page with these attributes:
     data-apk-link      -> href = latest .apk download URL
     data-apk-version   -> "v3.0.0"
     data-apk-date      -> "18 Dec 2026, 09:05"
     data-apk-size      -> "11.9 MB"
   If GitHub can't be reached, the page's existing text stays.
   Note: the repo must be public for the GitHub API to answer.
   ============================================================ */
(function () {
  "use strict";

  var OWNER = "bnasimiyuK";
  var REPO = "Athi-EstateAccessSokoConnectProjectAmalgamated";
  var API = "https://api.github.com/repos/" + OWNER + "/" + REPO + "/releases/latest";
  var CACHE_KEY = "asc_latest_release";
  var CACHE_MS = 10 * 60 * 1000; // 10 min (GitHub allows 60 requests/hour per visitor)

  function readCache() {
    try {
      var c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (c && Date.now() - c.t < CACHE_MS) return c.data;
    } catch (e) {}
    return null;
  }

  function writeCache(data) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), data: data }));
    } catch (e) {}
  }

  function formatDate(iso) {
    try {
      return new Date(iso).toLocaleString("en-KE", {
        day: "numeric", month: "short", year: "numeric",
        hour: "2-digit", minute: "2-digit", hour12: false,
        timeZone: "Africa/Nairobi",
      });
    } catch (e) { return ""; }
  }

  function formatSize(bytes) {
    return bytes ? (bytes / (1024 * 1024)).toFixed(1) + " MB" : "";
  }

  function setAll(selector, fn) {
    document.querySelectorAll(selector).forEach(fn);
  }

  function apply(rel) {
    var apk = (rel.assets || []).find(function (a) {
      return /\.apk$/i.test(a.name);
    });
    if (!apk) return;

    var version = rel.tag_name || rel.name || "";
    var date = formatDate(apk.updated_at || rel.published_at);
    var size = formatSize(apk.size);

    setAll("[data-apk-link]", function (el) { el.href = apk.browser_download_url; });
    setAll("[data-apk-version]", function (el) { el.textContent = version; });
    setAll("[data-apk-date]", function (el) { el.textContent = date; });
    setAll("[data-apk-size]", function (el) { el.textContent = size; });
  }

  function init() {
    var cached = readCache();
    if (cached) { apply(cached); return; }

    fetch(API, { headers: { Accept: "application/vnd.github+json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (rel) { writeCache(rel); apply(rel); })
      .catch(function (err) {
        console.warn("[latest-release] using static text:", err.message);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();