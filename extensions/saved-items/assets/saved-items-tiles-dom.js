(function (root) {
  var api = root.SavedItems;
  var cfgApi = root.SavedItemsTilesConfig;
  var core = root.SavedItemsUICore;
  if (!api || !cfgApi) return;

  function controlMarkup(productId, name, surface, saved, strings) {
    var wrap = document.createElement("div");
    wrap.className = "saved-items-block saved-items-block--tile";
    wrap.setAttribute("data-saved-items-block", "");
    wrap.setAttribute("data-product-id", productId);
    wrap.setAttribute("data-surface", surface);
    if (name) wrap.setAttribute("data-product-name", name);
    var button = document.createElement("button");
    button.type = "button";
    button.className = "saved-items-block__button";
    button.setAttribute("data-saved-items-toggle", "");
    button.setAttribute("aria-pressed", saved ? "true" : "false");
    var label = document.createElement("span");
    label.setAttribute("data-saved-items-label", "");
    label.textContent = saved ? strings.saved || "Saved" : strings.save || "Save";
    button.appendChild(label);
    wrap.appendChild(button);
    return wrap;
  }

  function enclosingLink(node) {
    return node && node.closest ? node.closest("a") : null;
  }

  function placeControl(tile, control, placeholder) {
    if (placeholder && !enclosingLink(placeholder) && !enclosingLink(tile)) {
      placeholder.appendChild(control);
      return;
    }
    var anchor = tile.matches && tile.matches("a") ? tile : enclosingLink(tile);
    if (anchor && anchor.parentNode) {
      anchor.parentNode.insertBefore(control, anchor.nextSibling);
      return;
    }
    var style = tile.ownerDocument.defaultView
      ? tile.ownerDocument.defaultView.getComputedStyle(tile)
      : null;
    if (!style || style.position === "static") tile.style.position = "relative";
    control.classList.add("saved-items-block--overlay");
    tile.appendChild(control);
  }

  function uniqueQuickViewProduct(modal, config) {
    var found = "";
    var nodes;
    try {
      nodes = modal.querySelectorAll(config.quickViewProductIdSelector);
    } catch (error) {
      nodes = [];
    }
    var self = modal.getAttribute(config.quickViewProductIdAttribute);
    if (self && /^[1-9][0-9]*$/.test(self)) found = self;
    for (var i = 0; i < nodes.length; i += 1) {
      var value = nodes[i].getAttribute(config.quickViewProductIdAttribute) || "";
      if (!value) continue;
      if (!/^[1-9][0-9]*$/.test(value)) return { kind: "conflict" };
      if (found && found !== value) return { kind: "conflict" };
      found = value;
    }
    if (!found) {
      try {
        var fields = modal.querySelectorAll(config.formProductIdSelector);
        for (var f = 0; f < fields.length; f += 1) {
          var id = fields[f].value ? String(fields[f].value) : "";
          if (!id) continue;
          if (found && found !== id) return { kind: "conflict" };
          found = id;
        }
      } catch (error) {
        return { kind: "conflict" };
      }
    }
    return found ? { kind: "ok", id: found } : { kind: "unidentified" };
  }

  function bindQuickViewBlock(block, identity, config) {
    block.setAttribute("data-surface", "quickview");
    block.setAttribute("data-product-id", identity.id);
    block.setAttribute("data-product-id-selector", config.formProductIdSelector);
    block.setAttribute("data-variant-input-selector", config.variantInputSelector);
    block.removeAttribute("data-tile");
  }

  function attachQuickView(modal, state, storage, config, items) {
    modal.setAttribute("data-saved-items-quickview-root", "");
    var identity = uniqueQuickViewProduct(modal, config);
    var generated = modal.querySelector("[data-saved-items-quickview-control]");
    var existing = null;
    var blocks = modal.querySelectorAll("[data-saved-items-block]");
    for (var i = 0; i < blocks.length; i += 1) {
      if (!blocks[i].hasAttribute("data-saved-items-quickview-control")) {
        existing = blocks[i];
        break;
      }
    }
    if (identity.kind !== "ok") {
      if (generated) generated.parentNode.removeChild(generated);
      if (existing) {
        existing.setAttribute("data-surface", "quickview");
        existing.setAttribute("data-saved-items-quickview-bound", "");
      }
      return false;
    }
    var name = productName(modal, config);
    if (existing) {
      if (generated) generated.parentNode.removeChild(generated);
      bindQuickViewBlock(existing, identity, config);
      existing.setAttribute("data-saved-items-quickview-bound", "");
      if (name) existing.setAttribute("data-product-name", name);
      else existing.removeAttribute("data-product-name");
      if (core && state) core.renderBlock(existing, state, storage);
      return false;
    }
    if (generated && generated.getAttribute("data-product-id") === identity.id) {
      bindQuickViewBlock(generated, identity, config);
      generated.setAttribute("data-saved-items-quickview-control", "");
      if (name) generated.setAttribute("data-product-name", name);
      else generated.removeAttribute("data-product-name");
      if (core && state) core.renderBlock(generated, state, storage);
      return false;
    }
    if (generated) generated.parentNode.removeChild(generated);
    var strings = (state && state.strings) || {};
    var saved = api.hasProduct(items, identity.id);
    var control = controlMarkup(identity.id, name, "quickview", saved, strings);
    control.setAttribute("data-saved-items-quickview-control", "");
    bindQuickViewBlock(control, identity, config);
    var host = modal.querySelector("product-info") || modal;
    host.appendChild(control);
    if (core && state) core.renderBlock(control, state, storage);
    return true;
  }

  function cleanName(value) {
    return value ? String(value).replace(/\s+/g, " ").trim() : "";
  }

  function productName(tile, config) {
    try {
      var marked = cfgApi.descendantMatch(tile, "[data-saved-items-name]", config);
      if (marked) {
        var fromMarker = cleanName(
          marked.getAttribute("data-saved-items-name") || marked.textContent,
        );
        if (fromMarker) return fromMarker;
      }
      var own = cleanName(tile.getAttribute("data-saved-items-name"));
      if (own) return own;
      var link = tile.matches("a[href]") ? tile : cfgApi.ownMatch(tile, "a[href]", config);
      if (link) {
        var fromLink = cleanName(link.textContent);
        if (fromLink) return fromLink;
      }
      if (config.tileNameSelector) {
        var named = cfgApi.ownMatch(tile, config.tileNameSelector, config);
        if (named) {
          return cleanName(named.getAttribute("data-saved-items-name") || named.textContent);
        }
      }
    } catch (error) {
      return "";
    }
    return "";
  }

  root.SavedItemsTilesDom = {
    controlMarkup: controlMarkup,
    placeControl: placeControl,
    attachQuickView: attachQuickView,
    productName: productName,
  };
})(typeof window !== "undefined" ? window : global);
