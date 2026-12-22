(function (root) {
  var api = root.SavedItems;
  if (!api || typeof document === "undefined") return;

  var pendingByProduct = Object.create(null);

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
    return api.idsOnly(api.readGuestList(state.marketKey, storage));
  }

  function selectedPrice(block, variantId) {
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
    var choice = api.productFormChoice(block);
    if (choice.ambiguous || !choice.form) return null;
    var nodes;
    try {
      nodes = choice.form.querySelectorAll(
        block.getAttribute("data-variant-input-selector") || '[name="id"]',
      );
    } catch (error) {
      return null;
    }
    var found = "";
    var radios = 0;
    var checked = "";
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var value = node.value ? String(node.value) : "";
      if (node.type === "radio" || node.type === "checkbox") {
        radios += 1;
        if (node.checked && checked && checked !== value) return null;
        if (node.checked) checked = value;
      } else if (value) {
        if (found && found !== value) return null;
        found = value;
      }
    }
    return (radios ? checked : found) || null;
  }

  function setControlState(block, saved, strings) {
    var button = block.querySelector("[data-saved-items-toggle]");
    var label = block.querySelector("[data-saved-items-label]");
    if (!button || !label) return;
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    var labels = api.labelRoot(block);
    var saveLabel = labels && labels.querySelector("[data-label-save]");
    var savedLabel = labels && labels.querySelector("[data-label-saved]");
    label.textContent = saved
      ? savedLabel
        ? savedLabel.textContent
        : strings.saved
      : saveLabel
        ? saveLabel.textContent
        : strings.save;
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

  function renderBlock(block, state, storage) {
    var productId = block.getAttribute("data-product-id");
    setControlState(
      block,
      api.hasProduct(currentItems(state, storage), productId),
      state.strings || {},
    );
  }

  function renderAll(state, storage) {
    var blocks = document.querySelectorAll("[data-saved-items-block]");
    for (var i = 0; i < blocks.length; i += 1) {
      renderBlock(blocks[i], state, storage);
    }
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

  function setPending(block, productId, pending) {
    var button = block.querySelector("[data-saved-items-toggle]");
    if (pending) {
      pendingByProduct[productId] = true;
      if (button) button.disabled = true;
    } else {
      delete pendingByProduct[productId];
      if (button) button.disabled = false;
    }
  }

  function bind() {
    var state = readState();
    if (!state) return;
    var storage = root.localStorage;
    var strings = state.strings || {};
    renderAll(state, storage);

    document.addEventListener("change", function (event) {
      var target = event.target;
      if (!target || !target.matches) return;
      var blocks = document.querySelectorAll("[data-saved-items-block]");
      for (var i = 0; i < blocks.length; i += 1) {
        var block = blocks[i];
        var form = api.productForm(block);
        if (!form || (target.form !== form && !form.contains(target))) continue;
        var chosen = selectedVariantId(block);
        if (chosen) {
          block.setAttribute("data-variant-id", chosen);
        } else {
          block.removeAttribute("data-variant-id");
        }
        renderBlock(block, state, storage);
      }
    });

    document.addEventListener("click", function (event) {
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-toggle]")
          : null;
      if (!button) return;
      var block = button.closest("[data-saved-items-block]");
      if (!block || !state.savingAvailable || !state.marketKey) return;

      var productId = block.getAttribute("data-product-id");
      if (!productId || pendingByProduct[productId]) {
        if (!productId) {
          showStatus(block, strings.failed);
          announce(strings.failed);
        }
        return;
      }

      var items = currentItems(state, storage);
      var previousSaved = api.hasProduct(items, productId);
      var variantId = previousSaved ? null : selectedVariantId(block);
      if (!previousSaved && !variantId) {
        api.logAmbiguousSave(productId, "unconfirmed_size");
      }
      var optimisticSaved = !previousSaved;
      var requestId = String(Date.now()) + ":" + String(Math.random());

      setPending(block, productId, true);
      block.setAttribute("data-pending-request", requestId);
      setControlState(block, optimisticSaved, strings);
      showStatus(block, "");

      function settle(fn) {
        return function () {
          var stillMine =
            block.getAttribute("data-pending-request") === requestId;
          try {
            if (stillMine) fn.apply(null, arguments);
          } finally {
            if (stillMine) {
              block.removeAttribute("data-pending-request");
              setPending(block, productId, false);
            }
          }
        };
      }

      if (!api.shouldContactProxy(state.signedIn)) {
        try {
          var guestResult;
          if (previousSaved) {
            api.removeGuestItem(state.marketKey, productId, storage);
            guestResult = { removed: null };
          } else {
            guestResult = api.addGuestItem(
              state.marketKey,
              {
                p: productId,
                v: variantId,
                t: new Date().toISOString(),
                w: block.getAttribute("data-surface") || "pdp",
                pr: selectedPrice(block, variantId),
              },
              state.limit,
              storage,
            );
          }
          renderAll(state, storage);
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
        block.removeAttribute("data-pending-request");
        setPending(block, productId, false);
        return;
      }

      var payload = {
        marketKey: state.marketKey,
        productId: String(productId),
        variantId: variantId,
        surface: "pdp",
        priceWhenSaved: selectedPrice(block, variantId),
      };
      var path = previousSaved ? "/remove" : "/save";
      postProxy(state, path, payload)
        .then(
          settle(function (result) {
            state.items = result.items || [];
            state.count = result.count || 0;
            var confirmedSaved = api.hasProduct(state.items, productId);
            renderAll(state, storage);
            if (result.removed) {
              var message = interpolate(strings.removedOldest, result.removed.p);
              showStatus(block, message);
              announce(message);
            } else {
            announce(confirmedSaved ? strings.savedAnnounce : strings.removedAnnounce);
            }
          }),
        )
        .catch(
          settle(function () {
            setControlState(block, api.confirmOrRevert(previousSaved, false), strings);
            showStatus(block, strings.failed);
            announce(strings.failed);
          }),
        );
    });
  }

  root.SavedItemsUI = {
    bind: bind,
    selectedVariantId: selectedVariantId,
    selectedPrice: selectedPrice,
    renderAll: renderAll,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})(typeof window !== "undefined" ? window : global);
