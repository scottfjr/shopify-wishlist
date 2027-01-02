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
committed `[app_proxy]` section and that ping, seed, save, remove, and
size hang off that route root.

## D-013 — Price-when-saved comes from Shopify-rendered page data

Date: 22 Dec 2026
Status: recorded for Brief #4

D-011's rejection of the Admin API `contextualPricing` route stands:
this app still does not request `read_products`, and a market-to-country
Admin lookup is still unmeasured. Brief #4 narrows D-011's blanket
"leave `pr` unset".

On save, the product-page control reads the variant price Shopify
rendered into that page, as `{ amount, currency }` (D-008). The price
map quotes every variant ID in the Liquid source so `JSON.parse` can
read it. Signed-in saves send that value through the proxy; guest saves
write the same value into the device list. The server stores a
well-formed value as `pr` and stores `null` when the value is missing
or malformed. The saved items page later reads live prices from
the Storefront API. `pr` is display-and-events data only: the
"now cheaper" badge (FR-LIST-06) and the FR-KLV-02 event field. It is
never used for charging, alerts, or price-drop detection. A null `pr`
shows no badge.

## D-014 — Colour change in place is dropped

Date: 22 Dec 2026
Status: decided (Scott)

FR-LIST-10's "change the colour in place" is not implemented. In this
store model each colour is a separate Shopify product, a saved entry is
a specific product, and colour is not an attribute of the entry. Saving
another colour is saving another product, which Brief #3 already covers
from that product's page.

## D-015 — Catalogue reads use tokenless Storefront API from the browser

Date: 22 Dec 2026
Status: implemented

The saved items page fetches live product details from
`/api/2026-07/graphql.json` in the shopper's browser, with
`@inContext` country and language from Liquid. Tokenless Storefront
access covers products, prices, and `availableForSale`, so this piece
adds no Storefront token and no new access scope. Requests stay on the
shop origin and send the storefront session cookie, including the
password-page cookie on this development store. Catalogue traffic for
guests is product-ID lookup only; the guest list itself is not sent to
the app (NFR-SEC-04). If a later store setup blocks tokenless access,
a public Storefront token would be a Scott decision.

Availability uses the saved variant's `availableForSale`, the same
sellable test the product page uses for that variant. Sizes that are
not sellable stay in the selector and are labelled out of stock. A
Storefront `nodes` miss, or a saved variant that cannot be resolved,
is "no longer available". A returned product whose saved variant is
out of stock is out of stock, even when another size can still be
sold. A failed variant lookup or variant page is a load failure, not
"no longer available". The lookup is retried once. A failure that
remains stays visible in both display modes, with Remove and retry,
and still counts toward the list. Language
context maps Liquid locale codes onto Storefront `LanguageCode`
values, including regional codes such as `PT_BR`.

## D-016 — Size change keeps saved date and price-when-saved

Date: 22 Dec 2026
Status: superseded for price by D-084

Changing size on the saved items page updates only `v`. The entry keeps
`t` and its newest-first position. Signed-in shoppers write
through `/apps/saved-items/size` and `changeVariant`; guests update
`localStorage` once. Re-saving from the product page still goes through
`addItem` and refreshes `t`, as in Brief #3. D-084 replaces the rule
that a size change kept `pr`.

## D-017 — Unavailable-item setting lives on the shop settings document

Date: 22 Dec 2026
Status: implemented

The saved items page reads `unavailableItems` from
`shop.metafields["$app"].settings`. Missing or unknown values mean
`show`, the launch default. `hide` leaves the item in the list and
counts it towards the limit. Brief #8 will add the admin screen,
including any per-market override.

## D-018 — Signed-in state block includes saved date and price-when-saved

Date: 22 Dec 2026
Status: implemented

Brief #3's embed emitted `{ p, v }` only. The saved items page needs
`t` for newest-first order and `pr` for the now-cheaper badge, and the
brief requires that list to come from the state block with no extra
request. The embed now also emits `t` and `pr`. Catalogue names,
images, and live prices stay out of the state block.

## D-019 — Product-page saves read the theme's current variant input

Date: 22 Dec 2026
Status: implemented

Dawn marks the shopper's choice with option radios outside the product
form, then writes the variant ID into the add-to-cart form's hidden
`name="id"` input. Shopify wraps the save control in `.shopify-block`,
so the control looks through that wrapper to the section and prefers
the add-to-cart form over the installment form. A wrong variant read also stores the wrong price, because `pr`
is looked up by variant ID. The Liquid `data-variant-id` is not used
as a save fallback.

Saved state on the product page is product-level: one entry per
product. The control shows the product as saved whenever an entry with
that product ID exists, whichever variant is selected and whichever
variant the entry holds. Remove deletes that entry. The current form
variant is read only when saving a product that is not already saved.
Changing size in place stays on the saved items page. After a
confirmed save or remove, every control for that product is refreshed.

The form is chosen inside the control's own section, quick view, or
tile, using the configured product-ID selector. The default selector
is `[name="product-id"]`, the field Shopify product forms emit. The
selector is a Save item block setting, the same configuration path as
the variant input selector. One add-to-cart form may still be
preferred over an installment form for the same product. A standalone
variant lookup is kept only when that variant belongs to the saved
product. A saved entry with no variant keeps the size choice empty
until the shopper picks one.

## D-020 — Unknown values stay unknown

Date: 22 Dec 2026
Status: decided (Scott)

Unknown is never mapped to a default value. Wherever a variant, a
price, or a lookup result cannot be uniquely determined, the app
records or presents that unknown as unknown. It does not substitute a
first, default, or stale value.

If the product is identified and the size is not, a product-page save
stores the product with `v` null and `pr` null. The save is refused
only when the product itself cannot be identified. Each such save
writes a structured `saved_items_ambiguous_size` log line for later
monitoring.

A catalogue lookup that errors or times out is retried once. The
deadline stays in force until the response body is read. A transport
failure that remains after that retry fails the request as a unit.
Splitting is used only to retry affected slots when some slots in the
same response succeeded. Only a complete, error-free response, or an
explicit error-free null, counts as an answer. A GraphQL error, an
absent field, or a truncated array is a failure. A saved-variant
response is merged only when it names the requested variant and its
parent product. A missing or different variant ID is a failure, not a
confirmed absence. A failed slot is
retried once while successful siblings stay. A lookup that still fails
stays visible in show and hide modes, keeps Remove, offers retry, and
still counts toward the list. Rendering is isolated per entry, so one
malformed entry cannot stop the rest of the page.

A product-page save reads one distinct selected ID across every
matching control, including the selected options of a multi-select.
Disagreement between those controls is unknown. A selector error during
form or product resolution is unknown before a nested or unmarked form
is accepted. The enclosing form is used only when its owner field is
absent or matches the block's product.

## D-021 — App-block JavaScript is split for working headroom

Date: 22 Dec 2026
Status: implemented for Brief #5

Brief #4 left three assets within about 200 B of the 10,000 B ceiling.
Before any bag code, the existing scripts were split with no behaviour
change. Each file stays strictly under 10,000 B.

Layout:

- `saved-items.js` — guest list, price parse, catalogue POST, and the
  loader for the form and product-page UI assets
- `saved-items-form.js` — product-form association and the selected
  variant read
- `saved-items-ui.js` — product-page save and remove controls
- `saved-items-catalog.js` — Storefront catalogue reads
- `saved-items-page.js` — saved items page loader
- `saved-items-page-options.js` — size and colour option helpers
- `saved-items-page-render.js` — saved items page markup
- `saved-items-page-ui.js` — saved items page size, remove, and retry

The product-page and embed blocks still load `saved-items.js`. The
saved items page block still loads `saved-items-page.js`. Those loaders
pull the split files in order.

Brief #5 then added:

- `saved-items-page-bag.js` — move a saved entry to the bag
- `saved-items-page-bag-refresh.js` — re-render the theme cart sections
  after a confirmed move to the bag
- `saved-items-cart.js` — cart block loader
- `saved-items-cart-associate.js` — unique cart line association and
  cart-block labels
- `saved-items-cart-move.js` — confirmed save, cart read, and line
  removal
- `saved-items-cart-ui.js` — cart controls, redraw reconciliation, and
  the move action

## D-022 — A bag move adds quantity 1

Date: 22 Dec 2026
Status: recorded for Brief #5

FR-BAG-01's "move a saved item to the bag in one action" is one unit of
the confirmed variant. The requirements give no quantity choice on a
move.

## D-023 — Move-to-bag event transport is Brief #10

Date: 22 Dec 2026
Status: closed by Brief #10

Design note section 8 makes events server-side, and a move to the bag
is its own event. The endpoint map has no route for it, and this piece
adds none. A bag move in either direction is never reported as a
removal. The bag-to-saved direction uses the ordinary save path, so its
save event is the ordinary one, with `w` = `bag`.

## D-024 — Bag line price and cart refresh

Date: 22 Dec 2026
Status: implemented

Price-when-saved on a bag-to-saved move is the line's `final_price`
from the cart data Shopify rendered into the cart block, stored as
`{ amount, currency }`. Liquid keeps that value only when the raw
`final_price` round-trips as the same number. A missing or malformed
value is stored as `pr` null. A genuine zero stays zero.

A signed-in save confirms only when the returned `items` contain the
exact product and variant requested, and those values are scalar IDs.
A guest save confirms only when the local list then holds that product
and variant. Immediately before the save and again before removal, the
block reads `/cart.js` and requires a unique row whose key, product,
and variant still match. Cart keys must be strings with at least one
non-whitespace character. The line
is then removed with Ajax Cart `change.js` and quantity 0, and
`/cart.js` is read again. Completion is claimed only when that read is
a well-formed cart whose lines are identifiable and no longer include
the key. An unreadable verification read does not claim completion and
does not repeat the change write. If the save is confirmed but removal
cannot be verified, the shopper sees that the item was saved and that
removal from the bag could not be confirmed. The cart page then
reloads so the theme redraws the bag. If the save is unconfirmed, the
line stays and the cart is not changed.

Any failed `/cart.js` read marks the cart unknown and removes the move
controls until a later read succeeds. A response superseded by a newer
read is discarded. Cached lines are not used after a failure.

