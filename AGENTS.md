# AGENTS.md

This is the single instruction file for every coding agent in this repo.
If a tool looks for its own file (for example CLAUDE.md), point it here
rather than copying these rules.

## What this project is

An open-source Shopify wishlist app, built as a personal reference
implementation with agentic coding. It runs against a personal Shopify
development store only. No corporate Shopify instance, data, credential
or internal requirement belongs in this repo.

Requirements are still being defined by Scott. Until a written brief with
acceptance criteria lands in this repo, do not invent wishlist features
or a data model.

The development store is "sfjr wishlist dev" (Advanced plan features,
generated test data, feature preview off), created 21 Dec 2026. Confirm
its `*.myshopify.com` address from SETUP.md / the brief before using it;
do not guess it.

For Shopify APIs, schemas and CLI behaviour, use the Shopify AI Toolkit /
Dev MCP server (see SETUP.md) or shopify.dev docs — do not guess API
shapes from memory, and validate GraphQL, Liquid and extension code
against the real schemas. Do not connect an agent to store management
or sign one into the store without Scott's explicit approval; the
Dev MCP docs/validation route needs no store sign-in.

How to run: `npm install`, `npx prisma generate`, `npx prisma migrate deploy`,
`npx shopify app config link`, restore/check `[app_proxy]` in the linked
`shopify.app.toml`, `npx shopify app deploy`, link again to confirm the
proxy survived the round-trip, then `npx shopify app dev` against the
development store. Exact steps are in SETUP.md and D-012.

How to test: `npm test` (Vitest), `npm run typecheck`, `npm run lint`,
`npm run theme:check`. Playwright smoke: set `PLAYWRIGHT_PRODUCT_URL` and
run `npm run test:e2e`. CI runs install, typecheck, lint, Vitest and
theme check on every pull request.

## Roles and workflow

Settled on 21 Dec 2026, after the three-way scorecard experiment in the
playground repo:

- Grok Build — builder. The default builder. Works locally on the clone,
  runs and previews its own work (including the Shopify CLI dev loop),
  builds on `grok-build/<task>` branches and opens the pull request.
- Codex — reviewer. Reviews pull requests against this file and the task
  brief, and reports what it verified. Comments and findings only: it
  does not push to another agent's branch or open a competing build
  unless Scott asks.
- Muse — orchestrator. Writes the briefs, routes work between agents,
  keeps these docs current, and merges or closes pull requests on
  Scott's instruction. Reviews posted on a pull request, including
  Codex's, are input to the orchestrator. Muse adjudicates every
  finding. Scott rules on anything behavioural. The resulting dispatch
  is what the builder works from, and it may amend, narrow or override
  what a review suggests. Dispatches are posted as pull-request
  comments by the orchestrator.

The builder starts fix rounds only from the orchestrator's dispatched
brief, never directly from a reviewer's findings.

The loop for a task: brief with acceptance criteria written down first,
then Grok Build builds and opens the PR, Codex reviews it, Muse
adjudicates the review and posts a dispatch, Grok Build picks up that
dispatch comment, Scott approves, Muse merges and updates the docs.
If a review lands before a dispatch, the builder summarises it and waits.
The pull-request thread is the single channel: review, then adjudicated
dispatch, then fixes.

Roles are defaults, not silos — Scott can reassign any task.

## Working rules

- One agent, one branch, one pull request. Never edit `main` directly.
- Branch names follow `agent/short-description`, for example
  `grok-build/app-scaffold` or `codex/review-scaffold`.
- Commits stay small and focused, with plain-English messages.
- Secrets never go in git. Real keys belong in `.env` (gitignored);
  `.env.example` lists names only. This repo is public: assume anything
  committed is published forever, even if later deleted.
- Do not add a dependency without saying why in the pull request.
- If these instructions conflict with a request, flag it instead of
  silently choosing.

## Style

Prefer the simplest thing that works. This is a reference implementation
other engineers will read, so clarity beats cleverness. Comments explain
why, not what.
