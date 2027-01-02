(function (root) {
  var COLOUR = "color colour cor couleur farbe colore kleur farg farve vari kolor barva szin culoare";
  var SIZE = "size tamanho taille groesse grose größe talla taglia maat storlek koko rozmiar velikost meret marime";

  function optionValue(options, names) {
    if (!options) return "";
    for (var i = 0; i < options.length; i += 1) {
      var name = String(options[i].name || "").toLowerCase();
      if (names.indexOf(name) >= 0) return options[i].value || "";
    }
    return "";
  }

  function named(list, name) {
    return (" " + list + " ").indexOf(" " + String(name || "").toLowerCase() + " ") >= 0;
  }

  function sizeOptionName(product) {
    var options = (product && product.options) || [];
    var i;
    for (i = 0; i < options.length; i += 1) {
      if (named(SIZE, options[i].name)) return options[i].name;
    }
    var colourNamed = false;
    for (i = 0; i < options.length; i += 1) {
      if (named(COLOUR, options[i].name)) colourNamed = true;
    }
    if (colourNamed) {
      for (i = 0; i < options.length; i += 1) {
        var other = String(options[i].name || "");
        if (!named(COLOUR, other) && other.toLowerCase() !== "title") return other;
      }
    }
    for (i = 0; i < options.length; i += 1) {
      var fallback = String(options[i].name || "");
      if (!named(COLOUR, fallback) && fallback.toLowerCase() !== "title") return fallback;
    }
    return "";
  }

  function colourOf(product, variant) {
    var fromVariant = optionValue(variant && variant.selectedOptions, COLOUR.split(" "));
    if (fromVariant) return fromVariant;
    var sizeName = String(sizeOptionName(product) || "").toLowerCase();
    var options = (variant && variant.selectedOptions) || [];
    for (var i = 0; i < options.length; i += 1) {
      var name = String(options[i].name || "").toLowerCase();
      if (name && name !== sizeName && name !== "title") return options[i].value || "";
    }
    var productOptions = (product && product.options) || [];
    for (var j = 0; j < productOptions.length; j += 1) {
      if (named(COLOUR, productOptions[j].name)) {
        var values = productOptions[j].optionValues || [];
        if (values.length === 1) return values[0].name || "";
      }
    }
    return "";
  }

  function pageNode() { return typeof document === "undefined" ? null : document.querySelector("[data-saved-items-page]"); }
  function label(name) {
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
  function unavailable(item, details) {
    var detail = details && details[item.p];
    if (!detail || detail.error) return false;
    if (!detail.product) return true;
    return Boolean(item.v && root.SavedItemsCatalog && !root.SavedItemsCatalog.findVariant(detail.product, item.v));
  }

  root.SavedItemsPageOptions = {
    optionValue: optionValue,
    sizeOptionName: sizeOptionName,
    colourOf: colourOf,
    label: label,
    fill: fill,
    announce: announce,
    unavailable: unavailable,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = root.SavedItemsPageOptions;
  }
})(typeof window !== "undefined" ? window : global);
