# Klaviyo contract

POC contract v1, to be agreed with CRM at handover. This document is
the payload and call record for Brief #10. The product-page form this
project copies is Klaviyo's standard back-in-stock form as documented
by Klaviyo, not a capture of the production Topshop form.

## Storefront security (NFR-SEC-04)

A customer can only read or change their own saved items. Every request
is checked against the signed-in customer, and guest saves are never
written to a customer account until that customer signs in. Every
storefront request that reaches the app, for reading or writing, goes
only through Shopify's signed app proxy. Reads served directly by the
theme from the signed-in customer's own record never expose another
customer's data. The app checks every request's signature and freshness
and acts only for the signed-in customer that Shopify identifies.

Back-in-stock reads and writes, and the moved-to-bag event, use that
same signed proxy: `/apps/saved-items/back-in-stock` and
`/apps/saved-items/moved-to-bag`. The storefront never calls Klaviyo.

## Events

Signed-in save, remove, size change, merge, limit removal, expiry, and
move to bag enqueue a Klaviyo event. Guest actions do not. Import
events are off until `sendImportEvents` is on.

| Metric | When |
|---|---|
| `Saved Item` | A signed-in save, size change, or merge add |
| `Removed Saved Item` | Shopper remove, limit removal, expiry, or import delete |
| `Moved Saved Item To Bag` | A signed-in saved-items page add to bag succeeds |

Each event payload carries:

- `contract_version`: `1`
- `shopify_product_id` — Shopify product ID as a string
- `shopify_variant_id` — Shopify variant ID as a string, or null
- `product_title` or null
- `size_selected` — explicit boolean, true when a variant was chosen
- `price_when_saved_amount` and `price_when_saved_currency` — both
  present when the item holds a price; both absent when it does not
- `market_key` — the app-owned market key
- `language` or null
- `source`
- `surface` or null
- `saved_at`
- `historical`
- `removal_reason` on removals: `shopper`, `limit`, `expiry`, or `import`

Klaviyo drops event-property values that are null, an empty string, or
zero. A null variant, title, language, or surface therefore reaches
Klaviyo as an absent property. Consumers treat absence as unknown.
`size_selected` stays an explicit boolean so both values survive.

Create Event uses the outbox event id as `unique_id`. Klaviyo
deduplicates on `(profile, metric, unique_id)`.

Any event sent with `historical: true` — import-originated events, and
held events resent after 24 hours — is also sent with Create Event
`backfill: true`, so it cannot trigger flows. The `historical` property
is still present for segments and this contract.

A flow triggered by segment membership still fires when an import
changes the segment, because the profile summary moves with the import.
The CRM side excludes historical events in its metric-triggered flow
filters. `sendImportEvents` stays off until that filter is confirmed.

One product has one entry per market list. A size change, or a re-save
of a product already in the list, sends a further Saved Item event
carrying the new state. The latest Saved Item event for a product
supersedes the earlier ones. A Removed Saved Item event ends it. A save
made by moving an item from the bag carries surface `bag`.

Moved Saved Item To Bag does not remove the saved entry (FR-BAG-02).
The item stays saved.

A size change keeps the stored saved date (`t`) and sets the price when
saved (`pr`) to the new variant's price at the time of the change. If
that price cannot be determined, `pr` is stored as null. The old
variant's price is never carried over. The Saved Item event therefore
carries the original `saved_at` and the refreshed price properties, with
the new variant. A re-save of a product already in the list replaces
the stored item, including `t` and `pr`, with the new save. The event
then carries that new saved date and price.

A change to metric names or fields increments `contract_version` and is
agreed with the CRM team before release (FR-KLV-09).

## Profile summaries

After each event the app writes:

- `saved_items_count_<marketKey>`
- `saved_items_last_saved_at_<marketKey>`

through Create or Update Profile (`POST /api/profile-import`).

## Documented product-page form operations

