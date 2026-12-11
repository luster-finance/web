---
name: verify-luster-web
description: Drive Luster Web (Gacha `/`, Market `/market`, coin sheet, Profile `/profile`, trade demo) the way a user does in a locally built Cloudflare Worker preview or a pinned preview URL, with Playwright in Chromium and WebKit, and keep screenshots, traces, console and URL evidence. Use to reproduce a UI bug, prove a fix, or check pages before a PR.
---

# Verify Luster Web

The surface is the browser UI served by the built Worker (`vite preview`), backed by the same `/api/*` handlers as production. Drive it with the repository's Playwright suite (`e2e/`, `playwright.config.ts`) and the helper `scripts/verify.ts`. Run every command from the repository root. Paths below are relative to it. `.claude/skills` and `.codex/skills` both link to `.agents/skills`, so the skill works the same in Claude Code and Codex.

Never send a Devnet transaction, sign, pay, deploy to production or change production bindings from this skill. `v3-draw.devnet` and `pay.devnet` spend shared stock and run only on an explicit owner request.

## Launch

Prerequisites: Node 24+, Bun 1.4.4, `bun install --frozen-lockfile`, and `bunx playwright install chromium webkit` once per machine.

```sh
bun .agents/skills/verify-luster-web/scripts/verify.ts up            # bun run build, then preview on 127.0.0.1:5180
bun .agents/skills/verify-luster-web/scripts/verify.ts up --no-build # reuse the dist/ the last up built
bun .agents/skills/verify-luster-web/scripts/verify.ts up --port 5181 # second worktree on the same machine
```

`up` refuses a port it did not take and refuses a second run while one is up. It prints `"ready": true` once `/` answers 200 and `/api/v3/inventory?limit=1` answers `edition: "V3"`. On `127.0.0.1` a stale read starts an index run (`worker/v3/api.ts`) that reads public Devnet RPC and writes only the local D1 in `.wrangler/`, so live stock appears after the first load and can change between runs. Journeys that need fixed stock route `/api/v3/inventory` to a fixture (see the feature files). Port 5179 belongs to `bun run test:e2e`; do not use it here.

## Doctor

```sh
bun .agents/skills/verify-luster-web/scripts/verify.ts doctor
```

Read-only. Exit 0 means the preview process is alive, it owns the port, the build is `clean-head`, `/` answers 200 and the inventory API answers V3. Run it first, and again whenever a result looks wrong.

Build inputs are everything `bun run build` reads from the checkout: `src/`, `worker/`, `public/`, `scripts/`, `package.json`, `bun.lock`, `vite.config.ts`, `next.config.ts`, `next-env.d.ts`, `tsconfig.json`, `wrangler.jsonc`, `.env*` and `.dev.vars*`. Before each build `up` writes `dist/.verify-luster-web-build.json` with HEAD, every input git reports as modified, staged, untracked (`??`) or ignored (`!!`), and a hash of those files' contents. `doctor` compares that stamp with the checkout now and reports `checks.build`:

- `clean-head`: built from HEAD with no changed input, and nothing changed since. This is the only state that counts as proof of a commit.
- `modified-inputs`: built from HEAD plus the files in `builtWithChanges`, which are still the same. Valid for local experiments (a mutation, a new asset), never as proof of a commit.
- `stale`: HEAD or an input changed after the build; `changedSinceBuild` lists the inputs now differing from HEAD. Run `down` and `up`.
- `unstamped`: `dist/` was built outside `up`, for example by `bun run build`. Run `down` and `up` without `--no-build`.

A local `.env` makes every build `modified-inputs`, because Vite and the Cloudflare plugin read it. Move it aside when the run must prove a commit. Installed `node_modules` are not fingerprinted; run `bun install --frozen-lockfile` first.

## Drive

Run a mapped journey against the run started by `up`, or against a pinned preview with `--base`:

```sh
bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "<test title>" [--project desktop-chromium|mobile-webkit] [--label <name>]
bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "<test title>" --base https://<8hex>-luster-lus69-preview.yamadaasuma.workers.dev
```

