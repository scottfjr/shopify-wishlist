(function (root) {
  var stage = root.SavedItemsStage;
  var pageApi = root.SavedItemsPage;
  if (!stage || !pageApi || typeof document === "undefined") return;
  var WINDOW_MS = 5000;
  var undoTimer = null;
  var undoLeft = 0;
  var undoTick = 0;
  var undoPaused = false;
  var focusHeld = false;
  var hoverHeld = false;
  var chain = Promise.resolve();
  var queued = 0;
  var jobs = [];
  var draining = 0;
  var drainFailed = null;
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
  function guestShown(state) {
    var items = root.SavedItems.readGuestList(state.marketKey, root.localStorage);
    var hide = stage.ids();
    var n = 0;
    for (var i = 0; i < items.length; i += 1) if (!hide[String(items[i].p)]) n += 1;
    return n;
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
    if (!state) return;
    var n = state.signedIn
      ? (typeof state.count === "number" ? state.count : (state.items || []).length)
      : guestShown(state);
    state.count = n;
    for (var i = 0; i < nodes.length; i += 1) nodes[i].textContent = String(n);
  }
  function syncCount() {
    var live = readLive();
    if (!live) return;
    if (live.signedIn) {
      var items = pageApi.state.items || [];
      var hide = stage.ids();
      var n = 0;
      for (var i = 0; i < items.length; i += 1) if (!hide[String(items[i].p)]) n += 1;
      live.items = items;
      live.count = n;
    } else {
      live.count = guestShown(live);
    }
    writeLive(live);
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
  function reconcile(result, pending, silent) {
    if (!result || result.empty) return result || { ok: true, empty: true };
    if (!result.ok && !silent) {
      syncCount();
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
      var core = root.SavedItemsUICore;
      var live = readLive();
      if (core && core.noteRemoval && live) {
        for (var r = 0; r < removed.length; r += 1) core.noteRemoval(live, removed[r].p);
      }
      syncCount();
      redraw();
    } else if (!result.ok && silent) {
      syncCount();
      redraw();
    }
    return result;
  }
  function finishCommit(silent) {
    stopUndo();
    var pending = stage.current();
    return stage.commit({ silent: silent, keepalive: silent }).then(
      function (result) {
        result = reconcile(result, pending, silent);
        if (result && result.ok === false) drainFailed = result;
        return result;
      },
      function () { drainFailed = { ok: false }; return reconcile(drainFailed, pending, silent); },
    );
  }
  function armUndo() {
    stopUndo();
    undoLeft = WINDOW_MS;
    focusHeld = false;
    hoverHeld = false;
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
  function applyNow(entries, occurredAt) {
    var page = pageNode();
    var state = readLive() || {};
    stage.stage({
      marketKey: state.marketKey,
      signedIn: state.signedIn,
      occurredAt: occurredAt || new Date().toISOString(),
      locale: state.locale || (page && page.getAttribute("data-locale")),
      proxyPath: state.proxyPath,
      entries: entries,
    });
    syncCount();
    if (root.SavedItemsPageManage && root.SavedItemsPageManage.clearSelection) {
      root.SavedItemsPageManage.clearSelection();
    }
    redraw();
    armUndo();
    return { ok: true };
  }
  function applyWait(entries, occurredAt) {
    if (!stage.current() && !stage.busy()) return applyNow(entries, occurredAt);
    return finishCommit(false).then(function (previous) {
      if (previous && previous.ok === false) { drainFailed = previous; redraw(); return previous; }
      return applyNow(entries, occurredAt);
    });
  }
  function applyStage(entries) {
    var occurredAt = new Date().toISOString();
    if (!draining && !queued && !stage.current() && !stage.busy()) return Promise.resolve(applyNow(entries, occurredAt));
    queued += 1;
    var job = { entries: entries, occurredAt: occurredAt, done: false };
    jobs.push(job);
    var run = chain.then(function () {
      if (job.done) return { ok: true };
      job.done = true;
      return applyWait(entries, occurredAt);
    });
    chain = run.then(function (result) { queued -= 1; if (result && result.ok === false) drainFailed = result; }, function () { queued -= 1; drainFailed = { ok: false }; });
    return run;
  }
  function drain(silent) {
    draining += 1;
    function loop() {
      var wait = chain;
      return wait.then(function () {
        if (chain !== wait || queued || stage.busy()) return loop();
        if (stage.current()) return finishCommit(silent).then(loop);
        var outcome = drainFailed || { ok: true, empty: true };
        drainFailed = null;
        return outcome;
      });
    }
    return loop().then(function (outcome) { draining -= 1; return outcome; }, function () { draining -= 1; return { ok: false }; });
  }
  function drainSync() {
    var live = readLive() || {};
    if (live.signedIn) return drain(false);
    var failed = null;
    while (jobs.length) {
      var job = jobs.shift();
      if (job.done) continue;
      job.done = true;
      if (stage.current()) {
        var pending = stage.current();
        stage.commit({});
        var prior = reconcile(stage.last(), pending, false);
        if (!prior || !prior.ok) return prior || { ok: false };
      }
      applyNow(job.entries, job.occurredAt);
    }
    if (stage.current()) {
      var current = stage.current();
      stage.commit({});
      var done = reconcile(stage.last(), current, false);
      if (!done || !done.ok) failed = done || { ok: false };
    }
    return failed || { ok: true, empty: true };
  }
  function undo() {
    var pending = stage.restore();
    stopUndo();
    syncCount();
    redraw();
    if (pending) announce(text(pageNode(), "undone", "Removal undone"));
  }
  function syncPause() {
    undoPaused = focusHeld || hoverHeld;
    undoTick = Date.now();
  }
  function bindPause(page) {
    var undoBtn = page.querySelector("[data-saved-items-undo]");
    if (!undoBtn || undoBtn.getAttribute("data-pause-bound") === "true") return;
    undoBtn.setAttribute("data-pause-bound", "true");
    undoBtn.addEventListener("focus", function () { focusHeld = true; syncPause(); });
    undoBtn.addEventListener("mouseenter", function () { hoverHeld = true; syncPause(); });
    undoBtn.addEventListener("blur", function () { focusHeld = false; syncPause(); });
    undoBtn.addEventListener("mouseleave", function () { hoverHeld = false; syncPause(); });
  }
  root.SavedItemsPageUndo = {
    applyStage: applyStage,
    undo: undo,
    commit: finishCommit,
    drain: drain,
    drainSync: drainSync,
    queued: function () { return queued > 0; },
    reconcile: reconcile,
    stopUndo: stopUndo,
    bindPause: bindPause,
    paused: function () { return undoPaused; },
  };
})(typeof window !== "undefined" ? window : global);
