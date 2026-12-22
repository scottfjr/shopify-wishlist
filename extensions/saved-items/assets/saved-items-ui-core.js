(function (root) {
  var api = root.SavedItems;
  if (!api) return;

  var liveState = null;

  function confirmedKey(marketKey) {
    return "saved_items_confirmed_" + marketKey;
  }

  function applyConfirmed(state) {
    if (!state || !state.signedIn || !state.marketKey || !root.sessionStorage) return state;
    try {
      var raw = root.sessionStorage.getItem(confirmedKey(state.marketKey));
      if (!raw) return state;
      var items = JSON.parse(raw);
      if (!Array.isArray(items)) return state;
      state.items = items;
      state.count = items.length;
    } catch (error) {
      return state;
    }
    return state;
  }

  function persistConfirmed(state) {
    if (!state || !state.signedIn || !state.marketKey || !root.sessionStorage) return;
    try {
      root.sessionStorage.setItem(
        confirmedKey(state.marketKey),
        JSON.stringify(state.items || []),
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
