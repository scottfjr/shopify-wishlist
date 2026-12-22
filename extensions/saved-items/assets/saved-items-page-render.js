(function (root) {
  var catalog = root.SavedItemsCatalog;
  if (!catalog) return;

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

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function labels(page) {
    var template = page.querySelector("[data-saved-items-page-labels]");
    var rootNode = template ? template.content || template : page;
    function text(name) {
      var node = rootNode.querySelector("[data-label-" + name + "]");
      return node ? node.textContent : "";
    }
    return {
      remove: text("remove"),
      size: text("size"),
      unavailable: text("unavailable"),
      oos: text("oos"),
      cheaper: text("cheaper"),
      loading: text("loading"),
      failed: text("failed"),
      colour: text("colour"),
      failedWrite: text("failed-write"),
      retry: text("retry"),
    };
  }

  function money(price) {
    return price ? escapeHtml(price.currency + " " + price.amount) : "";
  }

  function cheaper(current, saved) {
    return Boolean(
      current &&
        saved &&
        current.currency === saved.currency &&
        Number(current.amount) < Number(saved.amount),
    );
  }

  function renderEmpty(page, empty) {
    var emptyNode = page.querySelector("[data-saved-items-page-empty]");
    var list = page.querySelector("[data-saved-items-page-list]");
    if (emptyNode) emptyNode.hidden = !empty;
    if (list) list.hidden = empty;
  }

  function entryHtml(item, detail, strings, hideUnavailable) {
    var product = detail && detail.product;
    var failed = detail && detail.error;
    var missing = detail && !detail.error && !product;
    var variant = product ? catalog.findVariant(product, item.v) : null;
    var unresolved = Boolean(!failed && product && item.v && !variant);
    if ((missing || unresolved) && hideUnavailable) return "";
    var price =
      variant && variant.price
        ? {
            amount: String(variant.price.amount),
            currency: variant.price.currencyCode,
          }
        : null;
    var compare =
      variant && variant.compareAtPrice
        ? {
            amount: String(variant.compareAtPrice.amount),
            currency: variant.compareAtPrice.currencyCode,
          }
        : null;
    var colour = product ? colourOf(product, variant) : "";
    var sizeName = product ? sizeOptionName(product) : "";
    var savedSize = variant
      ? optionValue(variant.selectedOptions, [
          String(sizeName || "size").toLowerCase(),
        ])
      : "";
    var variants =
      product && product.variants && product.variants.nodes
        ? product.variants.nodes
        : [];
    var image =
      (variant && variant.image && variant.image.url) ||
      (product && product.featuredImage && product.featuredImage.url) ||
      "";
    var heading = product
      ? product.title
      : !detail
        ? strings.loading
        : failed
          ? strings.failed
          : strings.unavailable;
    var status = !detail
      ? strings.loading
      : failed
        ? strings.failed
        : missing || unresolved
          ? strings.unavailable
          : variant && variant.availableForSale === false
            ? strings.oos
            : product && !variant && product.availableForSale === false
              ? strings.oos
              : "";
    var sizeControl = "";
    if (product && sizeName && variants.length && !missing && !failed) {
      sizeControl =
        '<label class="saved-items-page__size">' +
        escapeHtml(strings.size) +
        '<select data-saved-items-size data-product-id="' +
        escapeHtml(item.p) +
        '">';
      var matched = false;
      if (!item.v || !variant) {
        sizeControl +=
          '<option value="" selected disabled>' +
          escapeHtml(item.v ? strings.unavailable : strings.size) +
          "</option>";
      }
      for (var i = 0; i < variants.length; i += 1) {
        var option = variants[i];
        var value = catalog.numericId(option.id);
        var label =
          optionValue(option.selectedOptions, [
            String(sizeName).toLowerCase(),
          ]) || value;
        if (option.availableForSale === false) {
          label += " (" + strings.oos + ")";
        }
        if (catalog.numericId(item.v) === String(value)) matched = true;
        sizeControl +=
          '<option value="' +
          escapeHtml(value) +
          '"' +
          (catalog.numericId(item.v) === String(value) ? " selected" : "") +
          ">" +
          escapeHtml(label) +
          "</option>";
      }
      if (item.v && !matched && variant) {
        sizeControl +=
          '<option value="' +
          escapeHtml(item.v) +
          '" selected>' +
          escapeHtml(savedSize || item.v) +
          "</option>";
      }
      sizeControl += "</select></label>";
    }
    return (
      '<article class="saved-items-page__item' +
      (missing || unresolved ? " saved-items-page__item--unavailable" : "") +
      '" data-saved-items-entry data-product-id="' +
      escapeHtml(item.p) +
      '">' +
      (image
        ? '<img class="saved-items-page__image" src="' +
          escapeHtml(image) +
          '" alt="">'
        : "") +
      '<div class="saved-items-page__body"><h2>' +
      escapeHtml(heading) +
      "</h2>" +
      (colour
        ? "<p>" + escapeHtml(strings.colour) + ": " + escapeHtml(colour) + "</p>"
        : "") +
      (savedSize && !sizeControl
        ? "<p>" + escapeHtml(strings.size) + ": " + escapeHtml(savedSize) + "</p>"
        : "") +
      sizeControl +
      (price
        ? '<p class="saved-items-page__price">' +
          (compare && Number(compare.amount) > Number(price.amount)
            ? "<s data-saved-items-compare>" + money(compare) + "</s> "
            : "") +
          "<span data-saved-items-price>" +
          money(price) +
          "</span></p>"
        : "") +
      (cheaper(price, item.pr)
        ? "<p data-saved-items-cheaper>" + escapeHtml(strings.cheaper) + "</p>"
        : "") +
      (status
        ? "<p data-saved-items-availability>" + escapeHtml(status) + "</p>"
        : "") +
      (failed
        ? '<button type="button" data-saved-items-page-retry data-product-id="' +
          escapeHtml(item.p) +
          '">' +
          escapeHtml(strings.retry) +
          "</button>"
        : "") +
      '<button type="button" data-saved-items-page-remove data-product-id="' +
      escapeHtml(item.p) +
      '">' +
      escapeHtml(strings.remove) +
      "</button></div></article>"
    );
  }

  function render(page, items, details) {
    var strings = labels(page);
    var hide = page.getAttribute("data-unavailable-items") === "hide";
    var list = page.querySelector("[data-saved-items-page-list]");
    if (!list) return strings;
    if (!items.length) {
      list.innerHTML = "";
      renderEmpty(page, true);
      return strings;
    }
    renderEmpty(page, false);
    var html = "";
    var visible = 0;
    for (var i = 0; i < items.length; i += 1) {
      var markup = "";
      try {
        markup = entryHtml(items[i], details[items[i].p], strings, hide);
      } catch (error) {
        markup = entryHtml(items[i], { error: true }, strings, false);
      }
      if (markup) {
        html += markup;
        visible += 1;
      }
    }
    list.innerHTML = html;
    if (!visible) renderEmpty(page, true);
    return strings;
  }

  root.SavedItemsPageRender = {
    labels: labels,
    render: render,
    cheaper: cheaper,
  };
})(typeof window !== "undefined" ? window : global);
