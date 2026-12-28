---
name: verify-luster-web
description: Verify Luster Web whenever you change a page, component, styling, navigation or browser-facing API. Use after implementing UI changes, when asked to check a screen or reproduce a bug, and before reporting a fix. Start a local Worker, exercise the affected journeys, and report PC 1440 and SP 390 screenshots, URLs and console results.
---

# Verify Luster Web

Run from the repository root. Use a fresh browser context.

- Uncommitted changes are fine. `doctor` lists them in the build identity.
- `up` and `drive` refuse to start if the checkout has local `.env*` or `.dev.vars*` files. Leave those files in place and do not open, move or delete them. Use a clean worktree (`git worktree add --detach <path>`). It holds only committed work, so commit first if you are allowed to, or report the check as blocked.
- Do not open keys.
- Stop at the login form or at simulated wallet approval. Never submit a login, sign, fund a wallet, buy real assets, send a transaction, deploy or switch a public version.

## Launch

Use the Node and Bun versions in [README → Commands](../../../README.md#commands). A new worktree needs these once:

```sh
bun install --frozen-lockfile
bunx playwright install chromium webkit
```

Then start the Worker:

```sh
verify() { bun --no-env-file .agents/skills/verify-luster-web/scripts/verify.ts "$@"; }
verify up
verify doctor
```

Define `verify` again in each new shell. Some agents start one per command.

`up` builds the Worker and starts it on `http://127.0.0.1:5180` with [e2e/serve.ts](../../../e2e/serve.ts), so the coins and their history are fixed data and the Worker reaches no outside address. It prints `ready: true` after the page returns 200 and the inventory endpoint lists an Edition V3 coin. Use `up --port 5181` if the default port is taken. Run one preview at a time per worktree. For the isolated purchase screens, run `down` then `up --mode pr-preview`. This mode checks the fixture inventory and `/purchase-review`. See [Web PR previews](../../../docs/PR-PREVIEW.md).

## Doctor

`drive` and `look` run this check first and stop if it fails. Run `verify doctor` yourself after every unexpected result. Check `ok`, `portOwnedByRun`, `mode`, `builtSha`, and `build`.

- `clean-head` means the build matches HEAD. Use it for proof of a commit.
- `modified-inputs` means the build includes the local edits in `builtWithChanges`. Report those edits when verifying an uncommitted change.
- `stale` or `unstamped` means rebuild with `down` then `up`. Reuse a matching build only with `up --no-build` and the same mode.

The fingerprint covers HEAD and changed build inputs. For local `.env*` and `.dev.vars*` files, it uses presence and file metadata. `.env.example` is not a build input.

## Drive

Read the [feature map](features/README.md) and run the journeys for the surfaces you changed. For a general smoke check, cover every feature file. The listed commands use the shell function defined under Launch.

```sh
verify look '/?lang=en' --width 1440
verify look '/?lang=en' --width 390
verify drive routes.spec.ts -g 'Profile asks a signed-out visitor to sign in' --label profile-signed-out
```

`look` uses Chromium at 1440 and iPhone WebKit at 390. On the local run it answers the page's own outside requests with [the browser tests' fixed answers](../../../e2e/outside.ts) and lists any other one, which it stops, as `refused`. Capture both widths for each affected route. Add `--dialog <name>` when the screen opens a dialog. The command waits for it and fails if it does not open. `drive` runs matching projects from [playwright.config.ts](../../../playwright.config.ts). Use `--project desktop-chromium` or `--project mobile-webkit` to narrow the run and unique labels to keep the results. Use the named journeys so the test stops at the intended boundary. Drive additional paths through visible links, buttons and keys. Stub only production boundaries such as inventory or wallet reads, and state which fixtures you used.

For an existing fixed PR preview, check its SHA using [Web PR previews](../../../docs/PR-PREVIEW.md), then pass its URL to `look --base`. That report says `not checked: --base`, so add the preview SHA yourself. Use the local run for `drive`.

## Evidence

Keep the artifacts in `shots/verify-luster-web/<run-id>/`. An existing fixed preview uses `shots/verify-luster-web/preview-<host-label>/`.

- `look/` has PNGs and JSON with the result, build, requested and final URLs, viewport, title, console warning and error text and sources, page errors and same-origin HTTP errors.
- `drive/<label>/report.json` lists the build and outcomes per project. `drive/<label>/results/` has final screenshots and traces with actions, console, network and intermediate pages. Read a trace without a window: `bun --no-env-file x --no-install playwright trace open <trace.zip>`, then `trace actions`, `trace console`, `trace requests` and `trace close`.
- `preview.log` has the local server output.

Report the change and build identity, the actions driven and their visible results, PC 1440 and SP 390 images, final URLs, and console, page and HTTP results. Compare the same screen and width before and after when a before image exists. Otherwise say why there is only an after image. List what failed or could not be checked and the concrete reason. Include fixture-only coverage and any expected errors triggered by a failure-path fixture. Share only reviewed images with fixture data and keep raw traces local.

## Cleanup

```sh
verify down
```

Use it after the last check and after failed launches. It fails while the port is still in use. Confirm `portFree: true` and `evidenceKept: true` for the run, then check the evidence files still exist. It stops only the processes `up` started and removes its scratch state under `.local/verify-luster-web/`.

## Gotchas

- The repo suite starts its own Worker on 5179 when `BASE_URL` is unset. `drive` sets it. [Trade demo](features/trade-demo.md) uses its own fixture Worker.
- Exit code 0 is a pass. `look` fails on a wrong status, another site, a missing h1, an unexpected console error, a page error or a same-origin HTTP error, and lists the reasons in `failures`. `drive` fails if a test is skipped or none ran.
- `placeholdersLeft` counts loading placeholders still on the page after 15 seconds. It does not fail `look`. If it is not 0, open the image and report what was still loading.
- `verify` fails on an option it does not know. Put a space before a value: `--dialog 'Add SOL'`.
- `knownPrivyErrors` counts errors that Privy's own frames log in WebKit after sign-in opens. Report that count each time, including zero.
- Typing in the email field does not verify sign-in completion.
- Automated browsers never open the analytics frame, so `look` cannot show it. After changing analytics, run the test below on a default build. It turns the frame on with `capture` in [e2e/analytics-capture.ts](../../../e2e/analytics-capture.ts) and sends nothing to Google.

  ```sh
  verify drive analytics.spec.ts -g 'every page view measures from the first visit' --label analytics
  ```
