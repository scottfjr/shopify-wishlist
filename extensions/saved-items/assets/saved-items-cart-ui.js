(function (root) {
  var api = root.SavedItems;
  var assoc = root.SavedItemsCartAssociate;
  var move = root.SavedItemsCartMove;
  if (!api || !assoc || !move || typeof document === "undefined") return;

  var pending = {};
  var liveLines = null;
  var cartUnknown = false;
  var placing = false;

  function labels(block) {
    var template = block.querySelector("[data-saved-items-cart-labels]");
    var rootNode = template ? template.content || template : block;
    function text(name) {
      var node = rootNode.querySelector("[data-label-" + name + "]");
      return node ? node.textContent : "";
    }
    return {
      move: text("move"),
      failed: text("failed"),
      saved: text("saved"),
      removedOldest: text("removed-oldest"),
    };
  }

  function interpolate(template, productId) {
    return String(template || "").replace(/\{product\}/g, String(productId));
  }

  function currentLines() {
    if (cartUnknown) return [];
    return liveLines || assoc.readJson("[data-saved-items-cart-lines]") || [];
  }

  function lineIdentity(line) {
    return {
      productId: String((line && (line.productId || line.product_id)) || ""),
      variantId: String((line && (line.variantId || line.variant_id)) || ""),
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

  function setStatus(container, message) {
    var status = container.querySelector("[data-saved-items-cart-status]");
    if (!status) {
      status = document.createElement("p");
      status.className = "saved-items-cart-move__status";
      status.setAttribute("data-saved-items-cart-status", "");
      container.appendChild(status);
    }
    status.hidden = !message;
    status.textContent = message || "";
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
  }

  function placeControls(block, strings) {
    placing = true;
    var matches = assoc.associate(block, currentLines());
    var keep = {};
    for (var i = 0; i < matches.length; i += 1) {
      keep[String(matches[i].line.key)] = matches[i].container;
      var container = matches[i].container;
      var button = container.querySelector("[data-saved-items-cart-move]");
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "saved-items-cart-move";
        button.setAttribute("data-saved-items-cart-move", "");
        container.appendChild(button);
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
      if (!keep[extraKey] || keep[extraKey] !== extra.parentNode) {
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

  function refreshLines(block, strings) {
    return move
      .readCart()
      .then(function (cart) {
        applyCart(block, strings, cart);
      })
      .catch(function () {
        markUnknown(block, strings);
      });
  }

  function freshMatch(block, strings, container, key, productId, variantId) {
    return move.readCart().then(function (cart) {
      if (!applyCart(block, strings, cart)) throw new Error("cart_unknown");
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
    var strings = labels(block);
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
      var container = button.parentNode;
      var key = button.getAttribute("data-line-key");
      var matched = matchFor(block, container, key);
      if (!matched) return;
      var identity = lineIdentity(matched.line);
      if (!identity.variantId || !identity.productId) return;
      if (pending[key]) return;
      pending[key] = true;
      button.disabled = true;
      setStatus(container, "");

      var productId = identity.productId;
      var variantId = identity.variantId;
      function fail() {
        setStatus(container, strings.failed);
        announce(strings.failed);
        delete pending[key];
        button.disabled = false;
      }
      function afterSave(removed) {
        return freshMatch(
          block,
          strings,
          container,
          key,
          productId,
          variantId,
        ).then(function () {
          return move.removeLine(key).then(function () {
            return move.readCart().then(function (cart) {
              var holds = move.cartHoldsKey(cart, key);
              if (holds !== false) throw new Error("cart_unconfirmed");
              if (removed) {
                announce(interpolate(strings.removedOldest, removed.p));
              } else {
                announce(strings.saved);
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
            if (
              !api.isSaved(
                api.readGuestList(state.marketKey, storage),
                productId,
                variantId,
              )
            ) {
              throw new Error("save_unconfirmed");
            }
            return afterSave(guest.removed);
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
              return afterSave(result.removed);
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