A move to the bag adds only when the catalogue product has resolved
and contains the candidate variant. Success is an HTTP 200 whose
supplied identifiers are scalar IDs and each match the requested
variant. A supplied `product_id` must also be a scalar matching the
saved product. A response that omits `product_id` remains acceptable.
Specific refusal reasons come only from an answered 422. A stalled
body, invalid JSON, network error, timeout, HTTP 202, conflicting
identifiers, or any other status gets the general failure message, and
the add is not retried. A sold-out refusal on move-to-bag refreshes
that entry's catalogue data.

A move to the bag proceeds only when the resolved catalogue variant
has `availableForSale` true. Explicit false shows the sold-out message
and does not call the cart. Missing or null availability is unknown: no
write, and the general failure message, not a guessed sold-out reason.
The 422 path still covers a size that sells out after the catalogue
read.

The live add of Fixture Hoodie M could not be replayed here: the
development storefront returns the password page, and this session did
not sign in. What is known is that the saved page showed that size as
out of stock and the move still reported success, after which the cart
held hoodie M. The add therefore named the displayed variant, and
Shopify accepted a cart write that the storefront availability display
refused. The response body was not captured.

## D-025 — Cart line association uses the line key

Date: 22 Dec 2026
Status: implemented

The cart block follows the Brief #4 association rule: markers are
configuration, the control is scoped to the line's own container, and
the variant comes from Shopify's cart data. The default line selector
is `#main-cart-items .cart-item`, so Dawn's cart drawer does not share
the match. After a redraw the block reads fresh cart data and places
the controls again. Placement changes the DOM only when a control is
missing or stale, and the observer ignores mutations whose target or
changed nodes sit inside the block's own controls, so a redraw causes
one cart read. The unique row, key,
product, and variant are rechecked from a fresh cart read immediately
before save and before removal. A line that cannot be uniquely
associated gets no control.

## D-026 — Live bag UI, sold-out moves, and Dawn cart keys

Date: 22 Dec 2026
Status: implemented

A confirmed move to the bag re-renders the configured cart sections
through the Section Rendering API. The default IDs are Dawn's
`cart-drawer` and `cart-icon-bubble`. The add is not bundled with that
request, because a bad sections parameter can return HTTP 400 after the
cart has already changed. If the refresh fails, the add stays
successful and is not retried.

The live cart page could not be fetched here, because the storefront
is password-protected. Public Dawn markup was used instead. Dawn cart
lines are `tr.cart-item` rows. Dawn 15.5 and later write the line key
on `[data-quantity-line-key]`. Dawn 15.4 and earlier write the variant
id on the quantity input and the line key on the remove link
`url_to_remove`. The earlier fixtures used `div.cart-item` and only the
quantity-input attribute, so they never covered that table row or the
remove-link key. The default key selector now matches either marker.
When the configured marker is absent, the block reads a unique
cart-change link inside the same line. Each source is read on its own,
including when one element carries both markers. Conflicting markers,
including a remove link with two different `id` values, make the line
unassociable.
The control is mounted in the row's quantity cell. A line that still
has no unique key gets no control.

Section refreshes are generation-ordered, so an older response cannot
replace a newer bag. Where Dawn exposes a cart drawer or notification
renderer, the confirmed add and returned sections go through that
renderer. A successful drawer render then clears the host's `is-empty`
class, as Dawn's product form does.

## D-027 — Sign-in merge uses the save-path market key

Date: 22 Dec 2026
Status: implemented for Brief #6

Shopify's app proxy signs shop, customer, path, and timestamp. It does
not sign the current market. `/merge` therefore takes `marketKey` the
same way `/save` and `/remove` do: from the state block, format-checked,
never as a customer identity. The body may also carry `items`, the
guest list for that market. A body `customerId` is ignored. The write
uses only Shopify's `logged_in_customer_id`.

A payload whose `items` value is not a list, or that carries more than
500 entries, is refused with no write. An individual entry that fails
the D-008 shape is excluded and reported as not kept. Missing `s` or
`w` is invalid; those fields are not filled with storefront defaults.
A malformed `pr` makes the entry invalid rather than storing `pr` null.
An omitted `pr` is also invalid. `pr: null` is the only accepted empty
price. Numeric product and variant IDs are accepted only when they are
safe integers whose decimal representation is a Shopify resource ID.
Timestamps must be real ISO-8601 instants, including a valid offset;
calendar rollover values such as 30 February are refused. A supplied
import timestamp `i` uses the same rule: an explicit empty string is
invalid and is not rewritten to null.

A merge write is confirmed only when a read-back of the customer field
matches the value just written. An empty mutation payload with no
`userErrors` is not confirmation. The already-persisted no-op path still
succeeds without a write.

The merge response returns the account list as `{ p, v, t, pr }` so
hearts and the saved items page can update without another read, plus
`notKept` with `reason` `limit` or `invalid`.

## D-028 — Merge outcome is announced on the existing live region

Date: 22 Dec 2026
Status: implemented for Brief #6

After a confirmed merge the client announces the translated outcome
through the existing polite live region, and also writes that message
to the saved items page status when that page is open. There is still
no header-count control in this piece; `state.count` is updated from
the merge response. Brief #7 owns tile and header chrome.

Clear-on-success removes the submitted snapshot from the current
market's `localStorage` key, including not-kept entries. The raw string
and the parsed list come from one read, so the snapshot cleared against
is the snapshot that was sent. If the stored list changed while the
request was in flight, only unchanged submitted entries are removed.
Comparison uses the complete entry without coercing fields, so a
correction to any field stays for a later merge. A 200 whose `count`
does not match `items`, whose kept entries lack the `{ p, v, t, pr }`
shape, or whose not-kept entries lack a reason and nullable IDs,
confirms nothing: the client applies no state and deletes nothing.
Other markets' keys are not read for merge, not sent, and not cleared.

Exact timestamp ties keep the account entry, as Brief #6 recorded.

## D-029 — Merge event transport stays in Brief #10

Date: 22 Dec 2026
Status: closed by Brief #10

Merge-caused additions and not-kept drops are event sources under
FR-KLV-01. This piece performs the merge as one server-side write and
returns the kept list and the not-kept entries. It adds no event
transport and no endpoint for it.

## D-030 — Tile markers live in app settings

Date: 22 Dec 2026
Status: implemented for Brief #7

Tile markers, the product-page product-ID selector, surface rules, and
the header-count marker are shop settings, read from
`shop.metafields["$app"].settings`. Appearance and labels stay in the
theme editor. This supersedes D-020's placement of the product-ID
selector on the Save item block. The product-page block still emits
`data-product-id-selector`, now filled from `formProductIdSelector` in
app settings. Dawn values are the defaults when a key is absent.
Brief #8 will add the screens that edit these values. Until then they
are edited as the existing settings document is. `writeSettings`
preserves any extra keys already stored on that document.

## D-031 — Documented tile marker contract

Date: 22 Dec 2026
Status: implemented for Brief #7

The theme-facing markers are `data-saved-items-product`, optional
`data-saved-items-heart`, and optional `data-saved-items-price` plus
`data-saved-items-currency`. A range is marked with
`data-saved-items-price-max`. The header count marker is
`data-saved-items-count`. Dawn tiles have no price marker, so a Dawn
tile save stores `pr` null. Displayed price text is never parsed.

Dawn product IDs are read from `CardLink-…-{id}` and
`StandardCardNoMediaLink-…-{id}` through the configured
`productIdSources` patterns. Those assumptions stay in configuration
and tests.

## D-032 — Tile diagnostics, surfaces, and generic `tile`

Date: 22 Dec 2026
Status: implemented for Brief #7

Tiles that receive no control are counted in `SavedItemsDiagnostics`
and `[data-saved-items-diagnostics]` as `skipped.unidentified` and
`skipped.conflict`. A control whose product name cannot be resolved is
counted as `unnamed`. Counts are a snapshot of the current tiles, not a
running total. No new endpoint is added.

The origin surface `w` is one of `pdp`, `plp`, `search`, `quickview`,
`carousel`, `bag`, `saved-page`, `tile`, or a carousel name held in
`surfaceRules`. Configured names use `^[a-z][a-z0-9-]{0,63}$` and are
dropped at configuration read when they fail that syntax. Dawn defaults
include `recommendations` and `featured-collection`. Among matching
rules, the highest CSS specificity wins; equal specificity keeps the
later rule. Specificity is scored only on selector branches that match
the tile. Selector lists split only at top-level commas. An unmatched
tile records `tile`. The save and
merge routes accept those values. An omitted surface on the existing
product-page path still records `pdp`. An unknown non-empty surface is
refused rather than rewritten to `pdp`. A settings read failure on
save, remove, or merge is a retryable 503, never an invalid guest
entry. Save and merge each take one settings snapshot for surface
names and the list limit.

A plain tile save is product-only. A quick view follows the variant in
its own form. The header count is every stored item for the market.

## D-033 — First load after a confirmed save

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 6

Scott's live AC-16 check at `c7d5a0b`: save from a tile, open a listing
page that contains that product, and the tile is unsaved until refresh.
This session did not sign into the development store, so the diagnosis
is from the embed code and Shopify's documented load behaviour.

The destination page's first paint does not reuse the previous page's
in-memory state. Signed-in tiles read `customer.metafields` from the
Liquid state block. Guest tiles read `localStorage`. Shopify injects
the embed script with `async` in the head, while the state block is
injected before `</body>`. A scan that runs before that block exists
treats the list as empty. `readState` also caches the first parse, and
a back-forward cache restore does not re-run the embed, so a listing
page left before the save can return with unsaved controls. Storefront
Liquid can also lag a confirmed customer-metafield write; refresh then
shows the saved state.

The first tile scan now waits until the state block can be read. A
confirmed signed-in write is kept in `sessionStorage` for that tab and
market, and the next page in the same tab uses that confirmed list when
Liquid is still empty or stale. `pageshow` drops the cached parse,
re-reads guest storage or the confirmed signed-in list, and scans tiles
again. No new endpoint and no per-control request.

## D-034 — Heart footprint is a shop setting

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 6 supplement

The reserved heart footprint is part of the tile marker contract, so
`heartFootprintWidth` and `heartFootprintHeight` live in
`shop.metafields["$app"].settings` with the other tile settings. The
defaults stay 96×40 so existing integrations keep the same slot.
Theme CSS still owns the icon drawing and can hide the visible label.
A missing or invalid value falls back to the default.

## D-035 — Tile toggles update the existing control

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 6 second supplement

