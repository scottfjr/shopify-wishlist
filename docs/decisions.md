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
Status: accepted (Muse, 21 Dec 2026). Live storefront render confirmed
on 21 Dec 2026.

Brief #2 asked for this finding as D-004. That ID is already the Brief #1
ping route, so the namespace/read-path finding is D-005.

The design note's rendering path has the theme app extension read the
signed-in customer's list field in Liquid. D-003 stores that field in the
reserved `$app` namespace as `list_<marketKey>`.

Live Shopify docs (checked 21 Dec 2026) say this path works:

- On ordinary storefront pages, the global Liquid `customer` is the
  signed-in customer. When nobody is signed in on those pages,
  `customer` is `nil`. Shopify also documents other customer references,
  including checkout, order, and gift-card contexts. This finding does
  not claim a blanket guest-access guarantee across every Liquid
  context.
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

NFR-SEC-04 stays intact for the intended path: the theme app extension
reads the global `customer` on ordinary storefront pages, so a signed-in
shopper sees only their own record. The design note's Liquid rendering
path does not need to change.

The live Dawn render of a `$app` customer metafield was deferred to
Brief #3 as its opening task, so it is not lost. The Admin API storage
module does not depend on that render.

Live half, recorded 21 Dec 2026 after Scott's storefront check on
`sfjr-wishlist-dev.myshopify.com`:

Method: the development-only seed route was called through the
storefront app proxy, then the Saved items embed state block
`[data-saved-items-state]` was compared signed in and signed out.

Signed in as customer `31554901639507` via Shop, the state block
contained market key `640264ab53e5`, `signedIn: true`, items
`[{"p":"15664162865491","v":null}]`, count 1, limit 250,
`savingAvailable: true`, `resolutionFailed: false`, and
`proxyPath: "/apps/saved-items"`. The payload held IDs only: no names,
prices, or images. Signed out, the same block had `signedIn: false`,
`items: []`, count 0, and the same market key.

A `$app`-namespace customer metafield is readable in Liquid on the
signed-in customer's own storefront pages. That confirms the rendering
path D-005 accepted from the docs.

Current market keys after the app reinstall during the proxy diagnosis:
UK `640264ab53e5`, Canada `06187462b814`. The earlier keys
`acb9f40e6001` and `98c426d8a9bc` are dead.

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
Status: measured (Scott, local `npm run test:load`, 21 Dec 2026).
There is no pass threshold (OQ-5).

Inputs:

- shop domain: `sfjr-wishlist-dev.myshopify.com`
- market key: UK `acb9f40e6001`
- Admin API token: `prisma/dev.sqlite` Session id
  `offline_sfjr-wishlist-dev.myshopify.com`, written by `shopify app
  dev`. The access token expires after one hour; re-open the app before
  a run if the session is stale. `SHOPIFY_ADMIN_TOKEN` is only a
  fallback when that session row is absent. Not a pasted token.
- customer ID: a development-store test customer, supplied at run time

Measured `extensions.cost.actualQueryCost` points:

| Operation | Points | What the figure includes |
|---|---|---|
| First save, all-in | 28 | Definition lookup, definition create, settings read, list read, and write |
| Read + write core | 13 | Customer list read 2 + metafield write 11. This is not the full save |
| Non-core calls in that window | 15 | 28 − 13. Recurs on every save: definition lookup and settings read. One-off: definition create |
| Removal | 13 | One removal |
| Forced-retry save | 49 | This window also includes the competing write the test issues to force a retry |

Restore rate: 200 points/second. The only measured end-to-end save
window is the first save: 200 / 28 ≈ 7.14 saves/second. The 13-point
figure is the list read and write only. 200 / 13 ≈ 15.4 is not
end-to-end throughput, because every later save still pays for the
definition lookup and the settings read. This run did not measure those
recurring calls separately from the one-off definition create, so there
is no measured steady-state points total. Neither figure is a pass mark.

The run that produced these figures set `conflictForced` before the
competing save, so the flag did not itself prove Shopify rejected a
stale write. The load test now accepts a dedicated customer/market list
that is empty or holds only this test's product IDs, aborts before any
write if any other product is present, cleans up only its own product
IDs in a `finally` block, and sets `conflictForced` only when the
measured save observed a `STALE_OBJECT` rejection, re-read the list,
wrote successfully, and both test products remained. The competing save
alone cannot set that flag. Those stricter checks have not been re-run
against the store.

The earlier local failures, in order: the offline session had expired;
then the token lacked `write_customers`; then the real blocker was
level 1 protected customer data configured on a duplicate Saved Items
app. It is now set on the CLI-linked app with reason "App
functionality", and Customer object reads work. See D-009.

## D-008 — Saved-item field semantics

Date: 21 Dec 2026
Status: recorded from Technical Design Note section 3

