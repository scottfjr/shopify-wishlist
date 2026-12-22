(function (root) {
  if (typeof document === "undefined") return;

  function readJson(selector) {
    var node = document.querySelector(selector);
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function keyFromNode(node, selector) {
    var attr = String(selector || "").match(/\[([^\]=\s]+)/);
    if (attr) return String(node.getAttribute(attr[1]) || "");
    return String(node.getAttribute("data-quantity-line-key") || "");
  }

  function uniqueKey(container, selector) {
    var nodes;
    try {
      nodes = container.querySelectorAll(selector);
    } catch (error) {
      return "";
    }
    var found = "";
    for (var i = 0; i < nodes.length; i += 1) {
      var value = keyFromNode(nodes[i], selector);
      if (!value) continue;
      if (found && found !== value) return "";
      found = value;
    }
    return found;
  }

  function associate(block, lines) {
    var lineSelector =
      block.getAttribute("data-line-selector") || "#main-cart-items .cart-item";
    var keySelector =
      block.getAttribute("data-line-key-selector") || "[data-quantity-line-key]";
    var containers;
    try {
      containers = document.querySelectorAll(lineSelector);
    } catch (error) {
      return [];
    }
    var lineCount = {};
    var byKey = {};
    for (var i = 0; i < lines.length; i += 1) {
      if (!lines[i] || !lines[i].key) continue;
      var lineKey = String(lines[i].key);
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

  root.SavedItemsCartAssociate = {
    readJson: readJson,
    associate: associate,
  };
})(typeof window !== "undefined" ? window : global);
