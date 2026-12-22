(function (root) {
  var api = root.SavedItems;
  if (!api || typeof document === "undefined") return;

  function readJson(selector) {
    var node = document.querySelector(selector);
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function marker(kind, key) {
    return { kind: kind, key: key || "" };
  }

  function hrefMarker(href) {
    if (!href) return marker("absent");
    var parsed;
    try {
      parsed = new URL(href, "https://shop.example");
    } catch (error) {
      return marker("absent");
    }
    if (parsed.pathname.indexOf("/cart/change") < 0) return marker("absent");
    var values = parsed.searchParams.getAll("id");
    var found = "";
    for (var i = 0; i < values.length; i += 1) {
      var key = api.cartKey(values[i]);
      if (!key) return marker("conflict");
      if (found && found !== key) return marker("conflict");
      found = key;
    }
    return found ? marker("ok", found) : marker("absent");
  }

  function takeMarker(found, value) {
    if (value.kind === "conflict") return marker("conflict");
    if (value.kind !== "ok") return marker("ok", found);
    if (found && found !== value.key) return marker("conflict");
    return marker("ok", value.key);
  }

  function nodeMarker(node, selector) {
    var found = "";
    var href = node.getAttribute && node.getAttribute("href");
    var next = takeMarker(found, href ? hrefMarker(href) : marker("absent"));
    if (next.kind === "conflict") return next;
    found = next.key;
    var attr = String(selector || "").match(/\[([^[\]=\s*]+)/);
    if (attr && attr[1] !== "href" && node.hasAttribute(attr[1])) {
      var named = api.cartKey(node.getAttribute(attr[1]));
      next = takeMarker(found, named ? marker("ok", named) : marker("conflict"));
      if (next.kind === "conflict") return next;
      found = next.key;
    }
    var lineKey = node.getAttribute("data-quantity-line-key");
    if (lineKey != null) {
      var namedKey = api.cartKey(lineKey);
      next = takeMarker(
        found,
        namedKey ? marker("ok", namedKey) : marker("conflict"),
      );
      if (next.kind === "conflict") return next;
      found = next.key;
    }
    return found ? marker("ok", found) : marker("absent");
  }

  function combineMarkers(nodes, selector) {
    var found = "";
    for (var i = 0; i < nodes.length; i += 1) {
      var value = nodeMarker(nodes[i], selector);
      if (value.kind === "conflict") return marker("conflict");
      if (value.kind !== "ok") continue;
      if (found && found !== value.key) return marker("conflict");
      found = value.key;
    }
    return found ? marker("ok", found) : marker("absent");
  }

  function markersIn(container, selector) {
    try {
      return combineMarkers(container.querySelectorAll(selector), selector);
    } catch (error) {
      return marker("conflict");
    }
  }

  function uniqueKey(container, selector) {
    var configured = markersIn(container, selector);
    var attrs = markersIn(container, "[data-quantity-line-key]");
    var links = markersIn(container, 'a[href*="/cart/change"]');
    if (
      configured.kind === "conflict" ||
      attrs.kind === "conflict" ||
      links.kind === "conflict"
    ) {
      return "";
    }
    var found = "";
    var parts = [configured, attrs, links];
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i].kind !== "ok") continue;
      if (found && found !== parts[i].key) return "";
      found = parts[i].key;
    }
    return found;
  }

  function associate(block, lines) {
    var lineSelector =
      block.getAttribute("data-line-selector") || "#main-cart-items .cart-item";
    var keySelector =
      block.getAttribute("data-line-key-selector") ||
      "[data-quantity-line-key], a[href*='/cart/change']";
    var containers;
    try {
      containers = document.querySelectorAll(lineSelector);
    } catch (error) {
      return [];
    }
    var lineCount = {};
    var byKey = {};
    for (var i = 0; i < lines.length; i += 1) {
      var lineKey = api.cartKey(lines[i] && lines[i].key);
      if (!lineKey) continue;
      lineCount[lineKey] = (lineCount[lineKey] || 0) + 1;
      byKey[lineKey] = lines[i];
    }
    var keys = [];
    var containerCount = {};
    for (var c = 0; c < containers.length; c += 1) {
      var key = uniqueKey(containers[c], keySelector);
      keys.push(key);
      if (key) containerCount[key] = (containerCount[key] || 0) + 1;
    }
    var matches = [];
    for (var n = 0; n < containers.length; n += 1) {
      var matchKey = keys[n];
      if (
        !matchKey ||
        containerCount[matchKey] !== 1 ||
        lineCount[matchKey] !== 1
      ) {
        continue;
      }
      matches.push({ container: containers[n], line: byKey[matchKey] });
    }
    return matches;
  }

  function ownNode(node) {
    return (
      node &&
      node.nodeType === 1 &&
      (node.hasAttribute("data-saved-items-cart-move") ||
        node.hasAttribute("data-saved-items-cart-status") ||
        node.hasAttribute("data-saved-items-live"))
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
      for (a = 0; a < record.addedNodes.length; a += 1) {
        nodes.push(record.addedNodes[a]);
      }
      for (a = 0; a < record.removedNodes.length; a += 1) {
        nodes.push(record.removedNodes[a]);
      }
      for (a = 0; a < nodes.length; a += 1) {
        if (!inOwnControl(nodes[a])) return true;
      }
    }
    return false;
  }

  function observeRoot(block) {
    var selector =
      block.getAttribute("data-line-selector") || "#main-cart-items .cart-item";
    var idMatch = String(selector).match(/^#([^\s>+~.#[]+)/);
    if (idMatch) {
      var named = document.getElementById(idMatch[1]);
      if (named) return named;
    }
    return document.body;
  }

  function labels(block) {
    var template = block.querySelector("[data-saved-items-cart-labels]");
    var rootNode = template ? template.content || template : block;
    function text(name) {
      var node = rootNode.querySelector("[data-label-" + name + "]");
      return node ? node.textContent : "";
    }
    return {
      move: text("move"),
      failed: text("failed"),
      saved: text("saved"),
      savedUnremoved: text("saved-unremoved"),
      removedOldest: text("removed-oldest"),
    };
  }

  function interpolate(template, productId) {
    return String(template || "").replace(/\{product\}/g, String(productId));
  }

  function setStatus(container, message) {
    var status = container.querySelector("[data-saved-items-cart-status]");
    if (!status) {
      status = document.createElement("p");
      status.className = "saved-items-cart-move__status";
      status.setAttribute("data-saved-items-cart-status", "");
      container.appendChild(status);
    }
    status.hidden = !message;
    status.textContent = message || "";
  }

  function announce(message) {
    var live = document.querySelector("[data-saved-items-live]");
    if (!live) {
      live = document.createElement("div");
      live.setAttribute("data-saved-items-live", "");
      live.setAttribute("aria-live", "polite");
      live.className = "saved-items-live";
      document.body.appendChild(live);
    }
    live.textContent = message;
  }

  root.SavedItemsCartAssociate = {
    readJson: readJson,
    associate: associate,
    externalChange: externalChange,
    observeRoot: observeRoot,
    labels: labels,
    interpolate: interpolate,
    setStatus: setStatus,
    announce: announce,
  };
})(typeof window !== "undefined" ? window : global);
