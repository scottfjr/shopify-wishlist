# Setup checklist

Personal accounts throughout. Nothing corporate: no work email, no
corporate Shopify instance, no work data.

## Accounts and store (Scott, in his own browser)

- [x] Shopify Partner account created by Scott in his own browser,
      as an individual developer on personal accounts.
- [x] Development store created 21 Dec 2026: **sfjr wishlist dev**,
      testing **Advanced** plan features, generated test data accepted,
      feature preview left off (stable, generally-available APIs only).
- [x] Store address: `sfjr-wishlist-dev.myshopify.com`
      (confirmed 21 Dec 2026). Never a password or token.

## Repo (Scott, PowerShell — Muse cannot create repos)

```powershell
cd C:\dev
gh repo create shopify-wishlist --public --add-readme --description "Open-source Shopify wishlist app — a reference implementation built with agentic coding: Grok Build builds, Codex reviews, Muse orchestrates."
gh repo clone shopify-wishlist
```

Then copy the files from this starter pack into `C:\dev\shopify-wishlist`
(the files themselves, not the enclosing folder; README.md replaces the
auto-generated one) and commit:

```powershell
cd C:\dev\shopify-wishlist
git add .
git commit -m "Starter pack: agent instructions, setup checklist, MIT licence"
git push
```

## Agent access to the new repo

Same least-privilege pattern as the playground — add `shopify-wishlist`
to each app's selected repositories, never all repositories:

- [ ] Muse GitHub App: GitHub Settings → Applications → Muse →
      Repository access → add shopify-wishlist.
- [ ] Codex GitHub app: same, when the first build starts.

## Local tooling

