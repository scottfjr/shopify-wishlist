(function (root) {
  var api = root.SavedItems;
  if (!api) return;

  var liveState = null;
  var CONFIRM_MS = 120000;

  function confirmedKey(customerId, marketKey) {
    return "saved_items_confirmed_" + customerId + "_" + marketKey;
  }

  function shopperKey(marketKey) {
    return "saved_items_shopper_" + marketKey;
  }

  function shopperId(state) {
    return state && state.signedIn && state.customerId ? String(state.customerId) : "";
  }

  function dropConfirmed(customerId, marketKey) {
    if (!root.sessionStorage || !customerId || !marketKey) return;
    try {
      root.sessionStorage.removeItem(confirmedKey(customerId, marketKey));
    } catch (error) {
      void error;
    }
  }

  function syncShopper(state) {
    if (!state || !state.marketKey || !root.sessionStorage) return "";
    var next = shopperId(state);
    try {
      var prev = root.sessionStorage.getItem(shopperKey(state.marketKey));
      if (prev && prev !== next) dropConfirmed(prev, state.marketKey);
      root.sessionStorage.removeItem("saved_items_confirmed_" + state.marketKey);
      if (next) root.sessionStorage.setItem(shopperKey(state.marketKey), next);
      else root.sessionStorage.removeItem(shopperKey(state.marketKey));
    } catch (error) {
      return next;
    }
    return next;
  }

  function idsOf(items) {
    var ids = {};
    for (var i = 0; i < items.length; i += 1) ids[String(items[i].p)] = true;
    return ids;
  }

  function sameMembership(left, right) {
    if (left.length !== right.length) return false;
    var ids = idsOf(left);
    for (var i = 0; i < right.length; i += 1) {
      if (!ids[String(right[i].p)]) return false;
    }
    return true;
  }

  function supplement(rendered, overlay) {
    var seen = idsOf(rendered);
    var items = rendered.slice();
    for (var i = 0; i < overlay.length; i += 1) {
      if (!seen[String(overlay[i].p)]) items.push(overlay[i]);
    }
    return items;
  }

  function applyConfirmed(state) {
    var customerId = syncShopper(state);
    if (!customerId || !state.marketKey || !root.sessionStorage) return state;
    try {
      var raw = root.sessionStorage.getItem(confirmedKey(customerId, state.marketKey));
      if (!raw) return state;
      var pending = JSON.parse(raw);
      var overlay = pending && Array.isArray(pending.items) ? pending.items : null;
      if (
        !overlay ||
        String(pending.customerId) !== customerId ||
        pending.marketKey !== state.marketKey ||
        Date.now() - Number(pending.at) > CONFIRM_MS
      ) {
        dropConfirmed(customerId, state.marketKey);
        return state;
      }
      var rendered = state.items || [];
      if (sameMembership(rendered, overlay)) {
        dropConfirmed(customerId, state.marketKey);
        return state;
      }
      state.items = supplement(rendered, overlay);
      state.count = state.items.length;
    } catch (error) {
      return state;
    }
    return state;
  }

  function persistConfirmed(state) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey || !root.sessionStorage) return;
    try {
      root.sessionStorage.setItem(shopperKey(state.marketKey), customerId);
      root.sessionStorage.setItem(
        confirmedKey(customerId, state.marketKey),
        JSON.stringify({
          customerId: customerId,
          marketKey: state.marketKey,
          at: Date.now(),
          items: state.items || [],
        }),
      );
    } catch (error) {
      void error;
    }
  }

  function readState() {
    if (liveState) return liveState;
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try {
      liveState = applyConfirmed(JSON.parse(node.textContent));
      return liveState;
    } catch (error) {
      return null;
    }
  }

  function writeState(state) {
    if (!state) return;
    liveState = state;
    persistConfirmed(state);
    var node = document.querySelector("[data-saved-items-state]");
    if (node) node.textContent = JSON.stringify(state);
  }

  function refreshState() {
    liveState = null;
    return readState();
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
    return api.idsOnly(api.readGuestList(state.marketKey, storage));
  }

  function currentCount(state, storage) {
    if (state.signedIn) {
      if (typeof state.count === "number") return state.count;
      return (state.items || []).length;
    }
    return currentItems(state, storage).length;
  }

  function selectedPrice(block, variantId) {
    if (block.getAttribute("data-tile") === "true") {
      return root.SavedItemsTiles && root.SavedItemsTiles.tilePrice
        ? root.SavedItemsTiles.tilePrice(block)
        : null;
    }
    var node = block.querySelector("[data-saved-items-prices]");
    if (!node || !node.textContent || !variantId) return null;
    try {
      var prices = JSON.parse(node.textContent);
      return api.parsePrice(prices[String(variantId)] || prices[variantId]);
    } catch (error) {
      return null;
    }
  }

  function selectedVariantId(block) {
    if (block.getAttribute("data-tile") === "true") return null;
    return api.selectedVariantId ? api.selectedVariantId(block) : null;
  }

  function fillName(template, name) {
    return String(template || "").replace(/\{product\}/g, name);
  }

  function writeLabel(label, text) {
    var next = text == null ? "" : String(text);
    // An empty write would blank the control for a frame. Keep the current label.
    if (!next) return;
    var node = label.firstChild;
    if (node && node.nodeType === 3 && !node.nextSibling) {
      if (node.nodeValue !== next) node.nodeValue = next;
      return;
    }
    if (label.textContent !== next) label.textContent = next;
  }

  function setControlState(block, saved, strings) {
    var button = block.querySelector("[data-saved-items-toggle]");
    var label = block.querySelector("[data-saved-items-label]");
    if (!button || !label) return;
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    var labels = api.labelRoot(block);
    var chosen = labels && labels.querySelector(saved ? "[data-label-saved]" : "[data-label-save]");
    writeLabel(label, chosen ? chosen.textContent : saved ? strings.saved : strings.save);
    var productName = block.getAttribute("data-product-name");
    if (productName) {
      button.setAttribute(
        "aria-label",
        fillName(saved ? strings.removeNamed : strings.saveNamed, productName),
      );
    } else {
      button.removeAttribute("aria-label");
    }
  }

  function showStatus(block, message) {
    var status = block.querySelector("[data-saved-items-status]");
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
  }

  function renderBlock(block, state, storage) {
    var productId = block.getAttribute("data-product-id");
    setControlState(
      block,
      api.hasProduct(currentItems(state, storage), productId),
      state.strings || {},
    );
  }

  function writeCount(state, storage) {
    var selector =
      (root.SavedItemsTiles && root.SavedItemsTiles.countSelector) ||
      "[data-saved-items-count]";
    var nodes;
    try {
      nodes = document.querySelectorAll(selector);
    } catch (error) {
      return;
    }
    var count = String(currentCount(state, storage));
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].textContent = count;
    }
  }

  function renderAll(state, storage) {
    var blocks = document.querySelectorAll("[data-saved-items-block]");
    for (var i = 0; i < blocks.length; i += 1) {
      renderBlock(blocks[i], state, storage);
    }
    writeCount(state, storage);
  }

  function postProxy(state, path, body) {
    var base = state.proxyPath || "/apps/saved-items";
    return fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (response) {
      if (!response.ok) throw new Error("proxy_failed");
      return response.json();
    });
  }

  root.SavedItemsUICore = {
    readState: readState,
    writeState: writeState,
    refreshState: refreshState,
    announce: announce,
    interpolate: interpolate,
    currentItems: currentItems,
    currentCount: currentCount,
    selectedPrice: selectedPrice,
    selectedVariantId: selectedVariantId,
    setControlState: setControlState,
    showStatus: showStatus,
    renderBlock: renderBlock,
    renderAll: renderAll,
    writeCount: writeCount,
    postProxy: postProxy,
  };
})(typeof window !== "undefined" ? window : global);
