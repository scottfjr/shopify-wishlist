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
    var selector = block.getAttribute("data-variant-input-selector") || '[name="id"]';
    var form = api.productForm(block);
    var input = form ? form.querySelector(selector) : null;
    // The theme writes the shopper's choice into this input. Read it on every
    // save and saved-state check, including before any change event.
    if (input && "value" in input) {
      return input.value ? String(input.value) : null;
    }
    var rendered = block.getAttribute("data-variant-id");
    return rendered ? String(rendered) : null;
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
    var variantId = selectedVariantId(block);
    setControlState(
      block,
      api.isSaved(currentItems(state, storage), productId, variantId),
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
      if (!response.ok) {
        throw new Error("proxy_failed");
      }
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
        var selector =
          block.getAttribute("data-variant-input-selector") || '[name="id"]';
        var input = form ? form.querySelector(selector) : null;
        // Dawn radios sit outside the form and point at it with form=.
        if (
          !form ||
          !input ||
          (target !== input && target.form !== form && !form.contains(target))
        ) {
          continue;
        }
        if (input.value) {
          block.setAttribute("data-variant-id", String(input.value));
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
      if (pendingByProduct[productId]) return;

      var variantId = selectedVariantId(block);
      var items = currentItems(state, storage);
      var previousSaved = api.isSaved(items, productId, variantId);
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
          setControlState(block, optimisticSaved, strings);
          if (guestResult.removed) {
            var guestMessage = interpolate(
              strings.removedOldest,
              guestResult.removed.p,
            );
            showStatus(block, guestMessage);
            announce(guestMessage);
          } else {
            announce(
              optimisticSaved ? strings.savedAnnounce : strings.removedAnnounce,
            );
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
            var confirmedSaved = api.isSaved(
              state.items,
              productId,
              variantId,
            );
            setControlState(block, confirmedSaved, strings);
            if (result.removed) {
              var message = interpolate(strings.removedOldest, result.removed.p);
              showStatus(block, message);
              announce(message);
            } else {
              announce(
                confirmedSaved
                  ? strings.savedAnnounce
                  : strings.removedAnnounce,
              );
            }
          }),
        )
        .catch(
          settle(function () {
            setControlState(
              block,
              api.confirmOrRevert(previousSaved, false),
              strings,
            );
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
