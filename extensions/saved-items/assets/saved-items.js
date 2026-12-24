(function (root) {
  var STORAGE_PREFIX = "saved_items_";
  var SYSTEM_MAX = 500;

  function storageKey(marketKey) {
    return STORAGE_PREFIX + marketKey;
  }

  function normaliseSavedAt(value) {
    var ms = Date.parse(value);
    if (isNaN(ms)) {
      throw new Error("bad date");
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

  function scalarId(value) {
    if (typeof value === "number") {
      if (!isFinite(value) || Math.floor(value) !== value || value < 1) return null;
      return String(value);
    }
    if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) return value;
    return null;
  }

  function cartKey(value) {
    if (typeof value !== "string" || !/\S/.test(value)) return null;
    return value;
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

  function usableLimit(limit) {
    return typeof limit === "number" &&
      limit >= 1 &&
      limit <= SYSTEM_MAX &&
      limit === Math.floor(limit)
      ? limit
      : 0;
  }

  function addGuestItem(marketKey, item, limit, storage) {
    var cap = usableLimit(limit);
    if (!cap) {
      return { list: readGuestList(marketKey, storage), removed: null, refused: true };
    }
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

  function changeGuestVariant(marketKey, productId, variantId, storage, price) {
    var items = readGuestList(marketKey, storage).map(copyItem);
    var wanted = String(productId);
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].p === wanted) {
        items[i].v = variantKey(variantId);
        items[i].pr = parsePrice(price);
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

  function postCatalog(path, body, timeoutMs) {
    var controller =
      typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, timeoutMs || 10000)
      : null;
    function done(value, error) {
      if (timer) clearTimeout(timer);
      if (error) throw error;
      return value;
    }
    return root
      .fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      })
      .then(function (response) {
        if (!response.ok) throw new Error("catalog_http");
        return response.json();
      })
      .then(
        function (payload) {
          return done(payload);
        },
        function (error) {
          return done(null, error);
        },
      );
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
    scalarId: scalarId,
    cartKey: cartKey,
    confirmOrRevert: confirmOrRevert,
    shouldContactProxy: shouldContactProxy,
    postCatalog: postCatalog,
    labelRoot: labelRoot,
  };

  if (typeof module === "object" && module.exports) {
    require("./saved-items-form.js").attach(api);
    module.exports = api;
  }
  root.SavedItems = api;

  if (typeof document === "undefined") return;

  function loadScript(src, attr) {
    if (document.querySelector("script[" + attr + "]")) return;
    var script = document.createElement("script");
    script.src = src;
    script.setAttribute(attr, "");
    document.head.appendChild(script);
  }

  function whenReady(test, done) {
    if (test()) {
      done();
      return;
    }
    setTimeout(function () {
      whenReady(test, done);
    }, 20);
  }

  var current = document.currentScript;
  var src = current && current.src;
  if (!src) {
    var tagged = document.querySelector('script[src*="saved-items.js"]');
    src = tagged && tagged.src;
  }
  if (!src) return;
  function load(file, attr) {
    loadScript(src.replace("saved-items.js", file), attr);
  }
  if (!api.productForm) load("saved-items-form.js", "data-saved-items-form");
  whenReady(
    function () {
      return Boolean(api.productForm);
    },
    function () {
      load("saved-items-confirm.js", "data-saved-items-confirm");
      whenReady(
        function () {
          return Boolean(root.SavedItemsConfirm);
        },
        function () {
          load("saved-items-ui-core.js", "data-saved-items-ui-core");
        },
      );
      whenReady(
        function () {
          return Boolean(root.SavedItemsUICore);
        },
        function () {
          load("saved-items-ui.js", "data-saved-items-ui");
          whenReady(
            function () {
              return Boolean(root.SavedItemsUI);
            },
            function () {
              load("saved-items-merge.js", "data-saved-items-merge");
              load("saved-items-tiles-config.js", "data-saved-items-tiles-config");
              whenReady(
                function () {
                  return Boolean(root.SavedItemsTilesConfig);
                },
                function () {
                  load("saved-items-tiles-dom.js", "data-saved-items-tiles-dom");
                  whenReady(
                    function () {
                      return Boolean(root.SavedItemsTilesDom);
                    },
                    function () {
                      load("saved-items-tiles.js", "data-saved-items-tiles");
                    },
                  );
                },
              );
            },
          );
        },
      );
    },
  );
})(typeof window !== "undefined" ? window : global);
