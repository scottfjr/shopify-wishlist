(function (root) {
  if (typeof document === "undefined") return;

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

  function sectionHtml(html, selector) {
    var parsed = new DOMParser().parseFromString(html, "text/html");
    var node = parsed.querySelector(selector);
    return node ? node.innerHTML : "";
  }

  function applySection(id, html) {
    if (!html) return;
    if (id === "cart-drawer") {
      var drawer = document.querySelector("#CartDrawer");
      var next = sectionHtml(html, "#CartDrawer");
      if (drawer && next) drawer.innerHTML = next;
      var host = document.querySelector("cart-drawer");
      if (host) {
        host.classList.remove("is-empty");
        if (typeof host.open === "function") host.open();
      }
      return;
    }
    var target = document.getElementById(id);
    if (!target) return;
    var inner = sectionHtml(html, ".shopify-section") || sectionHtml(html, "#" + id);
    if (inner) target.innerHTML = inner;
  }

  function refresh(page) {
    var ids = sectionIds(page);
    if (!ids.length || typeof root.fetch !== "function") return Promise.resolve();
    return root
      .fetch(cartRoot() + "?sections=" + ids.join(","), {
        credentials: "same-origin",
      })
      .then(function (response) {
        if (!response.ok) return null;
        return response.json();
      })
      .then(function (payload) {
        if (!payload || typeof payload !== "object") return;
        for (var i = 0; i < ids.length; i += 1) {
          applySection(ids[i], payload[ids[i]]);
        }
        var note = document.querySelector("cart-notification");
        if (note && typeof note.open === "function") note.open();
      })
      .catch(function () {});
  }

  root.SavedItemsPageBagRefresh = { refresh: refresh };
})(typeof window !== "undefined" ? window : global);
