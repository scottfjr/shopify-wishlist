(function (root) {
  var api = root.SavedItems;
  var stage = root.SavedItemsStage;
  var pageApi = root.SavedItemsPage;
  var undoApi = root.SavedItemsPageUndo;
  if (!api || !stage || !pageApi || !undoApi || typeof document === "undefined") return;
  var selected = {};
  var dialogSet = null;
  var lastVisible = "";
  var lastCount = -1;
  var opener = null;
  function pageNode() { return document.querySelector("[data-saved-items-page]"); }
  function text(name) {
    var page = pageNode();
    var labels = page && page.querySelector("[data-saved-items-page-labels]");
    var rootNode = labels ? labels.content || labels : page;
    var node = rootNode && rootNode.querySelector("[data-label-" + name + "]");
    return (node && node.textContent) || "";
  }
  function fill(template, values) {
    return String(template || "").replace(/\{(\w+)\}/g, function (_, key) {
      return values[key] == null ? "" : String(values[key]);
    });
  }
  function announce(message) {
    var core = root.SavedItemsUICore;
    if (core && core.announce) core.announce(message);
    var live = pageNode() && pageNode().querySelector("[data-saved-items-manage-live]");
    if (live) live.textContent = message || "";
  }
  function stateOf() {
    var core = root.SavedItemsUICore;
    if (core && core.readState) {
      var live = core.readState();
      if (live) return live;
    }
    var node = document.querySelector("[data-saved-items-state]");
    if (!node || !node.textContent) return {};
    try { return JSON.parse(node.textContent); } catch (error) { return {}; }
  }
  function itemsNow() {
    var state = stateOf();
    if (state.signedIn) return (pageApi.state.items || []).slice();
    if (!state.marketKey) return [];
    return api.readGuestList(state.marketKey, root.localStorage);
  }
  function visibleItems() { return stage.filterVisible(itemsNow()); }
  function productName(productId) {
    var entry = document.querySelector('[data-saved-items-entry][data-product-id="' + productId + '"] h2');
    return (entry && entry.textContent) || String(productId);
  }
  function selectedIds() {
    return Object.keys(selected).filter(function (id) { return selected[id]; });
  }
  function setCount() {
    var page = pageNode();
    if (!page) return;
    var ids = selectedIds();
    var bar = page.querySelector("[data-saved-items-selection]");
    if (bar) bar.hidden = !ids.length;
    var count = page.querySelector("[data-saved-items-selection-count]");
    if (count) count.textContent = String(ids.length);
    if (ids.length !== lastCount) announce(fill(text("selected-count"), { count: ids.length }));
    lastCount = ids.length;
  }
  function clearSelection() {
    selected = {};
    var boxes = document.querySelectorAll("[data-saved-items-select]");
    for (var i = 0; i < boxes.length; i += 1) boxes[i].checked = false;
    setCount();
  }
  function dialogOpen() {
    var dialog = document.querySelector("[data-saved-items-dialog]");
    return Boolean(dialog && !dialog.hidden);
  }
  function visibleKey() {
    return visibleItems().map(function (item) {
      return item.p + ":" + (pageApi.state.details[item.p] ? "1" : "0");
    }).join(",");
  }
  function syncChecks() {
    var boxes = document.querySelectorAll("[data-saved-items-select]");
    for (var i = 0; i < boxes.length; i += 1) {
      var id = boxes[i].getAttribute("data-product-id");
      boxes[i].checked = Boolean(selected[id]);
      boxes[i].setAttribute("aria-label", fill(text("select"), { product: productName(id) }));
    }
    var ids = selectedIds();
    if (!dialogOpen()) for (var j = 0; j < ids.length; j += 1) {
      if (!document.querySelector('[data-saved-items-entry][data-product-id="' + ids[j] + '"]')) delete selected[ids[j]];
    }
    setCount();
  }
  function detailOf(productId) { return pageApi.state.details[productId]; }
  function unavailable(item) {
    var detail = detailOf(item.p);
    if (!detail || detail.error) return false;
    if (!detail.product) return true;
    return Boolean(item.v && root.SavedItemsCatalog && !root.SavedItemsCatalog.findVariant(detail.product, item.v));
  }
  function allResolved(items) {
    for (var i = 0; i < items.length; i += 1) if (!detailOf(items[i].p)) return false;
    return true;
  }
  function unavailableSet() {
    var items = visibleItems();
    var set = [];
    for (var i = 0; i < items.length; i += 1) if (unavailable(items[i])) set.push(items[i]);
    return set;
  }
  function paintUnavailable(page) {
    var button = page.querySelector("[data-saved-items-remove-unavailable]");
    if (!button) return;
    var hide = page.getAttribute("data-unavailable-items") === "hide";
    var items = visibleItems();
    var ready = !hide && items.length && allResolved(items);
    var set = ready ? unavailableSet() : [];
    button.hidden = !ready || !set.length;
    var count = page.querySelector("[data-saved-items-unavailable-count]");
    if (count) count.textContent = String(set.length);
  }
  function paintChrome() {
    var page = pageNode();
    if (!page) return;
    var key = visibleKey();
    if (!dialogOpen() && lastVisible && key !== lastVisible) clearSelection();
    lastVisible = key;
    syncChecks();
    paintUnavailable(page);
  }
  function entriesFor(ids) {
    var items = itemsNow();
    var entries = [];
    for (var i = 0; i < items.length; i += 1) {
      if (ids.indexOf(String(items[i].p)) >= 0) entries.push(items[i]);
    }
    return entries;
  }
  function openDialog(kind, entries, from) {
    var page = pageNode();
    var dialog = page && page.querySelector("[data-saved-items-dialog]");
    if (!dialog) return;
    function show() {
      undoApi.stopUndo();
      dialogSet = entries.slice();
      opener = from || document.activeElement;
      var copy = dialog.querySelector("[data-saved-items-dialog-copy]");
      var keep = dialog.querySelector("[data-saved-items-dialog-keep]");
      var remove = dialog.querySelector("[data-saved-items-dialog-remove]");
      var title = dialog.querySelector("[data-saved-items-dialog-title]");
      if (title) title.textContent = text("dialog-title");
      if (copy) copy.textContent = fill(text(kind === "unavailable" ? "dialog-unavailable" : "dialog-selected"), { count: entries.length });
      if (remove) remove.textContent = fill(text("dialog-remove"), { count: entries.length });
      if (keep) keep.textContent = text("keep");
      dialog.hidden = false;
      if (dialog.showModal) dialog.showModal();
      if (keep) keep.focus();
    }
    if (!stage.current() && !stage.busy() && !undoApi.queued()) { show(); return; }
    undoApi.drain(false).then(function (previous) {
      if (previous && previous.ok === false) return;
      show();
    });
  }
  function closeDialog(keepSel) {
    var dialog = document.querySelector("[data-saved-items-dialog]");
    if (dialog) { dialog.hidden = true; if (dialog.close) dialog.close(); }
    dialogSet = null;
    if (!keepSel) clearSelection();
    if (opener && opener.focus) opener.focus();
    opener = null;
  }
  function bind(page) {
    if (!page || page.getAttribute("data-manage-bound") === "true") return;
    page.setAttribute("data-manage-bound", "true");
    undoApi.bindPause(page);
    page.addEventListener("change", function (event) {
      var box = event.target;
      if (!box || !box.matches || !box.matches("[data-saved-items-select]")) return;
      if (dialogOpen()) {
        box.checked = Boolean(selected[box.getAttribute("data-product-id")]);
        return;
      }
      selected[box.getAttribute("data-product-id")] = box.checked;
      setCount();
    });
    page.addEventListener("click", function (event) {
      var remove = event.target.closest && event.target.closest("[data-saved-items-page-remove]");
      if (remove) {
        event.preventDefault();
        undoApi.applyStage(entriesFor([String(remove.getAttribute("data-product-id"))]));
        return;
      }
      if (event.target.closest && event.target.closest("[data-saved-items-remove-selected]")) {
        var ids = selectedIds();
        if (ids.length > 1) openDialog("selected", entriesFor(ids), event.target);
        else if (ids.length === 1) undoApi.applyStage(entriesFor(ids));
        return;
      }
      if (event.target.closest && event.target.closest("[data-saved-items-clear-selection]")) { clearSelection(); return; }
      if (event.target.closest && event.target.closest("[data-saved-items-remove-unavailable]")) {
        openDialog("unavailable", unavailableSet(), event.target);
        return;
      }
      if (event.target.closest && event.target.closest("[data-saved-items-undo]")) { undoApi.undo(); return; }
      if (event.target.closest && event.target.closest("[data-saved-items-dialog-keep]")) { closeDialog(true); return; }
      if (event.target.closest && event.target.closest("[data-saved-items-dialog-remove]")) {
        var set = dialogSet || [];
        closeDialog(false);
        undoApi.applyStage(set);
      }
    });
    page.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && dialogOpen()) { event.preventDefault(); closeDialog(true); }
    });
    paintChrome();
  }
  function start() {
    var page = pageNode();
    if (!page || !root.SavedItemsPage || !root.SavedItemsPageUndo) return setTimeout(start, 20);
    bind(page);
  }
  var observerTarget = document.querySelector("[data-saved-items-page-list]");
  if (observerTarget && typeof MutationObserver === "function") {
    new MutationObserver(function () { paintChrome(); }).observe(observerTarget, { childList: true, subtree: true });
  }
  root.SavedItemsPageManage = {
    bind: bind,
    start: start,
    clearSelection: clearSelection,
    paintChrome: paintChrome,
    dialogOpen: dialogOpen,
    unavailableSet: unavailableSet,
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})(typeof window !== "undefined" ? window : global);
