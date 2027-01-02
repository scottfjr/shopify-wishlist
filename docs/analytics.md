# Analytics

Saved Items publishes custom customer events through Shopify's
`Shopify.analytics.publish` call. A merchant custom pixel subscribes
with `analytics.subscribe` and reads the payload from `event.customData`.
Consent gating happens at the pixel: create the custom pixel with the
analytics purpose required, so Shopify loads it only after that consent.

The app itself publishes from the storefront and consumes nothing. There
is no app web pixel extension and no extra access scope.

## Mixpanel

Whether Mixpanel's Shopify app consumes these custom events is unknown
from public Mixpanel and Five Thrive documentation. Mixpanel's Shopify
guide describes a merchant-authored custom pixel that subscribes to
named Shopify events. It does not say the Mixpanel Shopify app consumes
arbitrary custom events. The design does not depend on that answer.
Mixpanel wiring stays with the integration team.

## Event names

| Event | Name |
| --- | --- |
| Save | `saved_items:save` |
| Remove | `saved_items:remove` |
| Move to bag | `saved_items:move_to_bag` |
| Move from bag to saved items | `saved_items:move_from_bag` |
| Saved items page view | `saved_items:page_view` |
| Diagnostic | `saved_items:diagnostic` |

Guest actions publish on the same basis as signed-in actions.

## Item payload (`schema_version` 1)

- `event_id`
- `schema_version`
- `product_id`
- `variant_id` (`null` when the save is product-only)
- `market_key`
- `size_selected`
- `price_amount` and `price_currency` (`null` where unknown)
- `language`
- `surface` (the stored `w` value), on remove events as well as saves.
  On a remove event, `surface` is the stored `w` exactly, and `null`
  when the entry has no `w`.

Every field is present. `null` is permitted only for `variant_id`,
`price_amount`, `price_currency`, and `surface` on remove events.

The page-view event carries `event_id`, `schema_version`, `market_key`
and `language`. Every field is present.

No personal identifiers appear in any event payload.

## Diagnostic payload

In-page FR-SAVE-12 / FR-SAVE-14 ambiguity cases and render-time
FR-MKT-11 unmatched-market cases publish `saved_items:diagnostic`:

- `schema_version`: 1
- `kind`: `ambiguous_size` or `unmatched_market`
- `count`: 1

Counts only. No personal data. The series is a trend, not a total,
because the pixel is consent-gated. Until a server-side diagnostics
endpoint exists (OQ-1), FR-MKT-11 alerting relies on the integration
team monitoring this event.

## Order marker

A cart line created by move-to-bag from the saved items page carries
the line item property `_saved_items` with value `1`. Proof that the
property survives checkout onto a development-store order is a live
step with Scott.

## Counts report

A successful expiry run writes a counts-only snapshot of every saved
product per market, taken from the lists as they stand after the
run's writes settle. The header metafield stores `producedAt`,
market totals and the current generation. Full product counts are
sharded under that generation so no value exceeds Shopify's 128 KB
JSON limit. Shards are written first; the header is published last.
Cleanup keeps the previous generation until a newer one has replaced
it, so a reader of the published generation can finish. The
admin Analytics page shows the generation time and the top 20
products per market. The CSV export carries every product and the
same generation time, so a stale snapshot is never presented as
current. The snapshot contains no personal data.

## Reference custom pixel

Paste this into Settings → Customer events → Add custom pixel, and
require analytics consent.

```js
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
```

The same source lives in `docs/saved-items-pixel.js`.
