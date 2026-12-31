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

  function onProxy(url, body) {
    var current = state() || {};
    var path = String(url || "");
    var payload = body || {};
    if (path.indexOf("/save") >= 0) {
      var name =
        payload.surface === "bag"
          ? "saved_items:move_from_bag"
          : "saved_items:save";
      publish(
        name,
        itemPayload({
          productId: payload.productId,
          variantId: payload.variantId,
          marketKey: payload.marketKey || current.marketKey,
          priceWhenSaved: payload.priceWhenSaved,
          language: payload.locale || languageOf(current),
          surface: payload.surface || "pdp",
        }),
      );
    } else if (path.indexOf("/remove") >= 0) {
      publish(
        "saved_items:remove",
        itemPayload({
          productId: payload.productId,
          variantId: payload.variantId,
          marketKey: payload.marketKey || current.marketKey,
          language: payload.locale || languageOf(current),
          surface: payload.surface || "pdp",
        }),
      );
    } else if (path.indexOf("/moved-to-bag") >= 0) {
      publish(
        "saved_items:move_to_bag",
        itemPayload({
          productId: payload.productId,
          variantId: payload.variantId,
          marketKey: payload.marketKey || current.marketKey,
          language: payload.locale || languageOf(current),
          surface: payload.surface || "saved-page",
        }),
      );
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
    if (typeof add === "function") {
      api.addGuestItem = function (marketKey, item) {
        var result = add.apply(api, arguments);
        if (!result || !result.refused) {
          publish(
            item && item.w === "bag"
              ? "saved_items:move_from_bag"
              : "saved_items:save",
            itemPayload({
              productId: item && item.p,
              variantId: item && item.v,
              marketKey: marketKey,
              priceWhenSaved: item && item.pr,
              language: languageOf(state()),
              surface: (item && item.w) || "pdp",
            }),
          );
        }
        return result;
      };
    }
    if (typeof remove === "function") {
      api.removeGuestItem = function (marketKey, productId) {
        var result = remove.apply(api, arguments);
        publish(
          "saved_items:remove",
          itemPayload({
            productId: productId,
            marketKey: marketKey,
            language: languageOf(state()),
            surface: "pdp",
          }),
        );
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

  root.SavedItemsAnalytics = { diagnostic: diagnostic, publish: publish };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  setTimeout(wrapGuest, 0);
})(typeof window !== "undefined" ? window : global);