`drive` runs `bunx playwright test` with `BASE_URL` set, `--trace on`, a screenshot of every test's final state, and a JSON report. The screenshot setting comes from a run-local overlay of `playwright.config.ts` in `.local/verify-luster-web/`. Both projects run unless `--project` narrows them: `desktop-chromium` (1440×1000) and `mobile-webkit` (iPhone 14, 390 wide). Prefer the titles listed in [features/README.md](features/README.md). A new journey goes into the matching `e2e/*.spec.ts`, using roles, names and ids the page already exposes (`#m-action`, `#m-left`, `#draw-bar`, `#privy-modal-content`, `dialog[open]`).

To look at a page the way a person does and record what the browser saw:

```sh
bun .agents/skills/verify-luster-web/scripts/verify.ts look '/?lang=en' --width 1440   # Chromium
bun .agents/skills/verify-luster-web/scripts/verify.ts look '/market?lang=en' --width 390  # WebKit, phone
```

`look` writes a screenshot and a JSON record with the final URL, whether it stayed on the expected origin, the title and h1, the start of `main`'s text, console warnings and errors, page errors, and same-origin 4xx/5xx responses.

## Evidence

Everything a run proves lands in `shots/verify-luster-web/<run-id>/` (git-ignored, kept by `down`). With `--base`, it lands in `shots/verify-luster-web/preview-<first host label>/` instead:

- `drive/<label>/report.json`: pass/fail per test and engine. `drive/<label>/results/<test>/` holds `test-finished-1.png` (final state, pass or fail), `test-failed-1.png` on failure, and `trace.zip` with DOM snapshots, console and network for every step (`bunx playwright show-trace <zip>`).
- `look/<path>-<width>.png` and `.json`: rendered page, final URL, origin, console and errors.

Proof standards:

- Drive the real user path: pointer and keyboard on visible controls, never internal setters or test-only endpoints. Routing `/api/v3/*` to a fixture is allowed because the API is the production boundary between the page and the chain index.
- Capture the action and the resulting state. For a bug, run the same journey on the base build and on the fix and keep both reports.
- Check side effects a user sees in a second place (the Privy modal opened, the sheet's heading, the URL), not only the absence of an error.
- A journey that cannot reach its precondition fails and says why. Never weaken it to pass.

## Pinned preview

A PR's preview is a Worker version of `luster-lus69-preview`, with its own D1 (`luster-testnet-lus69-index`), no routes, no cron and no secrets. Upload it only when the task asks for a preview. It needs `wrangler` logged in with Workers write. Build first, then upload the same `dist/`:

```sh
bun run build
jq '.name="luster-lus69-preview" | .preview_urls=true | .workers_dev=false | del(.routes, .triggers)
  | .d1_databases=[{binding:"INDEX_DB",database_name:"luster-testnet-lus69-index",database_id:"4b126d44-b1b2-4286-87f5-d2681b5293e3"}]
  | .vars += {MARKETPLACE_ENABLED:"false",TRADE_DEMO:"true"}' dist/server/wrangler.json > dist/server/verify-preview.json
bunx wrangler versions upload -c dist/server/verify-preview.json --tag "$(git rev-parse HEAD)" --message "<issue> preview $(git rev-parse --short HEAD)"
bunx wrangler versions view <version-id> --name luster-lus69-preview --json | jq '.annotations["workers/tag"], [.resources.bindings[].name]'
```

The `Version Preview URL` printed by the upload is immutable. Check that its tag equals the PR head before using it as evidence, and upload again if the head moves.

## Cleanup

```sh
bun .agents/skills/verify-luster-web/scripts/verify.ts down
```

`down` stops only the process group `up` started (from `.local/verify-luster-web/run.json`), waits for the port to close, and deletes `.local/verify-luster-web/`. It prints `portFree` and `evidenceKept`; both must be `true`. It never touches `shots/`, `dist/` or another worktree's preview. Run it after every failed attempt too.

## Gotchas

- The suite's `webServer` builds and serves on 5179 when `BASE_URL` is unset. `drive` always sets `BASE_URL`, so it never starts a second server.
- Signed out, the panel button reads `Draw now` and opens Privy (`#privy-modal-content`), which needs network access to `auth.privy.io`.
- `?signer=injected` with `e2e/wallet.ts` signs with a test keypair instead of Privy. It is for wallet journeys only and is labelled "direct, not Privy" in the UI.
- `vite preview` serves what `dist/` holds. A source edit, a new file under `public/` or a config change without a new build is invisible to the page; `doctor` reports it as `stale`.
