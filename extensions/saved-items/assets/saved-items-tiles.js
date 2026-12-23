(function (root) {
  var api = root.SavedItems;
  var cfgApi = root.SavedItemsTilesConfig;
  var dom = root.SavedItemsTilesDom;
  var core = root.SavedItemsUICore;
  if (!api || !cfgApi || !dom || typeof document === "undefined") return;

  var config = null;
  var scanCount = 0;
  var placing = false;
  var ownerSeq = 0;
  var owners = typeof WeakMap === "function" ? new WeakMap() : null;
  var links =
    typeof WeakMap === "function"
      ? root.SavedItemsTileLinks ||
        (root.SavedItemsTileLinks = {
          hosts: new WeakMap(),
          controls: new WeakMap(),
        })
      : null;
  var diagnostics = {
    tilesProcessed: 0,
    controlsAttached: 0,
    skipped: { unidentified: 0, conflict: 0 },
    unnamed: 0,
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
      (node.hasAttribute("data-saved-items-live") ||
        node.hasAttribute("data-saved-items-diagnostics") ||
        node.hasAttribute("data-saved-items-tile-control") ||
        node.hasAttribute("data-saved-items-quickview-control") ||
        node.hasAttribute("data-saved-items-quickview-bound"))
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
      if (record.type === "attributes") {
        if (
          record.attributeName === "data-saved-items-tile" ||
          record.attributeName === "data-saved-items-skip" ||
          record.attributeName === "data-saved-items-quickview-root" ||
          record.attributeName === "data-saved-items-owner" ||
          record.attributeName === "data-saved-items-quickview-bound" ||
          record.attributeName === "style"
        ) {
          continue;
        }
        return true;
      }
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

  function tileNodes() {
    try {
      return document.querySelectorAll(config.tileContainerSelector);
    } catch (error) {
      return [];
    }
  }

  function ownerId(tile) {
    var id = owners ? owners.get(tile) : tile.getAttribute("data-saved-items-owner");
    if (id) return id;
    ownerSeq += 1;
    id = String(ownerSeq);
    if (owners) owners.set(tile, id);
    tile.setAttribute("data-saved-items-owner", id);
    return id;
  }

  function bindControl(tile, control) {
    if (!links) return;
    links.hosts.set(tile, control);
    links.controls.set(control, tile);
  }

  function tileControl(tile) {
    if (!links) return null;
    var control = links.hosts.get(tile);
    if (!control) return null;
    if (!control.isConnected || links.controls.get(control) !== tile) {
      dropControl(control);
      return null;
    }
    return control;
  }

  function dropControl(control) {
    if (links) {
      var host = links.controls.get(control);
      if (host) links.hosts.delete(host);
      links.controls.delete(control);
    }
    if (control.parentNode) control.parentNode.removeChild(control);
  }

  function retireOrphans(tiles) {
    var live = [];
    for (var i = 0; i < tiles.length; i += 1) live.push(tiles[i]);
    var controls = document.querySelectorAll("[data-saved-items-tile-control]");
    for (var c = 0; c < controls.length; c += 1) {
      var host = links ? links.controls.get(controls[c]) : null;
      if (!host || live.indexOf(host) < 0 || host.isConnected === false) dropControl(controls[c]);
    }
  }

  function retire(tile) {
    var control = tileControl(tile);
    if (control) dropControl(control);
    tile.removeAttribute("data-saved-items-tile");
    tile.removeAttribute("data-saved-items-skip");
  }

  function currentItems(state, storage) {
    return state ? (core ? core.currentItems(state, storage) : state.items || []) : [];
  }

  function attachTile(tile, state, storage) {
    try {
      if (tile.closest(config.quickViewSelector)) {
        retire(tile);
        return;
      }
    } catch (error) {
      void error;
    }
    var identity = cfgApi.identifyProduct(tile, config);
    var existing = tileControl(tile);
    if (identity.kind !== "ok") {
      retire(tile);
      tile.setAttribute(
        "data-saved-items-skip",
        identity.kind === "unidentified" ? "unidentified" : "conflict",
      );
      return;
    }
    var name = dom.productName(tile, config);
    var surface = cfgApi.classifySurface(tile, config);
    var saved = api.hasProduct(currentItems(state, storage), identity.id);
    var strings = (state && state.strings) || {};
    if (existing && existing.getAttribute("data-product-id") === identity.id) {
      bindControl(tile, existing);
      existing.setAttribute("data-surface", surface);
      existing.setAttribute("data-saved-items-for", ownerId(tile));
      if (name) existing.setAttribute("data-product-name", name);
      else existing.removeAttribute("data-product-name");
      tile.setAttribute("data-saved-items-tile", "true");
      tile.removeAttribute("data-saved-items-skip");
      if (core && state) core.renderBlock(existing, state, storage);
      return;
    }
    if (existing) dropControl(existing);
    var control = dom.controlMarkup(identity.id, name, surface, saved, strings);
    control.setAttribute("data-saved-items-tile-control", "");
    control.setAttribute("data-saved-items-for", ownerId(tile));
    control.setAttribute("data-tile", "true");
    bindControl(tile, control);
    var placeholder = cfgApi.ownMatch
      ? cfgApi.ownMatch(tile, config.heartPlaceholderSelector, config)
      : null;
    tile.setAttribute("data-saved-items-tile", "true");
    tile.removeAttribute("data-saved-items-skip");
    placing = true;
    dom.placeControl(tile, control, placeholder);
    placing = false;
    if (core && state) core.renderBlock(control, state, storage);
  }

  function snapshotDiagnostics(tiles) {
    diagnostics.tilesProcessed = tiles.length;
    diagnostics.controlsAttached = 0;
    diagnostics.skipped.unidentified = 0;
    diagnostics.skipped.conflict = 0;
    diagnostics.unnamed = 0;
    for (var i = 0; i < tiles.length; i += 1) {
      var skip = tiles[i].getAttribute("data-saved-items-skip");
      if (skip === "unidentified" || skip === "conflict") diagnostics.skipped[skip] += 1;
      var control = tileControl(tiles[i]);
      if (!control || !control.isConnected) continue;
      diagnostics.controlsAttached += 1;
      if (!control.getAttribute("data-product-name")) diagnostics.unnamed += 1;
    }
  }

  function scan() {
    if (!config) return;
    scanCount += 1;
    placing = true;
    try {
      var state = core ? core.readState() : null;
      var storage = root.localStorage;
      if (!state || !state.savingAvailable || config.markersDamaged) {
        var existing = document.querySelectorAll("[data-saved-items-tile-control],[data-saved-items-quickview-control]");
        for (var drop = 0; drop < existing.length; drop += 1) dropControl(existing[drop]);
        if (core && state) core.writeCount(state, storage);
        return;
      }
      var tiles = tileNodes();
      var i;
      for (i = 0; i < tiles.length; i += 1) attachTile(tiles[i], state, storage);
      var views;
      try {
        views = document.querySelectorAll(config.quickViewSelector);
      } catch (error) {
        views = [];
      }
      for (i = 0; i < views.length; i += 1) {
        dom.attachQuickView(views[i], state, storage, config, currentItems(state, storage));
      }
      retireOrphans(tiles);
      snapshotDiagnostics(tiles);
      writeDiagnostics();
      if (core && state) core.writeCount(state, storage);
    } finally {
      placing = false;
    }
  }

  function applyFootprint() {
    var style = document.documentElement.style;
    var width = config.footprintDamaged ? 0 : config.heartFootprintWidth;
    var height = config.footprintDamaged ? 0 : config.heartFootprintHeight;
    style.setProperty("--saved-items-heart-width", width + "px");
    style.setProperty("--saved-items-heart-height", height + "px");
  }

  function start() {
    if (!core || !core.readState()) {
      setTimeout(start, 20);
      return;
    }
    config = cfgApi.readConfig();
    applyFootprint();
    scan();
    if (typeof MutationObserver !== "function") return;
    var timer = null;
    new MutationObserver(function (records) {
      if (placing || !externalChange(records)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(scan, 30);
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  }

  root.SavedItemsTiles = {
    start: start,
    scan: scan,
    tilePrice: function (block) {
      return cfgApi.tilePrice(block, config);
    },
    get countSelector() {
      return (config && config.countMarkerSelector) || "[data-saved-items-count]";
    },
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
