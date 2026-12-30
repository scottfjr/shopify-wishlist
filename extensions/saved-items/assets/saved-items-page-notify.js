(function (root) {
  var catalog = root.SavedItemsCatalog;
  var pageApi = root.SavedItemsPage;
  if (!catalog || !pageApi || typeof document === "undefined") return;

  function readJson(selector) {
    var node = document.querySelector(selector);
    if (!node || !node.textContent) return null;
    try {
      return JSON.parse(node.textContent);
    } catch (error) {
      return null;
    }
  }

  function labels(page) {
    var template = page.querySelector("[data-saved-items-page-labels]");
    var rootNode = template ? template.content || template : page;
    function text(name) {
      var node = rootNode.querySelector("[data-label-" + name + "]");
      return node ? node.textContent : "";
    }
    return {
      notify: text("notify"),
      email: text("notify-email"),
      size: text("notify-size"),
      consent: text("notify-consent"),
      success: text("notify-success"),
      cannot: text("notify-cannot"),
      submit: text("notify-submit"),
      failed: text("notify-failed") || text("failed-write"),
    };
  }

  function proxyBase(state) {
    return (state && state.proxyPath) || "/apps/saved-items";
  }

  function offerUrl(page, state) {
    var language = page.getAttribute("data-locale") || "";
    return (
      proxyBase(state) +
      "/back-in-stock?marketKey=" +
      encodeURIComponent(state.marketKey || "") +
      "&language=" +
      encodeURIComponent(language)
    );
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function variantLabel(variant) {
    var options = variant.selectedOptions || [];
    var parts = [];
    for (var i = 0; i < options.length; i += 1) {
      if (options[i] && options[i].value) parts.push(options[i].value);
    }
    return parts.length ? parts.join(" / ") : catalog.numericId(variant.id);
  }

  function soldOut(item) {
    var detail = pageApi.state.details[item.p];
    var product = detail && detail.product;
    if (!product) return false;
    var variant = item.v ? catalog.findVariant(product, item.v) : null;
    if (variant) return variant.availableForSale === false;
    var variants =
      product.variants && product.variants.nodes ? product.variants.nodes : [];
    if (!variants.length) return product.availableForSale === false;
    for (var i = 0; i < variants.length; i += 1) {
      if (variants[i].availableForSale !== false) return false;
    }
    return true;
  }

  function currentItems(state) {
    if (state.signedIn) return pageApi.state.items || [];
    if (!state.marketKey || !root.SavedItems) return [];
    return root.SavedItems.readGuestList(state.marketKey, root.localStorage);
  }

  function decorate(page, state, offer) {
    if (!offer || !offer.offered) return;
    var strings = labels(page);
    var items = currentItems(state);
    var entries = page.querySelectorAll("[data-saved-items-entry]");
    for (var i = 0; i < entries.length; i += 1) {
      var productId = entries[i].getAttribute("data-product-id");
      var item = null;
      for (var j = 0; j < items.length; j += 1) {
        if (String(items[j].p) === String(productId)) item = items[j];
      }
      if (!item || !soldOut(item)) continue;
      if (entries[i].querySelector("[data-saved-items-notify]")) continue;
      var button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-saved-items-notify", "");
      button.setAttribute("data-product-id", String(item.p));
      button.textContent = strings.notify;
      entries[i].querySelector(".saved-items-page__body").appendChild(button);
    }
  }

  function showForm(page, state, offer, item) {
    var strings = labels(page);
    var existing = page.querySelector("[data-saved-items-notify-form]");
    if (existing) existing.remove();
    var form = document.createElement("form");
    form.setAttribute("data-saved-items-notify-form", "");
    var html = "";
    if (offer.signedIn) {
      html +=
        '<label>' +
        strings.email +
        '<input name="email" type="email" value="' +
        String(offer.email || "").replace(/"/g, "") +
        '" disabled></label>';
    } else {
      html +=
        '<label>' +
        strings.email +
        '<input name="email" type="email" required></label>';
    }
    var detail = pageApi.state.details[item.p];
    var product = detail && detail.product;
    var variants =
      product && product.variants && product.variants.nodes
        ? product.variants.nodes
        : [];
    if (!item.v && variants.length) {
      html += '<label>' + strings.size + '<select name="variantId" required>';
      html += '<option value=""></option>';
      for (var i = 0; i < variants.length; i += 1) {
        if (variants[i].availableForSale !== false) continue;
        html +=
          '<option value="' +
          catalog.numericId(variants[i].id) +
          '">' +
          escapeHtml(variantLabel(variants[i])) +
          "</option>";
      }
      html += "</select></label>";
    }
    html +=
      '<label><input name="consent" type="checkbox" required> ' +
      (offer.consentLabel || "") +
      "</label>";
    html +=
      '<button type="submit">' + strings.submit + "</button>";
    html += '<p data-saved-items-notify-status hidden></p>';
    form.innerHTML = html;
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var status = form.querySelector("[data-saved-items-notify-status]");
      var consent = form.querySelector('[name="consent"]');
      if (!consent || !consent.checked) {
        status.hidden = false;
        status.textContent = strings.consent;
        return;
      }
      var variantField = form.querySelector('[name="variantId"]');
      var variantId = item.v || (variantField && variantField.value) || "";
      if (!variantId) {
        status.hidden = false;
        status.textContent = strings.size;
        return;
      }
      var emailField = form.querySelector('[name="email"]');
      var body = {
        marketKey: state.marketKey,
        productId: String(item.p),
        variantId: String(variantId),
        consent: true,
        language: page.getAttribute("data-locale") || "",
      };
      if (emailField) body.email = emailField.value;
      fetch(proxyBase(state) + "/back-in-stock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
        .then(function (response) {
          return response.json().then(function (payload) {
            return { ok: response.ok, payload: payload };
          });
        })
        .then(function (result) {
          status.hidden = false;
          if (result.ok) {
            status.textContent = strings.success;
            return;
          }
          status.textContent =
            result.payload && result.payload.error === "cannot_offer"
              ? strings.cannot
              : result.payload && result.payload.error === "consent_required"
                ? strings.consent
                : strings.failed;
        })
        .catch(function () {
          status.hidden = false;
          status.textContent = strings.failed;
        });
    });
    page.appendChild(form);
  }

  function start() {
    var page = document.querySelector("[data-saved-items-page]");
    var state = readJson("[data-saved-items-state]");
    if (!page || !state || !state.marketKey) return;
    fetch(offerUrl(page, state))
      .then(function (response) {
        return response.ok ? response.json() : { offered: false };
      })
      .then(function (offer) {
        decorate(page, state, offer);
        var list = page.querySelector("[data-saved-items-page-list]");
        if (list && root.MutationObserver) {
          new MutationObserver(function () {
            decorate(page, state, offer);
          }).observe(list, { childList: true });
        }
        page.addEventListener("click", function (event) {
          var button =
            event.target && event.target.closest
              ? event.target.closest("[data-saved-items-notify]")
              : null;
          if (!button) return;
          var productId = button.getAttribute("data-product-id");
          var items = currentItems(state);
          for (var i = 0; i < items.length; i += 1) {
            if (String(items[i].p) === String(productId)) {
              showForm(page, state, offer, items[i]);
              return;
            }
          }
        });
      })
      .catch(function () {});
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(typeof window !== "undefined" ? window : global);
