(function (root) {
  var CONFIRM_MS = 120000;

  function confirmedKey(customerId, marketKey) {
    return "saved_items_confirmed_" + customerId + "_" + marketKey;
  }

  function shopperKey(marketKey) {
    return "saved_items_shopper_" + marketKey;
  }

  function shopperId(state) {
    return state && state.signedIn && state.customerId ? String(state.customerId) : "";
  }

  function dropConfirmed(customerId, marketKey) {
    if (!root.sessionStorage || !customerId || !marketKey) return;
    try {
      root.sessionStorage.removeItem(confirmedKey(customerId, marketKey));
    } catch (error) {
      void error;
    }
  }

  function syncShopper(state) {
    if (!state || !state.marketKey || !root.sessionStorage) return "";
    var next = shopperId(state);
    try {
      var prev = root.sessionStorage.getItem(shopperKey(state.marketKey));
      if (prev && prev !== next) dropConfirmed(prev, state.marketKey);
      root.sessionStorage.removeItem("saved_items_confirmed_" + state.marketKey);
      if (next) root.sessionStorage.setItem(shopperKey(state.marketKey), next);
      else root.sessionStorage.removeItem(shopperKey(state.marketKey));
    } catch (error) {
      return next;
    }
    return next;
  }

  function idsOf(items) {
    var ids = {};
    for (var i = 0; i < items.length; i += 1) ids[String(items[i].p)] = true;
    return ids;
  }

  function pendingList(pending, key) {
    if (!pending) return null;
    if (Array.isArray(pending[key])) return pending[key];
    if (Array.isArray(pending.items)) return pending.items;
    return null;
  }

  function writePending(customerId, marketKey, additions, held) {
    if (!root.sessionStorage || !customerId || !marketKey) return;
    try {
      root.sessionStorage.setItem(shopperKey(marketKey), customerId);
      if (!additions.length && !held.length) {
        dropConfirmed(customerId, marketKey);
        return;
      }
      root.sessionStorage.setItem(
        confirmedKey(customerId, marketKey),
        JSON.stringify({
          customerId: customerId,
          marketKey: marketKey,
          at: Date.now(),
          additions: additions,
          held: held,
        }),
      );
    } catch (error) {
      void error;
    }
  }

  function readPending(customerId, marketKey) {
    var empty = { additions: [], held: [] };
    if (!root.sessionStorage || !customerId || !marketKey) return empty;
    try {
      var raw = root.sessionStorage.getItem(confirmedKey(customerId, marketKey));
      if (!raw) return empty;
      var pending = JSON.parse(raw);
      var additions = pendingList(pending, "additions");
      var held = pendingList(pending, "held") || additions;
      if (
        !additions ||
        String(pending.customerId) !== customerId ||
        pending.marketKey !== marketKey ||
        Date.now() - Number(pending.at) > CONFIRM_MS
      ) {
        dropConfirmed(customerId, marketKey);
        return empty;
      }
      return { additions: additions, held: held || [] };
    } catch (error) {
      return empty;
    }
  }

  function retireNamed(items, named) {
    var kept = [];
    for (var i = 0; i < items.length; i += 1) {
      if (!named[String(items[i].p)]) kept.push(items[i]);
    }
    return kept;
  }

  function apply(state) {
    var customerId = syncShopper(state);
    if (!customerId || !state.marketKey) return state;
    var pending = readPending(customerId, state.marketKey);
    if (!pending.additions.length && !pending.held.length) return state;
    var rendered = state.items || [];
    var named = idsOf(rendered);
    var additions = retireNamed(pending.additions, named);
    var held = retireNamed(pending.held, named);
    if (additions.length !== pending.additions.length || held.length !== pending.held.length) {
      writePending(customerId, state.marketKey, additions, held);
    }
    var overlay = held.slice();
    var seen = idsOf(held);
    for (var i = 0; i < additions.length; i += 1) {
      if (!seen[String(additions[i].p)]) overlay.push(additions[i]);
    }
    if (!overlay.length) return state;
    var items = rendered.slice();
    var present = idsOf(rendered);
    for (i = 0; i < overlay.length; i += 1) {
      if (!present[String(overlay[i].p)]) items.push(overlay[i]);
    }
    state.items = items;
    state.count = items.length;
    return state;
  }

  function noteAddition(state, item) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey || !item) return;
    var pending = readPending(customerId, state.marketKey);
    var next = [];
    var id = String(item.p);
    for (var i = 0; i < pending.additions.length; i += 1) {
      if (String(pending.additions[i].p) !== id) next.push(pending.additions[i]);
    }
    next.push(item);
    writePending(customerId, state.marketKey, next, state.items || []);
  }

  function noteRemoval(state, productId) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey || !productId) return;
    var pending = readPending(customerId, state.marketKey);
    var additions = [];
    var held = [];
    var i;
    for (i = 0; i < pending.additions.length; i += 1) {
      if (String(pending.additions[i].p) !== String(productId)) additions.push(pending.additions[i]);
    }
    for (i = 0; i < pending.held.length; i += 1) {
      if (String(pending.held[i].p) !== String(productId)) held.push(pending.held[i]);
    }
    writePending(customerId, state.marketKey, additions, held);
  }

  function carryItems(held, incoming) {
    var map = {};
    var has = Object.prototype.hasOwnProperty;
    var i;
    held = held || [];
    incoming = incoming || [];
    for (i = 0; i < held.length; i += 1) map[String(held[i].p)] = held[i];
    var out = [];
    for (i = 0; i < incoming.length; i += 1) {
      var item = incoming[i] || {};
      var prev = map[String(item.p)] || {};
      out.push({
        p: String(item.p),
        v: has.call(item, "v") ? item.v : prev.v == null ? null : prev.v,
        t: has.call(item, "t") ? item.t : prev.t,
        pr: has.call(item, "pr") ? item.pr : prev.pr,
      });
    }
    return out;
  }

  root.SavedItemsConfirm = {
    apply: apply,
    noteAddition: noteAddition,
    noteRemoval: noteRemoval,
    carryItems: carryItems,
  };
})(typeof window !== "undefined" ? window : global);