Each saved item is the compact object `{ p, v, t, i, s, w, pr }`. The
storage module persists these keys as supplied, except `t`. On every
write it rewrites `t` to UTC as `YYYY-MM-DDTHH:mm:ss.sssZ`
(`Date.prototype.toISOString()`). An unparseable `t` is refused.
Newest-first reads and oldest-item removal compare the parsed instant,
so a legacy offset value already stored is still ordered correctly.
Brief #3's guest `localStorage` list uses this same shape and must
apply the same `t` rule. Brief #3 callers should populate:

- `p` — product ID
- `v` — variant ID, or `null`
- `t` — date/time saved
- `i` — date/time imported (imports only)
- `s` — source: `storefront` or `import`
- `w` — where saved: `pdp`, `plp`, `search`, `quickview`, `carousel`,
  `bag`, or `saved-page`
- `pr` — price when saved, as `{ amount, currency }`

No product names, images, or current prices are stored (FR-MKT-04). `pr`
is the price at save time, not a live price.

## D-009 — Duplicate Saved Items app

Date: 21 Dec 2026
Status: recorded; removal is Scott's, not this repo's

Setup created two Partner apps named Saved Items. Level 1 protected
customer data was first configured on the duplicate, so the CLI-linked
app could not read the Customer object. The surviving app is the one
whose client ID matches `client_id` in the local `shopify.app.toml`
after `shopify app config link`. The committed file leaves `client_id`
blank on purpose. Remove the other Saved Items app. Do not delete
either app from this repository or from an agent session.

## D-010 — Dev-only seed route

Date: 21 Dec 2026
Status: implemented; hardened after Codex review 6448904338

`/apps/saved-items/seed` verifies the Shopify proxy signature. GET serves
a minimal HTML form and does not write. POST calls `addItem` only for the
customer in Shopify's signed `logged_in_customer_id`. An empty signed
customer ID is refused. A supplied `customerId` that does not match the
signed value is refused. Shopify also signs guest proxy requests, so the
route must not accept an arbitrary customer ID from the storefront.

Admin GraphiQL cannot write this app's `$app` namespace, so the route
exists to seed a list after the shopper signs in on the storefront. The
route module is registered only when `NODE_ENV` is exactly `development`
(`app/routes.ts` ignores the file otherwise). Removing it is on the
pre-production checklist in SETUP.md.

## D-011 — Price-when-saved stays unset

Date: 21 Dec 2026
Status: recorded for Brief #3

Live Admin API docs (checked 21 Dec 2026) price a variant with
`ProductVariant.contextualPricing`. That field needs `read_products`,
which this app does not request. The context takes a country code, not a
market key; if a country sits in more than one market, Shopify uses the
primary market. Query cost is calculated per field and is not published
as a fixed point value, so the extra cost on every save is unmeasured.
A client-supplied price is untrusted. `pr` stays `null` until a later
brief can add the scope, map market to country, and measure the lookup.

## D-012 — App proxy config is TOML-only and must survive config link

Date: 21 Dec 2026
Status: rewritten after the live proxy diagnosis

Live AC-1 and AC-10 were blocked because
`https://sfjr-wishlist-dev.myshopify.com/apps/saved-items/seed` returned
404. The Brief #1 ping route was only ever exercised by calling the app
route directly, so a missing storefront proxy stayed invisible.

Root cause: the committed `shopify.app.toml` has `client_id = ""`, so
every Shopify CLI command was forced to re-link first.
`shopify app config link` pulls the server configuration down over the
local file and silently drops `[app_proxy]` before any `dev` or `deploy`
run reads it. App versions `saved-items-2`, `saved-items-3`, and
`saved-items-4` were all released without a proxy.

The order that works:

1. Run `shopify app config link` first so `client_id` is filled.
2. Then edit `[app_proxy]` into the linked file, with `url` as an
   absolute URL: `https://example.com/apps/saved-items`.
3. Then deploy. The deploy diff showing `+ app_proxy (new)` is the first
   checkpoint.
4. Verify with a link round-trip: after linking again, the pulled file
   must still contain `[app_proxy]`.

The new Dev Dashboard has no app-proxy configuration UI. The proxy is
TOML-only. The dashboard version page does not reliably display it.
This CLI version has no `app config push` command. Deploy is the only
config upload path.

The branch file had drifted from the server's operative config:
webhooks `api_version` was `2026-07` on the branch and `2027-01` on the
server; `[auth] redirect_urls` listed three `/auth/callback` variants on
the branch and `https://example.com/api/auth` on the server. The branch
file now matches the server on those two values. `client_id` stays
empty in git.

Proxy-dependent features must be verified through
`https://<shop>/apps/saved-items/...` on the storefront, not only by
direct route tests. `tests/app-proxy-config.test.ts` asserts the
committed `[app_proxy]` section and that ping, seed, save, and remove
hang off that route root.
