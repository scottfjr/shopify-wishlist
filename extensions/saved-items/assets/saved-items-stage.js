(function (root) {
  var api = root.SavedItems;
  if (!api) return;
  var staged = null, committing = null, last = null;
  function key(market) { return "saved_items_staged_" + market; }
  function readStore(market) {
    if (!root.sessionStorage || !market) return null;
    try { var raw = root.sessionStorage.getItem(key(market)); return raw ? JSON.parse(raw) : null; }
    catch (e) { return null; }
  }
  function writeStore(value) {
    if (!root.sessionStorage || !value || !value.marketKey) return;
    try { root.sessionStorage.setItem(key(value.marketKey), JSON.stringify(value)); } catch (e) { void e; }
  }
  function clearStore(market) {
    if (!root.sessionStorage || !market) return;
    try { root.sessionStorage.removeItem(key(market)); } catch (e) { void e; }
  }
  function current() { return staged; }
  function busy() { return Boolean(committing); }
  function ids() {
    var map = {}, entries = staged && staged.entries ? staged.entries : [];
    for (var i = 0; i < entries.length; i += 1) map[String(entries[i].p)] = true;
    return map;
  }
  function filterVisible(items) {
    var hide = ids(), kept = [];
    for (var i = 0; i < items.length; i += 1) if (!hide[String(items[i].p)]) kept.push(items[i]);
    return kept;
  }
  function same(entry, match) {
    var ev = entry.v == null || entry.v === "" ? null : String(entry.v);
    var mv = match.v == null || match.v === "" ? null : String(match.v);
    return String(entry.p) === String(match.p) && ev === mv && entry.t === match.t;
  }
  function snapshot(item) {
    return { p: String(item.p), v: item.v == null || item.v === "" ? null : String(item.v), t: item.t, pr: item.pr || null, w: item.w || null };
  }
  function stage(input) {
    staged = { marketKey: input.marketKey, signedIn: Boolean(input.signedIn), occurredAt: input.occurredAt || new Date().toISOString(), locale: input.locale || null, proxyPath: input.proxyPath || "/apps/saved-items", entries: (input.entries || []).map(snapshot) };
    writeStore(staged);
    return staged;
  }
  function restore() {
    var previous = staged;
    staged = null;
    if (previous) clearStore(previous.marketKey);
    return previous;
  }
  function discard(cur) { staged = null; if (cur) clearStore(cur.marketKey); }
  function guestCommit(cur, storage) {
    var items = api.readGuestList(cur.marketKey, storage), removed = [], kept = [];
    for (var i = 0; i < items.length; i += 1) {
      var matched = false;
      for (var j = 0; j < cur.entries.length; j += 1) if (same(items[i], cur.entries[j])) matched = true;
      if (matched) removed.push(items[i]); else kept.push(items[i]);
    }
    storage.setItem(api.storageKey(cur.marketKey), JSON.stringify(kept));
    return { ok: true, removed: removed, list: kept };
  }
  function publishRemoved(cur, removed) {
    var analytics = root.SavedItemsAnalytics;
    if (!analytics || !analytics.item) return;
    for (var i = 0; i < removed.length; i += 1) {
      try { analytics.item("saved_items:remove", { productId: removed[i].p, variantId: removed[i].v, marketKey: cur.marketKey, priceWhenSaved: removed[i].pr, language: cur.locale, surface: removed[i].w ? removed[i].w : null }); } catch (e) { void e; }
    }
  }
  function signedCommit(cur, keepalive) {
    var path = (cur.proxyPath || "/apps/saved-items").replace(/\/$/, "");
    var page = typeof document !== "undefined" ? document.querySelector("[data-saved-items-page]") : null;
    var timeoutMs = (page && +page.getAttribute("data-timeout")) || 10000;
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    var body = { marketKey: cur.marketKey, surface: "saved-page", occurredAt: cur.occurredAt, entries: cur.entries.map(function (entry) { return { productId: entry.p, variantId: entry.v, savedAt: entry.t }; }) };
    if (cur.locale) body.locale = cur.locale;
    var work = root.fetch(path + "/remove-many", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: Boolean(keepalive), signal: controller ? controller.signal : undefined }).then(function (response) {
      if (response.status === 409) return { ok: false, marketOff: true };
      if (!response.ok) return { ok: false };
      return response.json().then(function (payload) {
        return { ok: true, payload: payload, removed: payload.removed || [] };
      });
    });
    var deadline = new Promise(function (resolve) {
      timer = setTimeout(function () {
        if (controller) controller.abort();
        resolve({ ok: false });
      }, timeoutMs);
    });
    return Promise.race([work, deadline]).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    }, function () {
      if (timer) clearTimeout(timer);
      return { ok: false };
    });
  }
  function settle(cur, result) {
    committing = null;
    last = result && result.ok ? result : result || { ok: false };
    discard(cur);
    if (last.ok) {
      try { publishRemoved(cur, last.removed || []); } catch (e) { void e; }
    }
    return last;
  }
  function commit(options) {
    options = options || {};
    if (committing) return committing;
    try {
      var cur = staged || (options.marketKey ? readStore(options.marketKey) : null);
      if (!cur || !cur.entries || !cur.entries.length) { last = { ok: true, removed: [], empty: true }; return Promise.resolve(last); }
      staged = cur;
      if (!cur.signedIn) {
        var guestResult;
        try { guestResult = guestCommit(cur, options.storage || root.localStorage); }
        catch (e) { guestResult = { ok: false }; }
        last = settle(cur, guestResult);
        return Promise.resolve(last);
      }
      committing = signedCommit(cur, options.keepalive).then(function (result) { return settle(cur, result); }, function () { return settle(cur, { ok: false }); });
      return committing;
    } catch (e) {
      committing = null;
      if (staged) discard(staged);
      last = { ok: false };
      return Promise.resolve(last);
    }
  }
  function pageCommit(silent) {
    var undo = root.SavedItemsPageUndo;
    if (undo && undo.drain) return undo.drain(silent);
    if (undo && undo.commit) return undo.commit(silent);
    return commit({ silent: silent, keepalive: silent });
  }
  function commitBeforeWrite(marketKey) {
    if (!staged && marketKey) staged = readStore(marketKey);
    var undo = root.SavedItemsPageUndo;
    if (!staged && !(undo && undo.queued && undo.queued())) return Promise.resolve({ ok: true, empty: true });
    return pageCommit(false);
  }
  function beforeGuestWrite() {
    var undo = root.SavedItemsPageUndo;
    if (staged && staged.signedIn) return true;
    if (!staged && !(undo && undo.queued && undo.queued())) return true;
    if (undo && undo.drainSync) {
      var drained = undo.drainSync();
      if (drained && drained.ok === false) return false;
    }
    var pending = staged;
    commit({});
    if (undo && undo.reconcile) undo.reconcile(last, pending, false);
    return Boolean(last && last.ok);
  }
  function wrapSaves() {
    if (api.__savedItemsStageSaveWrapped) return;
    api.__savedItemsStageSaveWrapped = true;
    var add = api.addGuestItem, change = api.changeGuestVariant;
    if (typeof add === "function") api.addGuestItem = function () {
      if (!beforeGuestWrite()) return { list: api.readGuestList(arguments[0], arguments[3] || root.localStorage), removed: null, refused: true };
      return add.apply(api, arguments);
    };
    if (typeof change === "function") api.changeGuestVariant = function () {
      if (!beforeGuestWrite()) return api.readGuestList(arguments[0], arguments[3] || root.localStorage);
      return change.apply(api, arguments);
    };
  }
  function bindLifecycle() {
    if (typeof document === "undefined" || root.__savedItemsStageBound) return;
    root.__savedItemsStageBound = true;
    wrapSaves();
    var originalFetch = root.fetch;
    if (typeof originalFetch === "function") root.fetch = function (input) {
      var url = String(typeof input === "string" ? input : (input && input.url) || "");
      var undoNow = root.SavedItemsPageUndo;
      if (/\/save(?:\?|$)/.test(url) && ((staged && staged.signedIn) || (undoNow && undoNow.queued && undoNow.queued()))) {
        var args = arguments, self = this;
        return pageCommit(false).then(function (result) {
          if (!result || !result.ok) return Promise.reject(new Error("commit_failed"));
          return originalFetch.apply(self, args);
        });
      }
      return originalFetch.apply(this, arguments);
    };
    root.addEventListener("pagehide", function () {
      var undo = root.SavedItemsPageUndo;
      if (staged || committing || (undo && undo.queued && undo.queued())) pageCommit(true);
    });
    document.addEventListener("click", function (event) {
        var undo = root.SavedItemsPageUndo;
        if (!staged && !committing && !(undo && undo.queued && undo.queued())) return;
      var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (!link || link.target === "_blank" || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var href = link.getAttribute("href") || "";
      if (!href || href.charAt(0) === "#") return;
      var url;
      try { url = new URL(link.href, root.location.href); } catch (e) { return; }
      if (url.origin !== root.location.origin) return;
      event.preventDefault();
      pageCommit(false).then(function (result) { if (result && result.ok) root.location.href = link.href; });
    }, true);
  }
  bindLifecycle();
  root.SavedItemsStage = { current: current, busy: busy, ids: ids, filterVisible: filterVisible, stage: stage, restore: restore, commit: commit, commitBeforeWrite: commitBeforeWrite, snapshot: snapshot, last: function () { return last; } };
})(typeof window !== "undefined" ? window : global);
