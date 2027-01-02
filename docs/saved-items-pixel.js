// Reference custom pixel for Saved Items. Paste into Shopify admin:
// Settings > Customer events > Add custom pixel.
// Require analytics consent. The pixel loads only after that consent.

var ITEM_KEYS = [
  "event_id",
  "schema_version",
  "product_id",
  "variant_id",
  "market_key",
  "size_selected",
  "price_amount",
  "price_currency",
  "language",
  "surface",
];
var PAGE_KEYS = ["event_id", "schema_version", "market_key", "language"];
var DIAGNOSTIC_KEYS = ["schema_version", "kind", "count"];
var PERSONAL_KEYS = [
  "email",
  "phone",
  "customer_id",
  "customerId",
  "first_name",
  "last_name",
  "firstName",
  "lastName",
];

function unexpectedField(data, allowed) {
  var keys = Object.keys(data);
  for (var i = 0; i < keys.length; i += 1) {
    if (PERSONAL_KEYS.indexOf(keys[i]) >= 0) return "personal_data";
    if (allowed.indexOf(keys[i]) < 0) return "unexpected_field";
  }
  return null;
}

function missingKey(data, keys) {
  for (var i = 0; i < keys.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(data, keys[i])) return keys[i];
  }
  return null;
}

function validateItem(data, eventName) {
  if (!data || typeof data !== "object") return "payload missing";
  var extra = unexpectedField(data, ITEM_KEYS);
  if (extra) return extra;
  var missing = missingKey(data, ITEM_KEYS);
  if (missing) return missing;
  if (typeof data.event_id !== "string" || !data.event_id) return "event_id";
  if (data.schema_version !== 1) return "schema_version";
  if (typeof data.product_id !== "string" || !data.product_id) return "product_id";
  if (data.variant_id != null && typeof data.variant_id !== "string") {
    return "variant_id";
  }
  if (typeof data.market_key !== "string") return "market_key";
  if (typeof data.size_selected !== "boolean") return "size_selected";
  if (data.price_amount != null && typeof data.price_amount !== "string") {
    return "price_amount";
  }
  if (data.price_currency != null && typeof data.price_currency !== "string") {
    return "price_currency";
  }
  if (typeof data.language !== "string") return "language";
  if (eventName === "saved_items:remove") {
    if (data.surface != null && typeof data.surface !== "string") return "surface";
  } else if (typeof data.surface !== "string") return "surface";
  return null;
}

function validatePageView(data) {
  if (!data || typeof data !== "object") return "payload missing";
  var extra = unexpectedField(data, PAGE_KEYS);
  if (extra) return extra;
  var missing = missingKey(data, PAGE_KEYS);
  if (missing) return missing;
  if (typeof data.event_id !== "string" || !data.event_id) return "event_id";
  if (data.schema_version !== 1) return "schema_version";
  if (typeof data.market_key !== "string") return "market_key";
  if (typeof data.language !== "string") return "language";
  return null;
}

function validateDiagnostic(data) {
  if (!data || typeof data !== "object") return "payload missing";
  var extra = unexpectedField(data, DIAGNOSTIC_KEYS);
  if (extra) return extra;
  if (data.schema_version !== 1) return "schema_version";
  if (data.kind !== "ambiguous_size" && data.kind !== "unmatched_market") {
    return "kind";
  }
  if (data.count !== 1) return "count";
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
    var problem = validateItem(event.customData, name);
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
