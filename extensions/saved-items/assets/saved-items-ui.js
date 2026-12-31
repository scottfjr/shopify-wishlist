(function (root) {
  var api = root.SavedItems;
  var core = root.SavedItemsUICore;
  if (!api || !core || typeof document === "undefined") return;

  var pendingByProduct = Object.create(null);
  var boundState = null;

  function setPending(block, productId, pending) {
    var button = block.querySelector("[data-saved-items-toggle]");
    if (pending) {
      pendingByProduct[productId] = true;
      // Disabling a focused button drops keyboard focus. Pending controls stay
      // focusable; pendingByProduct still ignores a second activation.
      if (button) button.setAttribute("aria-disabled", "true");
    } else {
      delete pendingByProduct[productId];
      if (button) button.removeAttribute("aria-disabled");
    }
  }

  function surfaceOf(block) {
    return block.getAttribute("data-surface") || "pdp";
  }

  function applyMergedState(items, count) {
    if (!boundState) return;
    boundState.items = items || [];
    boundState.count = count || 0;
    core.writeState(boundState);
    core.renderAll(boundState, root.localStorage);
  }

  function bind() {
    var state = core.readState();
    if (!state) {
      setTimeout(bind, 20);
      return;
    }
    boundState = state;
    var storage = root.localStorage;
    core.renderAll(state, storage);

    document.addEventListener("change", function (event) {
      var current = core.readState() || boundState;
      if (!current) return;
      boundState = current;
      var target = event.target;
      if (!target || !target.matches) return;
      var blocks = document.querySelectorAll("[data-saved-items-block]");
      for (var i = 0; i < blocks.length; i += 1) {
        var block = blocks[i];
        if (block.getAttribute("data-tile") === "true") continue;
        var form = api.productForm(block);
        if (!form || (target.form !== form && !form.contains(target))) continue;
        var chosen = core.selectedVariantId(block);
        if (chosen) {
          block.setAttribute("data-variant-id", chosen);
        } else {
          block.removeAttribute("data-variant-id");
        }
        core.renderBlock(block, current, storage);
      }
    });

    document.addEventListener(
      "click",
      function (event) {
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-toggle]")
          : null;
      if (!button) return;
      if (event.preventDefault) event.preventDefault();
      if (event.stopPropagation) event.stopPropagation();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      var block = button.closest("[data-saved-items-block]");
      var state = core.readState() || boundState;
      if (!block || !state || !state.savingAvailable || !state.marketKey) return;
      boundState = state;
      var strings = state.strings || {};

      var productId = block.getAttribute("data-product-id");
      if (!productId || pendingByProduct[productId]) {
        if (!productId) {
          core.showStatus(block, strings.failed);
          core.announce(strings.failed);
        }
        return;
      }

      var items = core.currentItems(state, storage);
      var previousSaved = api.hasProduct(items, productId);
      var variantId = previousSaved ? null : core.selectedVariantId(block);
      if (!previousSaved && !variantId && block.getAttribute("data-tile") !== "true") {
        api.logAmbiguousSave(productId, "unconfirmed_size");
      }
      var optimisticSaved = !previousSaved;
      var requestId = String(Date.now()) + ":" + String(Math.random());
      var surface = surfaceOf(block);
      var priceWhenSaved = previousSaved
        ? null
        : core.selectedPrice(block, variantId);

      setPending(block, productId, true);
      block.setAttribute("data-pending-request", requestId);
      core.setControlState(block, optimisticSaved, strings);
      core.showStatus(block, "");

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
                w: surface,
                pr: priceWhenSaved,
              },
              state.limit,
              storage,
            );
          }
          state.count = api.readGuestList(state.marketKey, storage).length;
          core.writeState(state);
          core.renderAll(state, storage);
          if (root.SavedItemsPage && root.SavedItemsPage.applyConfirmedList) {
            root.SavedItemsPage.applyConfirmedList(
              api.readGuestList(state.marketKey, storage),
            );
          }
          if (guestResult.refused) {
            core.showStatus(block, strings.failed);
            core.announce(strings.failed);
            return;
          }
          if (guestResult.removed) {
            var guestMessage = core.interpolate(strings.removedOldest, guestResult.removed.p);
            core.showStatus(block, guestMessage);
            core.announce(guestMessage);
          } else {
            core.announce(optimisticSaved ? strings.savedAnnounce : strings.removedAnnounce);
          }
        } catch (error) {
          core.setControlState(block, previousSaved, strings);
          core.showStatus(block, strings.failed);
          core.announce(strings.failed);
        }
        block.removeAttribute("data-pending-request");
        setPending(block, productId, false);
        return;
      }

      var payload = {
        marketKey: state.marketKey,
        productId: String(productId),
        variantId: variantId,
        surface: surface,
        priceWhenSaved: priceWhenSaved,
      };
      var path = previousSaved ? "/remove" : "/save";
      core.postProxy(state, path, payload)
        .then(
          settle(function (result) {
            var previous = (state.items || []).slice();
            var held = previous.slice();
            if (!previousSaved) {
              held.push({
                p: String(productId),
                v: variantId,
                t: new Date().toISOString(),
                pr: priceWhenSaved,
                w: surface,
              });
            }
            // Response IDs update metadata of products already held. They do
            // not add membership this tab did not confirm.
            if (previousSaved) {
              var remaining = [];
              for (var k = 0; k < held.length; k += 1) {
                if (String(held[k].p) !== String(productId)) remaining.push(held[k]);
              }
              held = remaining;
            }
            state.items = core.paintHeld(held, result.items || []);
            if (result.removed) {
              var kept = [];
              for (var r = 0; r < state.items.length; r += 1) {
                if (String(state.items[r].p) !== String(result.removed.p)) kept.push(state.items[r]);
              }
              state.items = kept;
            }
            state.count = state.items.length;
            core.writeState(state);
            if (previousSaved) core.noteRemoval(state, productId);
            else {
              var confirmed = null;
              for (var n = 0; n < state.items.length; n += 1) {
                if (String(state.items[n].p) === String(productId)) {
                  confirmed = state.items[n];
                  confirmed.at = Date.now();
                }
              }
              core.noteAddition(
                state,
                confirmed || held[held.length - 1],
                previous,
                result.removed && result.removed.p,
              );
            }
            var confirmedSaved = api.hasProduct(state.items, productId);
            core.renderAll(state, storage);
            if (root.SavedItemsPage && root.SavedItemsPage.applyConfirmedList) {
              root.SavedItemsPage.applyConfirmedList(state.items);
            }
            if (result.removed) {
              var message = core.interpolate(strings.removedOldest, result.removed.p);
              core.showStatus(block, message);
              core.announce(message);
            } else {
              core.announce(confirmedSaved ? strings.savedAnnounce : strings.removedAnnounce);
            }
          }),
        )
        .catch(
          settle(function () {
            core.setControlState(block, api.confirmOrRevert(previousSaved, false), strings);
            core.showStatus(block, strings.failed);
            core.announce(strings.failed);
          }),
        );
      },
      true,
    );
  }

  root.SavedItemsUI = {
    bind: bind,
    selectedVariantId: core.selectedVariantId,
    selectedPrice: core.selectedPrice,
    renderAll: core.renderAll,
    applyMergedState: applyMergedState,
  };

  function restore() {
    var state = core.refreshState ? core.refreshState() : core.readState();
    if (!state) return;
    boundState = state;
    core.renderAll(state, root.localStorage);
    if (root.SavedItemsTiles && root.SavedItemsTiles.scan) root.SavedItemsTiles.scan();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
  root.addEventListener("pageshow", restore);
})(typeof window !== "undefined" ? window : global);
