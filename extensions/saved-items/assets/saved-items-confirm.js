(function (root) {
  var CONFIRM_MS = 120000;
  var has = Object.prototype.hasOwnProperty;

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

  function stamp(item, fallback) {
    var copy = {
      p: String(item.p),
      v: item.v == null ? null : item.v,
      t: item.t,
      pr: item.pr,
      at: item.at || fallback || Date.now(),
    };
    return copy;
  }

  function live(items, fallback) {
    var kept = [];
    var now = Date.now();
    for (var i = 0; i < items.length; i += 1) {
      var item = stamp(items[i], fallback);
      if (now - Number(item.at) <= CONFIRM_MS) kept.push(item);
    }
    return kept;
  }

  function withoutId(items, productId) {
    var kept = [];
    for (var i = 0; i < items.length; i += 1) {
      if (String(items[i].p) !== String(productId)) kept.push(items[i]);
    }
    return kept;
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
      if (!additions || String(pending.customerId) !== customerId || pending.marketKey !== marketKey) {
        dropConfirmed(customerId, marketKey);
        return empty;
      }
      additions = live(additions, pending.at);
      held = live(held || [], pending.at);
      if (!additions.length && !held.length) {
        dropConfirmed(customerId, marketKey);
        return empty;
      }
      return { additions: additions, held: held };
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

  function paintHeld(held, incoming) {
    var map = {};
    var i;
    held = held || [];
    incoming = incoming || [];
    for (i = 0; i < incoming.length; i += 1) map[String(incoming[i].p)] = incoming[i] || {};
    var out = [];
    for (i = 0; i < held.length; i += 1) {
      var item = held[i];
      var next = map[String(item.p)];
      if (!next) {
        out.push(item);
        continue;
      }
      out.push({
        p: String(item.p),
        v: has.call(next, "v") ? next.v : item.v,
        t: has.call(next, "t") ? next.t : item.t,
        pr: has.call(next, "pr") ? next.pr : item.pr,
        at: item.at,
      });
    }
    return out;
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

  function noteAddition(state, item, previous, removedId) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey || !item) return;
    var pending = readPending(customerId, state.marketKey);
    var additions = withoutId(pending.additions, item.p);
    var held = pending.held.slice();
    var seen = idsOf(held);
    previous = previous || [];
    for (var i = 0; i < previous.length; i += 1) {
      var id = String(previous[i].p);
      if (!seen[id] && id !== String(item.p)) {
        held.push(stamp(previous[i]));
        seen[id] = true;
      }
    }
    held = paintHeld(held, state.items || []);
    if (removedId) {
      additions = withoutId(additions, removedId);
      held = withoutId(held, removedId);
    }
    var confirmed = stamp(item, Date.now());
    confirmed.at = Date.now();
    additions.push(confirmed);
    writePending(customerId, state.marketKey, additions, held);
  }

  function noteRemoval(state, productId) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey || !productId) return;
    var pending = readPending(customerId, state.marketKey);
    writePending(
      customerId,
      state.marketKey,
      withoutId(pending.additions, productId),
      withoutId(pending.held, productId),
    );
  }

  function noteMerge(state, submitted, result) {
    var customerId = shopperId(state);
    if (!customerId || !state.marketKey) return;
    var pending = readPending(customerId, state.marketKey);
    var kept = idsOf((result && result.items) || []);
    var dropped = {};
    var notKept = (result && result.notKept) || [];
    var i;
    for (i = 0; i < notKept.length; i += 1) {
      if (notKept[i] && notKept[i].p) dropped[String(notKept[i].p)] = true;
    }
    var additions = pending.additions.slice();
    submitted = submitted || [];
    for (i = 0; i < submitted.length; i += 1) {
      var id = String(submitted[i].p);
      if (!kept[id] || dropped[id]) continue;
      additions = withoutId(additions, id);
      var confirmed = submitted[i];
      var items = (result && result.items) || [];
      for (var n = 0; n < items.length; n += 1) {
        if (String(items[n].p) === id) confirmed = items[n];
      }
      additions.push(stamp(confirmed, Date.now()));
    }
    writePending(customerId, state.marketKey, additions, paintHeld(pending.held, result && result.items));
  }

  function carryItems(held, incoming) {
    var map = {};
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
    noteMerge: noteMerge,
    paintHeld: paintHeld,
    carryItems: carryItems,
  };
})(typeof window !== "undefined" ? window : global);
