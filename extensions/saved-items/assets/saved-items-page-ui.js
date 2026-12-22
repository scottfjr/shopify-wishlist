(function (root) {
  var api = root.SavedItems;
  var catalog = root.SavedItemsCatalog;
  var view = root.SavedItemsPageRender;
  if (!api||!catalog||!view||typeof document==="undefined") return;

  var pageState = { items: [], details: {}, pending: {} };

  function readJson(selector) {
    var node = document.querySelector(selector);
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function sortItems(items) {
    return items.slice().sort(function (left, right) {
      return Date.parse(right.t || 0) - Date.parse(left.t || 0);
    });
  }

  function currentItems(state, storage) {
    if (state.signedIn) return pageState.items;
    if (!state.marketKey) return [];
    return sortItems(api.readGuestList(state.marketKey, storage));
  }

  function postProxy(state, path, body) {
    return fetch((state.proxyPath || "/apps/saved-items") + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (response) {
      if (!response.ok) throw new Error("proxy_failed");
      return response.json();
    });
  }

  function render(page, state, storage) {
    var items = currentItems(state, storage);
    view.render(page, items, pageState.details);
    var selects = page.querySelectorAll("[data-saved-items-size]");
    for (var i = 0; i < selects.length; i += 1) {
      var productId = selects[i].getAttribute("data-product-id");
      for (var j = 0; j < items.length; j += 1) {
        if (String(items[j].p) === String(productId)) {
          var wanted = items[j].v ? catalog.numericId(items[j].v) : "";
          var found = false;
          for (var k = 0; k < selects[i].options.length; k += 1) {
            if (selects[i].options[k].value === wanted) found = true;
          }
          selects[i].value = found ? wanted : "";
        }
      }
    }
  }

  function setStatus(page, message) {
    var status = page.querySelector("[data-saved-items-page-status]");
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || "";
  }

  function embedState() {
    var core = root.SavedItemsUICore;
    return (core && core.readState && core.readState()) || readJson("[data-saved-items-state]");
  }

  function bind(page) {
    var state = embedState();
    if (!state || !page) return;
    var storage = root.localStorage;
    if (state.signedIn) {
      pageState.items = sortItems(
        (state.items || []).map(function (item) {
          return {
            p: String(item.p),
            v: api.variantKey(item.v),
            t: item.t,
            pr: api.parsePrice(item.pr),
          };
        }),
      );
    }
    render(page, state, storage);

    var items = currentItems(state, storage);
    var catalogConfig = {
      path: page.getAttribute("data-storefront-path"),
      country: page.getAttribute("data-country"),
      language: page.getAttribute("data-language"),
      batchSize: 8,
      timeoutMs: +page.getAttribute("data-timeout") || 10000,
    };
    function loadDetails(list) {
      if (!list.length) return;
      catalog.loadProducts(catalogConfig, list, function (batch) {
        for (var i = 0; i < batch.length; i += 1) {
          pageState.details[batch[i].id] = batch[i];
        }
        render(page, state, storage);
      });
    }
    pageState.loadDetails = loadDetails;
    loadDetails(
      items.map(function (item) {
        return { p: item.p, v: item.v };
      }),
    );

    page.addEventListener("change", function (event) {
      var select = event.target;
      if (!select || !select.matches || !select.matches("[data-saved-items-size]")) return;
      var productId = select.getAttribute("data-product-id");
      var variantId = select.value;
      if (pageState.pending[productId]) return;
      pageState.pending[productId] = true;
      function done() {
        delete pageState.pending[productId];
      }
      if (!state.signedIn) {
        api.changeGuestVariant(state.marketKey, productId, variantId, storage);
        render(page, state, storage);
        done();
        return;
      }
      postProxy(state, "/size", {
        marketKey: state.marketKey,
        productId: String(productId),
        variantId: variantId,
        surface: "saved-page",
      })
        .then(function () {
          pageState.items = pageState.items.map(function (item) {
            return item.p === String(productId)
              ? { p: item.p, v: String(variantId), t: item.t, pr: item.pr }
              : item;
          });
          render(page, state, storage);
        })
        .catch(function () {
          setStatus(page, view.labels(page).failedWrite);
          render(page, state, storage);
        })
        .then(done, done);
    });

    page.addEventListener("click", function (event) {
      var retry =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-page-retry]")
          : null;
      if (retry) {
        var retryId = retry.getAttribute("data-product-id");
        var retryItem = null;
        var listed = currentItems(state, storage);
        for (var r = 0; r < listed.length; r += 1) {
          if (String(listed[r].p) === String(retryId)) retryItem = listed[r];
        }
        if (!retryItem || pageState.pending[retryId]) return;
        delete pageState.details[retryId];
        render(page, state, storage);
        loadDetails([{ p: retryItem.p, v: retryItem.v }]);
        return;
      }
      var button =
        event.target && event.target.closest
          ? event.target.closest("[data-saved-items-page-remove]")
          : null;
      if (!button) return;
      var productId = button.getAttribute("data-product-id");
      if (pageState.pending[productId]) return;
      pageState.pending[productId] = true;
      function finish() {
        delete pageState.pending[productId];
      }
      function syncEmbed(items, count) {
        var core = root.SavedItemsUICore;
        var live = core && core.readState ? core.readState() : state;
        if (!live) return;
        if (live.signedIn && items) live.items = items;
        if (typeof count === "number") live.count = count;
        else if (!live.signedIn) live.count = api.readGuestList(live.marketKey, storage).length;
        if (core && core.writeState) core.writeState(live);
        if (core && core.renderAll) core.renderAll(live, storage);
      }
      function applyRemove(result) {
        if (state.signedIn) {
          pageState.items = pageState.items.filter(function (item) {
            return item.p !== String(productId);
          });
          var nextItems = result && result.items ? result.items : pageState.items;
          var core = root.SavedItemsUICore;
          if (core && core.carryItems) nextItems = core.carryItems(pageState.items, nextItems);
          var nextCount = result && typeof result.count === "number" ? result.count : pageState.items.length;
          syncEmbed(nextItems, nextCount);
          if (core && core.noteRemoval) core.noteRemoval(state, productId);
        } else {
          syncEmbed(null, api.readGuestList(state.marketKey, storage).length);
        }
        delete pageState.details[productId];
        render(page, state, storage);
      }
      if (!state.signedIn) {
        api.removeGuestItem(state.marketKey, productId, storage);
        applyRemove();
        finish();
        return;
      }
      postProxy(state, "/remove", {
        marketKey: state.marketKey,
        productId: String(productId),
        surface: "saved-page",
      })
        .then(applyRemove)
        .catch(function () {
          setStatus(page, view.labels(page).failedWrite);
        })
        .then(finish, finish);
    });
  }

  function start() {
    var page = document.querySelector("[data-saved-items-page]");
    var core = root.SavedItemsUICore;
    if (!page) return;
    if ((document.querySelector("[data-saved-items-embed]") && !(core && core.readState)) || !embedState())
      return setTimeout(start, 20);
    bind(page);
  }

  function refresh(event) {
    if (event && event.persisted !== true) return;
    var core = root.SavedItemsUICore;
    if (core && core.refreshState) core.refreshState();
    var state = embedState();
    if (state) applyConfirmedList(state.signedIn ? state.items || [] : null);
  }

  function heldItem(productId) {
    for (var i = 0; i < pageState.items.length; i += 1) {
      if (pageState.items[i].p === String(productId)) return pageState.items[i];
    }
    return null;
  }

  function applyConfirmedList(items) {
    var page = document.querySelector("[data-saved-items-page]");
    var state = embedState();
    if (!page || !state) return;
    var source = state.signedIn
      ? items || []
      : api.readGuestList(state.marketKey, root.localStorage);
    pageState.items = sortItems(
      source.map(function (item) {
        var held = heldItem(item.p);
        return {
          p: String(item.p),
          v: "v" in item ? api.variantKey(item.v) : held ? held.v : null,
          t: "t" in item ? item.t : (held && held.t) || new Date().toISOString(),
          pr: "pr" in item ? api.parsePrice(item.pr) : held ? held.pr : null,
        };
      }),
    );
    render(page, state, root.localStorage);
    if (pageState.loadDetails) {
      pageState.loadDetails(
        pageState.items.map(function (item) {
          return { p: item.p, v: item.v };
        }),
      );
    }
  }

  root.SavedItemsPage = {
    bind: bind,
    start: start,
    state: pageState,
    refresh: refresh,
    applyMergedItems: applyConfirmedList,
    applyConfirmedList: applyConfirmedList
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
  root.addEventListener("pageshow", refresh);
})(typeof window !== "undefined" ? window : global)