Scott's Savor re-test saw a tile label disappear and return with the new
text, as if the control had been rebuilt. A fixture toggle does not
replace the control. Two in-place updates caused the flash and the lost
focus. The click handler set `button.disabled` until a signed-in proxy
call returned, and disabling a focused button drops keyboard focus.
`setControlState` then assigned `label.textContent`, which replaces the
label's text node instead of editing it, and the confirmed response
rendered every control again.

A tile toggle now leaves the same button in the document, writes the
next label into the existing text node, and never writes an empty
label. The tile button stays enabled so focus survives; `aria-disabled`
and the existing per-product pending guard still ignore a second click
until the request settles. A completing request does not move focus.

## D-036 — Confirmed saves overlay one shopper for a short time

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 7

The round 6 `sessionStorage` list was keyed only by market and replaced
the rendered membership wholesale. In one tab that could show shopper
A's save to shopper B, and an older overlay could hide a newer rendered
list after Liquid had already caught up.

A pending confirmation now belongs to one `customer.id` and one market.
It is discarded on sign-out or an identity change, retired when the
rendered membership matches it, and expires after two minutes. Until
then it only adds products the rendered list does not yet name. It does
not remove a product the rendered list still asserts. The saved-items
page, tile controls, and header count all read that reconciled
membership. Tile configuration is read when the embed state is
available, not when the tiles script first evaluates.

## D-037 — Pending additions retire one product at a time

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 8

The round 7 overlay retired only when the rendered set matched the
snapshot exactly. A later rendered list that named the pending product
alongside newer ones left that addition pending, and a later removal
elsewhere could put the product back.

A pending addition now retires as soon as the rendered list names that
product. The pending set records only the saves this tab confirmed. The
last confirmed membership is kept beside those additions so a lagging
empty render still has the previously held items and their datetime and
price. A save response that omits a field carries the held value
forward; an explicit null replaces it. The saved-items page rebuilds
from that reconciled membership on a persisted restore. A pending
control stays focusable, so the app does not drop focus to the page
body, and a shopper who moves on is not pulled back. The confirmation
overlay lives in `saved-items-confirm.js` so every JavaScript asset
stays under 10,000 B.

## D-038 — Overlay membership comes only from confirmed operations

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 9

The round 8 overlay still treated a save or merge response list as
membership. A product this tab never saved could stay pressed after a
later render, a limit eviction could return on lagging Liquid, and a
successful guest merge no longer survived the first signed-in
navigation.

A save now records a pending addition for its own product only.
Response data may update the known metadata of products already held;
it creates no membership. A save result that reports a product as
removed at the limit retires that product's pending addition. A
successful merge records only the submitted guest items the merge kept.
Each pending addition keeps the expiry set when it was confirmed.
Later writes and other additions retiring do not refresh it. The
saved-items page owns its own `pageshow` restore, so one restore issues
one catalogue batch.

## D-039 — Held metadata does not grant membership

Date: 22 Dec 2026
Status: implemented for Brief #7 fix round 10

Pending additions are the only overlay source of membership. Held
entries supply datetime and price for products the render or an
addition already names. A nonempty render paints that metadata, then
retires the held copies so a later empty page cannot resurrect them.
An empty lagging render still shows previously held products until a
nonempty render catches up.

The merge response names the submitted entries the merge actually
added. The client records pending additions from that field only, and
retires any pending addition the merge reports as not kept. Copying
metadata never creates or restamps a confirmation. A fresh saved-page
load fetches the catalogue once; the ordinary `pageshow` that finishes
that load is not a restore.

## D-040 — Held entries never join membership

Date: 23 Dec 2026
Status: implemented for Brief #7 fix round 11

Membership is the rendered IDs plus live pending additions. Held
entries paint datetime and price onto those products and never join
the overlay, including when the render is empty. An empty render is
lagging only for a product that still has a live addition. A saved-page
removal updates that same shared list, takes remaining metadata from
the response, and sets the header count from it. Copying a live item
into held does not give an expired confirmation a new timestamp.

## D-041 — Settings document shape for Brief #8

Date: 23 Dec 2026
Status: decided (Muse, orchestrator)

The shop settings document stays one JSON object with flat globals,
plus one `markets` object keyed by the app-owned market key. Globals
are `savedItemsLimit`, `unavailableItems`, `retentionDays` (default
365) and `expiryEnabled` (default true). A market entry carries only
the fields it overrides: `enabled`, `unavailableItems`, `retentionDays`,
`expiryEnabled`. A missing field inherits the global value. Clearing an
override removes the field, and the market object once it is empty.
Types are strict. A present value of the wrong type is damage, never
coerced. Unknown keys, including Brief #7 marker configuration, are
preserved on write.

## D-042 — Scheduler expiry route contract

Date: 23 Dec 2026
Status: decided (Muse, orchestrator)

`POST /scheduler/expiry` authenticates with
`Authorization: Bearer <SAVED_ITEMS_SCHEDULER_SECRET>`. The secret is
dedicated to this route. Comparison is constant time. If the variable
is unset or empty, every call is refused. The JSON body names one shop.
The route loads that shop's offline session and never defaults to every
installed shop. Responses: 401 missing/wrong/unconfigured credential,
400 missing shop, 404 unknown shop, 409 run already in progress, 200
with the counts-only report.

## D-043 — Bulk customer reads declare read_customers

Date: 23 Dec 2026
Status: decided (Muse, orchestrator); supplements D-006

Point reads of a known customer's metafields remain covered by
`write_customers`, as D-006 recorded. Bulk reads of customers require
`read_customers`, declared from Brief #8. `write_customers` stays for
the run's write-backs. Dev Dashboard apps must also enable bulk
queries: Settings → Access requests → Bulk queries → Enable bulk
queries. That dashboard enablement is an owner action.

## D-044 — Market-off refuses every stored-list write

Date: 23 Dec 2026
Status: decided (Muse, orchestrator)

While a market is off, every operation that would write the stored
list is refused, including size changes and cart Move to saved items.
The cart block renders no Move to saved items control. Guest device
lists stay untouched. Move to bag writes nothing to the stored list
and needs no refusal; the saved page shows the neutral not-available
message, so that control has no surface.

## D-045 — Cart configuration stays in the theme editor

Date: 23 Dec 2026
Status: decided (Muse, orchestrator)

Bag section identifiers and cart line association stay in the cart
block and saved-items page theme-editor settings, where Brief #5 put
them. Brief #8 admin screens edit the shop settings document only.

## D-046 — Compare-and-swap version is the settings metafield digest

Date: 23 Dec 2026
Status: implemented for Brief #8

The settings form carries the shop settings metafield `compareDigest`
as its version. A mismatch is refused with "settings changed since you
opened this page". Staff identity is the authenticated admin session
token `sub`. The change log uses the existing `$app:settings_change`
definition; structured old/new values live in `details`. The expiry
single-run lock is in process, keyed by shop. A durable lock waits on
the hosting decision (OQ-1).

## D-047 — Expiry confirmation, presence logging, and per-list retries

Date: 23 Dec 2026
Status: implemented for Brief #8 fix round 2

An admin expiry confirmation carries a single-use preview ID. The run
takes one cost-aware settings snapshot under the shop lock, checks that
preview's shop, actor and digest against that snapshot, and plans from
the same snapshot. A mismatch is refused before bulk work. Change-log
details record `oldPresent` and `newPresent` so removing a stored null
override is distinct from an absent field. A batch `STALE_OBJECT` is
charged only to the `elementIndex` values the mutation names. A present
non-object market entry is damage in the resolver and in Liquid.

## D-048 — Selector validation uses jsdom querySelector

Date: 23 Dec 2026
Status: implemented for Brief #8 fix round 3

Save-time selector checks call `querySelector` in jsdom, the maintained
Selectors engine already used to match browser behaviour. A hand-written
parser and `css-selector-parser` both disagreed with Chromium on nested
`:has` and other review cases. jsdom is a production dependency because
the admin save path and the stored-settings damage check run on the
server. `@types/jsdom` is a development dependency for TypeScript. The
parity test compares the server verdict with Chromium, and the save
path uses the same verdict.

A batch `STALE_OBJECT` whose `elementIndex` is missing is unattributable:
the lists are retried individually and unnamed peers are charged nothing.
Named indexes in the same response stay charged. A single-list conflict
stays capped at three attempts. Any failure while waiting for,
downloading or parsing a bulk read is one incomplete change-log entry
with no counts.

## D-049 — Node floor raised to jsdom 31's declared range

Date: 23 Dec 2026
Status: implemented for Brief #8 fix round 4

The supported Node range is `^22.22.2 || ^24.15.0 || >=26.0.0`. jsdom
31 is the selector engine that matches Chromium on the parity corpus,
and it declares that range. Older engines that install on the previous
floor disagreed with Chromium. The app is internal and
custom-distributed, so requiring a current Node is acceptable.
`engine-strict` stays on. CI runs a clean `npm ci` on Node 22.22.2.

## D-050 — Definitions are ensured on the path that uses them

Date: 23 Dec 2026
Status: implemented for Brief #8 fix round 5

A settings save writes the change log before the settings document.
The live store had no `$app:settings_change` definition, so the first
save failed and applied nothing. Before the change log is read or
written, the app checks for that metaobject definition and creates it
when it is missing. A `TAKEN` create is success. The same ensure-on-use
check now runs for the shop settings metafield, the market saved-items
key, and each customer list metafield, on the path that writes them.
`$app:import_batch` is declared in TOML and unused by current code, so
it has no runtime path to ensure. The declared scopes already include
`write_metaobject_definitions`; creating the definition needs no extra
owner step.

## D-051 — Expiry definition checks use the run's cost handling

Date: 23 Dec 2026
Status: implemented for Brief #8 fix round 6

The expiry run already waits when a response leaves the bucket under
the 25% reserve. The definition lookups and creates added in fix round
5 used plain Admin requests, so a low bucket on those responses did
not delay the next call. Those checks, and the change-log write that
follows them, now go through the same cost-aware handling as the rest
of the run, including the incomplete-report path. Shopper writes keep
the plain request helper.

## D-052 — Import scopes include read_publications

Date: 23 Dec 2026
Status: decided (Scott, 23 Dec 2026)

Brief #9 expected one new scope, `read_products`. Current Shopify docs
make the market-availability check a publication check:
`Product.publishedOnPublication` against the market catalog's
publication, and that field requires `read_publications`.
`publishedInContext` takes a country, not a market key, and also needs
`read_publications`. The app therefore declares `read_products` and
`read_publications`. Scott re-approves the development-store
installation for both scopes when the branch is deployed.