- [ ] Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` (this scaffold's engine
      range). On the Windows PC: `winget install --id OpenJS.NodeJS.LTS -e`,
      then reopen PowerShell and check `node --version`.
- [ ] Shopify AI Toolkit / Dev MCP connected to the builder, so agents
      work from live Shopify docs and API schemas instead of guessing
      (shopify.dev/docs). Least-privilege default for this project:
      start with the **Dev MCP server only**
      (`npx -y @shopify/dev-mcp@latest`) — docs search and GraphQL /
      Liquid / extension validation, runs locally, no store sign-in.
      In Grok Build that is Settings → Tools and MCP, or `.cursor/mcp.json`.
      The repo also ships `.mcp.json` pointing at that Dev MCP server.
- [x] Shopify app scaffolded (React Router + TypeScript) in Brief #1.
- [ ] Link the local app to a Partner app and install it on the
      development store (see below). App credentials stay in local `.env`
      / Shopify CLI config — this repo is public.

## Run the app locally against the development store

From `C:\dev\shopify-wishlist` in PowerShell:

```powershell
npm install
npx prisma generate
npx prisma migrate deploy
# Abort if shopify.app.toml differs from HEAD before any Shopify CLI command:
#   bash scripts/verify-toml.sh
#   powershell -File scripts/verify-toml.ps1
npx shopify app config link
# Restore/check [app_proxy] in the linked shopify.app.toml if link dropped it:
#   url = "https://example.com/apps/saved-items"
#   prefix = "apps"
#   subpath = "saved-items"
npx shopify app deploy
npx shopify app config link
# Confirm the pulled file still contains [app_proxy], then:
npx shopify app dev
```

A create-or-connect prompt during ordinary commands is now unexpected and means the `client_id` is missing or the wrong config is active — stop and restore rather than link.

`shopify app config link` asks you to log in and pick or create the
Partner app. The committed file leaves `client_id` empty, so link runs
first and fills it. Link pulls dashboard configuration over the local
file and can drop `[app_proxy]`. After the first link, restore
`[app_proxy]` if it is missing:

```toml
[app_proxy]
url = "https://example.com/apps/saved-items"
prefix = "apps"
subpath = "saved-items"
```

Then deploy. The deploy diff showing `+ app_proxy (new)` is the first
checkpoint. Link again and confirm the pulled file still contains
`[app_proxy]` before `shopify app dev`. The Dev Dashboard has no proxy
configuration UI, and this CLI has no config push command, so deploy is
the only upload path. See `docs/decisions.md` D-012. `shopify app dev`
then tunnels the app, installs it on the chosen development store, and
writes local credentials into `.env`.

After the app is installed:

1. Open the embedded admin home and click **Sync markets**.
   Settings, the change log, expiry, privacy, health, and analytics
   live on the app's Settings, Change log, Expiry, Privacy, Health,
   and Analytics pages. After adding `read_customers`,
   `read_products` or `read_publications`, accept the permissions
   update on the development store. Enable bulk
   queries in the Dev Dashboard: Apps → the app → Settings → Access
   requests → Bulk queries → Enable bulk queries.
2. In the theme editor, add the **Save item** app block to the
   product template and switch on the **Saved items embed**.
   Create a storefront page for saved items and add the
   **Saved items page** app block to it. Add the **Saved items cart**
   app block to the cart template.
3. If a storefront proxy path 404s, the released app version probably
   has no proxy. Follow the D-012 link, restore, deploy, and round-trip
   steps above. Prefix and subpath changes on an already installed
   store may still need a reinstall. Current market keys, after the
   reinstall during the proxy diagnosis: UK `640264ab53e5`, Canada
   `06187462b814`.

Store address: `sfjr-wishlist-dev.myshopify.com`.

## Tests

```powershell
npm test
npm run typecheck
npm run lint
npm run theme:check
npx playwright install chromium
$env:PLAYWRIGHT_PRODUCT_URL = "https://sfjr-wishlist-dev.myshopify.com/products/<handle>"
npm run test:e2e
```

The Playwright smoke test skips unless `PLAYWRIGHT_PRODUCT_URL` is set.
CI runs install, typecheck, lint, Vitest, theme check on the saved-items
extension, and the Playwright smoke (skipped when the store URL is
unset). Theme check fails the build if an app-block JavaScript asset is
over Shopify's 10,000 B limit.

Admin API load test (Brief #2 AC-11), while `shopify app dev` has stored
an offline session:

```powershell
$env:SHOPIFY_SHOP_DOMAIN = "sfjr-wishlist-dev.myshopify.com"
$env:SAVED_ITEMS_MARKET_KEY = "640264ab53e5"
$env:SAVED_ITEMS_CUSTOMER_ID = "<dev-store test customer id>"
npm run test:load
```

Use a dedicated test customer whose market list is empty, or holds only
this test's own product IDs, and a saved-items limit of at least 2. The
load test aborts before writing if the list holds any other product. It
removes only its own test product IDs afterwards.

The scheduler expiry route is `POST /scheduler/expiry`. The health
summary is `POST /scheduler/health`. Pending erasure jobs are processed
by `POST /scheduler/erasure`. Set `SAVED_ITEMS_SCHEDULER_SECRET` in the
environment and send it as `Authorization: Bearer <secret>` with JSON
`{ "shop": "<shop>.myshopify.com" }`. An unset secret disables the
routes. The health and erasure routes reuse that same scheduler secret.

The import routes are `POST /internal/import/batches` and
`GET /internal/import/batches/<id>`. They are not on the app proxy.
Set `SAVED_ITEMS_IMPORT_CREDENTIALS` to a JSON map of caller name to
its secrets, and send the caller's secret as
`Authorization: Bearer <secret>`. POST names the shop in the JSON
body. GET names the shop in `X-Saved-Items-Shop`. An unset map
refuses every call. These credentials are not the scheduler secret.
`SAVED_ITEMS_IMPORT_RATE_LIMIT_PER_HOUR` defaults to 30.

Erasure tombstones need `SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET` in the
environment. The value is never stored in Shopify, the repo, settings or
logs. Do not rotate it within 30 days of an erasure unless
`SAVED_ITEMS_ERASURE_TOMBSTONE_SECRET_PREVIOUS` still holds the old key.
Shop deletion destroys that shop's tombstone records. The per-shop key
is derived from the shared environment secret and the shop domain and
cannot be destroyed independently; with no records it is inert.
Rotating the shared secret is a hosting-level decision.

The load test reads the offline Admin API token from `prisma/dev.sqlite`,
Session id `offline_sfjr-wishlist-dev.myshopify.com`, written by
`shopify app dev`. That access token expires after one hour, so re-open
the app before a run if the session is stale. `SHOPIFY_ADMIN_TOKEN` is
used only when that session row is absent. Vitest does not load `.env`.
Do not paste a token into the repo or chat.

## Pre-production checklist

- [x] Remove the dev-only ping proxy route
      (`app/routes/apps.saved-items.ping.tsx`) and stop registering
      `/apps/saved-items/ping`. It echoes the signed-in customer ID and
      must never ship.
- [x] Remove the dev-only seed proxy route
      (`app/routes/apps.saved-items.seed.tsx`) and stop registering
      `/apps/saved-items/seed`. It writes a saved-items list for a
      caller-supplied customer ID and must never ship.
- [ ] Monitor the `saved_items:diagnostic` custom event for FR-MKT-11
      unmatched-market cases until a server-side proxy diagnostics
      endpoint writes host metrics (OQ-1). The in-page series is a
      consent-gated trend, not a total.
- [ ] Deploy `[network_access] allowed_sources = []` and
      `allowed_navigation_hosts = []` and confirm the declaration
      survives a `shopify app config link` round-trip. Live step with
      Scott.
- [ ] Place a development-store order after a saved-items move to bag
      and confirm the `_saved_items` line property is on the order.
      Live step with Scott.
- [ ] Replace local Prisma SQLite session storage with the hosting
      platform's secrets store or managed key-value store (D-001).
- [x] Development store address recorded: `sfjr-wishlist-dev.myshopify.com`.
      Never a password or token.
- [ ] Remove the duplicate Partner app named Saved Items. Setup created
      two apps with that name. Keep the one whose client ID matches
      `client_id` in the local `shopify.app.toml` after
      `shopify app config link`. Level 1 protected customer data belongs
      on that CLI-linked app, reason "App functionality". See
      `docs/decisions.md` D-009. Do not delete either app from git.

## Then

Scott brings remaining wishlist requirements as written briefs. Brief #1
proves plumbing only: proxy verification, market keys, theme extension
skeleton, settings and metaobject definitions, and CI.
