# Setup checklist

Personal accounts throughout. Nothing corporate: no work email, no
corporate Shopify instance, no work data.

## Accounts and store (Scott, in his own browser)

- [x] Shopify Partner account created by Scott in his own browser,
      as an individual developer on personal accounts.
- [x] Development store created 21 Dec 2026: **sfjr wishlist dev**,
      testing **Advanced** plan features, generated test data accepted,
      feature preview left off (stable, generally-available APIs only).
- [ ] Confirm the store address Shopify assigned
      (`*.myshopify.com`) and tell Muse — it goes in the first brief,
      never a password or token.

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

## Local tooling (when the first brief lands)

- [ ] Node.js 18 or higher installed — required by the Shopify CLI,
      the AI Toolkit and the Dev MCP server. On the Windows PC:
      `winget install --id OpenJS.NodeJS.LTS -e`, then reopen
      PowerShell and check `node --version`.
- [ ] Shopify AI Toolkit / Dev MCP connected to the builder, so agents
      work from live Shopify docs and API schemas instead of guessing
      (shopify.dev/docs). Least-privilege default for this project:
      start with the **Dev MCP server only**
      (`npx -y @shopify/dev-mcp@latest`) — docs search and GraphQL /
      Liquid / extension validation, runs locally, no store sign-in.
      In Grok Build that is Settings → Tools and MCP, or `.cursor/mcp.json`
      (Grok Build kept the Cursor config paths); on Windows, if the
      standard `npx` entry errors, Shopify documents a `cmd /k npx`
      variant. The full AI Toolkit plugin (`/add-plugin shopify` in
      Grok Build, `codex plugin add shopify@openai-curated` for Codex,
      or `npx skills add Shopify/shopify-ai-toolkit`) bundles more,
      including Shopify CLI store workflows — check exactly what it
      connects, and get Scott's approval before signing any agent into
      the store through it. Dev MCP / toolkit telemetry is on by
      default; opting out is Scott's call at install time.
- [ ] Shopify app scaffolded with the Shopify CLI
      (`npm init @shopify/app@latest`). Scaffold into a scratch folder
      and copy in, or let Grok Build handle it in its first PR, so the
      scaffold does not fight the existing clone. The scaffold brings
      its own .gitignore and config; reconcile, do not duplicate.
- [ ] `shopify app dev` runs the app locally and installs it on the
      development store. App credentials stay in local `.env` /
      Shopify CLI config — this repo is public.

## Then

Scott brings the wishlist requirements; Muse turns them into the first
brief with acceptance criteria using docs/brief-template.md. The early
design decision to settle in that brief: where wishlist data lives
(Shopify-native metafields/metaobjects versus the app's own database).