A market catalog with no publication leaves availability to the sales
channel, as Shopify documents. In that case an ACTIVE product is
treated as sold in the market. Draft and archived products are still
`product not sold in that market`. A sold-out ACTIVE product is
accepted.

## D-053 — Import GET names the shop in a header

Date: 23 Dec 2026
Status: decided (Scott, 23 Dec 2026)

`GET /internal/import/batches/<id>` names the shop in
`X-Saved-Items-Shop`, not in a query string. A missing header is refused
400. A shop with no stored offline session is refused 404. That mirrors
the POST body's shop handling. AC-4 covers both routes.

## D-054 — Import batch record shape

Date: 23 Dec 2026
Status: implemented for Brief #9

`$app:import_batch` keeps the Brief #1 header fields and adds `caller`,
`shop`, `validate_only`, `operations` and `progress`. Operations and
per-item results are JSON arrays, chunked across at most four fields
when a value would exceed 100KB, under Shopify's 128KB JSON field
limit. GET reassembles every item result. The public batch ID is the
metaobject handle. Customer IDs sit on each result so Brief #11 can
clear them without breaking the record. The definition is ensured, and
missing fields added, on the path that writes a batch.

Malformed operations name their 1-based position. A GET or POST for a
shop recovers any batch still marked `processing` and not running in
this process: it resumes from stored progress, or marks the batch
`failed` when the stored operations cannot be read. Import writes go
through the storage layer's compare-and-swap, one customer-and-market
group at a time, with the expiry run's 25% throttle reserve. A damaged
saved-items limit fails the batch without writing lists.

## D-055 — Import batch retention is a shop setting

Date: 23 Dec 2026
Status: implemented for Brief #9

`importBatchRetentionDays` lives on the shop settings document, default
90. It is edited on the admin settings screen and change-logged like
the other globals. A sweep on each authenticated submission deletes
batch records older than that period. The sweep is not a route, so no
caller can edit or delete a batch through the interface.

## D-056 — Import credentials and rate limit

Date: 23 Dec 2026
Status: implemented for Brief #9

`SAVED_ITEMS_IMPORT_CREDENTIALS` is a JSON map of caller name to one
secret or an array of secrets. Comparison is constant time. The caller
is identified by which configured secret matches the Bearer token.
Import credentials and `SAVED_ITEMS_SCHEDULER_SECRET` are not
interchangeable. The submission counter is in process, keyed by caller,
default 30 per hour, overridden by
`SAVED_ITEMS_IMPORT_RATE_LIMIT_PER_HOUR`. Where that counter lives is
revisited with the hosting decision (OQ-1).

## D-057 — Import IDs are checked by resource type

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

Each import ID field accepts a bare numeric ID or a GID of the matching
resource: Customer, Product, or ProductVariant. A GID of a different
resource type is a malformed operation: the whole submission is refused
400 and the operation's position is named. A well-typed ID that does
not exist stays a per-item rejection. Numeric IDs are capped at 20
digits, the width of a Shopify 64-bit ID, so a stored result cannot
grow without bound.

## D-058 — A present validateOnly value must be a boolean

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

`validateOnly` may be omitted, in which case the batch writes. A present
value that is not a boolean, including the string `"true"`, is refused
400. No batch record is created and no list is written.

## D-059 — An empty savedAt is malformed

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

`savedAt` may be omitted. A present empty or unreadable value refuses
the whole submission under AC-29 and names the operation's position. It
is never treated as omitted.

## D-060 — Import market keys use the app's existing key shape

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

A market key must match `isMarketKey`: letters, digits, `_` or `-`, and
short enough that `list_<key>` stays within 64 characters. A longer or
ill-shaped key is a malformed operation and is refused 400. A well-shaped
key that is not a market on the shop stays a per-item `unknown market`
rejection.

## D-061 — Import batch JSON uses eight chunk fields

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

D-054 stored operations and results across at most four 100KB JSON
fields. Accepted input can exceed that cap, and a GET must return one
result per accepted operation. `$app:import_batch` now has eight chunk
fields for operations and eight for results. The definition stays under
Shopify's 40-field limit. With the validated market-key and ID bounds, a
1,000-item batch fits well inside that capacity. A write that still
cannot be chunked fails rather than dropping results.

## D-062 — Recovery does not replay a group whose write may have committed

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

Before a customer-list write, the batch progress records `writingGroup`.
After the group result is stored, that marker is cleared. If recovery
finds `writingGroup` set, it cannot tell whether the write landed, so it
does not replay the group. The batch is marked `failed` and every
operation without a stored result is returned as `not processed`. A
group whose results are already stored is not rewritten.

## D-063 — GET recovers only the batch it reads

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 1

`GET /internal/import/batches/<id>` recovers at most that batch. POST
does not recover other batches, so a new submission can record its
batch and return an ID while another import is still unfinished.

## D-064 — Recovery re-reads before failing a batch

Date: 23 Dec 2026
Status: superseded by D-067

A GET can hold a stale snapshot whose `writingGroup` marker is set
while the worker finishes and records `complete`. Failing from that
snapshot would overwrite recorded outcomes. Before persisting `failed`,
the app re-reads the batch and stands down if the record has advanced:
status changed, marker moved, or results or completed groups recorded.
A worker still running in this process also stands down. Recorded
outcomes are never overwritten by recovery. The re-read can itself be
delayed, so D-067 makes the fail write conditional.

## D-065 — GET checks batch ownership before recovery

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 2

A GET from a caller who does not own the batch is a pure not-found. The
route reads the record and checks `caller` before any recovery. A
refused read does not resume, fail, or write that batch. Recovery
remains the owning caller's GET.

## D-066 — Present nulls on import fields

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 2

A present null is accepted only where the field's domain includes null.
`variantId: null` is the product-only marker, the same as omitting the
field. Every other operation field treats a present null as malformed:
`action`, `customerId`, `marketKey`, `productId`, and `savedAt`. The
whole submission is refused 400 and the operation's position is named.
`savedAt: null` is not an omission. Top-level `validateOnly: null` is
already refused as a non-boolean.

## D-067 — Batch progress writes use metafield compare-and-swap

Date: 23 Dec 2026
Status: superseded by D-068

The Admin API this app calls (`2026-07`) supports compare-and-swap on
metafields, not on metaobjects. Each import batch therefore keeps a
shop metafield in `$app` whose key is the batch handle. Every progress
or status write, including the fail transition, sets that metafield
with the `compareDigest` from the read the decision used, then updates
the metaobject only if the digest still matches. If the record has
advanced, the write does not land and the poll returns the record as
it now stands. A recovery write never overwrites a batch record that
has advanced past the state it was computed from. Guarding only a
version token left the following metaobject update unconditional, so
D-068 moves the visible state itself onto the metafields.

## D-068 — Visible batch state is one metafield compare-and-swap

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 4

Status, progress and results are stored in shop metafields keyed from
the batch handle, chunked at the same 100KB boundary as the metaobject
fields. One `metafieldsSet` writes all of those fields, each with the
`compareDigest` from the read the write was computed from. GET reads
that metafield state. The metaobject keeps the immutable submission
and is not updated for progress. A writer whose digests are stale
changes nothing. If creating those metafields fails after the
metaobject exists, the submission deletes the metaobject so a retry
does not strand a `processing` record; a later submission also
recovers any version-less `processing` record it can still enumerate.
Retention deletes the metafields first and the metaobject last, and
counts the batch gone only when both parts are confirmed deleted.
D-069 adds lifecycle markers, list-write fencing, and cheaper
submission enumeration on top of this shape.

## D-069 — Batch lifecycle markers, fencing, and bounded submission reads

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 5

Absence of state metafields is not a submission snapshot. A creating
marker is written before the metaobject, and a deleting marker is
written before retention removes state. GET treats a deleting or
version-less batch as not found, and recovery never rebuilds a batch
from the immutable metaobject. Cleanup may delete only a record that
is still version-less and unprocessed, verified by re-reading at
delete time. Losing the create comparison adopts the batch that now
exists. If the first state write may have committed, the creator
reads the record back and adopts it when state is present. Before a
worker writes a customer list, it re-reads the batch and stops unless
the generation and `writingGroup` marker still match. A submission
lists metaobjects and the shop `$app` metafield index, and fully
reads only batches that still need cleanup.
D-070 replaces the list-write re-read, the 60-second creation
window, and the unconditional cleanup delete.

## D-070 — Conditional group writes, cleanup claims, and post-commit housekeeping

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 6

A customer-list write for an import group and the batch generation
advance land in one atomic `metafieldsSet`. Admin API `2026-07`
documents that mutation as atomic, able to set metafields on more
than one owner, and able to compare-and-swap each field with
`compareDigest`. The write includes the customer list digest and
every batch-state digest from the generation the group was computed
under. If another writer has advanced the batch, the mutation
returns `STALE_OBJECT` and changes neither the list nor the batch.
A re-read before the list write is not used as the fence.

`metaobjectDelete` in `2026-07` takes only an id, and
`metafieldsDelete` takes only identifiers. Cleanup therefore claims
an unstarted batch with a create-only `metafieldsSet`
(`compareDigest: null`) on the version fields and the deleting
marker. That claim lands only while those fields are still absent.
A batch that has gained state makes the claim fail and is left
alone. After a successful claim the metaobject can be deleted; the
claimed version fields stay as a tombstone so a delayed creator
cannot recreate state with `compareDigest: null`. Age is not treated
as evidence that a creation was abandoned.

Once the first state write has committed, deleting the creating
marker is housekeeping. A timeout is logged and left for a later
sweep. The submission still returns the batch id and starts the
worker. A later submission treats a creating marker together with
committed state as a batch to adopt and recover.

D-071 distinguishes the retention marker from the cleanup claim
and retries creating-marker deletion on every later observer.

## D-071 — Retention deletion and cleanup claims stay on separate finish paths

Date: 23 Dec 2026
Status: implemented for Brief #9 fix round 7

The `_x` marker stores `deleting` for retention and `abandoned` for
a cleanup claim. Those values are read as different states. Cleanup
may finish only an abandoned claim on a batch that never held
results, and that finish may keep the tombstone fields. A batch that
has held results is deleted only by retention, which removes the
fields and the metaobject and confirms both gone.

Any path that observes committed state still carrying a creating
marker clears that marker. Adoption and completion both do this. A
failed clear is logged and left for the next observer. A completed
batch is not fully re-read on later submissions once the marker is
gone.

