---
name: verify-luster-web
description: Verify Luster Web whenever you change a page, component, styling, navigation or browser-facing API. Use after implementing UI changes, when asked to check a screen or reproduce a bug, and before reporting a fix. Start a local Worker, exercise the affected journeys, and report PC 1440 and SP 390 screenshots, URLs and console results.
---

# Verify Luster Web

Run from the repository root. If the checkout has local `.env*` or `.dev.vars*` files, switch to a clean worktree. The tracked `.env.example` is fine. Leave the local files in place and do not open, move or delete them. Do not open keys. Use a fresh browser context. Stop at the login form or at simulated wallet approval. Never submit a login, sign, fund a wallet, buy real assets, send a transaction, deploy or switch a public version.

## Launch

Use the Node and Bun versions and frozen dependencies in [README → Commands](../../../README.md#commands). The headless checks need Chromium and WebKit from the installed Playwright version.

```sh
verify() { bun --no-env-file .agents/skills/verify-luster-web/scripts/verify.ts "$@"; }
verify up
verify doctor
```

`up` builds the Worker and starts it on `http://127.0.0.1:5180`. It prints `ready: true` after the page returns 200 and the inventory endpoint reports `edition: "V3"`. Use `up --port 5181` if the default port is taken. Run one preview at a time per worktree. For the isolated purchase screens, run `down` then `up --mode pr-preview`. This mode checks the fixture inventory and `/purchase-review`. See [Web PR previews](../../../docs/PR-PREVIEW.md).

## Doctor

Run `verify doctor` before driving and after every unexpected result. Check `ok`, `portOwnedByRun`, `mode`, `builtSha`, and `build`.

- `clean-head` means the build matches HEAD. Use it for proof of a commit.
- `modified-inputs` means the build includes the local edits in `builtWithChanges`. Report those edits when verifying an uncommitted change.
- `stale` or `unstamped` means rebuild with `down` then `up`. Reuse a matching build only with `up --no-build` and the same mode.

The fingerprint covers HEAD and changed build inputs. For `.env*` and `.dev.vars*`, it uses presence and file metadata.

## Drive

Read the [feature map](features/README.md) and run the journeys for the surfaces you changed. For a general smoke check, cover every feature file. The listed commands use the shell function defined under Launch.

```sh
verify look '/?lang=en' --width 1440
verify look '/?lang=en' --width 390
verify drive routes.spec.ts -g 'Profile asks a signed-out visitor to sign in' --label profile-signed-out
```

`look` uses Chromium at 1440 and iPhone WebKit at 390. Capture both widths for each affected route. `drive` runs matching projects from [playwright.config.ts](../../../playwright.config.ts). Use `--project desktop-chromium` or `--project mobile-webkit` to narrow the run and unique labels to keep the results. Use the named journeys so the test stops at the intended boundary. Drive additional paths through visible links, buttons and keys. Stub only production boundaries such as inventory or wallet reads, and state which fixtures you used.

For an existing fixed PR preview, check its SHA using [Web PR previews](../../../docs/PR-PREVIEW.md), then pass its URL to `look --base`. Report the preview SHA with that evidence. Use the local run for `drive`.

## Evidence

Keep the artifacts in `shots/verify-luster-web/<run-id>/`. An existing fixed preview uses `shots/verify-luster-web/preview-<host-label>/`.

- `look/` has PNGs and JSON with requested and final URLs, viewport, title, console warning and error text and sources, page errors and same-origin HTTP errors.
- `drive/<label>/report.json` lists outcomes per project. `drive/<label>/results/` has final screenshots and traces with actions, console, network and intermediate pages. Open a trace with `bun --no-env-file x --no-install playwright show-trace <trace.zip>`.
- `preview.log` has the local server output.

Report the change and build identity, the actions driven and their visible results, PC 1440 and SP 390 images, final URLs, and console, page and HTTP results. Compare the same screen and width before and after when a before image exists. Otherwise say why there is only an after image. List what failed or could not be checked and the concrete reason. Include fixture-only coverage and any expected errors triggered by a failure-path fixture. Share only reviewed images with fixture data and keep raw traces local.

## Cleanup

```sh
verify down
```

Use it after the last check and after failed launches. Confirm `portFree: true` and `evidenceKept: true` for the run, then check the evidence files still exist. It stops the process group it started and removes its scratch state under `.local/verify-luster-web/`.

## Gotchas

- The repo suite starts its own Worker on 5179 when `BASE_URL` is unset. `drive` sets it. [Trade demo](features/trade-demo.md) uses its own fixture Worker.
- A console error fails the check except for this known external error. All conditions must hold in the same run:
  - The engine is WebKit and the entry is a console error.
  - The text is exactly `Permission policy 'Fullscreen' check failed for document with origin 'https://auth.privy.io'.`
  - The source has origin `https://auth.privy.io`. Its path starts with `/cdn-cgi/challenge-platform/` and ends with `/main.js`.
  - The login screen appears and its email field accepts typing.
- Keep the matching entries in the evidence and report their count each time, including zero. A missing source, different console error, or failed email-field check fails the check. Typing alone does not verify sign-in completion.
