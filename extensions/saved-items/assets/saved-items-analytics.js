(function (root) {
  if (typeof document === "undefined") return;
  if (root.SavedItemsAnalytics) return;
  var SCHEMA = 1;

  function id() {
    if (root.crypto && root.crypto.randomUUID) return root.crypto.randomUUID();
    return String(Date.now()) + "-" + String(Math.random()).slice(2);
  }

  function state() {
    var core = root.SavedItemsUICore;
    if (core && typeof core.readState === "function") {
      var live = core.readState();
      if (live) return live;
    }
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
      market_key: input.marketKey ? String(input.marketKey) : "",
      size_selected: Boolean(input.variantId),
      price_amount: price && price.amount ? String(price.amount) : null,
      price_currency: price && price.currency ? String(price.currency) : null,
      language: input.language ? String(input.language) : "",
      surface: input.surface ? String(input.surface) : "",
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

  function heldItem(current, productId) {
    var page = root.SavedItemsPage && root.SavedItemsPage.state;
    var displayed = page && page.items ? findItem(page.items, productId) : null;
    var stored = findItem(current && current.items, productId);
    if (!displayed) return stored;
    if (!stored) return displayed;
    return {
      p: displayed.p,
      v: displayed.v != null ? displayed.v : stored.v,
      pr: displayed.pr != null ? displayed.pr : stored.pr,
      w: displayed.w || stored.w,
    };
  }

  function proxyOp(url) {
    var current = state() || {};
    var base = current.proxyPath || "/apps/saved-items";
    if (base.charAt(base.length - 1) === "/") base = base.slice(0, -1);
    var parsed;
    try {
      parsed = new URL(
        String(url || ""),
        (root.location && root.location.href) || "https://shop.example/",
      );
    } catch (error) {
      return null;
    }
    if (root.location && parsed.origin !== root.location.origin) return null;
    var path = parsed.pathname;
    if (path.charAt(path.length - 1) === "/") path = path.slice(0, -1);
    if (path.indexOf(base + "/") !== 0) return null;
    var rest = path.slice(base.length + 1);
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
      var stored = heldItem(current, payload.productId) || {};
      item("saved_items:remove", {
        productId: payload.productId,
        variantId: stored.v,
        marketKey: payload.marketKey || current.marketKey,
        priceWhenSaved: stored.pr,
        language: payload.locale || languageOf(current),
        surface: stored.w || payload.surface || "",
      });
    }
  }

  function onRemoveMany(url, body, response) {
    var current = state() || {};
    if (proxyOp(url) !== "remove-many" || !response || !response.ok) return;
    var copy = response.clone ? response.clone() : response;
    copy.json().then(function (payload) {
      var removed = (payload && payload.removed) || [];
      for (var i = 0; i < removed.length; i += 1) {
        item("saved_items:remove", {
          productId: removed[i].p,
          variantId: removed[i].v,
          marketKey: (body && body.marketKey) || current.marketKey,
          priceWhenSaved: removed[i].pr,
          language: (body && body.locale) || languageOf(current),
          surface: removed[i].w || (body && body.surface) || "saved-page",
        });
      }
    }).catch(function () {});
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
        if (response && response.ok && body) {
          onProxy(url, body);
          onRemoveMany(url, body, response);
        }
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
        market_key: current && current.marketKey ? String(current.marketKey) : "",
        language: languageOf(current) || "",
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
