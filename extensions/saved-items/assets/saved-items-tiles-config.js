(function (root) {
  var TOKEN = /^[a-z][a-z0-9-]{0,63}$/;
  var DEFAULTS = {
    tileContainerSelector: ".product-card-wrapper, [data-saved-items-product]",
    productIdSources: [
      { selector: "[data-saved-items-product]", attribute: "data-saved-items-product" },
      {
        selector: "[id^='CardLink-'], [id^='StandardCardNoMediaLink-']",
        attribute: "id",
        pattern: "-([0-9]+)$",
      },
    ],
    heartPlaceholderSelector: "[data-saved-items-heart]",
    heartFootprintWidth: 96,
    heartFootprintHeight: 40,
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
    tileNameSelector: "[data-saved-items-name], .card__heading a, .card__heading",
    surfaceRules: [
      { value: "quickview", selector: "quick-add-modal" },
      { value: "recommendations", selector: "product-recommendations" },
      { value: "featured-collection", selector: "slider-component .product-grid" },
      { value: "search", selector: ".template-search" },
      { value: "plp", selector: "#product-grid, .collection" },
    ],
  };

  function text(value, fallback) {
    return typeof value === "string" && value.trim() ? value : fallback;
  }

  function pixels(value, fallback) {
    value = Number(value);
    return value >= 1 ? value : fallback;
  }

  function validSurface(value) {
    return typeof value === "string" && TOKEN.test(value);
  }

  function cleanRules(rules) {
    var out = [];
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      if (!rule || !validSurface(rule.value) || typeof rule.selector !== "string") continue;
      if (rule.selector.trim()) out.push({ value: rule.value, selector: rule.selector });
    }
    return out;
  }

  function readConfig() {
    var node = document.querySelector("[data-saved-items-config]");
    var stored = {};
    try {
      stored = node && node.textContent ? JSON.parse(node.textContent) : {};
    } catch (error) {
      stored = {};
    }
    if (!stored || typeof stored !== "object") stored = {};
    var out = {};
    for (var key in DEFAULTS) {
      if (key === "productIdSources" || key === "surfaceRules") continue;
      if (key === "heartFootprintWidth" || key === "heartFootprintHeight") {
        out[key] = pixels(stored[key], DEFAULTS[key]);
        continue;
      }
      out[key] = text(stored[key], DEFAULTS[key]);
    }
    out.productIdSources = Array.isArray(stored.productIdSources)
      ? stored.productIdSources
      : DEFAULTS.productIdSources;
    out.surfaceRules = Array.isArray(stored.surfaceRules)
      ? cleanRules(stored.surfaceRules)
      : DEFAULTS.surfaceRules;
    return out;
  }

  function branchScore(part) {
    return (
      (part.match(/#[\w-]+/g) || []).length * 100 +
      (part.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) || []).length * 10 +
      (part.match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) || []).length
    );
  }

  function splitSelectors(selector) {
    var parts = [];
    var current = "";
    var depth = 0;
    var quote = "";
    var text = String(selector);
    for (var i = 0; i < text.length; i += 1) {
      var ch = text.charAt(i);
      if (quote) {
        current += ch;
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === "[" || ch === "(") depth += 1;
      if (ch === "]" || ch === ")") depth -= 1;
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
      current += ch;
    }
    parts.push(current);
    return parts;
  }

  function matchingSpecificity(tile, selector) {
    var parts = splitSelectors(selector);
    var best = -1;
    for (var i = 0; i < parts.length; i += 1) {
      var part = parts[i].trim();
      if (!part) continue;
      try {
        if (!tile.closest(part)) continue;
      } catch (error) {
        continue;
      }
      var score = branchScore(part);
      if (score > best) best = score;
    }
    return best;
  }

  function ownMatch(tile, selector, config) {
    try {
      if (tile.matches(selector)) return tile;
      return descendantMatch(tile, selector, config);
    } catch (error) {
      return null;
    }
  }

  function descendantMatch(tile, selector, config) {
    try {
      var found = tile.querySelectorAll(selector);
      for (var i = 0; i < found.length; i += 1) {
        if (!nestedTile(found[i], tile, config)) return found[i];
      }
    } catch (error) {
      return null;
    }
    return null;
  }

  function nestedTile(node, tile, config) {
    var current = node;
    while (current && current !== tile) {
      try {
        if (current.matches(config.tileContainerSelector)) return true;
      } catch (error) {
        return false;
      }
      current = current.parentElement;
    }
    return false;
  }

  function readMarker(node, source) {
    if (!node || !source) return { kind: "absent" };
    var raw = source.attribute
      ? node.getAttribute(source.attribute) || (source.attribute === "id" ? node.id : "") || ""
      : (node.textContent || "").trim();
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
    for (var s = 0; s < sources.length; s += 1) {
      var source = sources[s];
      if (!source || !source.selector) continue;
      var nodes = [];
      try {
        if (tile.matches(source.selector)) nodes.push(tile);
        var matched = tile.querySelectorAll(source.selector);
        for (var n = 0; n < matched.length; n += 1) {
          if (!nestedTile(matched[n], tile, config)) nodes.push(matched[n]);
        }
      } catch (error) {
        continue;
      }
      for (var i = 0; i < nodes.length; i += 1) {
        var marker = readMarker(nodes[i], source);
        if (marker.kind === "conflict") return marker;
        if (marker.kind !== "ok") continue;
        if (found && found !== marker.id) return { kind: "conflict" };
        found = marker.id;
      }
    }
    return found ? { kind: "ok", id: found } : { kind: "unidentified" };
  }

  function tileHost(block) {
    var links = root.SavedItemsTileLinks;
    return links && links.controls ? links.controls.get(block) || null : null;
  }

  function tilePrice(block, config) {
    var api = root.SavedItems;
    var tile = tileHost(block);
    if (!tile || !api) return null;
    var marker = null;
    try {
      if (tile.matches(config.priceSelector)) marker = tile;
      else {
        var found = tile.querySelectorAll(config.priceSelector);
        for (var i = 0; i < found.length; i += 1) {
          if (!nestedTile(found[i], tile, config)) {
            marker = found[i];
            break;
          }
        }
      }
    } catch (error) {
      return null;
    }
    if (!marker || marker.hasAttribute(config.priceMaxAttribute)) return null;
    var amount = marker.getAttribute(config.priceAmountAttribute);
    var currency = marker.getAttribute(config.priceCurrencyAttribute);
    if (!amount || !currency || /[-–—]|from|to/i.test(amount)) return null;
    return api.parsePrice({ amount: amount, currency: currency });
  }

  function classifySurface(tile, config) {
    var rules = config.surfaceRules || [];
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      if (!rule || !rule.selector || !validSurface(rule.value)) continue;
      var score = matchingSpecificity(tile, rule.selector);
      if (score < 0) continue;
      if (score >= bestScore) {
        best = rule.value;
        bestScore = score;
      }
    }
    return best || "tile";
  }

  function cleanName(value) {
    return value ? String(value).replace(/\s+/g, " ").trim() : "";
  }

  function productName(tile, config) {
    try {
      var marked = descendantMatch(tile, "[data-saved-items-name]", config);
      if (marked) {
        var fromMarker = cleanName(
          marked.getAttribute("data-saved-items-name") || marked.textContent,
        );
        if (fromMarker) return fromMarker;
      }
      var own = cleanName(tile.getAttribute("data-saved-items-name"));
      if (own) return own;
      var link = tile.matches("a[href]") ? tile : ownMatch(tile, "a[href]", config);
      if (link) {
        var fromLink = cleanName(link.textContent);
        if (fromLink) return fromLink;
      }
      if (config.tileNameSelector) {
        var named = ownMatch(tile, config.tileNameSelector, config);
        if (named) {
          return cleanName(named.getAttribute("data-saved-items-name") || named.textContent);
        }
      }
    } catch (error) {
      return "";
    }
    return "";
  }

  root.SavedItemsTilesConfig = {
    defaults: DEFAULTS,
    validSurface: validSurface,
    readConfig: readConfig,
    identifyProduct: identifyProduct,
    tilePrice: tilePrice,
    classifySurface: classifySurface,
    productName: productName,
    ownMatch: ownMatch,
    splitSelectors: splitSelectors,
  };
})(typeof window !== "undefined" ? window : global);
