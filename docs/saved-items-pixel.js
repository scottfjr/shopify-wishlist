// Reference custom pixel for Saved Items. Paste into Shopify admin:
// Settings > Customer events > Add custom pixel.
// Require analytics consent. The pixel loads only after that consent.

function validateItem(data) {
  if (!data || typeof data !== "object") return "payload missing";
  if (typeof data.event_id !== "string" || !data.event_id) return "event_id";
  if (data.schema_version !== 1) return "schema_version";
  if (data.product_id != null && typeof data.product_id !== "string") {
    return "product_id";
  }
  if (data.variant_id != null && typeof data.variant_id !== "string") {
    return "variant_id";
  }
  if (data.market_key != null && typeof data.market_key !== "string") {
    return "market_key";
  }
  if (typeof data.size_selected !== "boolean") return "size_selected";
  if (data.price_amount != null && typeof data.price_amount !== "string") {
    return "price_amount";
  }
  if (data.price_currency != null && typeof data.price_currency !== "string") {
    return "price_currency";
  }
  return null;
}

function validatePageView(data) {
  if (!data || typeof data !== "object") return "payload missing";
  if (typeof data.event_id !== "string" || !data.event_id) return "event_id";
  if (data.schema_version !== 1) return "schema_version";
  return null;
}

function validateDiagnostic(data) {
  if (!data || typeof data !== "object") return "payload missing";
  if (data.schema_version !== 1) return "schema_version";
  if (data.kind !== "ambiguous_size" && data.kind !== "unmatched_market") {
    return "kind";
  }
  if (data.count !== 1) return "count";
  if (data.customer_id || data.email || data.customerId) return "personal_data";
  return null;
}

var ITEM_EVENTS = [
  "saved_items:save",
  "saved_items:remove",
  "saved_items:move_to_bag",
  "saved_items:move_from_bag",
];

ITEM_EVENTS.forEach(function (name) {
  analytics.subscribe(name, function (event) {
    var problem = validateItem(event.customData);
    if (problem) {
      console.log("saved_items_pixel_invalid", name, problem);
      return;
    }
    console.log("saved_items_pixel", name, event.customData);
  });
});

analytics.subscribe("saved_items:page_view", function (event) {
  var problem = validatePageView(event.customData);
  if (problem) {
    console.log("saved_items_pixel_invalid", "saved_items:page_view", problem);
    return;
  }
  console.log("saved_items_pixel", "saved_items:page_view", event.customData);
});

analytics.subscribe("saved_items:diagnostic", function (event) {
  var problem = validateDiagnostic(event.customData);
  if (problem) {
    console.log("saved_items_pixel_invalid", "saved_items:diagnostic", problem);
    return;
  }
  console.log("saved_items_pixel", "saved_items:diagnostic", event.customData);
});

