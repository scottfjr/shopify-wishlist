(function (root) {
  if (typeof document === "undefined") return;
  if (root.SavedItemsAnalytics) return;
  var SCHEMA = 1;

  function id() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return String(Date.now()) + "-" + String(Math.random()).slice(2);
  }

  function state() {
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function publish(name, data) {
    if (!root.Shopify || !root.Shopify.analytics || !root.Shopify.analytics.publish) {
      return;
    }
    root.Shopify.analytics.publish(name, data);
  }

  function itemPayload(input) {
    var price = input.priceWhenSaved || input.pr || null;
    return {
      event_id: id(),
      schema_version: SCHEMA,
      product_id: input.productId ? String(input.productId) : null,
      variant_id: input.variantId == null || input.variantId === "" ? null : String(input.variantId),
      market_key: input.marketKey || null,
      size_selected: Boolean(input.variantId),
      price_amount: price && price.amount ? String(price.amount) : null,
      price_currency: price && price.currency ? String(price.currency) : null,
      language: input.language || null,
      surface: input.surface || null,
    };
  }

  function languageOf(current) {
    return (current && current.locale) || null;
  }

  function diagnostic(kind) {
    publish("saved_items:diagnostic", {
      schema_version: SCHEMA,
      kind: kind,
      count: 1,
    });
  }

  function item(name, input) {
    publish(name, itemPayload(input || {}));
  }

  function findItem(items, productId) {
    if (!items || !productId) return null;
    for (var i = 0; i < items.length; i += 1) {
      if (String(items[i].p) === String(productId)) return items[i];
    }
    return null;
  }

  function proxyOp(url) {
    var current = state() || {};
    var base = current.proxyPath || "/apps/saved-items";
    var path = String(url || "");
    try {
      if (path.indexOf("://") >= 0) path = new URL(path, "https://shop.example").pathname;
    } catch (error) {
      path = String(url || "");
    }
    var cut = path.indexOf("?");
    if (cut >= 0) path = path.slice(0, cut);
    if (path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    var at = path.lastIndexOf(base);
    if (at < 0) return null;
    if (at > 0 && path.charAt(at - 1) !== "/") return null;
    var rest = path.slice(at + base.length);
    if (rest.charAt(0) === "/") rest = rest.slice(1);
    if (!rest || rest.indexOf("/") >= 0) return null;
    return rest;
  }

  function onProxy(url, body) {
    var current = state() || {};
    var op = proxyOp(url);
    var payload = body || {};
    if (op === "save") {
      if (payload.surface === "bag") return;
      item("saved_items:save", {
        productId: payload.productId,
        variantId: payload.variantId,
        marketKey: payload.marketKey || current.marketKey,
        priceWhenSaved: payload.priceWhenSaved,
        language: payload.locale || languageOf(current),
        surface: payload.surface || "pdp",
      });
    } else if (op === "remove") {
      var stored = findItem(current.items, payload.productId) || {};
      item("saved_items:remove", {
        productId: payload.productId,
        variantId: stored.v,
        marketKey: payload.marketKey || current.marketKey,
        priceWhenSaved: stored.pr,
        language: payload.locale || languageOf(current),
        surface: stored.w || payload.surface || null,
      });
    }
  }

  var originalFetch = root.fetch;
  if (typeof originalFetch === "function") {
    root.fetch = function (input, init) {
      var url = typeof input === "string" ? input : input && input.url;
      var body = null;
      try {
        if (init && typeof init.body === "string") body = JSON.parse(init.body);
      } catch (error) {
        body = null;
      }
      return originalFetch.apply(this, arguments).then(function (response) {
        if (response && response.ok && body) onProxy(url, body);
        return response;
      });
    };
  }

  function wrapGuest() {
    var api = root.SavedItems;
    if (!api || api.__analyticsWrapped) return;
    api.__analyticsWrapped = true;
    var add = api.addGuestItem;
    var remove = api.removeGuestItem;
    var read = api.readGuestList;
    if (typeof add === "function") {
      api.addGuestItem = function (marketKey, guestItem) {
        var result = add.apply(api, arguments);
        if (result && !result.refused && !(guestItem && guestItem.w === "bag")) {
          item("saved_items:save", {
            productId: guestItem && guestItem.p,
            variantId: guestItem && guestItem.v,
            marketKey: marketKey,
            priceWhenSaved: guestItem && guestItem.pr,
            language: languageOf(state()),
            surface: (guestItem && guestItem.w) || "pdp",
          });
        }
        return result;
      };
    }
    if (typeof remove === "function") {
      api.removeGuestItem = function (marketKey, productId, storage) {
        var stored =
          typeof read === "function"
            ? findItem(read.call(api, marketKey, storage), productId)
            : null;
        var result = remove.apply(api, arguments);
        item("saved_items:remove", {
          productId: productId,
          variantId: stored && stored.v,
          marketKey: marketKey,
          priceWhenSaved: stored && stored.pr,
          language: languageOf(state()),
          surface: (stored && stored.w) || null,
        });
        return result;
      };
    }
  }

  function start() {
    wrapGuest();
    var current = state();
    if (current && current.resolutionFailed) diagnostic("unmatched_market");
    if (document.querySelector("[data-saved-items-page]")) {
      publish("saved_items:page_view", {
        event_id: id(),
        schema_version: SCHEMA,
        market_key: current && current.marketKey ? current.marketKey : null,
        language: languageOf(current),
      });
    }
  }

  root.SavedItemsAnalytics = { diagnostic: diagnostic, publish: publish, item: item };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  setTimeout(wrapGuest, 0);
})(typeof window !== "undefined" ? window : global);
