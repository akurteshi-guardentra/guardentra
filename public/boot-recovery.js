/*
 * GuardEntra boot recovery (classic script, loaded before the app bundle).
 *
 * During a rollout, the browser can get index.html from one revision and a
 * hashed /assets file from another. The asset is then missing, the app bundle
 * or a lazy page fails to load, and the page stays blank. This script reloads
 * the page once so the browser fetches a consistent index.html + bundle.
 *
 * Loop guard: at most one automatic reload per tab every RELOAD_WINDOW_MS.
 * If the load still fails after that, a short message with a Reload button is
 * shown instead of another reload. No inline handlers (CSP script-src 'self').
 */
(function (root) {
  'use strict';
  var KEY = 'guardentra_chunk_reload_at';
  var RELOAD_WINDOW_MS = 5 * 60 * 1000;
  // Keep below RELOAD_STALL_MS (10 s) in src/components/spine/RouteErrorBoundary.tsx.
  var REFRESH_TIMEOUT_MS = 5000;
  // True while reloadFresh is fetching: repeated clicks must not start another batch.
  var refreshing = false;
  var CHUNK_ERROR_RE = /ChunkLoadError|Loading chunk|Loading CSS chunk|dynamically imported module|Importing a module script failed|Unable to preload CSS|does not provide an export named|ambiguous indirect export|Importing binding name|import not found: \S/i;
  var CUT_OFF_MODULE_RE = /Unexpected end of (?:input|script)|Unexpected EOF|got end of script|Invalid or unexpected token|unterminated (?:string|template|regular expression) literal/i;
  // Set once this page has started an automatic reload, so the other failures
  // from the same stale load neither show the notice nor a second reload.
  var reloading = false;
  // When the visitor started leaving this page (typed address, bookmark, browser reload).
  // Safari then cancels file downloads that are still running and reports each as
  // "Importing a module script failed", which reads like a stale file. Reloading for it
  // would cancel the visitor's own navigation and bring them back to this page.
  var LEAVING_WINDOW_MS = 5000;
  var leavingAt = 0;

  function now() { return Date.now(); }

  /** True for a few seconds after the page started to unload. */
  function isLeaving() {
    if (!leavingAt) return false;
    var since = now() - leavingAt;
    return since >= 0 && since < LEAVING_WINDOW_MS;
  }
  function markLeaving() { leavingAt = now(); }

  function readLast(storage) {
    try {
      var raw = storage.getItem(KEY);
      var n = raw ? parseInt(raw, 10) : 0;
      return isFinite(n) ? n : 0;
    } catch (_e) {
      return 0;
    }
  }

  /** Returns true and records the attempt when an automatic reload is allowed. */
  function claimReload(storage, at) {
    var t = typeof at === 'number' ? at : now();
    var last = readLast(storage);
    if (last && t - last >= 0 && t - last < RELOAD_WINDOW_MS) return false;
    try {
      storage.setItem(KEY, String(t));
    } catch (_e) {
      // No storage means no loop guard: never auto-reload.
      return false;
    }
    return true;
  }

  function isChunkLoadError(err) {
    if (!err) return false;
    var text = typeof err === 'string' ? err : String(err.name || '') + ' ' + String(err.message || '');
    if (CHUNK_ERROR_RE.test(text)) return true;
    // A module that cannot be parsed (e.g. HTML or another revision's file under a
    // chunk URL) fails with "SyntaxError: Unexpected token '<'". JSON parse errors are
    // app/API errors and stay out.
    if (!/SyntaxError/.test(text) || /JSON/i.test(text)) return false;
    // A script file that arrived cut off fails to parse with one of the CUT_OFF phrases.
    return /Unexpected token '?</.test(text) || CUT_OFF_MODULE_RE.test(text);
  }

  function isAppAsset(target) {
    if (!target || !target.tagName) return false;
    var tag = String(target.tagName).toUpperCase();
    var url = tag === 'SCRIPT' ? target.src : tag === 'LINK' ? target.href : '';
    if (!url) return false;
    // Only code and styles count. A font or other preload that fails (blocked web
    // fonts, a dropped request) leaves a working page and must never reload it.
    if (tag === 'LINK' && !/(^|\s)(stylesheet|modulepreload)(\s|$)/i.test(String(target.rel || ''))) return false;
    try {
      var u = new URL(url, root.location.href);
      return u.origin === new URL(root.location.href).origin && u.pathname.indexOf('/assets/') === 0;
    } catch (_e) {
      return false;
    }
  }

  function showReloadNotice(doc) {
    if (!doc || !doc.body || doc.getElementById('guardentra-boot-recovery')) return;
    var box = doc.createElement('div');
    box.id = 'guardentra-boot-recovery';
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;inset:auto 16px 16px 16px;max-width:480px;margin:0 auto;padding:16px;' +
      'background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:8px;font:14px system-ui,sans-serif;z-index:2147483647';
    var text = doc.createElement('p');
    text.style.margin = '0 0 12px 0';
    text.textContent = 'Guardentra was just updated and this page could not finish loading.';
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reload page';
    btn.style.cssText = 'padding:6px 14px;border-radius:6px;border:0;background:#6366f1;color:#fff;cursor:pointer';
    btn.addEventListener('click', function () { btn.disabled = true; btn.textContent = 'Reloading...'; reloadFresh(); });
    box.appendChild(text);
    box.appendChild(btn);
    doc.body.appendChild(box);
  }

  /** True once React has rendered something into #root (its own error card covers it). */
  function appRendered(doc) {
    var el = doc && doc.getElementById ? doc.getElementById('root') : null;
    return !!(el && el.childNodes && el.childNodes.length > 0);
  }

  /** Same-origin hashed files under /assets that this page asked for or declares. */
  function assetUrls() {
    var seen = {}; var out = [];
    function add(raw) {
      if (!raw || out.length >= 80) return;
      try {
        var u = new URL(raw, root.location.href);
        if (u.origin !== new URL(root.location.href).origin) return;
        if (u.pathname.indexOf('/assets/') !== 0 || !/\.(?:js|css)$/.test(u.pathname)) return;
        if (seen[u.pathname]) return;
        seen[u.pathname] = true;
        out.push(u.pathname);
      } catch (_e) { /* ignore */ }
    }
    try {
      var entries = root.performance && root.performance.getEntriesByType ? root.performance.getEntriesByType('resource') : [];
      for (var i = 0; i < entries.length; i++) add(entries[i] && entries[i].name);
    } catch (_e) { /* ignore */ }
    try {
      var doc = root.document;
      var nodes = doc && doc.querySelectorAll ? doc.querySelectorAll('script[src], link[href]') : [];
      for (var j = 0; j < nodes.length; j++) add(nodes[j].src || nodes[j].href);
    } catch (_e) { /* ignore */ }
    return out;
  }

  /**
   * Reload the page, first replacing the browser's cached copies of this page's
   * /assets files. A plain reload reuses an "immutable" cached file even when that
   * copy is broken (a download cut off mid-way, seen on staging 19 Dec 2026), so the
   * same failure would repeat. fetch(cache: 'reload') downloads each file again and
   * overwrites the browser's copy (defence in depth: it cannot repair a copy that a
   * proxy in front of the server holds). Falls back to a plain reload, never waits long.
   */
  function reloadFresh() {
    if (refreshing) return;
    refreshing = true;
    var urls = [];
    try { urls = assetUrls(); } catch (_e) { urls = []; }
    if (!urls.length || typeof root.fetch !== 'function') { root.location.reload(); return; }
    var done = false;
    function go() { if (done) return; done = true; root.location.reload(); }
    var left = urls.length;
    function one() { left -= 1; if (left <= 0) go(); }
    for (var i = 0; i < urls.length; i++) {
      try {
        root.fetch(urls[i], { cache: 'reload', credentials: 'same-origin' })
          .then(function (r) { return r && r.arrayBuffer ? r.arrayBuffer() : null; })
          .then(one, one);
      } catch (_e) { one(); }
    }
    try { root.setTimeout(go, REFRESH_TIMEOUT_MS); } catch (_e) { go(); }
  }

  /**
   * Reload once (guarded) or show the manual notice. Returns true if a reload
   * started. With reactHandles, the notice is left to the React error boundary.
   */
  function recover(opts) {
    if (reloading) return true;
    // The page is being left: this failure is the browser cancelling downloads, not a
    // stale file. No reload, no notice, and the one automatic reload is not spent.
    if (isLeaving()) return false;
    var storage;
    try { storage = root.sessionStorage; } catch (_e) { storage = null; }
    if (storage && claimReload(storage)) {
      reloading = true;
      reloadFresh();
      return true;
    }
    var doc = root.document;
    if (opts && opts.reactHandles) return false;
    if (appRendered(doc)) return false;
    if (doc && doc.readyState === 'loading') {
      doc.addEventListener('DOMContentLoaded', function () {
        if (!appRendered(doc)) showReloadNotice(doc);
      });
    } else {
      showReloadNotice(doc);
    }
    return false;
  }

  /**
   * True while the app is only warming up chunks ahead of need (src/lib/routePreload.ts).
   * A failed warm-up changes nothing on screen, so it must not reload the page or
   * spend the one automatic reload. A route that really needs the same file (later,
   * or at the same moment) gets the failure through React, and the error boundary
   * does the guarded reload (reloadOnceForChunkError in src/lib/chunkReload.ts).
   */
  function warmingUp() {
    return Number(root.__guardentraWarmups) > 0;
  }

  var api = {
    KEY: KEY,
    RELOAD_WINDOW_MS: RELOAD_WINDOW_MS,
    claimReload: claimReload,
    isChunkLoadError: isChunkLoadError,
    recover: recover,
    reloadFresh: reloadFresh,
    isReloading: function () { return reloading; },
    isLeaving: isLeaving,
  };
  root.__guardentraBootRecovery = api;

  root.addEventListener('beforeunload', markLeaving);
  root.addEventListener('pagehide', markLeaving);
  // Back from the browser's page cache: this page is in use again. Only then: the
  // first pageshow of a normal load must not clear a leaving mark set while loading.
  root.addEventListener('pageshow', function (event) { if (event && event.persisted) leavingAt = 0; });

  // A hashed script or stylesheet under /assets/ failed to load (404, wrong MIME).
  root.addEventListener('error', function (event) {
    if (warmingUp()) return;
    if (event && isAppAsset(event.target)) recover();
  }, true);

  // Vite reports a failed lazy import here (event.payload is the error). It also
  // fires when a lazy module throws while evaluating (an app bug, not a stale
  // chunk), so only act on load failures; anything else goes to the error UI.
  // Never cancel the event: cancelling makes import() resolve to undefined and
  // React.lazy then throws a misleading TypeError. The rejection reaches the
  // React boundary, which renders nothing while this reload is in flight.
  root.addEventListener('vite:preloadError', function (event) {
    if (warmingUp()) return;
    if (!event || !isChunkLoadError(event.payload)) return;
    recover({ reactHandles: true });
  });

  // A failed dynamic import() that nothing caught.
  root.addEventListener('unhandledrejection', function (event) {
    if (event && isChunkLoadError(event.reason)) recover({ reactHandles: true });
  });
})(window);
