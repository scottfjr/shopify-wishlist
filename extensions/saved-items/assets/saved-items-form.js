(function (root) {
  function ownerId(form, block) {
    try {
      var owner = form.querySelector(
        block.getAttribute("data-product-id-selector") || '[name="product-id"]',
      );
      return owner && owner.value ? String(owner.value) : "";
    } catch (error) {
      return null;
    }
  }

  function productFormChoice(block) {
    if (!block || !block.closest) return { form: null, ambiguous: false };
    var productId = String(block.getAttribute("data-product-id") || "");
    var nested = block.closest("form");
    if (nested) {
      var nestedOwner = ownerId(nested, block);
      if (nestedOwner === null) return { form: null, ambiguous: true };
      if (!nestedOwner || nestedOwner === productId) {
        return { form: nested, ambiguous: false };
      }
    }
    var selector =
      block.getAttribute("data-variant-input-selector") || '[name="id"]';
    var scope =
      block.closest("[data-saved-items-quickview-root]") ||
      block.closest("product-info") ||
      block.closest(".shopify-section, .product, [data-section-id]") ||
      block.parentElement;
    if (!scope || !scope.querySelectorAll) return { form: null, ambiguous: false };
    var forms = scope.querySelectorAll("form");
    var matched = [];
    var matchedCart = [];
    var plain = [];
    var plainCart = [];
    for (var i = 0; i < forms.length; i += 1) {
      var form = forms[i];
      try {
        if (!form.querySelector(selector)) continue;
      } catch (error) {
        return { form: null, ambiguous: true };
      }
      var id = ownerId(form, block);
      if (id === null) return { form: null, ambiguous: true };
      var cart = form.getAttribute("data-type") === "add-to-cart-form";
      if (id) {
        if (id !== productId) continue;
        matched.push(form);
        if (cart) matchedCart.push(form);
      } else {
        plain.push(form);
        if (cart) plainCart.push(form);
      }
    }
    if (matched.length === 1) return { form: matched[0], ambiguous: false };
    if (matchedCart.length === 1) return { form: matchedCart[0], ambiguous: false };
    if (matched.length > 1) return { form: null, ambiguous: true };
    if (plainCart.length === 1) return { form: plainCart[0], ambiguous: false };
    if (plain.length === 1) return { form: plain[0], ambiguous: false };
    return { form: null, ambiguous: plain.length > 1 };
  }

  function productForm(block) {
    var choice = productFormChoice(block);
    return choice.ambiguous ? null : choice.form;
  }

  function selectedVariantId(block) {
    var choice = productFormChoice(block);
    if (choice.ambiguous || !choice.form) return null;
    var nodes;
    try {
      nodes = choice.form.querySelectorAll(
        block.getAttribute("data-variant-input-selector") || '[name="id"]',
      );
    } catch (error) {
      return null;
    }
    var found = "";
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      var values = [];
      if (node.tagName === "SELECT" && node.multiple) {
        for (var j = 0; j < node.options.length; j += 1) {
          if (node.options[j].selected) values.push(String(node.options[j].value || ""));
        }
      } else if (node.type !== "radio" && node.type !== "checkbox") {
        values.push(node.value ? String(node.value) : "");
      } else if (node.checked) {
        values.push(node.value ? String(node.value) : "");
      }
      for (var k = 0; k < values.length; k += 1) {
        if (!values[k]) continue;
        if (found && found !== values[k]) return null;
        found = values[k];
      }
    }
    return found || null;
  }

  function logAmbiguousSave(productId, reason) {
    console.log(
      JSON.stringify({
        level: "info",
        message: "saved_items_ambiguous_size",
        productId: String(productId),
        reason: reason,
        at: new Date().toISOString(),
      }),
    );
    if (typeof window !== "undefined" && window.SavedItemsAnalytics) {
      window.SavedItemsAnalytics.diagnostic("ambiguous_size");
    }
  }

  function attach(api) {
    if (!api) return api;
    api.productForm = productForm;
    api.productFormChoice = productFormChoice;
    api.selectedVariantId = selectedVariantId;
    api.logAmbiguousSave = logAmbiguousSave;
    return api;
  }

  var exported = {
    attach: attach,
    productForm: productForm,
    productFormChoice: productFormChoice,
    selectedVariantId: selectedVariantId,
    logAmbiguousSave: logAmbiguousSave,
  };

  if (typeof module === "object" && module.exports) {
    module.exports = exported;
  }
  if (root.SavedItems) attach(root.SavedItems);
  root.SavedItemsForm = exported;
})(typeof window !== "undefined" ? window : global);
