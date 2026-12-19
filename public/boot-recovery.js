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
  var CHUNK_ERROR_RE = /ChunkLoadError|Loading chunk|Loading CSS chunk|dynamically imported module|Importing a module script failed|Unable to preload CSS|does not provide an export named|ambiguous indirect export|Importing binding name|import not found: \S/i;
  var CUT_OFF_MODULE_RE = /Unexpected end of (?:input|script)|Unexpected EOF|got end of script|Invalid or unexpected token|unterminated (?:string|template|regular expression) literal/i;
  // Set once this page has started an automatic reload, so the other failures
  // from the same stale load neither show the notice nor a second reload.
  var reloading = false;

  function now() { return Date.now(); }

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
    text.textContent = 'GuardEntra was just updated and this page could not finish loading.';
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Reload page';
    btn.style.cssText = 'padding:6px 14px;border-radius:6px;border:0;background:#6366f1;color:#fff;cursor:pointer';
    btn.addEventListener('click', function () { root.location.reload(); });
    box.appendChild(text);
    box.appendChild(btn);
    doc.body.appendChild(box);
  }

  /** True once React has rendered something into #root (its own error card covers it). */
  function appRendered(doc) {
    var el = doc && doc.getElementById ? doc.getElementById('root') : null;
    return !!(el && el.childNodes && el.childNodes.length > 0);
  }

  /**
   * Reload once (guarded) or show the manual notice. Returns true if a reload
   * started. With reactHandles, the notice is left to the React error boundary.
   */
  function recover(opts) {
    if (reloading) return true;
    var storage;
    try { storage = root.sessionStorage; } catch (_e) { storage = null; }
    if (storage && claimReload(storage)) {
      reloading = true;
      root.location.reload();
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
   * spend the one automatic reload. The route's own import fails again later and
   * is handled then.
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
    isReloading: function () { return reloading; },
  };
  root.__guardentraBootRecovery = api;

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
