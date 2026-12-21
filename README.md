# Shopify Wishlist

An open-source Shopify wishlist app, built as a personal reference
implementation with agentic coding: Grok Build builds, Codex reviews,
Muse orchestrates, Scott decides.

Status: setup. The personal development store ("sfjr wishlist dev",
Advanced plan features, generated test data) exists; the wishlist
requirements and the first build brief follow. Nothing here runs against
a corporate Shopify instance.

## How this repo is worked

Every agent reads [AGENTS.md](AGENTS.md) — roles, workflow and working
rules live there, in one place. Tasks arrive as written briefs with
acceptance criteria (see [docs/brief-template.md](docs/brief-template.md)),
are built on `grok-build/<task>` branches, reviewed by Codex, and merged
only on Scott's approval.

## Getting started

See [SETUP.md](SETUP.md) for the account, development store and local
tooling checklist. App run and test commands will be added here when the
Shopify app is scaffolded.

## Licence

MIT — see [LICENSE](LICENSE).
