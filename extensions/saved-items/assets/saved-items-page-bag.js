(function (root) {
  var api = root.SavedItems;
  var catalog = root.SavedItemsCatalog;
  var view = root.SavedItemsPageRender;
  var pageApi = root.SavedItemsPage;
  if (!api || !catalog || !view || !pageApi || typeof document === "undefined") {
    return;
  }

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

  function labels(page) {
    var template = page.querySelector("[data-saved-items-page-labels]");
    var rootNode = template ? template.content || template : page;
    function text(name) {
      var node = rootNode.querySelector("[data-label-" + name + "]");
      return node ? node.textContent : "";
    }
    return {
      choose: text("choose-size"),
      moved: text("moved"),
      soldOut: text("sold-out"),
      max: text("max"),
      full: text("full"),
      failed: text("bag-failed"),
    };
  }

  function setPageStatus(page, message) {
    var status = page.querySelector("[data-saved-items-page-status]");
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
  }

  function confirmedVariant(entry, item) {
    var select = entry.querySelector("[data-saved-items-size]");
    if (select) return select.value ? String(select.value) : "";
    return item && item.v ? String(item.v) : "";
  }

  function currentItem(state, storage, productId) {
    var items = state.signedIn
      ? pageApi.state.items
      : api.readGuestList(state.marketKey, storage);
    for (var i = 0; i < items.length; i += 1) {
      if (String(items[i].p) === String(productId)) return items[i];
    }
    return null;
  }

  function cartRoot() {
    return root.Shopify && root.Shopify.routes && root.Shopify.routes.root
      ? root.Shopify.routes.root
      : "/";
  }

  function refusalReason(payload) {
    var text = String(
      (payload && (payload.description || payload.message)) || "",
    ).toLowerCase();
    if (!text) return "";
    if (text.indexOf("already sold out") >= 0) return "soldOut";
    if (
      text.indexOf("maximum quantity of this item is already in your cart") >= 0 ||
      text.indexOf("can't add more") >= 0 ||
      text.indexOf("cannot add more") >= 0
    ) {
      return "max";
    }
    if (text.indexOf("lines must be less than or equal to 500") >= 0) {
      return "full";
    }
    return "";
  }

  function messageFor(strings, reason) {
    if (reason === "soldOut") return strings.soldOut;
    if (reason === "max") return strings.max;
    if (reason === "full") return strings.full;
    return strings.failed;
  }

  function postCart(path, body, timeoutMs) {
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
        return response.json().then(
          function (payload) {
            return { ok: response.ok, answered: true, payload: payload };
          },
          function () {
            return { ok: response.ok, answered: true, payload: null };
          },
        );
      })
      .then(
        function (result) {
          return done(result);
        },
        function (error) {
          return done(null, error);
        },
      );
  }

  function refreshEntry(page, item) {
    var config = {
      path: page.getAttribute("data-storefront-path"),
      country: page.getAttribute("data-country"),
      language: page.getAttribute("data-language"),
      batchSize: 1,
      timeoutMs: Number(page.getAttribute("data-timeout")) || 10000,
    };
    delete pageApi.state.details[item.p];
    catalog.loadProducts(config, [{ p: item.p, v: item.v }], function (batch) {
      for (var i = 0; i < batch.length; i += 1) {
        pageApi.state.details[batch[i].id] = batch[i];
      }
      if (pageApi.refresh) pageApi.refresh();
    });
  }

  function bind(page) {
    page.addEventListener("click", function (event) {
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-page-bag]")
          : null;
      if (!button) return;
      var state = readJson("[data-saved-items-state]");
      if (!state || !state.marketKey) return;
      var productId = button.getAttribute("data-product-id");
      var entry = button.closest("[data-saved-items-entry]");
      var item = currentItem(state, root.localStorage, productId);
      var strings = labels(page);
      if (!entry || !item || pending[productId]) return;
      var variantId = confirmedVariant(entry, item);
      if (!variantId) {
        setPageStatus(page, strings.choose);
        return;
      }
      pending[productId] = true;
      button.disabled = true;
      setPageStatus(page, "");
      postCart(cartRoot() + "cart/add.js", { id: variantId, quantity: 1 }, 10000)
        .then(function (result) {
          if (result.ok) {
            setPageStatus(page, strings.moved);
            return;
          }
          var reason = result.answered ? refusalReason(result.payload) : "";
          var message = messageFor(strings, reason);
          setPageStatus(page, message);
          if (reason === "soldOut") refreshEntry(page, item);
        })
        .catch(function () {
          setPageStatus(page, strings.failed);
        })
        .then(function () {
          delete pending[productId];
          button.disabled = false;
        });
    });
  }

  function start() {
    var page = document.querySelector("[data-saved-items-page]");
    if (page) bind(page);
  }

  root.SavedItemsPageBag = { bind: bind, start: start, refusalReason: refusalReason };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
