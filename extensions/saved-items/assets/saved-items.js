(function (root) {
  var STORAGE_PREFIX = "saved_items_";
  var SYSTEM_MAX = 500;

  function storageKey(marketKey) {
    return STORAGE_PREFIX + marketKey;
  }

  function normaliseSavedAt(value) {
    var ms = Date.parse(value);
    if (isNaN(ms)) {
      throw new Error("saved-items date is not a valid date/time");
    }
    return new Date(ms).toISOString();
  }

  function savedAtMs(value) {
    return Date.parse(normaliseSavedAt(value));
  }

  function newestFirst(items) {
    return items.slice().sort(function (left, right) {
      return savedAtMs(right.t) - savedAtMs(left.t);
    });
  }

  function oldestIndex(items) {
    var index = 0;
    for (var i = 1; i < items.length; i += 1) {
      if (savedAtMs(items[i].t) < savedAtMs(items[index].t)) {
        index = i;
      }
    }
    return index;
  }

  function variantKey(value) {
    return value == null || value === "" ? null : String(value);
  }

  function parsePrice(value) {
    if (!value || typeof value !== "object") return null;
    var amount =
      typeof value.amount === "number" ? String(value.amount) : value.amount;
    var currency = value.currency || value.currencyCode;
    if (typeof amount !== "string" || !/^\d+(\.\d+)?$/.test(amount)) return null;
    if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
    return { amount: amount, currency: currency };
  }

  function copyItem(item) {
    return {
      p: String(item.p),
      v: variantKey(item.v),
      t: item.t,
      i: item.i == null ? null : item.i,
      s: item.s || "storefront",
      w: item.w || "pdp",
      pr: parsePrice(item.pr),
    };
  }

  function readGuestList(marketKey, storage) {
    var raw = storage.getItem(storageKey(marketKey));
    if (!raw) return [];
    var parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return newestFirst(parsed);
  }

  function writeGuestList(marketKey, items, storage) {
    storage.setItem(
      storageKey(marketKey),
      JSON.stringify(
        items.map(function (item) {
          var saved = copyItem(item);
          saved.t = normaliseSavedAt(item.t);
          return saved;
        }),
      ),
    );
  }

  function addGuestItem(marketKey, item, limit, storage) {
    var items = readGuestList(marketKey, storage).map(copyItem);
    var saved = copyItem({
      p: item.p,
      v: item.v,
      t: normaliseSavedAt(item.t),
      i: null,
      s: "storefront",
      w: item.w || "pdp",
      pr: parsePrice(item.pr),
    });
    var sameVariant = -1;
    var sameProduct = -1;
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].p === saved.p && items[i].v === saved.v) sameVariant = i;
      if (items[i].p === saved.p) sameProduct = i;
    }
    if (sameVariant >= 0 || sameProduct >= 0) {
      items[sameVariant >= 0 ? sameVariant : sameProduct] = saved;
      writeGuestList(marketKey, items, storage);
      return { list: newestFirst(items), removed: null };
    }
    var removed = null;
    var cap = Math.min(limit || 250, SYSTEM_MAX);
    if (items.length >= cap) {
      var index = oldestIndex(items);
      removed = items[index];
      items.splice(index, 1);
    }
    items.push(saved);
    writeGuestList(marketKey, items, storage);
    return { list: newestFirst(items), removed: removed };
  }

  function removeGuestItem(marketKey, productId, storage) {
    var items = readGuestList(marketKey, storage).filter(function (entry) {
      return String(entry.p) !== String(productId);
    });
    writeGuestList(marketKey, items, storage);
    return newestFirst(items);
  }

  function changeGuestVariant(marketKey, productId, variantId, storage) {
    var items = readGuestList(marketKey, storage).map(copyItem);
    var wanted = String(productId);
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].p === wanted) {
        items[i].v = variantKey(variantId);
      }
    }
    writeGuestList(marketKey, items, storage);
    return newestFirst(items);
  }

  function hasProduct(items, productId) {
    for (var i = 0; i < items.length; i += 1) {
      if (String(items[i].p) === String(productId)) return true;
    }
    return false;
  }

  function idsOnly(items) {
    return items.map(function (item) {
      return { p: String(item.p), v: variantKey(item.v) };
    });
  }

  function isSaved(items, productId, variantId) {
    var wanted = variantKey(variantId);
    for (var i = 0; i < items.length; i += 1) {
      if (
        String(items[i].p) === String(productId) &&
        variantKey(items[i].v) === wanted
      ) {
        return true;
      }
    }
    return false;
  }

  function confirmOrRevert(previousSaved, succeeded) {
    return succeeded ? !previousSaved : previousSaved;
  }

  function shouldContactProxy(signedIn) {
    return Boolean(signedIn);
  }

  function productFormChoice(block) {
    if (!block || !block.closest) return { form: null, ambiguous: false };
    var nested = block.closest("form");
    if (nested) return { form: nested, ambiguous: false };
    var selector =
      block.getAttribute("data-variant-input-selector") || '[name="id"]';
    var productId = String(block.getAttribute("data-product-id") || "");
    // App blocks sit in .shopify-block, which does not contain the product form.
    var scope =
      block.closest("product-info") ||
      block.closest(".shopify-section, .product, [data-section-id]") ||
      block.parentElement;
    if (!scope || !scope.querySelectorAll) return { form: null, ambiguous: false };
    var forms = scope.querySelectorAll("form");
    var matched = [];
    var matchedCart = [];
    var plain = [];
    var plainCart = [];
    for (var i = 0; i < forms.length; i += 1) {
      var form = forms[i];
      if (!form.querySelector(selector)) continue;
      var marker =
        block.getAttribute("data-product-id-selector") || '[name="product-id"]';
      var owner = null;
      try {
        owner = form.querySelector(marker);
      } catch (error) {
        owner = null;
      }
      var ownerId = owner && owner.value ? String(owner.value) : "";
      var cart = form.getAttribute("data-type") === "add-to-cart-form";
      if (ownerId) {
        if (ownerId !== productId) continue;
        matched.push(form);
        if (cart) matchedCart.push(form);
        continue;
      }
      plain.push(form);
      if (cart) plainCart.push(form);
    }
    if (matched.length === 1) return { form: matched[0], ambiguous: false };
    if (matchedCart.length === 1) return { form: matchedCart[0], ambiguous: false };
    if (matched.length > 1) return { form: null, ambiguous: true };
    if (plainCart.length === 1) return { form: plainCart[0], ambiguous: false };
    if (plain.length === 1) return { form: plain[0], ambiguous: false };
    return { form: null, ambiguous: plain.length > 1 };
  }

  function productForm(block) {
    var choice = productFormChoice(block);
    return choice.ambiguous ? null : choice.form;
  }

  function logAmbiguousSave(productId, reason) {
    console.log(
      JSON.stringify({
        level: "info",
        message: "saved_items_ambiguous_size",
        productId: String(productId),
        reason: reason,
        at: new Date().toISOString(),
      }),
    );
  }

  function postCatalog(path, body, timeoutMs) {
    function once() {
      var controller =
        typeof AbortController === "function" ? new AbortController() : null;
      var timer = controller
        ? setTimeout(function () {
            controller.abort();
          }, timeoutMs || 10000)
        : null;
      return root.fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      }).then(
        function (response) {
          if (timer) clearTimeout(timer);
          if (!response.ok) throw new Error("catalog_http");
          return response.json();
        },
        function (error) {
          if (timer) clearTimeout(timer);
          throw error;
        },
      );
    }
    return once().catch(function () {
      return once();
    });
  }

  function labelRoot(block) {
    var template = block.querySelector("[data-saved-items-labels]");
    if (!template) return null;
    return template.content || template;
  }

  var api = {
    storageKey: storageKey,
    normaliseSavedAt: normaliseSavedAt,
    readGuestList: readGuestList,
    addGuestItem: addGuestItem,
    removeGuestItem: removeGuestItem,
    changeGuestVariant: changeGuestVariant,
    hasProduct: hasProduct,
    parsePrice: parsePrice,
    idsOnly: idsOnly,
    isSaved: isSaved,
    variantKey: variantKey,
    confirmOrRevert: confirmOrRevert,
    shouldContactProxy: shouldContactProxy,
    productForm: productForm,
    productFormChoice: productFormChoice,
    logAmbiguousSave: logAmbiguousSave,
    postCatalog: postCatalog,
    labelRoot: labelRoot,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.SavedItems = api;

  if (typeof document === "undefined") return;

  // App blocks can declare only one schema javascript file, and that file
  // must stay under Shopify's 10,000 B AssetSizeAppBlockJavaScript limit.
  var current = document.currentScript;
  var src = current && current.src;
  if (!src) {
    var tagged = document.querySelector('script[src*="saved-items.js"]');
    src = tagged && tagged.src;
  }
  if (!src || document.querySelector("script[data-saved-items-ui]")) return;
  var ui = document.createElement("script");
  ui.src = src.replace(/saved-items\.js/, "saved-items-ui.js");
  ui.setAttribute("data-saved-items-ui", "");
  document.head.appendChild(ui);
})(typeof window !== "undefined" ? window : global);
