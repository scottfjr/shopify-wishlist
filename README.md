# Shopify Wishlist

An open-source Shopify wishlist app, built as a personal reference
implementation with agentic coding: Grok Build builds, Codex reviews,
Muse orchestrates, Scott decides.

Status: scaffold and plumbing (Brief #1). The app installs on the
personal development store ("sfjr wishlist dev") and proves the proxy,
market-key, theme-extension and CI pipes. No shopper-facing save
behaviour yet.

## How this repo is worked

Every agent reads [AGENTS.md](AGENTS.md) — roles, workflow and working
rules live there, in one place. Tasks arrive as written briefs with
acceptance criteria (see [docs/brief-template.md](docs/brief-template.md)),
are built on `grok-build/<task>` branches, reviewed by Codex, and merged
only on Scott's approval.

Decisions are logged in [docs/decisions.md](docs/decisions.md).

## Getting started

See [SETUP.md](SETUP.md) for the account, development store and local
tooling checklist.

```powershell
npm install
npx prisma generate
npx prisma migrate deploy
npx shopify app config link
npx shopify app dev
```

## Tests

```powershell
npm test
npm run typecheck
npm run lint
npm run test:e2e
```

## Licence

MIT — see [LICENSE](LICENSE).
