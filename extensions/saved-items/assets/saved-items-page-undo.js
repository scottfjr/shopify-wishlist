(function (root) {
  var stage = root.SavedItemsStage;
  var pageApi = root.SavedItemsPage;
  if (!stage || !pageApi || typeof document === "undefined") return;
  var WINDOW_MS = 5000;
  var undoTimer = null;
  var undoLeft = 0;
  var undoTick = 0;
  var undoPaused = false;
  function pageNode() { return document.querySelector("[data-saved-items-page]"); }
  function text(page, name, fallback) {
    var labels = page && page.querySelector("[data-saved-items-page-labels]");
    var rootNode = labels ? labels.content || labels : page;
    var node = rootNode && rootNode.querySelector("[data-label-" + name + "]");
    return (node && node.textContent) || fallback || "";
  }
  function announce(message) {
    var core = root.SavedItemsUICore;
    if (core && core.announce) core.announce(message);
    var live = pageNode() && pageNode().querySelector("[data-saved-items-manage-live]");
    if (live) live.textContent = message || "";
  }
  function readLive() {
    var core = root.SavedItemsUICore;
    if (core && core.readState) {
      var live = core.readState();
      if (live) return live;
    }
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return null;
    try { return JSON.parse(node.textContent); } catch (error) { return null; }
  }
  function writeLive(state) {
    var core = root.SavedItemsUICore;
    if (core && core.writeState) core.writeState(state);
    else {
      var node = document.querySelector("[data-saved-items-state]");
      if (node && state) node.textContent = JSON.stringify(state);
    }
    if (core && core.renderAll) core.renderAll(state, root.localStorage);
    var nodes = document.querySelectorAll("[data-saved-items-count]");
    if (state && typeof state.count === "number") {
      for (var i = 0; i < nodes.length; i += 1) nodes[i].textContent = String(state.count);
    }
  }
  function stateOf() {
    return readLive() || {};
  }
  function dropCount(n) {
    var state = readLive();
    if (state && typeof state.count === "number") {
      state.count = Math.max(0, state.count - n);
      writeLive(state);
    }
  }
  function redraw() {
    if (pageApi.redraw) pageApi.redraw();
    if (root.SavedItemsPageManage && root.SavedItemsPageManage.paintChrome) {
      root.SavedItemsPageManage.paintChrome();
    }
  }
  function focusUndo() {
    var undo = document.querySelector("[data-saved-items-undo]");
    if (undo) undo.focus();
    else {
      var next = document.querySelector("[data-saved-items-entry] button, [data-saved-items-entry] input");
      if (next) next.focus();
    }
  }
  function stopUndo() {
    if (undoTimer) clearTimeout(undoTimer);
    undoTimer = null;
    var bar = document.querySelector("[data-saved-items-undo-bar]");
    if (bar) bar.hidden = true;
  }
  function finishCommit(silent) {
    stopUndo();
    var pending = stage.current();
    var count = pending && pending.entries ? pending.entries.length : 0;
    return stage.commit({ silent: silent }).then(function (result) {
      if (!result.ok && !silent) {
        dropCount(-count);
        redraw();
        var page = pageNode();
        var message = text(page, "remove-failed", "Could not remove saved items. Please try again.");
        var status = page && page.querySelector("[data-saved-items-page-status]");
        if (status) { status.hidden = false; status.textContent = message; }
        announce(message);
      } else if (result.ok && pending) {
        var gone = {};
        var removed = result.removed || [];
        for (var i = 0; i < removed.length; i += 1) gone[String(removed[i].p)] = true;
        if (pending.signedIn) {
          pageApi.state.items = (pageApi.state.items || []).filter(function (item) {
            return !gone[String(item.p)];
          });
        }
        var live = readLive();
        if (live) {
          live.count = pending.signedIn
            ? pageApi.state.items.length
            : root.SavedItems.readGuestList(pending.marketKey, root.localStorage).length;
          if (pending.signedIn) live.items = pageApi.state.items;
          writeLive(live);
        }
        redraw();
      }
      return result;
    });
  }
  function armUndo() {
    stopUndo();
    undoLeft = WINDOW_MS;
    undoPaused = false;
    var bar = document.querySelector("[data-saved-items-undo-bar]");
    if (bar) bar.hidden = false;
    announce(text(pageNode(), "undo-announce", "Removed. Undo"));
    undoTick = Date.now();
    function tick() {
      if (!stage.current()) return stopUndo();
      if (!undoPaused) undoLeft -= Date.now() - undoTick;
      undoTick = Date.now();
      if (undoLeft <= 0) { finishCommit(false); return; }
      undoTimer = setTimeout(tick, 200);
    }
    undoTimer = setTimeout(tick, 200);
    focusUndo();
  }
  function applyStage(entries) {
    var page = pageNode();
    var state = stateOf();
    function go() {
      stage.stage({
        marketKey: state.marketKey,
        signedIn: state.signedIn,
        occurredAt: new Date().toISOString(),
        locale: state.locale || (page && page.getAttribute("data-locale")),
        proxyPath: state.proxyPath,
        entries: entries,
      });
      dropCount(entries.length);
      if (root.SavedItemsPageManage && root.SavedItemsPageManage.clearSelection) {
        root.SavedItemsPageManage.clearSelection();
      }
      redraw();
      armUndo();
      return { ok: true };
    }
    if (!stage.current()) return Promise.resolve(go());
    return finishCommit(false).then(function (previous) {
      if (previous && previous.ok === false) { redraw(); return previous; }
      return go();
    });
  }
  function undo() {
    var pending = stage.restore();
    stopUndo();
    if (pending && pending.entries) dropCount(-pending.entries.length);
    redraw();
    announce(text(pageNode(), "undone", "Removal undone"));
  }
  function bindPause(page) {
    var undoBtn = page.querySelector("[data-saved-items-undo]");
    if (!undoBtn || undoBtn.getAttribute("data-pause-bound") === "true") return;
    undoBtn.setAttribute("data-pause-bound", "true");
    undoBtn.addEventListener("focus", function () { undoPaused = true; });
    undoBtn.addEventListener("mouseenter", function () { undoPaused = true; });
    undoBtn.addEventListener("blur", function () { undoPaused = false; undoTick = Date.now(); });
    undoBtn.addEventListener("mouseleave", function () { undoPaused = false; undoTick = Date.now(); });
  }
  root.SavedItemsPageUndo = {
    applyStage: applyStage,
    undo: undo,
    commit: finishCommit,
    stopUndo: stopUndo,
    bindPause: bindPause,
    paused: function () { return undoPaused; },
  };
})(typeof window !== "undefined" ? window : global);
