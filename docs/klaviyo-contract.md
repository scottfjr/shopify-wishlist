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
- `shopify_product_id`
- `shopify_variant_id` or null
- `product_title` or null
- `size_selected`
- `price_when_saved` `{ amount, currency }` or null
- `market`
- `language` or null
- `source`
- `surface` or null
- `saved_at`
- `historical`
- `removal_reason` on removals: `shopper`, `limit`, `expiry`, or `import`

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

The Shopify catalog variant id is `$shopify:::$default:::<variantId>`.
The list is `KLAVIYO_LIST_ID`. With no list id, back-in-stock is not
offered.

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

The integration is inert unless both `KLAVIYO_API_KEY` and
`KLAVIYO_LIST_ID` are set. The settings screen then shows
`not configured`, `configuration fault`, or `configured`. A missing
level 2 email read is a configuration fault: outbox rows stay pending.

Customer email and locale come from the Admin API
`Customer.defaultEmailAddress` and `Customer.locale`. Those fields need
protected customer data level 2.

## Handover checks

These cannot be settled on the development store as it stands, and they
are not build blockers:

1. Compare the live Topshop product-page form with the documented
   operations above, including whether that form's marketing checkbox
   is optional.
2. Confirm the CRM flows ignore `historical: true` / backfill events
   before turning `sendImportEvents` on.
3. Confirm the configured list's double opt-in setting.
4. Confirm the private key has only the scopes named above.
