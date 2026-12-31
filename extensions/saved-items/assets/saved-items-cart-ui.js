(function (root) {
  var api = root.SavedItems;
  var assoc = root.SavedItemsCartAssociate;
  var move = root.SavedItemsCartMove;
  if (!api || !assoc || !move || typeof document === "undefined") return;

  var pending = {};
  var liveLines = null;
  var cartUnknown = false;
  var placing = false;
  var readGen = 0;

  function currentLines() {
    if (cartUnknown) return [];
    return liveLines || assoc.readJson("[data-saved-items-cart-lines]") || [];
  }

  function lineIdentity(line) {
    return {
      productId: api.scalarId(line && (line.productId || line.product_id)) || "",
      variantId: api.scalarId(line && (line.variantId || line.variant_id)) || "",
    };
  }

  function matchFor(block, container, key) {
    var matches = assoc.associate(block, currentLines());
    for (var i = 0; i < matches.length; i += 1) {
      if (
        matches[i].container === container &&
        String(matches[i].line.key) === String(key)
      ) {
        return matches[i];
      }
    }
    return null;
  }

  function mountNode(container) {
    if (!container || String(container.tagName || "").toLowerCase() !== "tr") {
      return container;
    }
    return (
      container.querySelector(".cart-item__quantity") ||
      container.querySelector("td:last-child") ||
      container
    );
  }

  function lineContainer(block, button) {
    var selector =
      block.getAttribute("data-line-selector") || "#main-cart-items .cart-item";
    return button.closest ? button.closest(selector) : button.parentNode;
  }

  function placeControls(block, strings) {
    placing = true;
    var matches = assoc.associate(block, currentLines());
    var keep = {};
    for (var i = 0; i < matches.length; i += 1) {
      keep[String(matches[i].line.key)] = matches[i].container;
      var container = matches[i].container;
      var mount = mountNode(container);
      var button = container.querySelector("[data-saved-items-cart-move]");
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "saved-items-cart-move";
        button.setAttribute("data-saved-items-cart-move", "");
        mount.appendChild(button);
      }
      if (button.getAttribute("data-line-key") !== String(matches[i].line.key)) {
        button.setAttribute("data-line-key", matches[i].line.key);
      }
      if (button.textContent !== strings.move) button.textContent = strings.move;
    }
    var extras = document.querySelectorAll("[data-saved-items-cart-move]");
    for (var e = 0; e < extras.length; e += 1) {
      var extra = extras[e];
      var extraKey = extra.getAttribute("data-line-key");
      if (!keep[extraKey] || !keep[extraKey].contains(extra)) {
        extra.parentNode.removeChild(extra);
      }
    }
    placing = false;
  }

  function markUnknown(block, strings) {
    cartUnknown = true;
    liveLines = null;
    placeControls(block, strings);
  }

  function applyCart(block, strings, cart) {
    var lines = move.linesFromCart(cart);
    if (!lines) {
      markUnknown(block, strings);
      return false;
    }
    cartUnknown = false;
    liveLines = lines;
    placeControls(block, strings);
    return true;
  }

  function readCart(block, strings) {
    var gen = ++readGen;
    return move.readCart().then(
      function (cart) {
        if (gen !== readGen) return { stale: true };
        if (!applyCart(block, strings, cart)) return { unknown: true };
        return { cart: cart };
      },
      function () {
        if (gen !== readGen) return { stale: true };
        markUnknown(block, strings);
        return { unknown: true };
      },
    );
  }

  function refreshLines(block, strings) {
    return readCart(block, strings);
  }

  function freshMatch(block, strings, container, key, productId, variantId) {
    return readCart(block, strings).then(function (result) {
      if (result.stale || result.unknown) throw new Error("cart_unknown");
      var matched = matchFor(block, container, key);
      if (!matched) throw new Error("line_unconfirmed");
      var identity = lineIdentity(matched.line);
      if (identity.productId !== productId || identity.variantId !== variantId) {
        throw new Error("line_unconfirmed");
      }
      return matched;
    });
  }

  function bind(block) {
    var state = assoc.readJson("[data-saved-items-state]");
    if (!state || !state.marketKey || !state.savingAvailable) return;
    var strings = assoc.labels(block);
    var storage = root.localStorage;
    var currency = block.getAttribute("data-currency") || "";
    placeControls(block, strings);

    if (typeof MutationObserver === "function") {
      var timer = null;
      new MutationObserver(function (records) {
        if (placing || !assoc.externalChange(records)) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
          refreshLines(block, strings);
        }, 30);
      }).observe(assoc.observeRoot(block), { childList: true, subtree: true });
    }

    block.ownerDocument.addEventListener("click", function (event) {
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-cart-move]")
          : null;
      if (!button || cartUnknown) return;
      var container = lineContainer(block, button);
      var key = button.getAttribute("data-line-key");
      if (!container) return;
      var matched = matchFor(block, container, key);
      if (!matched) return;
      var identity = lineIdentity(matched.line);
      if (!identity.variantId || !identity.productId) return;
      if (pending[key]) return;
      pending[key] = true;
      button.disabled = true;
        assoc.setStatus(mountNode(container), "");

      var productId = identity.productId;
      var variantId = identity.variantId;
      var saved = false;
      function fail() {
        var message = saved ? strings.savedUnremoved : strings.failed;
        assoc.setStatus(mountNode(container), message);
        assoc.announce(message);
        delete pending[key];
        if (!cartUnknown) button.disabled = false;
      }
      function afterSave(removed, price) {
        saved = true;
        return freshMatch(
          block,
          strings,
          container,
          key,
          productId,
          variantId,
        ).then(function () {
          return move.removeLine(key).then(function () {
            return readCart(block, strings).then(function (result) {
              if (result.stale || result.unknown) throw new Error("cart_unconfirmed");
              var holds = move.cartHoldsKey(result.cart, key);
              if (holds !== false) throw new Error("cart_unconfirmed");
              if (root.SavedItemsAnalytics && root.SavedItemsAnalytics.item) {
                root.SavedItemsAnalytics.item("saved_items:move_from_bag", {
                  productId: productId,
                  variantId: variantId,
                  marketKey: state.marketKey,
                  priceWhenSaved: price,
                  language: state.locale,
                  surface: "bag",
                });
              }
              if (removed) {
                assoc.announce(assoc.interpolate(strings.removedOldest, removed.p));
              } else {
                assoc.announce(strings.saved);
              }
              root.location.reload();
            });
          });
        });
      }

      freshMatch(block, strings, container, key, productId, variantId)
        .then(function (fresh) {
          var price = move.linePrice(fresh.line, currency);
          if (!state.signedIn) {
            var guest = api.addGuestItem(
              state.marketKey,
              {
                p: productId,
                v: variantId,
                t: new Date().toISOString(),
                w: "bag",
                pr: price,
              },
              state.limit,
              storage,
            );
            if (guest.refused) {
              throw new Error("save_unconfirmed");
            }
            if (
              !api.isSaved(
                api.readGuestList(state.marketKey, storage),
                productId,
                variantId,
              )
            ) {
              throw new Error("save_unconfirmed");
            }
            saved = true;
            return afterSave(guest.removed, price);
          }
          return move
            .postProxy(state, {
              marketKey: state.marketKey,
              productId: productId,
              variantId: variantId,
              surface: "bag",
              priceWhenSaved: price,
            })
            .then(function (result) {
              if (!move.saveConfirmed(result, productId, variantId)) {
                throw new Error("save_unconfirmed");
              }
              saved = true;
              return afterSave(result.removed, price);
            });
        })
        .catch(fail);
    });
  }

  function start() {
    var block = document.querySelector("[data-saved-items-cart]");
    if (block) bind(block);
  }

  root.SavedItemsCart = {
    associate: assoc.associate,
    start: start,
    bind: bind,
    refresh: refreshLines,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