## D-072 — Documented Klaviyo back-in-stock form, copied as server calls

Date: 24 Dec 2026
Status: decided (Scott / orchestrator ruling, Brief #10)

The product-page form this project copies is Klaviyo's standard
back-in-stock form as documented by Klaviyo on 24 Dec 2026
(https://help.klaviyo.com/hc/en-us/articles/38767539287323), not a
capture of the development store or the production Topshop form.

Documented client-side operations of that form:

- A back-in-stock subscription for the selected variant. Klaviyo later
  logs `Subscribed to Back in Stock`.
- An optional email marketing checkbox that subscribes the profile to
  the list chosen on the form.
- Double opt-in as a setting on that list, not a flag on either call.

The saved-items form uses the server equivalents, through the signed
app proxy: `POST /api/back-in-stock-subscriptions` and
`POST /api/profile-subscription-bulk-create-jobs`, carrying
`email.marketing.consent: SUBSCRIBED` exactly as captured. The
storefront never calls Klaviyo. AC-38 is the record above plus those
implemented calls. The live Topshop form remains a handover check in
`docs/klaviyo-contract.md`.

Our consent checkbox is required (FR-KLV-08, AC-33). Klaviyo's
standard form treats that checkbox as optional. That difference is
also a handover check.

## D-073 — Create Event idempotency is unique_id

Date: 24 Dec 2026
Status: decided for Brief #10

Checked against Klaviyo Create Event revision `2026-10-15`
(https://developers.klaviyo.com/en/reference/create_event). The client
supplies `unique_id`. Klaviyo deduplicates on
`(profile, metric, unique_id)`. The outbox event id is that
`unique_id`, so a retry of the same outbox row cannot create a second
event.

## D-074 — Historical events use Create Event backfill

Date: 24 Dec 2026
Status: decided (Scott / orchestrator ruling, Brief #10)

Any event sent with `historical: true` — import-originated events, and
held events resent after 24 hours — is sent with Create Event
`backfill: true`, so it cannot trigger flows. The payload still
carries `historical` for segments and the contract.

## D-075 — Klaviyo list id, inert when missing, and key scopes

Date: 24 Dec 2026
Status: decided (Scott / orchestrator ruling, Brief #10); amended by
round 1 dispatch, 24 Dec 2026

The consent list is configuration: `KLAVIYO_LIST_ID`. With no list id,
back-in-stock is not offered and the settings screen shows the
integration as not configured. A missing list id does not stop events
or profile summaries: only a missing `KLAVIYO_API_KEY` makes the whole
integration inert. Double opt-in follows that list.

Least-privilege private key scopes:

- `events:write`
- `profiles:write`
- `catalogs:write`
- `lists:write`
- `subscriptions:write`

## D-076 — Outbox claim uses shop metafield compare-and-swap

Date: 24 Dec 2026
Status: superseded by D-086 for the claim; state storage remains

Metaobject updates are not compare-and-swap. Each outbox row's
delivery state lives on a shop `$app` metafield keyed by the
metaobject handle, written with `compareDigest`. A drain claims a
pending row before sending, delivers in enqueue order per customer,
retries with backoff, marks a row `dead` after 8 attempts, skips a
customer with no email, and leaves a row pending on a level 2
configuration fault. A 429 backs off the whole queue.

## D-077 — Market languages come from Market.webPresences

Date: 24 Dec 2026
Status: decided for Brief #10

Shopper locale is accepted only when it is one of the market's
enabled web-presence languages (`defaultLocale` and
`alternateLocales`). That read uses the existing `read_markets`
scope. Background deliveries use the customer's locale at send time.

## D-078 — Guest back-in-stock rate limit

Date: 24 Dec 2026
Status: decided for Brief #10

A guest may request a restock alert. The submitted email must look
like an email, and the same email and product may submit at most 5
times an hour in this process. A signed-in shopper's email is read
from the customer record, never from the request body.

## D-079 — Brief #10 load test could not run in this session

Date: 24 Dec 2026
Status: recorded; figures not measured

AC-39 asks for the Brief #2 load test to be re-run with the
integration enabled, and for the all-in cost of a save with events
on to be recorded here. This session has no `prisma/dev.sqlite`
offline session, no `SHOPIFY_SHOP_DOMAIN` / customer / market
environment, and no store sign-in. The load test was not run. The
Brief #2 figures in D-007 remain the last measured save costs.
Re-run `npm run test:load` against the development store once a
fresh offline session exists, with Klaviyo configured, and record
the new all-in save cost here.

## D-080 — Drain claims settle before the next row

Date: 24 Dec 2026
Status: superseded by D-086 for the claim; retry and 429 accounting remain

Each outbox claim is timestamped when it is acquired. The drain
persists that claim's outcome before touching another row. A thrown
Klaviyo request counts as a failed attempt. A 429 does not count as a
failure: the claim is released pending and a shop metafield holds the
queue-wide backoff, honouring Retry-After. Customer IDs are stored and
grouped as the decimal Shopify ID. The retention sweep deletes the
metaobject before its state metafield.

## D-081 — Back-in-stock duplicates are Klaviyo's 202

Date: 24 Dec 2026
Status: decided for Brief #10 round 1

Klaviyo's Create Back In Stock Subscription guide for revision
`2026-10-15` says a second request for the same profile and variant is
not accepted as a new subscription, and a successful request returns
202 with no body. The app treats 202 or 200 as the duplicate-or-new
success condition. Any other status, including 409, is a failure.

## D-082 — Event properties flattened for Klaviyo segments

Date: 24 Dec 2026
Status: decided for Brief #10 round 1 supplement

Klaviyo cannot use nested object values as ordinary event-property
segment filters. Saved-item events now carry
`price_when_saved_amount` and `price_when_saved_currency` instead of a
`price_when_saved` object. When the item holds no price, both
properties are absent. The market property is `market_key`, the
app-owned market key. Profile summary property names are unchanged.
Shopify product and variant IDs in event properties are strings.
The back-in-stock request already places
`$shopify:::$default:::<variantId>` on the `catalog-variant`
relationship. The list subscription does not send
`historical_import: true`.

## D-083 — Per-customer outbox order is a durable sequence

Date: 24 Dec 2026
Status: decided for Brief #10 round 2

Each enqueue assigns the next integer on a per-customer shop metafield
under compare-and-swap. Drain order uses that sequence, so two rows
cannot tie. A retry keeps the original sequence. Immediately before a
Klaviyo request the drain rechecks the shared backoff and refreshes
the claim. A lost or expired claim does not send. A successor is
touched only after the current row's state write is confirmed.

## D-084 — Size change refreshes the price when saved

Date: 24 Dec 2026
Status: decided (orchestrator ruling, Brief #10 round 2)

A size change keeps the saved date and sets `pr` to the new variant's
price. If that price cannot be determined, `pr` is null. The previous
variant's price is not kept. A re-save still replaces the whole item.

## D-085 — Dispatch gate reads fresh facts

Date: 24 Dec 2026
Status: superseded by D-086 for the gate and lease; the reservation barrier and 429 accounting remain

A reserved queue position stays open until the row is published or the
reservation is abandoned. The drain does not pass an unpublished
predecessor. Immediately before a Klaviyo request, one gate rereads
ownership, the shared backoff, and queue position, then judges the
remaining lease after those reads finish. A stale gate releases the
row without charging an attempt. A local lease or order failure stops
that customer only. Shared backoff stops the pass. A 429 never uses
delivery-failure accounting: the row stays pending, a backoff write
error is logged, and dispatch stops while the pause is unresolved.

## D-086 — The drain is a singleton per app process

Date: 24 Dec 2026
Status: decided (Scott, Brief #10 round 4)

The drain is a singleton per app process. At most one drain runs at a
time. A drain attempt that finds one already running returns
immediately; queued rows stay queued. The running drain loops until a
full pass finds no deliverable rows, then stops. The guard is set and
cleared synchronously around that loop, and released in a `finally`, so
a drain that throws cannot wedge the queue. Rows are processed one at a
time in `queue_seq` order. Per-row claims, leases, and the final
dispatch gate are removed. At-most-once delivery is the single drain
plus Klaviyo `unique_id` dedupe. Retry, the eight-attempt dead
transition, and the queue-wide 429 backoff stay. A 429 is never charged
as a delivery failure. A row whose backoff has not elapsed is skipped
for that pass and does not block later rows for other customers.

This assumes a single server process. A multi-instance deployment would
need the lock held in durable storage instead. That is a hosting
question (OQ-1) for handover.

A scheduled backstop drain every n minutes is a noted future
enhancement and is not built here. A queue left by a quiet period would
otherwise wait for the next shopper event. It belongs with the hosting
decision, alongside the expiry schedule.

## D-105 — Drain and erasure claim an outbox entry before acting

Date: 31 Dec 2026
Status: decided (Scott, Brief #11 round 5)

D-086's singleton drain covers drain against drain. It does not
cover drain against erasure. Before sending, the drain claims the
entry by writing `claimedBy: drain` and `claimedAt` on the state
metafield under compare-and-swap. Before deleting, the erasure
claims the same state as `erasure`. Whoever holds an unexpired
claim proceeds; the other skips and retries later. A claim left by
a crashed holder expires after two minutes, the same lifetime as
the enqueue reservation in D-087.

The Klaviyo call carries a hard timeout. A send is not started once
the drain claim is too old to finish that call before the claim
expires, so an expired claim cannot be taken over while its send is
still in flight. The remaining-time check uses the `claimedAt` that
the successful compare-and-swap persisted, read back after the write,
never a timestamp reconstructed after the acknowledgement. Immediately
before deleting, the erasure confirms the persisted claim is still its
own and unexpired, then transitions that same read to `deleting` by
compare-and-swap against the digest from the ownership read. A stale
digest means the state changed and the erasure does not proceed.
Claiming writes state only when a fresh metaobject read still finds
the entry, and only after the deletion mark is read again at creation
time. A skipped drain that finds the entry gone or marked deletes the
state its claim created, rather than resetting that state to pending.
A rejected cleanup deletion leaves the claim standing for retry. When
the entry's existence cannot be confirmed, release writes no state.
Each drain also lists claim-state metafields directly. Claimed state
whose metaobject is absent is deleted, with `userErrors` checked;
state whose entry still exists is left alone.
A skipped drain otherwise releases its claim only when the state
metafield still exists and still carries that drain claim. Customer erasure
skips entries a drain holds and leaves the job pending. The job is
marked complete only when a final check, run after every other
erasure step, finds no outbox entries for that customer, including
sent entries still inside retention and anything queued during the
run. Jobs held this way still fault after 7 days. `shop/redact` keeps
its inline shop deletion.

## D-087 — Drain scan, reservation recovery, and process backoff

Date: 24 Dec 2026
Status: decided for Brief #10 round 5

The drain captures each customer's reservation record before the row
scan and checks it again after. If the record changed, that customer is
rescanned before any of its rows are sent. A reservation stores when it
was made. One that is still open, has no row, and is older than two
minutes is abandoned, which is well beyond a single bounded create. A
429 deadline is kept in process memory as well as in the persisted
record, so a rejected write still pauses later triggers in this
process. Eligibility and the 24-hour cutoff use the current time.
Backoff deadlines and sent timestamps use the completion time. A local
state conflict blocks that customer for the pass and leaves other
customers free to send. A queue-wide halt stays reserved for shared
rate limiting.

## D-088 — Live enqueues are bounded and held until they finish

Date: 24 Dec 2026
Status: decided for Brief #10 round 6

The reservation write and the outbox row create each carry a 30 second
request deadline through the Admin client's abort signal. A create that
exceeds that bound fails on the established enqueue-failure path: the
shopper operation still succeeds, the payload is logged for replay, and
the reservation is released.

While an enqueue is in flight in this process, its reservation is
registered as active from the reservation write until the row is
published or the enqueue fails. Recovery skips an actively held
position. A position is abandoned only when it is not actively held and
is older than two minutes, measured from the reservation start. Two
minutes sits safely beyond the 30 second request bound. A stranded
reservation, whose response was lost or whose process exited, is not
actively held, so recovery still reaches it.

## D-089 — Each enqueue attempt owns its reservation registration

Date: 24 Dec 2026
Status: decided for Brief #10 round 7

Each reservation attempt registers under its own token. A position
stays active while any attempt that registered it is still in flight.
A failed compare-and-swap removes only that attempt's token, so the
winner's registration stays until its own publication or failure. The
shop lookup on the enqueue path uses the same 30 second request
deadline as the reservation write and the row create, and the
reservation is dated only after that lookup returns. From the dated
moment, every remaining enqueue step is deadline-bound.

## D-090 — Initial outbox state adopts a drain write

Date: 24 Dec 2026
Status: decided for Brief #10 round 8

The initial state write after the outbox row is created uses the same
30 second request deadline as the rest of the enqueue sequence. A
drain that sees the row before that state exists treats it as pending
and can deliver the event, but only when a fresh read immediately
before the transport call still finds the metaobject present and
unmarked. Missing state on a missing metaobject is never deliverable.
If the enqueue's create-only write then
conflicts, or the write times out and a state for that row already
exists, initialisation adopts the existing state, leaves whatever the
drain recorded, closes the reservation, and continues to the profile
summary. The summary is queued once. A delivered event is not logged
as failed.

## D-091 — Consent list ID lives in settings

Date: 24 Dec 2026
Status: decided (Scott, 24 Dec 2026)

The Klaviyo consent list ID is a settings document value, edited on
the admin settings screen with the same validation, compare-and-swap
and change log as the other settings. `KLAVIYO_LIST_ID` is no longer
read. `KLAVIYO_API_KEY` and `KLAVIYO_API_BASE_URL` stay in the
environment: secrets live in the host's secret store, never in the
settings document or the change log. D-075's treatment of the list ID
as environment configuration is superseded for the list ID only; its
key scopes stand. With a key and no list ID, events and profile
summaries still enqueue and drain, and back-in-stock is not offered.
Setting the list ID on the settings screen offers back-in-stock
without a redeployment or restart. A present list ID of the wrong
type is a damaged settings value.

## D-092 — Published events keep their summary through bookkeeping

Date: 24 Dec 2026
Status: decided for Brief #10 round 9

Once the event row is published, remaining enqueue bookkeeping cannot
cost it its profile summary, and a delivered event is not logged as
failed. Initialisation reuses the shop identity obtained at
reservation time. An uncertain reservation close is re-read: if the
close committed, enqueue continues; if it did not, the close is
retried. A cleanup failure after publication is logged as a cleanup
failure. The outbox definition query and first-use create use the
same 30 second request deadline as the rest of the enqueue path.

## D-093 — Failure paths require confirmed non-publication

Date: 24 Dec 2026
Status: decided for Brief #10 round 10

The enqueue takes a failure path only when the row is confirmed
unpublished. An uncertain create is re-read by handle first. Once the
row is published, an initialisation error cannot abort the sequence:
cleanup is attempted and the profile summary is still queued. A
failure log entry is written only for an event that was never
published. A later drain closes a published position that is still
open and not held by an active enqueue. Unpublished positions keep
the existing age-based recovery, and an actively held position is
never touched.

## D-094 — Cleanup failure stays with its own position

Date: 24 Dec 2026
Status: decided for Brief #10 round 11

A reservation-close or recovery failure is caught at that position,
logged as that customer's cleanup failure, and left open for a later
pass. The drain continues to dispatch for every other customer in the
same pass. One customer's bookkeeping cannot abort another customer's
delivery.

## D-095 — Unresolved creates after failed handle reads

Date: 24 Dec 2026
Status: accepted limitation (Scott, 24 Dec 2026); revisit at OQ-1 and Brief #11

Both cases arise only when a create times out and both reconciliation
reads by handle also fail, so Shopify cannot resolve the outcome
during that enqueue. No behaviour change is made for either case in
round 11.

An unresolved event create is treated as published. A removal can
then be delivered before its save if the row becomes visible only on
a later pass. If the create never committed, no event payload is
recorded for replay.

An unresolved summary create in the same conditions is dropped with
no durable marker. That customer's profile summary can stay stale
until their next saved-items activity.

A durable queue service would change this layer. These limitations
are recorded for revisit at the hosting decision (OQ-1) and Brief
#11.

## D-096 — Unreadable reservations stay that customer's barrier

Date: 24 Dec 2026
Status: decided for Brief #10 round 12

A reservation that cannot be read is treated as unstable for that
customer only. Nothing for that customer is dispatched past it, and
the reservation is never treated as absent or complete. The failure
is logged as that customer's, and the drain continues dispatching
for every other customer in the same pass. This applies to both
reservation reads in the consistency scan.

## D-097 — Change log type renamed after a live-store create refusal

Date: 24 Dec 2026
Status: decided for Brief #10 round 13 (Scott)

During the Brief #10 live checks, a settings save failed with
"The change did not take effect. Namespace and key is already in use
for a set of your metafields." repeated four times. Admin API checks
on the development store found `metaobjectDefinitionByType` for
`$app:settings_change` returning null, and a full definition listing
showing only `import_batch` and `klaviyo_outbox` for this app. The
four repetitions are the four field definitions: create is refused
per field because the deleted definition's backing fields still exist
in Shopify's metafield layer and are not reachable through the API or
the admin UI.

The repair is to rename the type to `$app:settings_change_log`, so
ensure-on-use creates it under a fresh namespace. Entries written
under the old type are not readable under the new one. On the
development store those entries were already unreachable, and the
app is installed on no other store.

Definitions are created by ensure-on-use only. The current CLI
reports `Unsupported section(s) in app configuration: metaobjects`
and does not process the TOML metaobject sections. The TOML
declaration is renamed to stay in agreement with the code.

## D-098 — AC-39 load-test figures with Klaviyo events on

Date: 30 Dec 2026
Status: measured (Scott, 30 Dec 2026, at head `a38de9d`). Recorded
here as the first commit of the clean-up brief (Scott, 30 Dec 2026),
so the review-cleared Brief #10 head was not moved. There is no pass
threshold (OQ-5 remains open).

Brief #10's AC-39 load test was re-run live with Klaviyo events on.
The figures were posted to PR #10 and added to §9 of the technical
design note. D-079 recorded that this session could not run the test;
these are the measured figures.

Inputs:

- shop domain: `sfjr-wishlist-dev.myshopify.com`
- market key: UK `2da7ccbd47d8`
- Klaviyo events: on
- test customer: a development-store test customer

Measured points:

| Operation | Points | What the figure includes |
|---|---|---|
| Save, all-in | 18 | Storage core 13, unchanged from D-007 (customer list read 2 + metafield write 11), plus 5 for the Klaviyo event enqueue |
| Removal | 16 | Storage core 13 plus 3 for the Klaviyo event enqueue |
| Forced-retry save | 49 | Unchanged from D-007 |

Restore rate: 200 points/second. At the measured save cost,
200 / 18 ≈ 11.1 sustained saves/second.

Event delivery is asynchronous: the outbox drain runs after the
shopper's response and spends no Admin API points on the shopper
path. The enqueue write is the only added cost on that path.

## D-099 — Single-variant fallback uses a complete catalogue list

Date: 31 Dec 2026
Status: decided for the clean-up brief

Move to bag uses the catalogue product already fetched for the entry.
When the entry has no size select and no saved variant, the single
variant is used only when that product's variant list is present,
holds exactly one node, `pageInfo` is present, and
`pageInfo.hasNextPage === false`. Missing pagination metadata leaves
completeness unknown, not a confirmed single-variant product.
Once that variant is chosen, the existing availability check and
FR-BAG-04 refusal messages apply, including the sold-out message.

## D-100 — Saved-item product links use the Liquid market root

Date: 31 Dec 2026
Status: decided for the clean-up brief

Each available entry's image and title link to
`{root}products/{handle}`. The root is the page's `data-root`, rendered
from Liquid `routes.root_url` for the shopper's market and language.
If that attribute is absent, `Shopify.routes.root` is used when the
storefront has set it. The handle comes from the catalogue product
already fetched for the entry. The handle is encoded with
`encodeURIComponent`. If the root or the handle cannot be determined,
the entry stays unlinked. The catalogue is not asked for
`onlineStoreUrl`, and no extra request is made.

## D-101 — Admin throttle classification uses the THROTTLED code

Date: 31 Dec 2026
Status: decided for the clean-up brief

An Admin API error is throttling only when the GraphQL errors carry
`extensions.code` `THROTTLED`, the Partner-style `"429"` code, or the
HTTP status is 429. The installed SDK also throws `GraphqlQueryError`
with codes at `body.errors.graphQLErrors[].extensions.code`, and
`HttpThrottlingError` with `response.code === 429`; both are
recognised. The presence of `extensions.cost.throttleStatus` on an
error is not enough. Successful responses still read that status for
the 25% reserve and `waitForReserve`. Import processing and expiry
retry only genuine throttling. When a throttled error carries no
readable throttle status, the caller waits one second, the backoff
Shopify documents for rate-limit retries. `MAX_COST_EXCEEDED` is not
treated as throttling.

## D-102 — Market-unavailable bag refusal uses a locale string

Date: 31 Dec 2026
Status: decided for the clean-up brief fix round 1

Shopify's Ajax Cart returns HTTP 422 with description
`Cannot find variant` when the variant cannot be added, including
when it is not sold in the shopper's market. That refusal is its own
FR-BAG-04 reason. The shopper message is the locale string
`bag_unavailable_market`, default
`This item isn't available in this market.`, rendered into the saved
items page labels the same way as the sold-out, maximum-quantity,
full-bag, and generic failure messages. It is not a theme-editor
setting. The theme guide does not list the move messages, so it is
unchanged.

## D-103 — Brief #11 analytics, GDPR, monitoring and hardening

Date: 31 Dec 2026
Status: decided for Brief #11, including Scott's 31 Dec 2026 amendments

Compliance webhooks are subscribed in `shopify.app.toml` and handled
on `/webhooks/customers/data_request`, `/webhooks/customers/redact`
and `/webhooks/shop/redact`. Framework webhook authentication rejects
an invalid HMAC with 401. Shopify's `customers/redact` payload puts
customer identity at the top level; `customers/data_request` nests it
under `customer`. Both shapes are accepted.

Data-request records, erasure jobs and expiry outcomes are `$app`
metaobjects, following the change-log precedent. A data request is
due 30 days after receipt. The handler records shop, identity, match
and held categories, and sends nothing. An email-only request uses
an exact-match `customers` query `email:"..."`. Exactly one matching
customer supplies the id. Zero or several matches leave the match as
not determinable, with the identity recorded as received. A failed
lookup is recorded as `lookup_failed`, not as a confirmed empty
result. If held categories cannot be read, the record stores
`unreadable` rather than an empty list.

`customers/redact` records an erasure job and returns. Work starts
in-process on the next app activity for that shop, with
`POST /scheduler/erasure` as the backstop, under the throttle
reserve. `shop/redact` runs inline, because no app activity follows
an uninstall. It erases outbox entries and their state metafields,
`klaviyo_qseq_*` shop metafields, import batch records and their
version metafields, data-request records and erasure job records,
and deletes the shop session. If Admin API access is already gone,
unreachable steps are logged no-ops and the handler still returns
200.

Customer erasure deletes every `$app` customer metafield, deletes
that customer's outbox entries and queue-sequence metafield, replaces
the customer id in import operations and results with `redacted`,
and de-identifies that customer's data-request records. A completed
erasure job is de-identified the same way. Erasure enqueues nothing
to Klaviyo. Pending erasure jobs are listed in the admin with their
age. Health faults when any erasure job has been pending more than
7 days.

Health reuses `SAVED_ITEMS_SCHEDULER_SECRET`. Faults are a dead
outbox entry, an oldest pending entry older than
`outboxPendingFaultHours` (default 24, change-logged), a failed or
incomplete expiry run, a failed import batch, damaged settings, and
a stale erasure job. Skipped outbox entries, unmatched-market
refusals observed by the server, and diagnostic events are counts,
not faults. AC-14 is met in part: the summary counts what the server
observes. In-page ambiguity and render-time unmatched-market cases
publish `saved_items:diagnostic`. A server-side proxy diagnostics
endpoint is an OQ-1 handover item.

Analytics event names are `saved_items:save`, `saved_items:remove`,
`saved_items:move_to_bag`, `saved_items:move_from_bag`,
`saved_items:page_view` and `saved_items:diagnostic`. The line item
property key is `_saved_items`. The snapshot stores full counts; the
admin shows the top 20 products per market; the CSV carries every
product. The reference pixel is merchant custom-pixel code in
`docs/analytics.md`. Mixpanel consumption of custom events is unknown
from public documentation.

`[network_access] allowed_sources = []` and
`allowed_navigation_hosts = []`. Deploy and config-link round-trip
remain live steps with Scott.

The analytics snapshot header lives in `analytics_snapshot`. Full
product counts are sharded under a generation identifier,
`analytics_snapshot_{generation}_{n}`, so each JSON metafield stays
under the 128 KB limit. A write stores every shard of the new
generation first, then publishes the header last, pointing at that
completed generation. Readers load only the header's generation, so a
read concurrent with a write returns one generation, whole, under its
own timestamp. After the header is published, cleanup keeps the
previous generation so a reader that started on it can finish, and
deletes only generations older than that previous one. Admin and CSV
stamp `producedAt`. A successful expiry run rebuilds the snapshot
from a bulk read taken after the run's writes settle.

Remove analytics read `SavedItemsUICore.readState()` when that
reconciled state is present, so a lagging listing embed cannot
publish a removal with empty surface, variant and price. The
embedded JSON remains the fallback when the core is not loaded.

Outbox erasure writes a durable `klaviyo_del_{handle}` mark, then
marks the state metafield `deleting`, before either deletion. The
drain skips a deleting mark or deleting state at listing time, and
immediately before each transport call it re-reads the entry: the
metaobject must still exist, carry no deletion mark, and still be
pending. Missing state means pending only when that same fresh read
finds the metaobject present and unmarked. A missing metaobject at
the gate is never deliverable. The deleting mark survives state
deletion, so a dead entry cannot return to deliverable pending if
the metaobject deletion then fails.

Erasure wraps the Admin client so each GraphQL response waits for the
throttle reserve once. Nested wrappers reuse the same reserved
client, and customer-metafield helpers skip a second wait when that
client is already reserved. One logical operation therefore waits at
most once per reserve deficit.

## D-104 — D-095 limitations reconfirmed

Date: 31 Dec 2026
Status: reconfirmed for Brief #11; OQ-1 handover stands

Two enqueue paths can treat a create as published after a failed
handle read. A thrown create (a timeout) reconciles once in the
catch. Because `created` stays undefined, the later
`userErrors`/missing-metaobject branch then reconciles a second time.
A create that returns `userErrors` or no metaobject reconciles once.
If the last reconciliation read fails, absence is not confirmed and
the path is treated as published, so a later-visible event can be
delivered after a removal, and an unresolved summary create still
leaves no durable marker. No behaviour change is made in this brief.
A durable queue service would change this layer. The limitations
remain recorded for the hosting decision (OQ-1).


## D-106 — Admin UX guideline files were absent at Brief #12

Date: 31 Dec 2026
Status: recorded for Brief #12

The brief cites adopted guidelines in `admin-ux-gemini-31-dec/` and
`admin-ux-gemini-31-dec/adjudication.md`. Those files were not in the
clone, on `origin/main`, in the GitHub repository root, or in the
Project store. This build follows the Polaris standards written in
the brief itself and does not invent mockup content.

## D-107 — Polaris React names map onto the existing web components

Date: 31 Dec 2026
Status: decided for Brief #12

The built admin already uses Polaris web components. Switching to
`@shopify/polaris` React would add a dependency and is not required
to meet the written standards. Mapping:

- `Page` → `s-page`, one per screen, at most one primary action
- `Card` → `s-section`; sections are not nested
- `IndexTable` + `IndexFilters` inside `Card padding="0"` →
  `s-table` inside `s-section padding="none"`, with the market
  selector as the table filter on Overview and Saved products
- `Layout.AnnotatedSection` → `s-query-container` + `s-grid` with an
  annotation column and a controls column, as Shopify's Layout
  migration guide documents
- App Bridge SaveBar → `data-save-bar` on the existing settings
  `<Form>`, so Save still POSTs the same fields to the same action

Settings fields stay native inputs so the existing FormData names
and save path are unchanged. No `@shopify/polaris` package is added.

## D-108 — Reversible Brief #12 presentation choices

Date: 31 Dec 2026
Status: decided for Brief #12

Overview remains the landing page and keeps Sync markets, because
that was an existing admin function. Old routes `/app/health`,
`/app/analytics`, `/app/analytics/csv`, `/app/privacy`,
`/app/change-log` and `/app/expiry` redirect to the new areas.

The default selected market is the first switched-on market with a
saved-items key, otherwise the first known market. A switched-off
market stays in the selector and is labelled `off`.

The setup checklist follows `docs/theme-integration.md`. Theme-editor
steps have no completion state, because the app cannot read theme
settings. The market-key step states how many listed markets have a
saved-items key. The theme integration guide is served at
`/app/guide` from the existing markdown.

The Saved products CSV download uses the registered route
`/app/saved-products/csv`. The legacy analytics CSV address redirects
there.

Saved-product titles and the "no longer available" label come from
an Admin `nodes` lookup of `Product.title` and `Product.status`,
plus the import path's `publishedOnPublication` check. A lookup that
returns nothing is treated as deleted. A failed lookup does not
invent that label. `snapshotCsv` is unchanged so Brief #11 tests
still pass; Saved products exports a market-scoped CSV.

The Settings page still edits `expiryEnabled` and
`klaviyoOutboxRetentionDays`, which the current document and screen
already hold, so settings editing stays reachable. Back-in-stock
wording is re-presented and not otherwise changed.

## D-109 — Blocked definition creates, unqueued-event count, and deploy checks

Date: 1 Jan 2027
Status: decided for Brief #13

On 31 Dec 2026 – 1 Jan 2027 the original development store
(`sfjr-wishlist-dev`) lost three of the app's six metaobject
definitions: `klaviyo_outbox`, `import_batch` and
`settings_change_log`. The definitions were gone from every surface,
but their field names remained reserved Shopify-side. Recreation
failed the same way through a deploy, the documented
remove-and-restore configuration cycle, a direct
`metaobjectDefinitionCreate`, and a full uninstall/reinstall: one
`userError` per field, code `INVALID`, message "Namespace and key is
already in use for a set of your metafields." The store was replaced
(`sfjr-wishlist-dev-2`) and the old store deleted. Nothing in the app
can repair that reserved-name state.

A definition create whose every `userError` message begins with
`Namespace and key is already in use` is classified `blocked`. The
health summary records `definition_blocked_*` for the affected
section and does not also record `unknown_*` for that cause. A
blocked outbox stops the Klaviyo drain before any send and leaves
entries pending. Compliance webhooks return 5xx when the data-request
or erasure-job definition is blocked, so Shopify retries, and a
request is never acknowledged unless it was recorded. An erasure job
stays pending while the outbox cannot be read. An expiry run does
not start when the expiry-outcome or change-log definition is
blocked, and no customer is scanned. Shopper saves still succeed
when the outbox is blocked; each event that cannot be queued
increments the shop metafield `unqueued_klaviyo_count`. A blocked
ensure logs the definition type and the first error message once.
The per-field repetition is never logged.

Standing deploy rules:

- Verify the local `shopify.app.toml` is the full committed file
  immediately before any deploy.
- Restore it after any deploy, link or dev session that rewrites it.
- Never deploy while a dev session is running.
- After any deploy or configuration sync, audit every declared
  metaobject and metafield definition with a read-only probe before
  resuming live checks.

## D-110 — Back-in-stock rework to a general customer opt-in

Date: 1 Jan 2027
Status: decided for Brief #14

Scott's requirements decision 24 replaces the per-item back-in-stock
form with a general opt-in. The seven design decisions from the
1 Jan 2027 design pass are requirements of that brief:

1. There is one overall marketing consent. Back-in-stock alerts are a
   sub-setting under that consent, never a separate consent and never
   a separate list. Turning alerts off changes only the sub-setting
   and never unsubscribes the customer from general marketing.
2. The app stores the sub-setting per market on the customer record,
   with the subscriptions it created. Consent is read from Shopify at
   the moment of action and is never mirrored. Wanted subscriptions
   are created by reconciliation. Klaviyo's API cannot read or delete
   live back-in-stock subscriptions, so a subscription already created
   is not retracted.
3. Reconciliation runs on the customer's own activity, the sign-in
   merge, and for each customer whose list an expiry run or import
   changes. There is no scheduler and no sweep.
4. The sub-setting starts off. Its only control is the customer
   account profile. There is no save-time prompt and no saved-items
   page toggle.
5. An alert is for the saved size only. An entry with no variant
   carries no subscription.
6. The control is a customer account UI extension block on the
   profile page.
7. The app asks Klaviyo to subscribe. Klaviyo detects restocks and
   sends the email. Reconciliation re-creates a consumed subscription
   when the saved size sells out again.

§7a found that Klaviyo's back-in-stock API is create-only. The
profile-property block-list was considered, including the §4 "off
wins" edge case: if a customer signed up on the product page for a
size the app also subscribed, turning alerts off would have blocked
that variant, and the flow could not tell the two subscriptions
apart. Scott later dropped the block-list model.

FR-KLV-11 is retired. FR-KLV-07 now covers signed-in customers only.
Guest back-in-stock is dropped. The Klaviyo list ID setting is
retired with the per-item form: the create call needs no list ID, and
nothing else used the field.

§7 outcomes:

- (a) read and delete do not exist.
- (b) the create call needs no list ID.
- (c) the account block uses a session token and
  `authenticate.public.customerAccount`.
- (d) consent reads and the new metafield writes fit the current ten
  Shopify scopes.
- (e) re-creating an existing subscription is harmless.
- (f) no extra Klaviyo key scope can enable read or delete.
- (g) Scott ran the prototype in the test Klaviyo account on
  1 Jan 2027. The SavedItemsBlockList property stores as a List. The
  Subscribed to Back in Stock trigger carries VariantId, and also
  ProductID, SKU and VariantName. The comparison cannot be expressed:
  profile-filter operators on the list property and trigger-filter
  comparisons on VariantId all take a typed constant. No filter can
  compare the trigger's VariantId against the profile property. That
  was the designed stop.

Scott's decision: accept the queued-alert limitation and ship the
rest of Brief #14. Turning alerts off, removing an item, switching a
market off, withdrawing consent, or erasure does not retract a
back-in-stock subscription already created in Klaviyo. A restock
email for a variant subscribed while it was wanted may still send.
The block-list model and the §4 "off wins" edge case were considered
and dropped. AC-4, AC-5, AC-6, AC-8, AC-14 and AC-18 are re-scoped
by removing their block-list halves, not by replacing them. The
launch gate is retired: its only purpose was to hide the block until
a flow filter was live, and there is no filter. Reconciliation
re-creates every wanted variant, including one already in the app's
record, at most once per wanted variant per run.

## D-111 — Theme Check on-disk bytes govern app-block JavaScript size

Date: 1 Jan 2027
Status: decided for Brief #17

Theme Check reported `saved-items.js` at 10,123 B against the 10,000 B
ceiling carried since Briefs #7 and #14. The repo guard measured
9,777 B. The two figures differed because of line endings, not because
one of them counted compressed bytes.

Evidence on this branch:

- The committed file is LF, 9,777 bytes, 346 newline characters, and
  no CR bytes.
- The same bytes rewritten as CRLF are 10,123 bytes, which is the
  Theme Check figure.
- Gzip of the committed file is 2,590 B, so 10,123 is not a compressed
  size.
- Shopify Theme Check `AssetSizeAppBlockJavaScript` reports the
  on-disk byte length of the file named by a block schema
  `javascript` field. A temporary pad of the committed file to
  10,007 B made Theme Check report `(10007 B)`.

The governing figure is the one Shopify's own check enforces: Theme
Check's on-disk byte length. The committed LF file is under 10,000 B,
so `saved-items.js` is unchanged and Brief #16's byte-identical hash
still holds. The repo guard now measures that same on-disk length and
fails if a saved-items JavaScript asset contains CR, so a CRLF
checkout cannot silently recreate the discrepancy.
`.gitattributes` keeps `extensions/saved-items/assets/*.js` on LF.

## D-112 — Retained erasure tombstone checked by the drain

Date: 1 Jan 2027
Status: decided for Brief #17; records requirements decision 32
(requirements v0.26) and closes decision 31's open point

An outbox create that commits but stays invisible through both of
erasure's same-run listings can let erasure complete. When the record
later surfaces, the drain would send it, including a profile summary.
The drain did not check erasure state.

Scott's ruling: keep a retained erasure tombstone that the drain
checks. The tombstone is the app metaobject `$app:erasure_tombstone`.
It holds a keyed hash of the canonical customer ID, plus the erasure
completion time used only for retention. The HMAC key is derived per
shop from `SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET` and the shop domain.
That secret is environment configuration. It is never stored in
Shopify, the repo, settings or logs.

The erasure path writes and confirms the tombstone before the erasure
is marked complete. If that write fails, including a blocked
definition, the erasure stays pending and nothing is sent for that
customer. The existing erasure-pending fault still raises if the job
remains pending over 7 days.

The drain checks the tombstone before sending a queued event or a
profile summary. A hit deletes the entry unsent and logs a counts-only
note. An unreadable check, including a missing secret, sends nothing
and retries later (D-096). A missing or unreadable secret also raises
`erasure_tombstone_secret_unreadable` in the health summary.

Tombstones are kept for 30 days after erasure completion and swept on
app activity. The worker refreshes `completed_at` after erasure and
before the job is marked complete, and a later completion for the same
customer overwrites any earlier timestamp. If that refresh fails, the
job stays pending and is retried; the pending job is itself the drain
barrier. A null completion time is never swept, and the hash keeps
blocking the drain. An expired tombstone is not deleted while any
pending or deleting outbox entry still exists for that customer.
Immediately before deleting a candidate, the sweep re-reads that
tombstone and re-evaluates expiry. It also recomputes the unsent-entries
hold for that candidate from a fresh outbox listing, and lists again
immediately before the delete. A tombstone that
is no longer expired, cannot be re-read, or whose customer is now held
is left in place. The sweep, tombstone writes and completion refreshes share one
per-shop lock in the process, so a snapshot taken before a refresh
cannot be acted on after it. Tombstone protection holds provided the
deleting-marker write can be persisted; a failed marker is retried on
later activity while the tombstone lives, and the tombstone is not
swept while the entry is visible and unsent. Shop
deletion destroys the tombstone records even when a legacy definition
is missing a declared field. The
per-shop key is derived from the shared environment secret and the
shop domain and cannot be destroyed independently; with no records it
is inert. Rotating the shared secret, keeping the previous key until
outstanding tombstones expire, is the only key-destroying act and is a
hosting-level decision. The secret must not be rotated within 30 days
of an erasure unless `SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET_PREVIOUS`
still holds the old key until those tombstones expire.

## D-113 — Commit the app client_id

Date: 2 Jan 2027
Status: decided for Brief #18; reverses the empty-`client_id` rule in
D-009 and D-012

The committed `shopify.app.toml` now carries the Saved Items app's real
`client_id`. The previous rule treated that value as material to keep
out of the repo. Shopify's app configuration reference describes
`client_id` as the app's public identifier. It is not a secret: in an
embedded app it is exposed to the browser as the App Bridge API key.
Admin URLs do not carry it — they use the app's handle. The app secret
is a different value: it lives in the Partner account and the hosting
environment, and it must never enter this file or repo. That part of
the old rule stands unchanged.

The placeholder `client_id = ""` was the structural cause of the
stripped-TOML fault that cost two development stores. With no
`client_id` in the file, the CLI cannot identify the app, so any
identity-needing command (`execute`, `dev`, `deploy`) first runs the
create-or-connect link flow. The link flow overwrites
`shopify.app.toml` with the minimal server skeleton, dropping the
`[metaobjects.app.*]` declarations, `[app_proxy]` and scopes. Restoring
the file from git re-armed the cycle, because the restore brought back
the empty `client_id`. The cycle was observed three times on 1–2 Jan
2027, each time after a correct restore. A link alone pushes nothing;
the definitions are deleted by the next config push (dev startup sync
or deploy) executed while the file is stripped. Committing the
`client_id` removes the link step from ordinary commands, and with it
the recurring strip.

The D-109 discipline stands: verify the full committed TOML before a
push, restore after, and audit after. The TOML guard also stands: the
pre-flight `git diff HEAD --quiet` check, the `$PROFILE` wrapper, and
the `verify-toml` scripts. Dev sessions still rewrite the tunnel URLs
in the file, so the file will still show as modified after a dev
session. What changes is that the modification is no longer a
skeleton. `scripts/verify-toml.sh` and `scripts/verify-toml.ps1` now
also fail when the working file's `client_id` is empty or differs from
the committed HEAD value, and CI fails when the committed `client_id`
is empty. A create-or-connect prompt during ordinary commands is now
unexpected and means the `client_id` is missing or the wrong config is
active: stop and restore rather than link.
