(function (root) {
  var api = root.SavedItems;
  if (!api || typeof document === "undefined") return;

  var pending = {};

  function readJson(selector) {
    var node = document.querySelector(selector);
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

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

  function cartRoot() {
    return root.Shopify && root.Shopify.routes && root.Shopify.routes.root
      ? root.Shopify.routes.root
      : "/";
  }

  function linePrice(line) {
    return api.parsePrice(line && line.price);
  }

  function keyFromNode(node, selector) {
    var attr = String(selector || "").match(/\[([^\]=\s]+)/);
    if (attr) return String(node.getAttribute(attr[1]) || "");
    return String(node.getAttribute("data-quantity-line-key") || "");
  }

  function uniqueKey(container, selector) {
    var nodes;
    try {
      nodes = container.querySelectorAll(selector);
    } catch (error) {
      return "";
    }
    var found = "";
    for (var i = 0; i < nodes.length; i += 1) {
      var value = keyFromNode(nodes[i], selector);
      if (!value) continue;
      if (found && found !== value) return "";
      found = value;
    }
    return found;
  }

  function associate(block, lines) {
    var lineSelector = block.getAttribute("data-line-selector") || ".cart-item";
    var keySelector =
      block.getAttribute("data-line-key-selector") || "[data-quantity-line-key]";
    var containers;
    try {
      containers = document.querySelectorAll(lineSelector);
    } catch (error) {
      return [];
    }
    var lineCount = {};
    var byKey = {};
    for (var i = 0; i < lines.length; i += 1) {
      if (!lines[i] || !lines[i].key) continue;
      var lineKey = String(lines[i].key);
      lineCount[lineKey] = (lineCount[lineKey] || 0) + 1;
      byKey[lineKey] = lines[i];
    }
    var keys = [];
    var containerCount = {};
    for (var c = 0; c < containers.length; c += 1) {
      var key = uniqueKey(containers[c], keySelector);
      keys.push(key);
      if (key) containerCount[key] = (containerCount[key] || 0) + 1;
    }
    var matches = [];
    for (var n = 0; n < containers.length; n += 1) {
      var matchKey = keys[n];
      if (
        !matchKey ||
        containerCount[matchKey] !== 1 ||
        lineCount[matchKey] !== 1
      ) {
        continue;
      }
      matches.push({ container: containers[n], line: byKey[matchKey] });
    }
    return matches;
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

  function postProxy(state, body) {
    return fetch((state.proxyPath || "/apps/saved-items") + "/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (response) {
      if (!response.ok) throw new Error("proxy_failed");
      return response.json();
    });
  }

  function removeLine(key) {
    return fetch(cartRoot() + "cart/change.js", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: key, quantity: 0 }),
    }).then(function (response) {
      if (!response.ok) throw new Error("cart_remove_failed");
      return response.json();
    });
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
    var lines = readJson("[data-saved-items-cart-lines]") || [];
    var matches = associate(block, lines);
    for (var i = 0; i < matches.length; i += 1) {
      var container = matches[i].container;
      if (container.querySelector("[data-saved-items-cart-move]")) continue;
      var button = document.createElement("button");
      button.type = "button";
      button.className = "saved-items-cart-move";
      button.setAttribute("data-saved-items-cart-move", "");
      button.setAttribute("data-line-key", matches[i].line.key);
      button.textContent = strings.move;
      container.appendChild(button);
    }
  }

  function bind(block) {
    var state = readJson("[data-saved-items-state]");
    if (!state || !state.marketKey || !state.savingAvailable) return;
    var strings = labels(block);
    var storage = root.localStorage;
    placeControls(block, strings);

    block.ownerDocument.addEventListener("click", function (event) {
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-cart-move]")
          : null;
      if (!button) return;
      var key = button.getAttribute("data-line-key");
      var lines = readJson("[data-saved-items-cart-lines]") || [];
      var line = null;
      for (var i = 0; i < lines.length; i += 1) {
        if (String(lines[i].key) === String(key)) line = lines[i];
      }
      var container = button.closest(
        block.getAttribute("data-line-selector") || ".cart-item",
      );
      if (!line || !line.variantId || !line.productId || !container) return;
      if (pending[key]) return;
      pending[key] = true;
      button.disabled = true;
      setStatus(container, "");

      var price = linePrice(line);
      function fail() {
        setStatus(container, strings.failed);
        announce(strings.failed);
        delete pending[key];
        button.disabled = false;
      }
      function afterSave(removed) {
        return removeLine(key).then(function () {
          if (removed) {
            var oldest = interpolate(strings.removedOldest, removed.p);
            announce(oldest);
          } else {
            announce(strings.saved);
          }
          root.location.reload();
        });
      }

      if (!state.signedIn) {
        try {
          var guest = api.addGuestItem(
            state.marketKey,
            {
              p: String(line.productId),
              v: String(line.variantId),
              t: new Date().toISOString(),
              w: "bag",
              pr: price,
            },
            state.limit,
            storage,
          );
          afterSave(guest.removed).catch(fail);
        } catch (error) {
          fail();
        }
        return;
      }

      postProxy(state, {
        marketKey: state.marketKey,
        productId: String(line.productId),
        variantId: String(line.variantId),
        surface: "bag",
        priceWhenSaved: price,
      })
        .then(function (result) {
          return afterSave(result.removed);
        })
        .catch(fail);
    });
  }

  function start() {
    var block = document.querySelector("[data-saved-items-cart]");
    if (block) bind(block);
  }

  root.SavedItemsCart = {
    associate: associate,
    start: start,
    bind: bind,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
