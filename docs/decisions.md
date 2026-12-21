# Decisions

Logged as the build proceeds. Newest entries at the bottom.

## D-001 — Session storage lives in the hosting platform, not shop metafields

Date: 21 Dec 2026
Status: decided (Scott)

The offline access token cannot live in a shop metafield, because the app
needs the token in order to read metafields at all. Session / OAuth token
storage belongs in the hosting platform's secrets store or managed
key-value store. The session store holds no customer data.

For local development this repo uses the scaffold's Prisma SQLite session
store. Production session storage will use whichever managed secrets or
key-value store the chosen host provides. Hosting is still open (design
note OQ-1); this piece adds no hosting-specific configuration.

## D-002 — Access scopes confirmed against live Shopify docs

Date: 21 Dec 2026
Status: recorded for Brief #1

Design note section 10 listed `write_metafields` / `read_metafields`.
Those names are not on the current Admin API access-scope list. Brief #1
declares:

- `write_app_proxy` — required to configure the app proxy
- `read_markets` — `markets` query
- `read_market_metafields`, `write_market_metafields` — app-owned market
  metafields. As of 18 Dec 2026, `write_market_metafields` writes only
  `$app` / `$app:*` namespaces
- `write_metaobjects`, `write_metaobject_definitions` — change-log and
  import-batch definitions (TOML creates the definitions; scopes remain
  for later entry writes)

Customer scopes (`read_customers`, `write_customers`) are not requested
in this piece. The current shop metafield docs do not list a dedicated
`write_shop_metafields` scope on the access-scopes page; shop settings
writes will be confirmed on the development store.

## D-003 — App-owned namespaces differ from the design note's customer field names

Date: 21 Dec 2026
Status: raised on the Brief #1 pull request; no customer metafields created

The design note stores each market list on the customer as
`saved_items.list_<marketKey>`. Current Shopify docs say app-owned
metafields use the reserved `$app` namespace (Liquid:
`customer.metafields["$app"]`). A `saved_items` namespace would be
merchant-owned and writable by other apps.

Market keys do match the design note's "app-owned market metafield"
intent: they are stored as `$app.saved_items_key` and resolved in Liquid
with `localization.market.metafields["$app"]`.

This piece does not create customer metafields. Brief #2 should settle
the customer namespace before any saved-items write lands.

## D-004 — Dev-only ping route

Date: 21 Dec 2026
Status: implemented

`/apps/saved-items/ping` verifies the Shopify proxy signature, rejects
timestamps older than 90 seconds, and returns `logged_in_customer_id`.
The route responds only when `NODE_ENV` is exactly `development`. Staging,
an unset value, and every other environment leave it disabled. Removing it
is the first item on the pre-production checklist in SETUP.md.

## D-005 — `$app` customer metafields are readable in storefront Liquid

Date: 21 Dec 2026
Status: documented from live Shopify docs; live storefront render still
needs a signed-in customer on the development store

Brief #2 asked for this finding as D-004. That ID is already the Brief #1
ping route, so the namespace/read-path finding is D-005.

The design note's rendering path has the theme app extension read the
signed-in customer's list field in Liquid. D-003 stores that field in the
reserved `$app` namespace as `list_<marketKey>`.

Live Shopify docs (checked 21 Dec 2026) say this path works:

- Liquid `customer` is the signed-in customer. When nobody is signed in,
  `customer` is `nil`, so a guest page cannot read a customer metafield.
- `customer.metafields` is a documented Liquid property.
- Theme app extensions read app-owned metafields with the `$app` prefix,
  for example `customer.metafields["$app"].list_<marketKey>.value`. The
  `$app` prefix resolves only inside that app's extension. Store theme
  code uses the resolved `app--{app-id}` namespace.
- `access.storefront` controls the Storefront API only. Liquid can read
  metafields regardless of that setting, including the default `none`.
- Definition settings for this path: app-owned namespace `$app`, type
  `json`, `access.admin = merchant_read`, `access.storefront = none`
  (Liquid does not need `public_read`), `access.customer_account = none`
  unless a later Customer Account API reader is added.

NFR-SEC-04 stays intact on this path: Liquid exposes only the signed-in
customer's own record. The design note's Liquid rendering path does not
need to change.

This cloud environment has no Shopify CLI session and SETUP.md still has
no confirmed `*.myshopify.com` address, so a live Dawn page render of a
`$app` customer metafield has not been executed here. The Admin API
storage module does not depend on that render.

## D-006 — Customer Admin API scopes for the storage layer

Date: 21 Dec 2026
Status: recorded for Brief #2

Current access-scope docs list `read_customers` and `write_customers` for
the `Customer` object. There is no separate customer-metafield scope on
that page. Writes to customer records and customer metafield definitions
use `write_customers`. Level 1 protected customer data access is required
before Admin API reads of customer data succeed.

## D-007 — Load-test cost figures (AC-11)

Date: 21 Dec 2026
Status: not measured yet

The load test is `npm run test:load`. It needs the confirmed development
store domain, an Admin API token, a customer ID, and a market key. This
cloud environment has none of those, and SETUP.md still has no confirmed
`*.myshopify.com` address. No points figures are recorded here until that
run happens. There is no pass threshold (OQ-5).
