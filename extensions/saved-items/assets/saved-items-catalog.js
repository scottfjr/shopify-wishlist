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
  function gid(id, kind) {
    return String(id).indexOf("gid://") === 0
      ? String(id)
      : "gid://shopify/" + kind + "/" + String(id);
  }

  function numericId(gidValue) {
    var parts = String(gidValue || "").split("/");
    return parts[parts.length - 1] || "";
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
    return root.SavedItems.postCatalog(
      config.path,
      {
        query: withContext(query, signature, config.country, config.language),
        variables: variables,
      },
      config.timeoutMs,
    );
  }

  function mergeVariants(product, extra) {
    product.variants = product.variants || { nodes: [] };
    product.variants.nodes = (product.variants.nodes || []).concat(extra || []);
  }

  function retry(task, retried) {
    return task().catch(function (error) {
      if (retried) throw error;
      return retry(task, true);
    });
  }

  function fillProduct(config, product, variantId) {
    var info = product.variants && product.variants.pageInfo;
    function page(cursor) {
      return retry(function () {
        return post(config, MORE_QUERY, "query MoreVariants($id:ID!,$cursor:String)", {
          id: product.id,
          cursor: cursor,
        }).then(function (payload) {
          if (payload.errors && payload.errors.length) throw new Error("catalog_page");
          var variants =
            payload.data && payload.data.node && payload.data.node.variants;
          if (!variants || !Array.isArray(variants.nodes)) throw new Error("catalog_page");
          mergeVariants(product, variants.nodes);
          return variants.pageInfo;
        });
      }).then(function (pageInfo) {
        if (pageInfo && pageInfo.hasNextPage) return page(pageInfo.endCursor);
      });
    }
    var chain = info && info.hasNextPage ? page(info.endCursor) : Promise.resolve();
    return chain.then(function () {
      if (!variantId || findVariant(product, variantId)) return product;
      return retry(function () {
        return post(config, VARIANT_QUERY, "query SavedVariant($id:ID!)", {
          id: gid(variantId, "ProductVariant"),
        }).then(function (payload) {
          if (!payload.data || !("node" in payload.data)) throw new Error("catalog_variant");
          if (payload.errors && payload.errors.length) throw new Error("catalog_variant");
          var node = payload.data.node;
          if (!node) return product;
          if (!node.product || !node.product.id) throw new Error("catalog_variant");
          if (numericId(node.product.id) !== numericId(product.id)) return product;
          if (numericId(node.id) !== String(variantId)) throw new Error("catalog_variant");
          mergeVariants(product, [node]);
          return product;
        });
      });
    });
  }

  function applyPayload(slice, payload) {
    if (!payload || !payload.data || !Array.isArray(payload.data.nodes)) {
      throw new Error("catalog_query");
    }
    var nodes = payload.data.nodes;
    var errors = payload.errors || [];
    return slice.map(function (item, offset) {
      var product = offset < nodes.length ? nodes[offset] : undefined;
      var failed =
        product === undefined ||
        Boolean(product && (!product.variants || !Array.isArray(product.variants.nodes)));
      for (var i = 0; !failed && i < errors.length; i += 1) {
        var path = errors[i].path;
        failed = !path || (path[0] === "nodes" && Number(path[1]) === offset);
      }
      return { id: String(item.p), product: failed ? null : product || null, error: failed, variantId: item.v };
    });
  }

  function loadSlice(config, slice, retried) {
    return post(config, QUERY, "query SavedProducts($ids:[ID!]!)", {
      ids: slice.map(function (item) {
        return gid(item.p, "Product");
      }),
    })
      .then(function (payload) {
        var mapped = applyPayload(slice, payload);
        var failed = [];
        for (var i = 0; i < mapped.length; i += 1) {
          if (mapped[i].error) failed.push(slice[i]);
        }
        if (!failed.length || retried) return mapped;
        return loadSlice(config, failed, true).then(function (again) {
          var byId = {};
          for (var j = 0; j < again.length; j += 1) byId[again[j].id] = again[j];
          return mapped.map(function (entry) {
            return byId[entry.id] || entry;
          });
        });
      })
      .catch(function () {
        if (!retried) return loadSlice(config, slice, true);
        return slice.map(function (item) {
          return { id: String(item.p), product: null, error: true, variantId: item.v };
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
    findVariant: findVariant,
    languageCode: languageCode,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = root.SavedItemsCatalog;
  }
})(typeof window !== "undefined" ? window : global);
