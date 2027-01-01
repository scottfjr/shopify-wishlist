(function (root) {
  var SURFACE = "bag drawer";
  var placing = false;
  var gen = 0;
  var observer = null;
  var bound = false;
  function api() { return root.SavedItems; }
  function ui() { return root.SavedItemsUICore; }
  function state() { return ui() && ui().readState && ui().readState(); }
  function drawer() { return document.querySelector("cart-drawer"); }
  function own(node) {
    return node && node.nodeType === 1 && node.hasAttribute("data-saved-items-drawer-save");
  }
  function inOwn(node) {
    while (node) { if (own(node)) return true; node = node.parentNode; }
    return false;
  }
  function foreign(records) {
    for (var i = 0; i < records.length; i += 1) {
      if (inOwn(records[i].target)) continue;
      var nodes = [].slice.call(records[i].addedNodes).concat([].slice.call(records[i].removedNodes));
      for (var n = 0; n < nodes.length; n += 1) if (!inOwn(nodes[n])) return true;
    }
    return false;
  }
  function rowsOf(host) {
    if (!host || !host.querySelector) return null;
    var scope = host.querySelector("#CartDrawer") || host;
    var rows;
    try { rows = scope.querySelectorAll("tr.cart-item"); }
    catch (e) { return null; }
    if (!rows.length) return [];
    var seen = {};
    var list = [];
    for (var i = 0; i < rows.length; i += 1) {
      var marker = rows[i].querySelector("[data-index]");
      var index = marker ? parseInt(marker.getAttribute("data-index"), 10) : 0;
      if (!index || seen[index]) return null;
      seen[index] = 1;
      list.push({ row: rows[i], index: index });
    }
    for (var n = 1; n <= list.length; n += 1) if (!seen[n]) return null;
    return list;
  }
  function linesOf(cart) {
    if (!cart || !Array.isArray(cart.items)) return null;
    var lines = [];
    for (var i = 0; i < cart.items.length; i += 1) {
      var item = cart.items[i] || {};
      var p = api().scalarId(item.product_id);
      var v = api().scalarId(item.variant_id || item.id);
      if (!p || !v) return null;
      var cents = item.final_price;
      var price = typeof cents === "number" && cents >= 0 && cents === Math.floor(cents) ? api().parsePrice({ amount: String(cents / 100), currency: cart.currency }) : null;
      lines.push({ p: p, v: v, price: price });
    }
    return lines;
  }
  function clear(host) {
    var nodes = (host || document).querySelectorAll("[data-saved-items-drawer-save]");
    for (var i = 0; i < nodes.length; i += 1) if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
  }
  function paint(block, live, on) {
    if (on == null) on = api().hasProduct(ui().currentItems(live, root.localStorage), block.getAttribute("data-product-id"));
    var s = live.strings || {};
    var t = on ? s.saved : s.save;
    var b = block.querySelector("button");
    var l = block.querySelector("[data-saved-items-label]");
    if (b) b.setAttribute("aria-pressed", on ? "true" : "false");
    if (l && t) l.textContent = t;
  }
  function place(host, rows, lines, live) {
    placing = true;
    var keep = [];
    for (var i = 0; i < rows.length; i += 1) {
      var line = lines[rows[i].index - 1];
      var hintNode = rows[i].row.querySelector("[data-quantity-variant-id]");
      var hint = api().scalarId(hintNode && hintNode.getAttribute("data-quantity-variant-id"));
      if (!line || (hint && hint !== line.v)) { placing = false; clear(host); return; }
      var mount = rows[i].row.querySelector(".cart-item__quantity") || rows[i].row;
      var block = rows[i].row.querySelector("[data-saved-items-drawer-save]");
      if (!block) {
        block = document.createElement("div");
        block.className = "saved-items-drawer-save";
        block.setAttribute("data-saved-items-drawer-save", "");
        block.innerHTML = '<button type="button" class="saved-items-block__button" data-saved-items-drawer-toggle aria-pressed="false"><span data-saved-items-label></span></button>';
        mount.appendChild(block);
      }
      block.setAttribute("data-product-id", line.p);
      block.setAttribute("data-variant-id", line.v);
      if (line.price) {
        block.setAttribute("data-price-amount", line.price.amount);
        block.setAttribute("data-price-currency", line.price.currency);
      }
      paint(block, live);
      keep.push(block);
    }
    var extras = host.querySelectorAll("[data-saved-items-drawer-save]");
    for (var e = 0; e < extras.length; e += 1) {
      if (keep.indexOf(extras[e]) < 0 && extras[e].parentNode) extras[e].parentNode.removeChild(extras[e]);
    }
    placing = false;
  }
  function refresh() {
    var host = drawer();
    var live = state();
    if (!host) return;
    if (!live || live.savingAvailable === false || !live.marketKey) { clear(host); return; }
    var rows = rowsOf(host);
    if (!rows || !rows.length) { clear(host); return; }
    var ticket = (gen += 1);
    var path = (root.Shopify && root.Shopify.routes && root.Shopify.routes.root) || "/";
    root.fetch(path + "cart.js")
      .then(function (res) { if (!res.ok) throw new Error("cart"); return res.json(); })
      .then(function (cart) {
        if (ticket !== gen) return;
        host = drawer() || host;
        live = state() || live;
        if (!live || live.savingAvailable === false) { clear(host); return; }
        rows = rowsOf(host);
        var lines = linesOf(cart);
        if (!rows || !lines || lines.length !== rows.length) { clear(host); return; }
        place(host, rows, lines, live);
      })
      .catch(function () { if (ticket === gen) clear(drawer() || host); });
  }
  function priceOf(block) {
    return api().parsePrice({ amount: block.getAttribute("data-price-amount"), currency: block.getAttribute("data-price-currency") });
  }
  function finish(block) {
    if (!block || !block.parentNode) return;
    block.removeAttribute("data-pending");
    var button = block.querySelector("button");
    if (button) button.removeAttribute("aria-disabled");
  }
  function tell(live, wasSaved, removed) {
    var s = live.strings || {};
    if (removed) ui().announce(ui().interpolate(s.removedOldest, removed.p));
    else ui().announce(wasSaved ? s.removedAnnounce : s.savedAnnounce);
  }
  function bind() {
    if (bound) return;
    bound = true;
    document.addEventListener("click", function (event) {
      var button = event.target && event.target.closest ? event.target.closest("[data-saved-items-drawer-toggle]") : null;
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      var block = button.closest("[data-saved-items-drawer-save]");
      var live = state();
      if (!block || !live || !live.savingAvailable || !live.marketKey) return;
      if (block.getAttribute("data-pending") === "true") return;
      var productId = block.getAttribute("data-product-id");
      var variantId = block.getAttribute("data-variant-id");
      if (!productId || !variantId) return;
      var wasSaved = api().hasProduct(ui().currentItems(live, root.localStorage), productId);
      var strings = live.strings || {};
      var price = wasSaved ? null : priceOf(block);
      block.setAttribute("data-pending", "true");
      button.setAttribute("aria-disabled", "true");
      paint(block, live, !wasSaved);
      if (!api().shouldContactProxy(live.signedIn)) {
        try {
          var result = wasSaved
            ? (api().removeGuestItem(live.marketKey, productId, root.localStorage), { removed: null })
            : api().addGuestItem(live.marketKey, {
                p: productId, v: variantId, t: new Date().toISOString(), w: SURFACE, pr: price,
              }, live.limit, root.localStorage);
          live.count = api().readGuestList(live.marketKey, root.localStorage).length;
          ui().writeState(live);
          ui().renderAll(live, root.localStorage);
          refresh();
          if (result.refused) ui().announce(strings.failed);
          else tell(live, wasSaved, result.removed);
        } catch (err) {
          paint(block, live);
          ui().announce(strings.failed);
        }
        finish(block);
        return;
      }
      ui().postProxy(live, wasSaved ? "/remove" : "/save", {
        marketKey: live.marketKey,
        productId: String(productId),
        variantId: wasSaved ? null : variantId,
        surface: SURFACE,
        priceWhenSaved: price,
      }).then(function (result) {
        var previous = (live.items || []).slice();
        var held = previous.filter(function (item) { return !wasSaved || String(item.p) !== String(productId); });
        if (!wasSaved) {
          held.push({ p: String(productId), v: variantId, t: new Date().toISOString(), pr: price, w: SURFACE });
        }
        live.items = ui().paintHeld(held, result.items || []);
        if (result.removed) live.items = live.items.filter(function (item) { return String(item.p) !== String(result.removed.p); });
        live.count = live.items.length;
        ui().writeState(live);
        if (wasSaved) ui().noteRemoval(live, productId);
        else ui().noteAddition(live, held[held.length - 1], previous, result.removed && result.removed.p);
        ui().renderAll(live, root.localStorage);
        refresh();
        tell(live, wasSaved, result.removed);
      }).catch(function () {
        paint(block, live);
        ui().announce(strings.failed);
      }).then(function () { finish(block); });
    }, true);
  }
  function start() {
    var host = drawer();
    if (!host) return;
    bind();
    if (!observer && root.MutationObserver) {
      observer = new root.MutationObserver(function (records) {
        if (!placing && foreign(records)) refresh();
      });
      observer.observe(host, { childList: true, subtree: true });
    }
    refresh();
  }
  function ready() {
    if (api() && ui() && state()) start();
    else setTimeout(ready, 20);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
  else ready();
})(typeof window !== "undefined" ? window : global);
