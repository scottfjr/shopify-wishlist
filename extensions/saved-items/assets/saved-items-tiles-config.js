(function (root) {
  var DEFAULTS = {
    tileContainerSelector: ".product-card-wrapper, [data-saved-items-product]",
    productIdSources: [
      {
        selector: "[data-saved-items-product]",
        attribute: "data-saved-items-product",
      },
      {
        selector: "[id^='CardLink-'], [id^='StandardCardNoMediaLink-']",
        attribute: "id",
        pattern: "-([0-9]+)$",
      },
    ],
    heartPlaceholderSelector: "[data-saved-items-heart]",
    priceSelector: "[data-saved-items-price]",
    priceAmountAttribute: "data-saved-items-price",
    priceCurrencyAttribute: "data-saved-items-currency",
    priceMaxAttribute: "data-saved-items-price-max",
    formProductIdSelector: '[name="product-id"]',
    variantInputSelector: '[name="id"]',
    quickViewSelector: "quick-add-modal",
    quickViewProductIdSelector: "product-info[data-product-id]",
    quickViewProductIdAttribute: "data-product-id",
    countMarkerSelector: "[data-saved-items-count]",
    tileNameSelector:
      "[data-saved-items-name], .card__heading a, .card__heading",
    surfaceRules: [
      { value: "quickview", selector: "quick-add-modal" },
      { value: "recommendations", selector: "product-recommendations" },
      {
        value: "featured-collection",
        selector: "slider-component .product-grid",
      },
      { value: "search", selector: ".template-search" },
      { value: "plp", selector: "#product-grid, .collection" },
    ],
  };

  function parseJson(node) {
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function readStored() {
    var node = document.querySelector("[data-saved-items-config]");
    var stored = parseJson(node);
    return stored && typeof stored === "object" ? stored : {};
  }

  function text(value, fallback) {
    return typeof value === "string" && value.trim() ? value : fallback;
  }

  function readConfig() {
    var stored = readStored();
    return {
      tileContainerSelector: text(
        stored.tileContainerSelector,
        DEFAULTS.tileContainerSelector,
      ),
      productIdSources: Array.isArray(stored.productIdSources)
        ? stored.productIdSources
        : DEFAULTS.productIdSources,
      heartPlaceholderSelector: text(
        stored.heartPlaceholderSelector,
        DEFAULTS.heartPlaceholderSelector,
      ),
      priceSelector: text(stored.priceSelector, DEFAULTS.priceSelector),
      priceAmountAttribute: text(
        stored.priceAmountAttribute,
        DEFAULTS.priceAmountAttribute,
      ),
      priceCurrencyAttribute: text(
        stored.priceCurrencyAttribute,
        DEFAULTS.priceCurrencyAttribute,
      ),
      priceMaxAttribute: text(
        stored.priceMaxAttribute,
        DEFAULTS.priceMaxAttribute,
      ),
      formProductIdSelector: text(
        stored.formProductIdSelector,
        DEFAULTS.formProductIdSelector,
      ),
      variantInputSelector: text(
        stored.variantInputSelector,
        DEFAULTS.variantInputSelector,
      ),
      quickViewSelector: text(
        stored.quickViewSelector,
        DEFAULTS.quickViewSelector,
      ),
      quickViewProductIdSelector: text(
        stored.quickViewProductIdSelector,
        DEFAULTS.quickViewProductIdSelector,
      ),
      quickViewProductIdAttribute: text(
        stored.quickViewProductIdAttribute,
        DEFAULTS.quickViewProductIdAttribute,
      ),
      countMarkerSelector: text(
        stored.countMarkerSelector,
        DEFAULTS.countMarkerSelector,
      ),
      tileNameSelector: text(stored.tileNameSelector, DEFAULTS.tileNameSelector),
      surfaceRules: Array.isArray(stored.surfaceRules)
        ? stored.surfaceRules
        : DEFAULTS.surfaceRules,
    };
  }

  function readMarker(node, source) {
    if (!node || !source) return { kind: "absent" };
    var raw = "";
    if (source.attribute) {
      raw = node.getAttribute(source.attribute) || "";
      if (!raw && source.attribute === "id") raw = node.id || "";
    } else {
      raw = (node.textContent || "").trim();
    }
    if (!raw) return { kind: "absent" };
    if (source.pattern) {
      try {
        var match = String(raw).match(new RegExp(source.pattern));
        raw = match && match[1] ? match[1] : "";
      } catch (error) {
        return { kind: "conflict" };
      }
    }
    if (!raw) return { kind: "absent" };
    if (!/^[1-9][0-9]*$/.test(raw)) return { kind: "conflict" };
    return { kind: "ok", id: raw };
  }

  function identifyProduct(tile, config) {
    var found = "";
    var sources = config.productIdSources || [];
    var nodes = [tile];
    for (var s = 0; s < sources.length; s += 1) {
      var source = sources[s];
      var matched;
      try {
        matched = tile.querySelectorAll(source.selector);
      } catch (error) {
        return { kind: "conflict" };
      }
      for (var n = 0; n < matched.length; n += 1) nodes.push(matched[n]);
      var self = readMarker(tile, source);
      if (self.kind === "conflict") return self;
      if (self.kind === "ok") {
        if (found && found !== self.id) return { kind: "conflict" };
        found = self.id;
      }
    }
    for (var i = 0; i < nodes.length; i += 1) {
      for (var j = 0; j < sources.length; j += 1) {
        var marker = readMarker(nodes[i], sources[j]);
        if (marker.kind === "conflict") return marker;
        if (marker.kind !== "ok") continue;
        if (found && found !== marker.id) return { kind: "conflict" };
        found = marker.id;
      }
    }
    return found ? { kind: "ok", id: found } : { kind: "unidentified" };
  }

  function tilePrice(block, config) {
    var api = root.SavedItems;
    var tile = block.closest("[data-saved-items-tile]") || block.parentElement;
    if (!tile || !api) return null;
    var marker;
    try {
      marker = tile.querySelector(config.priceSelector);
    } catch (error) {
      return null;
    }
    if (!marker) return null;
    if (marker.getAttribute(config.priceMaxAttribute)) return null;
    var amount = marker.getAttribute(config.priceAmountAttribute);
    var currency = marker.getAttribute(config.priceCurrencyAttribute);
    if (!amount || !currency) return null;
    if (/[-–—]|from|to/i.test(amount)) return null;
    return api.parsePrice({ amount: amount, currency: currency });
  }

  function classifySurface(tile, config) {
    var rules = config.surfaceRules || [];
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      if (!rule || !rule.selector || !rule.value) continue;
      try {
        if (tile.closest(rule.selector)) return String(rule.value);
      } catch (error) {
        continue;
      }
    }
    return "tile";
  }

  function productName(tile, config) {
    try {
      var node = tile.querySelector(config.tileNameSelector);
      var name = node && (node.getAttribute("data-saved-items-name") || node.textContent);
      name = name ? String(name).replace(/\s+/g, " ").trim() : "";
      return name;
    } catch (error) {
      return "";
    }
  }

  root.SavedItemsTilesConfig = {
    defaults: DEFAULTS,
    readConfig: readConfig,
    identifyProduct: identifyProduct,
    tilePrice: tilePrice,
    classifySurface: classifySurface,
    productName: productName,
  };
})(typeof window !== "undefined" ? window : global);
