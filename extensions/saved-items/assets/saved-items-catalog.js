(function (root) {
  var FIELDS =
    "id title handle availableForSale featuredImage{url altText} options{name optionValues{name}} variants(first:50){pageInfo{hasNextPage endCursor} nodes{id availableForSale price{amount currencyCode} compareAtPrice{amount currencyCode} selectedOptions{name value} image{url altText}}}";
  var QUERY =
    "query SavedProducts($ids:[ID!]!){nodes(ids:$ids){... on Product{" +
    FIELDS +
    "}}}";
  var VARIANT_QUERY =
    "query SavedVariant($id:ID!){node(id:$id){... on ProductVariant{id availableForSale price{amount currencyCode} compareAtPrice{amount currencyCode} selectedOptions{name value} image{url altText} product{id}}}}";
  var MORE_QUERY =
    "query MoreVariants($id:ID!,$cursor:String){node(id:$id){... on Product{variants(first:50,after:$cursor){pageInfo{hasNextPage endCursor} nodes{id availableForSale price{amount currencyCode} compareAtPrice{amount currencyCode} selectedOptions{name value} image{url altText}}}}}}";
  var COLOUR = "color colour cor couleur farbe colore kleur farg farve vari kolor barva szin culoare";
  var SIZE = "size tamanho taille groesse grose größe talla taglia maat storlek koko rozmiar velikost meret marime";

  function gid(id, kind) {
    return String(id).indexOf("gid://") === 0
      ? String(id)
      : "gid://shopify/" + kind + "/" + String(id);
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

  function findVariant(product, variantId) {
    var nodes = (((product || {}).variants || {}).nodes) || [];
    if (!variantId) return null;
    for (var i = 0; i < nodes.length; i += 1) {
      if (numericId(nodes[i].id) === String(variantId)) return nodes[i];
    }
    return null;
  }

  var LANG =
    " AF AK AM AR AS AZ BE BG BM BN BO BR BS CA CE CKB CS CU CY DA DE DZ EE EL EN EO ES ET EU FA FF FI FIL FO FR FY GA GD GL GU GV HA HE HI HR HU HY IA ID IG II IS IT JA JV KA KI KK KL KM KN KO KS KU KW KY LA LB LG LN LO LT LU LV MG MI MK ML MN MO MR MS MT MY NB ND NE NL NN NO OM OR OS PA PL PS PT PT_BR PT_PT QU RM RN RO RU RW SA SC SD SE SG SH SI SK SL SN SO SQ SR SU SV SW TA TE TG TH TI TK TO TR TT UG UK UR UZ VI VO WO XH YI YO ZH ZH_CN ZH_TW ZU ";

  function languageCode(value) {
    var raw = String(value || "").replace(/-/g, "_").toUpperCase();
    if (LANG.indexOf(" " + raw + " ") >= 0) return raw;
    var base = raw.split("_")[0];
    return LANG.indexOf(" " + base + " ") >= 0 ? base : "";
  }

  function withContext(query, signature, country, language) {
    var parts = [];
    if (/^[A-Za-z]{2}$/.test(country || "")) {
      parts.push("country:" + String(country).toUpperCase());
    }
    var lang = languageCode(language);
    if (lang) parts.push("language:" + lang);
    if (!parts.length) return query;
    return query.replace(signature, signature + " @inContext(" + parts.join(",") + ")");
  }

  function post(config, query, signature, variables) {
    return fetch(config.path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: withContext(query, signature, config.country, config.language),
        variables: variables,
      }),
    }).then(function (response) {
      if (!response.ok) throw new Error("catalog_http");
      return response.json();
    });
  }

  function mergeVariants(product, extra) {
    product.variants = product.variants || { nodes: [] };
    product.variants.nodes = (product.variants.nodes || []).concat(extra || []);
  }

  function fillProduct(config, product, variantId) {
    var info = product.variants && product.variants.pageInfo;
    function page(cursor) {
      return post(config, MORE_QUERY, "query MoreVariants($id:ID!,$cursor:String)", {
        id: product.id,
        cursor: cursor,
      }).then(function (payload) {
        var variants = payload.data && payload.data.node && payload.data.node.variants;
        if (!variants) throw new Error("catalog_page");
        mergeVariants(product, variants.nodes);
        if (variants.pageInfo && variants.pageInfo.hasNextPage) {
          return page(variants.pageInfo.endCursor);
        }
      });
    }
    var chain = info && info.hasNextPage ? page(info.endCursor) : Promise.resolve();
    return chain.then(function () {
      if (!variantId || findVariant(product, variantId)) return product;
      return post(config, VARIANT_QUERY, "query SavedVariant($id:ID!)", {
        id: gid(variantId, "ProductVariant"),
      }).then(function (payload) {
        var node = payload.data && payload.data.node;
        if (!node && payload.errors && payload.errors.length) throw new Error("catalog_variant");
        if (node && node.product && numericId(node.product.id) === numericId(product.id)) {
          mergeVariants(product, [node]);
        }
        return product;
      });
    });
  }

  function applyPayload(slice, payload) {
    if (!payload.data && payload.errors && payload.errors.length) {
      throw new Error("catalog_query");
    }
    var nodes = (payload.data && payload.data.nodes) || [];
    var errors = payload.errors || [];
    return slice.map(function (item, offset) {
      var product = nodes[offset] || null;
      var failed = false;
      for (var i = 0; !product && i < errors.length; i += 1) {
        var path = errors[i].path;
        failed = !path || (path[0] === "nodes" && Number(path[1]) === offset);
        if (failed) break;
      }
      return {
        id: String(item.p),
        product: product,
        error: failed,
        variantId: item.v,
      };
    });
  }

  function loadSlice(config, slice) {
    return post(config, QUERY, "query SavedProducts($ids:[ID!]!)", {
      ids: slice.map(function (item) {
        return gid(item.p, "Product");
      }),
    })
      .then(function (payload) {
        return applyPayload(slice, payload);
      })
      .catch(function () {
        if (slice.length === 1) {
          return [{ id: String(slice[0].p), product: null, error: true, variantId: slice[0].v }];
        }
        var mid = Math.ceil(slice.length / 2);
        return loadSlice(config, slice.slice(0, mid)).then(function (left) {
          return loadSlice(config, slice.slice(mid)).then(function (right) {
            return left.concat(right);
          });
        });
      });
  }

  function loadProducts(config, items, onBatch) {
    var size = config.batchSize || 8;
    var index = 0;
    var list = items.map(function (item) {
      return typeof item === "string" ? { p: item, v: null } : item;
    });

    function next() {
      if (index >= list.length) return Promise.resolve();
      var slice = list.slice(index, index + size);
      index += slice.length;
      return loadSlice(config, slice)
        .then(function (mapped) {
          return Promise.all(
            mapped.map(function (entry) {
              if (!entry.product) return entry;
              return fillProduct(config, entry.product, entry.variantId)
                .then(function (product) {
                  entry.product = product;
                  return entry;
                })
                .catch(function () {
                  entry.error = true;
                  return entry;
                });
            }),
          );
        })
        .then(onBatch)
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
    languageCode: languageCode,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = root.SavedItemsCatalog;
  }
})(typeof window !== "undefined" ? window : global);
