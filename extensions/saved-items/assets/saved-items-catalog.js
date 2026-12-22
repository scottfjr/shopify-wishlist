(function (root) {
  var QUERY =
    "query SavedProducts($ids:[ID!]!){nodes(ids:$ids){... on Product{id title handle availableForSale featuredImage{url altText} options{name optionValues{name}} variants(first:50){nodes{id availableForSale price{amount currencyCode} compareAtPrice{amount currencyCode} selectedOptions{name value} image{url altText}}}}}}";

  function gid(id) {
    return String(id).indexOf("gid://") === 0
      ? String(id)
      : "gid://shopify/Product/" + String(id);
  }

  function numericId(gidValue) {
    var parts = String(gidValue || "").split("/");
    return parts[parts.length - 1] || "";
  }

  function optionValue(options, names) {
    if (!options) return "";
    for (var i = 0; i < options.length; i += 1) {
      var name = String(options[i].name || "").toLowerCase();
      if (names.indexOf(name) >= 0) return options[i].value || "";
    }
    return "";
  }

  function colourOf(product, variant) {
    var fromVariant = optionValue(variant && variant.selectedOptions, [
      "color",
      "colour",
    ]);
    if (fromVariant) return fromVariant;
    var options = (product && product.options) || [];
    for (var i = 0; i < options.length; i += 1) {
      var name = String(options[i].name || "").toLowerCase();
      if (name === "color" || name === "colour") {
        var values = options[i].optionValues || [];
        if (values.length === 1) return values[0].name || "";
      }
    }
    return "";
  }

  function sizeOptionName(product) {
    var options = (product && product.options) || [];
    for (var i = 0; i < options.length; i += 1) {
      var name = String(options[i].name || "").toLowerCase();
      if (name === "size") return options[i].name;
    }
    for (var j = 0; j < options.length; j += 1) {
      var other = String(options[j].name || "");
      var lower = other.toLowerCase();
      if (lower !== "color" && lower !== "colour" && lower !== "title") {
        return other;
      }
    }
    return "";
  }

  function findVariant(product, variantId) {
    var nodes = (((product || {}).variants || {}).nodes) || [];
    if (!variantId) return nodes[0] || null;
    for (var i = 0; i < nodes.length; i += 1) {
      if (numericId(nodes[i].id) === String(variantId)) return nodes[i];
    }
    return nodes[0] || null;
  }

  function contextQuery(country, language) {
    var parts = [];
    if (/^[A-Za-z]{2}$/.test(country || "")) {
      parts.push("country:" + String(country).toUpperCase());
    }
    if (/^[A-Za-z]{2}$/.test(language || "")) {
      parts.push("language:" + String(language).toUpperCase());
    }
    if (!parts.length) return QUERY;
    return QUERY.replace(
      "query SavedProducts($ids:[ID!]!)",
      "query SavedProducts($ids:[ID!]!) @inContext(" + parts.join(",") + ")",
    );
  }

  function fetchBatch(config, ids) {
    return fetch(config.path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: contextQuery(config.country, config.language),
        variables: { ids: ids.map(gid) },
      }),
    }).then(function (response) {
      if (!response.ok) throw new Error("catalog_http");
      return response.json();
    });
  }

  function loadProducts(config, productIds, onBatch) {
    var size = config.batchSize || 8;
    var index = 0;

    function next() {
      if (index >= productIds.length) return Promise.resolve();
      var slice = productIds.slice(index, index + size);
      index += slice.length;
      return fetchBatch(config, slice)
        .then(function (payload) {
          if (payload.errors && payload.errors.length) {
            throw new Error("catalog_query");
          }
          var nodes = (payload.data && payload.data.nodes) || [];
          var mapped = slice.map(function (id, offset) {
            return { id: String(id), product: nodes[offset] || null, error: false };
          });
          onBatch(mapped);
        })
        .catch(function () {
          if (slice.length === 1) {
            onBatch([{ id: String(slice[0]), product: null, error: true }]);
            return;
          }
          size = 1;
          index -= slice.length;
        })
        .then(next);
    }

    return next();
  }

  root.SavedItemsCatalog = {
    loadProducts: loadProducts,
    numericId: numericId,
    colourOf: colourOf,
    sizeOptionName: sizeOptionName,
    findVariant: findVariant,
    optionValue: optionValue,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = root.SavedItemsCatalog;
  }
})(typeof window !== "undefined" ? window : global);
