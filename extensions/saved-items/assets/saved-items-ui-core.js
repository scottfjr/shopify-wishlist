(function (root) {
  var api = root.SavedItems;
  if (!api) return;

  var liveState = null;
  var pendingByProduct = Object.create(null);

  function isPending(productId) {
    return Boolean(productId && pendingByProduct[String(productId)]);
  }

  function markPending(productId) {
    if (productId) pendingByProduct[String(productId)] = true;
  }

  function syncDrawerPending(productId) {
    var drawers = document.querySelectorAll("[data-saved-items-drawer-save]");
    var pending = isPending(productId);
    for (var i = 0; i < drawers.length; i += 1) {
      if (String(drawers[i].getAttribute("data-product-id")) !== String(productId)) continue;
      var button = drawers[i].querySelector("[data-saved-items-drawer-toggle]");
      if (pending) {
        drawers[i].setAttribute("data-pending", "true");
        if (button) button.setAttribute("aria-disabled", "true");
      } else {
        drawers[i].removeAttribute("data-pending");
        if (button) button.removeAttribute("aria-disabled");
      }
    }
  }

  function clearPending(productId) {
    if (productId) delete pendingByProduct[String(productId)];
    if (productId) syncDrawerPending(productId);
  }

  function readState() {
    if (liveState) return liveState;
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try {
      var parsed = JSON.parse(node.textContent);
      var confirmApi = root.SavedItemsConfirm;
      liveState = confirmApi && confirmApi.apply ? confirmApi.apply(parsed) : parsed;
      return liveState;
    } catch (error) {
      return null;
    }
  }

  function writeState(state) {
    if (!state) return;
    liveState = state;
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
    var n;
    if (state.signedIn) {
      n = typeof state.count === "number" ? state.count : (state.items || []).length;
    } else {
      n = currentItems(state, storage).length;
      var stage = root.SavedItemsStage;
      if (stage && stage.ids) {
        var hide = stage.ids();
        var items = currentItems(state, storage);
        var drop = 0;
        for (var i = 0; i < items.length; i += 1) if (hide[String(items[i].p)]) drop += 1;
        n = Math.max(0, n - drop);
      }
    }
    return n;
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

  function renderDrawerBlock(block, state, storage) {
    var button = block.querySelector("[data-saved-items-drawer-toggle]");
    var label = block.querySelector("[data-saved-items-label]");
    if (!button || !label) return;
    var saved = api.hasProduct(
      currentItems(state, storage),
      block.getAttribute("data-product-id"),
    );
    var strings = state.strings || {};
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    writeLabel(label, saved ? strings.saved : strings.save);
    if (isPending(block.getAttribute("data-product-id"))) {
      block.setAttribute("data-pending", "true");
      button.setAttribute("aria-disabled", "true");
    } else {
      block.removeAttribute("data-pending");
      button.removeAttribute("aria-disabled");
    }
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
    var count = !state || state.savingAvailable === false ? "" : String(currentCount(state, storage));
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].textContent = count;
    }
  }

  function renderAll(state, storage) {
    var blocks = document.querySelectorAll("[data-saved-items-block]");
    var drawers = document.querySelectorAll("[data-saved-items-drawer-save]");
    if (state && state.savingAvailable === false) {
      for (var h = 0; h < blocks.length; h += 1) {
        var toggle = blocks[h].querySelector("[data-saved-items-toggle]");
        if (toggle && toggle.parentNode) toggle.parentNode.removeChild(toggle);
      }
      for (var d = 0; d < drawers.length; d += 1) {
        if (drawers[d].parentNode) drawers[d].parentNode.removeChild(drawers[d]);
      }
      writeCount(state, storage);
      return;
    }
    for (var i = 0; i < blocks.length; i += 1) {
      renderBlock(blocks[i], state, storage);
    }
    for (var n = 0; n < drawers.length; n += 1) {
      renderDrawerBlock(drawers[n], state, storage);
    }
    writeCount(state, storage);
  }

  function postProxy(state, path, body) {
    var base = state.proxyPath || "/apps/saved-items";
    var payload = body || {};
    if (state && state.locale && payload.locale == null) {
      payload.locale = state.locale;
    }
    return fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then(function (response) {
      if (!response.ok) throw new Error("proxy_failed");
      return response.json();
    });
  }

  function fromConfirm(name, fallback) {
    return function () {
      var apiConfirm = root.SavedItemsConfirm;
      if (apiConfirm && apiConfirm[name]) return apiConfirm[name].apply(apiConfirm, arguments);
      return fallback ? fallback.apply(null, arguments) : undefined;
    };
  }

  root.SavedItemsUICore = {
    readState: readState,
    writeState: writeState,
    refreshState: refreshState,
    noteAddition: fromConfirm("noteAddition"),
    noteRemoval: fromConfirm("noteRemoval"),
    noteMerge: fromConfirm("noteMerge"),
    paintHeld: fromConfirm("paintHeld", function (held) {
      return held || [];
    }),
    carryItems: fromConfirm("carryItems", function (held, incoming) {
      return incoming || [];
    }),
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
    isPending: isPending,
    markPending: markPending,
    clearPending: clearPending,
  };
})(typeof window !== "undefined" ? window : global);
