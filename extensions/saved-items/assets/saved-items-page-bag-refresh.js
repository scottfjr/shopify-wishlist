(function (root) {
  if (typeof document === "undefined") return;

  var refreshGen = 0;

  function cartRoot() {
    return root.Shopify && root.Shopify.routes && root.Shopify.routes.root
      ? root.Shopify.routes.root
      : "/";
  }

  function sectionIds(page) {
    return String(page.getAttribute("data-cart-sections") || "")
      .split(",")
      .map(function (id) {
        return id.replace(/^\s+|\s+$/g, "");
      })
      .filter(Boolean);
  }

  function renderer() {
    var drawer = document.querySelector("cart-drawer");
    if (drawer && typeof drawer.renderContents === "function") return drawer;
    var note = document.querySelector("cart-notification");
    if (note && typeof note.renderContents === "function") return note;
    return null;
  }

  function rendererIds(view) {
    if (!view || typeof view.getSectionsToRender !== "function") return [];
    return view.getSectionsToRender().map(function (section) {
      return section.id || section.section;
    }).filter(Boolean);
  }

  function sectionHtml(html, selector) {
    var parsed = new DOMParser().parseFromString(html, "text/html");
    var node = parsed.querySelector(selector);
    return node ? node.innerHTML : "";
  }

  function applyFallback(ids, payload, added) {
    for (var i = 0; i < ids.length; i += 1) {
      var id = ids[i];
      var html = payload[id];
      if (!html) continue;
      if (id === "cart-drawer") {
        var drawer = document.querySelector("#CartDrawer");
        var next = sectionHtml(html, "#CartDrawer");
        if (drawer && next) drawer.innerHTML = next;
        var host = document.querySelector("cart-drawer");
        var overlay = document.querySelector("#CartDrawer-Overlay");
        if (host) {
          host.classList.remove("is-empty");
          if (overlay && typeof host.close === "function") {
            overlay.addEventListener("click", host.close.bind(host));
          }
          if (typeof host.open === "function") host.open();
        }
        continue;
      }
      if (id === "cart-notification-product") {
        var key = root.SavedItems && root.SavedItems.cartKey(added && added.key);
        var line = key
          ? new DOMParser()
              .parseFromString(html, "text/html")
              .querySelector('[id="cart-notification-product-' + key + '"]')
          : null;
        var product = document.getElementById(id);
        if (product && line) product.innerHTML = line.innerHTML;
        continue;
      }
      var target = document.getElementById(id);
      if (!target) continue;
      var inner = sectionHtml(html, ".shopify-section") || sectionHtml(html, "#" + id);
      if (inner) target.innerHTML = inner;
    }
  }

  function refresh(page, added) {
    var ids = sectionIds(page);
    var view = renderer();
    var extra = rendererIds(view);
    for (var i = 0; i < extra.length; i += 1) {
      if (ids.indexOf(extra[i]) < 0) ids.push(extra[i]);
    }
    if (!ids.length || typeof root.fetch !== "function") return Promise.resolve();
    var gen = ++refreshGen;
    return root
      .fetch(cartRoot() + "?sections=" + ids.join(","), {
        credentials: "same-origin",
      })
      .then(function (response) {
        if (!response.ok) return null;
        return response.json();
      })
      .then(function (payload) {
        if (gen !== refreshGen) return;
        if (!payload || typeof payload !== "object") return;
        var state = {};
        if (added && typeof added === "object") {
          for (var key in added) {
            if (Object.prototype.hasOwnProperty.call(added, key)) state[key] = added[key];
          }
        }
        state.sections = payload;
        if (view) {
          if (
            view.tagName &&
            String(view.tagName).toLowerCase() === "cart-notification" &&
            !(root.SavedItems && root.SavedItems.cartKey(state.key))
          ) {
            return;
          }
          view.renderContents(state);
          if (
            !(
              view.tagName &&
              String(view.tagName).toLowerCase() === "cart-notification"
            )
          ) {
            var drawerHost = document.querySelector("cart-drawer");
            if (drawerHost && drawerHost.classList) {
              drawerHost.classList.remove("is-empty");
            }
          }
          return;
        }
        applyFallback(ids, payload, added);
      })
      .catch(function () {});
  }

  root.SavedItemsPageBagRefresh = { refresh: refresh };
})(typeof window !== "undefined" ? window : global);
