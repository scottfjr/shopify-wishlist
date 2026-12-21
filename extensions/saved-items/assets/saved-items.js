(function (root) {
  var STORAGE_PREFIX = "saved_items_";
  var SYSTEM_MAX = 500;

  function storageKey(marketKey) {
    return STORAGE_PREFIX + marketKey;
  }

  function normaliseSavedAt(value) {
    var ms = Date.parse(value);
    if (isNaN(ms)) {
      throw new Error("saved-items date is not a valid date/time");
    }
    return new Date(ms).toISOString();
  }

  function savedAtMs(value) {
    return Date.parse(normaliseSavedAt(value));
  }

  function newestFirst(items) {
    return items.slice().sort(function (left, right) {
      return savedAtMs(right.t) - savedAtMs(left.t);
    });
  }

  function oldestIndex(items) {
    var index = 0;
    for (var i = 1; i < items.length; i += 1) {
      if (savedAtMs(items[i].t) < savedAtMs(items[index].t)) {
        index = i;
      }
    }
    return index;
  }

  function readGuestList(marketKey, storage) {
    var raw = storage.getItem(storageKey(marketKey));
    if (!raw) return [];
    var parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return newestFirst(parsed);
  }

  function writeGuestList(marketKey, items, storage) {
    storage.setItem(storageKey(marketKey), JSON.stringify(items.map(function (item) {
      return {
        p: String(item.p),
        v: item.v == null || item.v === "" ? null : String(item.v),
        t: normaliseSavedAt(item.t),
        i: item.i == null ? null : item.i,
        s: item.s || "storefront",
        w: item.w || "pdp",
        pr: item.pr == null ? null : item.pr,
      };
    })));
  }

  function addGuestItem(marketKey, item, limit, storage) {
    var items = readGuestList(marketKey, storage).map(function (entry) {
      return {
        p: String(entry.p),
        v: entry.v == null ? null : String(entry.v),
        t: entry.t,
        i: entry.i == null ? null : entry.i,
        s: entry.s || "storefront",
        w: entry.w || "pdp",
        pr: entry.pr == null ? null : entry.pr,
      };
    });
    var saved = {
      p: String(item.p),
      v: item.v == null || item.v === "" ? null : String(item.v),
      t: normaliseSavedAt(item.t),
      i: null,
      s: "storefront",
      w: item.w || "pdp",
      pr: null,
    };
    var sameVariant = -1;
    var sameProduct = -1;
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].p === saved.p && items[i].v === saved.v) sameVariant = i;
      if (items[i].p === saved.p) sameProduct = i;
    }
    if (sameVariant >= 0) {
      items[sameVariant] = saved;
      writeGuestList(marketKey, items, storage);
      return { list: newestFirst(items), removed: null };
    }
    if (sameProduct >= 0) {
      items[sameProduct] = saved;
      writeGuestList(marketKey, items, storage);
      return { list: newestFirst(items), removed: null };
    }
    var removed = null;
    var cap = Math.min(limit || 250, SYSTEM_MAX);
    if (items.length >= cap) {
      var index = oldestIndex(items);
      removed = items[index];
      items.splice(index, 1);
    }
    items.push(saved);
    writeGuestList(marketKey, items, storage);
    return { list: newestFirst(items), removed: removed };
  }

  function removeGuestItem(marketKey, productId, storage) {
    var items = readGuestList(marketKey, storage).filter(function (entry) {
      return String(entry.p) !== String(productId);
    });
    writeGuestList(marketKey, items, storage);
    return newestFirst(items);
  }

  function idsOnly(items) {
    return items.map(function (item) {
      return { p: String(item.p), v: item.v == null ? null : String(item.v) };
    });
  }

  function isSaved(items, productId) {
    for (var i = 0; i < items.length; i += 1) {
      if (String(items[i].p) === String(productId)) return true;
    }
    return false;
  }

  function confirmOrRevert(previousSaved, succeeded) {
    return succeeded ? !previousSaved : previousSaved;
  }

  function shouldContactProxy(signedIn) {
    return Boolean(signedIn);
  }

  var api = {
    storageKey: storageKey,
    normaliseSavedAt: normaliseSavedAt,
    readGuestList: readGuestList,
    addGuestItem: addGuestItem,
    removeGuestItem: removeGuestItem,
    idsOnly: idsOnly,
    isSaved: isSaved,
    confirmOrRevert: confirmOrRevert,
    shouldContactProxy: shouldContactProxy,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.SavedItems = api;

  if (typeof document === "undefined") return;

  function readState() {
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function ensureLiveRegion() {
    var live = document.querySelector("[data-saved-items-live]");
    if (live) return live;
    live = document.createElement("div");
    live.setAttribute("data-saved-items-live", "");
    live.setAttribute("aria-live", "polite");
    live.className = "saved-items-live";
    document.body.appendChild(live);
    return live;
  }

  function announce(message) {
    ensureLiveRegion().textContent = message;
  }

  function interpolate(template, productId) {
    return String(template || "").replace(/\{product\}/g, String(productId));
  }

  function currentItems(state, storage) {
    if (state.signedIn) return state.items || [];
    if (!state.marketKey) return [];
    return idsOnly(readGuestList(state.marketKey, storage));
  }

  function selectedVariantId(block) {
    var selector = block.getAttribute("data-variant-input-selector") || '[name="id"]';
    var input = document.querySelector(selector);
    if (input && "value" in input && input.value) {
      var fromForm = String(input.value);
      if (block.getAttribute("data-variant-touched") === "true") return fromForm;
    }
    var rendered = block.getAttribute("data-variant-id");
    return rendered ? String(rendered) : null;
  }

  function setControlState(block, saved, strings) {
    var button = block.querySelector("[data-saved-items-toggle]");
    var label = block.querySelector("[data-saved-items-label]");
    var labels = block.querySelector("[data-saved-items-labels]");
    if (!button || !label) return;
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    var saveLabel = labels && labels.querySelector("[data-label-save]");
    var savedLabel = labels && labels.querySelector("[data-label-saved]");
    label.textContent = saved
      ? (savedLabel ? savedLabel.textContent : strings.saved)
      : (saveLabel ? saveLabel.textContent : strings.save);
  }

  function showStatus(block, message) {
    var status = block.querySelector("[data-saved-items-status]");
    if (!status) return;
    if (!message) {
      status.hidden = true;
      status.textContent = "";
      return;
    }
    status.hidden = false;
    status.textContent = message;
  }

  function renderAll(state, storage) {
    var items = currentItems(state, storage);
    var blocks = document.querySelectorAll("[data-saved-items-block]");
    for (var i = 0; i < blocks.length; i += 1) {
      var block = blocks[i];
      var productId = block.getAttribute("data-product-id");
      setControlState(block, isSaved(items, productId), state.strings || {});
    }
  }

  function postProxy(state, path, body) {
    var base = state.proxyPath || "/apps/saved-items";
    return fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (response) {
      if (!response.ok) {
        throw new Error("proxy_failed");
      }
      return response.json();
    });
  }

  function bind() {
    var state = readState();
    if (!state) return;
    var storage = root.localStorage;
    var strings = state.strings || {};
    renderAll(state, storage);

    document.addEventListener("change", function (event) {
      var target = event.target;
      if (!target || !target.getAttribute) return;
      var blocks = document.querySelectorAll("[data-saved-items-block]");
      for (var i = 0; i < blocks.length; i += 1) {
        var selector = blocks[i].getAttribute("data-variant-input-selector") || '[name="id"]';
        if (target.matches && target.matches(selector)) {
          blocks[i].setAttribute("data-variant-touched", "true");
          if (target.value) blocks[i].setAttribute("data-variant-id", String(target.value));
        }
      }
    });

    document.addEventListener("click", function (event) {
      var button = event.target && event.target.closest
        ? event.target.closest("[data-saved-items-toggle]")
        : null;
      if (!button) return;
      var block = button.closest("[data-saved-items-block]");
      if (!block || !state.savingAvailable || !state.marketKey) return;

      var productId = block.getAttribute("data-product-id");
      var variantId = selectedVariantId(block);
      var items = currentItems(state, storage);
      var previousSaved = isSaved(items, productId);
      var optimisticSaved = !previousSaved;

      setControlState(block, optimisticSaved, strings);
      showStatus(block, "");

      if (!shouldContactProxy(state.signedIn)) {
        try {
          var guestResult;
          if (previousSaved) {
            removeGuestItem(state.marketKey, productId, storage);
            guestResult = { removed: null };
          } else {
            guestResult = addGuestItem(
              state.marketKey,
              {
                p: productId,
                v: variantId,
                t: new Date().toISOString(),
                w: block.getAttribute("data-surface") || "pdp",
              },
              state.limit,
              storage,
            );
          }
          setControlState(block, optimisticSaved, strings);
          if (guestResult.removed) {
            var guestMessage = interpolate(strings.removedOldest, guestResult.removed.p);
            showStatus(block, guestMessage);
            announce(guestMessage);
          } else {
            announce(optimisticSaved ? strings.savedAnnounce : strings.removedAnnounce);
          }
        } catch (error) {
          setControlState(block, previousSaved, strings);
          showStatus(block, strings.failed);
          announce(strings.failed);
        }
        return;
      }

      var payload = {
        marketKey: state.marketKey,
        productId: String(productId),
        variantId: variantId,
        surface: "pdp",
      };
      var path = previousSaved ? "/remove" : "/save";
      postProxy(state, path, payload)
        .then(function (result) {
          state.items = result.items || [];
          state.count = result.count || 0;
          var confirmedSaved = isSaved(state.items, productId);
          setControlState(block, confirmedSaved, strings);
          if (result.removed) {
            var message = interpolate(strings.removedOldest, result.removed.p);
            showStatus(block, message);
            announce(message);
          } else {
            announce(confirmedSaved ? strings.savedAnnounce : strings.removedAnnounce);
          }
        })
        .catch(function () {
          setControlState(block, confirmOrRevert(previousSaved, false), strings);
          showStatus(block, strings.failed);
          announce(strings.failed);
        });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})(typeof window !== "undefined" ? window : global);
