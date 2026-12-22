(function (root) {
  var api = root.SavedItems;
  var cfgApi = root.SavedItemsTilesConfig;
  var core = root.SavedItemsUICore;
  if (!api || !cfgApi || typeof document === "undefined") return;

  var config = cfgApi.readConfig();
  var scanCount = 0;
  var placing = false;
  var diagnostics = {
    tilesProcessed: 0,
    controlsAttached: 0,
    skipped: { unidentified: 0, conflict: 0 },
  };

  function writeDiagnostics() {
    var node = document.querySelector("[data-saved-items-diagnostics]");
    if (!node) {
      node = document.createElement("script");
      node.type = "application/json";
      node.setAttribute("data-saved-items-diagnostics", "");
      document.body.appendChild(node);
    }
    node.textContent = JSON.stringify(diagnostics);
    root.SavedItemsDiagnostics = diagnostics;
  }

  function ownNode(node) {
    return (
      node &&
      node.nodeType === 1 &&
      (node.hasAttribute("data-saved-items-block") ||
        node.hasAttribute("data-saved-items-live") ||
        node.hasAttribute("data-saved-items-diagnostics") ||
        node.hasAttribute("data-saved-items-tile-control"))
    );
  }

  function inOwnControl(node) {
    var current = node;
    while (current) {
      if (ownNode(current)) return true;
      current = current.parentNode;
    }
    return false;
  }

  function externalChange(records) {
    for (var i = 0; i < records.length; i += 1) {
      var record = records[i];
      if (inOwnControl(record.target)) continue;
      var nodes = [];
      var a;
      for (a = 0; a < record.addedNodes.length; a += 1) nodes.push(record.addedNodes[a]);
      for (a = 0; a < record.removedNodes.length; a += 1) nodes.push(record.removedNodes[a]);
      for (a = 0; a < nodes.length; a += 1) {
        if (nodes[a] && nodes[a].nodeType === 1 && !inOwnControl(nodes[a])) return true;
      }
    }
    return false;
  }

  function nestedInMatch(node, matches) {
    for (var i = 0; i < matches.length; i += 1) {
      if (matches[i] !== node && matches[i].contains(node)) return true;
    }
    return false;
  }

  function tileNodes() {
    var matches;
    try {
      matches = document.querySelectorAll(config.tileContainerSelector);
    } catch (error) {
      return [];
    }
    var tiles = [];
    for (var i = 0; i < matches.length; i += 1) {
      if (!nestedInMatch(matches[i], matches)) tiles.push(matches[i]);
    }
    return tiles;
  }

  function alreadyHandled(tile) {
    return (
      tile.getAttribute("data-saved-items-tile") === "true" ||
      tile.hasAttribute("data-saved-items-skip")
    );
  }

  function controlMarkup(productId, name, surface, saved, strings) {
    var wrap = document.createElement("div");
    wrap.className = "saved-items-block saved-items-block--tile";
    wrap.setAttribute("data-saved-items-block", "");
    wrap.setAttribute("data-saved-items-tile-control", "");
    wrap.setAttribute("data-tile", "true");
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

  function placeControl(tile, control, placeholder) {
    if (placeholder && !placeholder.closest("a")) {
      placeholder.appendChild(control);
      return;
    }
    var style = tile.ownerDocument.defaultView
      ? tile.ownerDocument.defaultView.getComputedStyle(tile)
      : null;
    if (!style || style.position === "static") {
      tile.style.position = "relative";
    }
    control.classList.add("saved-items-block--overlay");
    tile.appendChild(control);
  }

  function skip(tile, reason) {
    tile.setAttribute("data-saved-items-skip", reason);
    diagnostics.tilesProcessed += 1;
    diagnostics.skipped[reason] += 1;
  }

  function attachTile(tile, state, storage) {
    if (alreadyHandled(tile)) return;
    if (tile.closest(config.quickViewSelector)) return;
    var identity = cfgApi.identifyProduct(tile, config);
    if (identity.kind === "unidentified") {
      skip(tile, "unidentified");
      return;
    }
    if (identity.kind !== "ok") {
      skip(tile, "conflict");
      return;
    }
    tile.setAttribute("data-saved-items-tile", "true");
    var strings = (state && state.strings) || {};
    var saved = state
      ? api.hasProduct(core ? core.currentItems(state, storage) : state.items || [], identity.id)
      : false;
    var control = controlMarkup(
      identity.id,
      cfgApi.productName(tile, config),
      cfgApi.classifySurface(tile, config),
      saved,
      strings,
    );
    var placeholder = null;
    try {
      placeholder = tile.querySelector(config.heartPlaceholderSelector);
    } catch (error) {
      placeholder = null;
    }
    placing = true;
    placeControl(tile, control, placeholder);
    placing = false;
    if (core && state) core.renderBlock(control, state, storage);
    diagnostics.tilesProcessed += 1;
    diagnostics.controlsAttached += 1;
  }

  function uniqueQuickViewProduct(modal) {
    var found = "";
    var nodes;
    try {
      nodes = modal.querySelectorAll(config.quickViewProductIdSelector);
    } catch (error) {
      return { kind: "conflict" };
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

  function attachQuickView(modal, state, storage) {
    if (modal.getAttribute("data-saved-items-quickview") === "true") {
      var existing = modal.querySelector("[data-saved-items-block]");
      if (existing) existing.setAttribute("data-surface", "quickview");
      return;
    }
    var existingBlock = modal.querySelector("[data-saved-items-block]");
    var identity = uniqueQuickViewProduct(modal);
    if (identity.kind !== "ok") {
      if (existingBlock) existingBlock.setAttribute("data-surface", "quickview");
      modal.setAttribute("data-saved-items-quickview", "true");
      return;
    }
    modal.setAttribute("data-saved-items-quickview", "true");
    if (existingBlock) {
      existingBlock.setAttribute("data-surface", "quickview");
      existingBlock.setAttribute("data-product-id", identity.id);
      existingBlock.setAttribute(
        "data-product-id-selector",
        config.formProductIdSelector,
      );
      existingBlock.setAttribute(
        "data-variant-input-selector",
        config.variantInputSelector,
      );
      if (core && state) core.renderBlock(existingBlock, state, storage);
      return;
    }
    var strings = (state && state.strings) || {};
    var saved = state
      ? api.hasProduct(core ? core.currentItems(state, storage) : [], identity.id)
      : false;
    var control = controlMarkup(
      identity.id,
      "",
      "quickview",
      saved,
      strings,
    );
    control.removeAttribute("data-tile");
    control.setAttribute("data-product-id-selector", config.formProductIdSelector);
    control.setAttribute("data-variant-input-selector", config.variantInputSelector);
    placing = true;
    var host = modal.querySelector("product-info") || modal;
    host.appendChild(control);
    placing = false;
    if (core && state) core.renderBlock(control, state, storage);
  }

  function scan() {
    scanCount += 1;
    var state = core ? core.readState() : null;
    var storage = root.localStorage;
    var tiles = tileNodes();
    for (var i = 0; i < tiles.length; i += 1) attachTile(tiles[i], state, storage);
    var views;
    try {
      views = document.querySelectorAll(config.quickViewSelector);
    } catch (error) {
      views = [];
    }
    for (var v = 0; v < views.length; v += 1) attachQuickView(views[v], state, storage);
    writeDiagnostics();
    if (core && state) core.writeCount(state, storage);
  }

  function start() {
    scan();
    if (typeof MutationObserver !== "function") return;
    var timer = null;
    new MutationObserver(function (records) {
      if (placing || !externalChange(records)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () {
        scan();
      }, 30);
    }).observe(document.body, { childList: true, subtree: true });
  }

  root.SavedItemsTiles = {
    start: start,
    scan: scan,
    tilePrice: function (block) {
      return cfgApi.tilePrice(block, config);
    },
    countSelector: config.countMarkerSelector,
    get scanCount() {
      return scanCount;
    },
    diagnostics: diagnostics,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