Klaviyo's standard back-in-stock form, as documented on 24 Dec 2026
([How to set up a back in stock form](https://help.klaviyo.com/hc/en-us/articles/38767539287323)):

1. The shopper asks for a restock alert. Klaviyo records a back-in-stock
   subscription and later logs `Subscribed to Back in Stock`.
2. An email marketing checkbox may also subscribe the profile to the
   list chosen on the form. On Klaviyo's standard form that checkbox is
   optional.
3. Double opt-in is a setting on that list, not a flag on the
   subscription call. If the list has double opt-in, Klaviyo sends the
   confirmation message; otherwise the profile is subscribed at once.

This app implements the server equivalents required by the signed
proxy:

- `POST /api/back-in-stock-subscriptions` for the restock alert
- `POST /api/profile-subscription-bulk-create-jobs` for the list
  subscription, carrying `email.marketing.consent: SUBSCRIBED` exactly
  as captured

The Shopify catalog variant id is `$shopify:::$default:::<variantId>`,
placed on the `catalog-variant` relationship. The list is
the consent list ID stored in the settings document. With no list id,
back-in-stock is not offered. Events and profile summaries still
enqueue and drain when `KLAVIYO_API_KEY` is set.

The list subscription is invoked only after a fresh, explicit consent
captured on the form, and only after the back-in-stock subscription
succeeds. The bulk-subscribe request does not send
`historical_import: true`, so the list's double opt-in still applies.
That call can lift unsubscribe-related suppressions on the profile.

A duplicate back-in-stock request is accepted by Klaviyo with HTTP 202;
only the first subscription is kept. That 202 is the duplicate
condition. Any other failure is logged and is not treated as success.

Our form cannot be submitted with the consent box unchecked. That is a
known difference from Klaviyo's optional checkbox.

## Least-privilege private key scopes

- `events:write` — Create Event
- `profiles:write` — profile import, back-in-stock subscription, list
  subscription
- `catalogs:write` — back-in-stock subscription
- `lists:write` — list subscription
- `subscriptions:write` — list subscription

## Configuration

Events and profile summaries are inert only when `KLAVIYO_API_KEY` is
unset. The API key stays in the environment. The consent list ID is a
settings document value, edited on the admin settings screen.
Back-in-stock needs that list ID. The settings screen shows `not
configured` when the key is missing, `back-in-stock not configured`
when the key is present and the list ID is not, `configuration fault`,
or `configured`. A missing level 2 email read is a configuration
fault: outbox rows stay pending. With only the key set, that fault is
shown beside the missing back-in-stock configuration.

Customer email and locale come from the Admin API
`Customer.defaultEmailAddress` and `Customer.locale`. Those fields need
protected customer data level 2.

## Handover checks

These cannot be settled on the development store as it stands, and they
are not build blockers:

1. Compare the live Topshop product-page form with the documented
   operations above, including whether that form's marketing checkbox
   is optional.
2. Before `sendImportEvents` is switched on, test metric-triggered
   flows, segment-triggered flows, and summary-date-driven flows
   separately. Backfill suppresses the first kind only. Confirm the
   CRM flows ignore `historical: true` / backfill events.
3. Confirm the configured list's double opt-in setting.
4. Confirm the private key has only the scopes named above.
5. Price-drop qualification: detection over these events needs a
   state-tracking processor that resolves saves, revisions, and
   removals per entry (requirements section 5.8.1 places that
   processor on the CRM side). Klaviyo's native price-drop flow does
   not consume custom metrics. A future "Saved Item Price Dropped"
   event emitted by the app is a contract v2 question for the CRM
   handover, not part of this brief.
6. The list subscription can lift `UNSUBSCRIBE`, `SPAM_REPORT`, and
   `USER_SUPPRESSED` suppressions. Confirm that is acceptable for
   this consent path.

v2 candidates, not adopted for this contract: a `saved_item_key`
property, and a per-entry `state_version` counter. The v1 resolution
rule stands: per-customer delivery order, occurrence timestamps, the
latest Saved Item supersedes, a removal ends the entry.

## Known limitations

Accepted by Scott on 24 Dec 2026. Both arise only when a create times
out and both reconciliation reads by handle also fail, so Shopify
cannot resolve the outcome during that enqueue. Revisit at the
hosting decision (OQ-1) and Brief #11, where a durable queue service
would change this layer.

- An unresolved event create is treated as published. A removal can
  be delivered before its save if the row becomes visible only on a
  later pass. If the create never committed, no event payload is
  recorded for replay.
- An unresolved summary create in the same conditions is dropped with
  no durable marker. That customer's profile summary can stay stale
  until their next saved-items activity.
