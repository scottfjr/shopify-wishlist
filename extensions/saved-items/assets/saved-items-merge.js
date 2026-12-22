(function (root) {
  var api = root.SavedItems;
  if (!api || typeof document === "undefined") return;

  var started = false;

  function readState() {
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function writeState(state) {
    var node = document.querySelector("[data-saved-items-state]");
    if (node) node.textContent = JSON.stringify(state);
  }

  function guestPayload(marketKey, storage) {
    var raw = storage.getItem(api.storageKey(marketKey));
    if (raw == null || raw === "") return { empty: true, items: [] };
    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return { empty: false, unreadable: true, items: [] };
    }
    if (!Array.isArray(parsed)) return { empty: false, unreadable: true, items: [] };
    if (!parsed.length) return { empty: true, items: [] };
    return { empty: false, items: parsed };
  }

  function productList(entries) {
    var ids = [];
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i] && entries[i].p) ids.push(String(entries[i].p));
    }
    return ids.join(", ");
  }

  function announce(message) {
    var live = document.querySelector("[data-saved-items-live]");
    if (!live) {
      live = document.createElement("div");
      live.setAttribute("data-saved-items-live", "");
      live.setAttribute("aria-live", "polite");
      live.className = "saved-items-live";
      document.body.appendChild(live);
    }
    live.textContent = message;
    var pageStatus = document.querySelector("[data-saved-items-page-status]");
    if (pageStatus) {
      pageStatus.hidden = !message;
      pageStatus.textContent = message || "";
    }
  }

  function fill(template, products) {
    return String(template || "").replace(/\{products\}/g, products);
  }

  function outcomeMessage(strings, notKept) {
    var message = strings.merged || "";
    var limited = [];
    var invalid = [];
    for (var i = 0; i < notKept.length; i += 1) {
      if (notKept[i] && notKept[i].reason === "invalid") invalid.push(notKept[i]);
      else limited.push(notKept[i]);
    }
    if (limited.length) {
      message +=
        (message ? " " : "") +
        fill(strings.mergeNotKept, productList(limited) || String(limited.length));
    }
    if (invalid.length) {
      message +=
        (message ? " " : "") +
        fill(strings.mergeInvalid, productList(invalid) || String(invalid.length));
    }
    return message;
  }

  function applyMerged(state, result, storage) {
    state.items = result.items || [];
    state.count = result.count || 0;
    writeState(state);
    storage.removeItem(api.storageKey(state.marketKey));
    if (root.SavedItemsUI && root.SavedItemsUI.applyMergedState) {
      root.SavedItemsUI.applyMergedState(state.items, state.count);
    }
    if (root.SavedItemsPage && root.SavedItemsPage.applyMergedItems) {
      root.SavedItemsPage.applyMergedItems(state.items);
    }
  }

  function confirmed(result) {
    return (
      result &&
      Array.isArray(result.items) &&
      Array.isArray(result.notKept) &&
      typeof result.count === "number"
    );
  }

  function run() {
    if (started) return;
    var state = readState();
    if (!state || !state.signedIn || !state.marketKey || !state.savingAvailable) {
      return;
    }
    var storage = root.localStorage;
    var guest = guestPayload(state.marketKey, storage);
    if (guest.empty || guest.unreadable) return;
    started = true;

    var base = state.proxyPath || "/apps/saved-items";
    root
      .fetch(base + "/merge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          marketKey: state.marketKey,
          items: guest.items,
        }),
      })
      .then(function (response) {
        if (!response.ok) throw new Error("merge_failed");
        return response.json();
      })
      .then(function (result) {
        if (!confirmed(result)) throw new Error("merge_unconfirmed");
        applyMerged(state, result, storage);
        announce(outcomeMessage(state.strings || {}, result.notKept));
      })
      .catch(function () {
        started = false;
        announce((state.strings && state.strings.failed) || "");
      });
  }

  function start() {
    if (document.querySelector("[data-saved-items-page]") && !root.SavedItemsPage) {
      setTimeout(start, 20);
      return;
    }
    run();
  }

  root.SavedItemsMerge = { start: start, guestPayload: guestPayload };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
