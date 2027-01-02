(function (root) {
  var api = root.SavedItems;
  if (!api) return;
  var KEY = "saved_items_staged_";
  var staged = null;
  var committing = null;

  function storeKey(marketKey) {
    return KEY + marketKey;
  }

  function readStore(marketKey) {
    if (!root.sessionStorage || !marketKey) return null;
    try {
      var raw = root.sessionStorage.getItem(storeKey(marketKey));
      return raw ? JSON.parse(raw) : null;
    } catch (error) {
      return null;
    }
  }

  function writeStore(value) {
    if (!root.sessionStorage || !value || !value.marketKey) return;
    try {
      root.sessionStorage.setItem(storeKey(value.marketKey), JSON.stringify(value));
    } catch (error) {
      void error;
    }
  }

  function clearStore(marketKey) {
    if (!root.sessionStorage || !marketKey) return;
    try {
      root.sessionStorage.removeItem(storeKey(marketKey));
    } catch (error) {
      void error;
    }
  }

  function current() {
    return staged;
  }

  function ids() {
    var map = {};
    var entries = staged && staged.entries ? staged.entries : [];
    for (var i = 0; i < entries.length; i += 1) map[String(entries[i].p)] = true;
    return map;
  }

  function filterVisible(items) {
    var hide = ids();
    var kept = [];
    for (var i = 0; i < items.length; i += 1) {
      if (!hide[String(items[i].p)]) kept.push(items[i]);
    }
    return kept;
  }

  function same(entry, match) {
    var ev = entry.v == null || entry.v === "" ? null : String(entry.v);
    var mv = match.v == null || match.v === "" ? null : String(match.v);
    return String(entry.p) === String(match.p) && ev === mv && entry.t === match.t;
  }

  function snapshot(item) {
    return {
      p: String(item.p),
      v: item.v == null || item.v === "" ? null : String(item.v),
      t: item.t,
      pr: item.pr || null,
      w: item.w || null,
    };
  }

  function stage(input) {
    staged = {
      marketKey: input.marketKey,
      signedIn: Boolean(input.signedIn),
      occurredAt: input.occurredAt || new Date().toISOString(),
      locale: input.locale || null,
      proxyPath: input.proxyPath || "/apps/saved-items",
      entries: (input.entries || []).map(snapshot),
    };
    writeStore(staged);
    return staged;
  }

  function restore() {
    var previous = staged;
    staged = null;
    if (previous) clearStore(previous.marketKey);
    return previous;
  }

  function guestCommit(currentStage, storage) {
    var items = api.readGuestList(currentStage.marketKey, storage);
    var removed = [];
    var kept = [];
    for (var i = 0; i < items.length; i += 1) {
      var matched = false;
      for (var j = 0; j < currentStage.entries.length; j += 1) {
        if (same(items[i], currentStage.entries[j])) matched = true;
      }
      if (matched) removed.push(items[i]);
      else kept.push(items[i]);
    }
    storage.setItem(
      api.storageKey(currentStage.marketKey),
      JSON.stringify(kept),
    );
    return { ok: true, removed: removed, list: kept, silent: false };
  }

  function publishGuest(currentStage, removed) {
    var analytics = root.SavedItemsAnalytics;
    if (!analytics || !analytics.item) return;
    for (var i = 0; i < removed.length; i += 1) {
      analytics.item("saved_items:remove", {
        productId: removed[i].p,
        variantId: removed[i].v,
        marketKey: currentStage.marketKey,
        priceWhenSaved: removed[i].pr,
        language: currentStage.locale,
        surface: removed[i].w || "saved-page",
      });
    }
  }

  function signedCommit(currentStage, keepalive) {
    var path = (currentStage.proxyPath || "/apps/saved-items").replace(/\/$/, "");
    var body = {
      marketKey: currentStage.marketKey,
      surface: "saved-page",
      occurredAt: currentStage.occurredAt,
      entries: currentStage.entries.map(function (entry) {
        return { productId: entry.p, variantId: entry.v, savedAt: entry.t };
      }),
    };
    if (currentStage.locale) body.locale = currentStage.locale;
    return root
      .fetch(path + "/remove-many", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        keepalive: Boolean(keepalive),
      })
      .then(function (response) {
        if (response.status === 409) return { ok: false, marketOff: true };
        if (!response.ok) return { ok: false };
        return response.json().then(function (payload) {
          return { ok: true, payload: payload, removed: payload.removed || [] };
        });
      })
      .catch(function () {
        return { ok: false };
      });
  }

  function commit(options) {
    options = options || {};
    if (committing) return committing;
    var currentStage = staged || (options.marketKey ? readStore(options.marketKey) : null);
    if (!currentStage || !currentStage.entries || !currentStage.entries.length) {
      return Promise.resolve({ ok: true, removed: [], empty: true });
    }
    staged = currentStage;
    var storage = options.storage || root.localStorage;
    committing = (
      currentStage.signedIn
        ? signedCommit(currentStage, options.keepalive)
        : Promise.resolve(guestCommit(currentStage, storage))
    ).then(function (result) {
      committing = null;
      if (result.ok) {
        if (!currentStage.signedIn) publishGuest(currentStage, result.removed || []);
        staged = null;
        clearStore(currentStage.marketKey);
        return result;
      }
      if (!options.silent) restore();
      return result;
    });
    return committing;
  }

  function commitBeforeWrite(marketKey) {
    if (!staged && marketKey) staged = readStore(marketKey);
    if (!staged) return Promise.resolve({ ok: true, empty: true });
    return commit({ marketKey: marketKey });
  }

  function commitGuestNow() {
    if (!staged || staged.signedIn) return;
    commit({});
  }

  function wrapSaves() {
    if (!api || api.__savedItemsStageSaveWrapped) return;
    api.__savedItemsStageSaveWrapped = true;
    var add = api.addGuestItem;
    if (typeof add === "function") {
      api.addGuestItem = function () {
        commitGuestNow();
        return add.apply(api, arguments);
      };
    }
    var change = api.changeGuestVariant;
    if (typeof change === "function") {
      api.changeGuestVariant = function () {
        commitGuestNow();
        return change.apply(api, arguments);
      };
    }
  }

  function bindLifecycle() {
    if (typeof document === "undefined" || root.__savedItemsStageBound) return;
    root.__savedItemsStageBound = true;
    wrapSaves();
    var originalFetch = root.fetch;
    if (typeof originalFetch === "function") {
      root.fetch = function (input) {
        var url = String(typeof input === "string" ? input : (input && input.url) || "");
        if (staged && staged.signedIn && /\/save(?:\?|$)/.test(url)) {
          var args = arguments;
          var self = this;
          return commit({}).then(function () {
            return originalFetch.apply(self, args);
          });
        }
        return originalFetch.apply(this, arguments);
      };
    }
    root.addEventListener("pagehide", function () {
      if (!staged) return;
      commit({ silent: true, keepalive: true });
    });
    document.addEventListener(
      "click",
      function (event) {
        if (!staged) return;
        var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
        if (!link || link.target === "_blank" || event.defaultPrevented) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        var href = link.getAttribute("href") || "";
        if (!href || href.charAt(0) === "#") return;
        var url;
        try {
          url = new URL(link.href, root.location.href);
        } catch (error) {
          return;
        }
        if (url.origin !== root.location.origin) return;
        event.preventDefault();
        commit({}).then(function (result) {
          if (result.ok) root.location.href = link.href;
        });
      },
      true,
    );
  }

  bindLifecycle();

  root.SavedItemsStage = {
    current: current,
    ids: ids,
    filterVisible: filterVisible,
    stage: stage,
    restore: restore,
    commit: commit,
    commitBeforeWrite: commitBeforeWrite,
    snapshot: snapshot,
  };
})(typeof window !== "undefined" ? window : global);
