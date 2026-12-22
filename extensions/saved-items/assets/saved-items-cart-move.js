(function (root) {
  var api = root.SavedItems;
  if (!api) return;

  function cartRoot() {
    return root.Shopify && root.Shopify.routes && root.Shopify.routes.root
      ? root.Shopify.routes.root
      : "/";
  }

  function moneyFromCents(cents, currency) {
    if (typeof cents !== "number" || !isFinite(cents) || cents < 0) return null;
    if (Math.floor(cents) !== cents) return null;
    return api.parsePrice({
      amount: String(cents / 100),
      currency: currency,
    });
  }

  function linePrice(line, currency) {
    if (line && line.price) return api.parsePrice(line.price);
    if (line && typeof line.final_price === "number") {
      return moneyFromCents(line.final_price, currency);
    }
    return null;
  }

  function postProxy(state, body) {
    return root
      .fetch((state.proxyPath || "/apps/saved-items") + "/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
      .then(function (response) {
        if (!response.ok) throw new Error("proxy_failed");
        return response.json();
      });
  }

  function saveConfirmed(result, productId, variantId) {
    var items = result && result.items;
    if (!Array.isArray(items)) return false;
    for (var i = 0; i < items.length; i += 1) {
      if (
        String(items[i].p) === String(productId) &&
        String(items[i].v) === String(variantId)
      ) {
        return true;
      }
    }
    return false;
  }

  function readCart() {
    return root
      .fetch(cartRoot() + "cart.js", { credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) throw new Error("cart_read_failed");
        return response.json();
      });
  }

  function removeLine(key) {
    return root
      .fetch(cartRoot() + "cart/change.js", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: key, quantity: 0 }),
      })
      .then(function (response) {
        if (!response.ok) throw new Error("cart_remove_failed");
        return response.json();
      });
  }

  function validCart(cart) {
    if (!cart || typeof cart !== "object" || !Array.isArray(cart.items)) {
      return false;
    }
    for (var i = 0; i < cart.items.length; i += 1) {
      if (!cart.items[i] || cart.items[i].key == null || cart.items[i].key === "") {
        return false;
      }
    }
    return true;
  }

  function cartHoldsKey(cart, key) {
    if (!validCart(cart)) return null;
    for (var i = 0; i < cart.items.length; i += 1) {
      if (String(cart.items[i].key) === String(key)) return true;
    }
    return false;
  }

  function linesFromCart(cart) {
    if (!validCart(cart)) return null;
    return cart.items.map(function (item) {
      return {
        key: item.key,
        variantId: item.variant_id,
        productId: item.product_id,
        final_price: item.final_price,
      };
    });
  }

  root.SavedItemsCartMove = {
    linePrice: linePrice,
    postProxy: postProxy,
    saveConfirmed: saveConfirmed,
    readCart: readCart,
    removeLine: removeLine,
    validCart: validCart,
    cartHoldsKey: cartHoldsKey,
    linesFromCart: linesFromCart,
  };
})(typeof window !== "undefined" ? window : global);
