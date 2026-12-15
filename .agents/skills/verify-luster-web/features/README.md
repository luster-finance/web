# Luster Web verification map

This directory is the maintained source for verifying what a visitor can do on Luster Web. Read this index before driving the app, then use the matching feature file as the recipe.

## Baseline preconditions

- A preview started by `bun .agents/skills/verify-luster-web/scripts/verify.ts up` at `http://127.0.0.1:5180`, or a pinned preview passed with `--base`.
- `bun .agents/skills/verify-luster-web/scripts/verify.ts doctor` exits 0. Never drive a preview this run did not start, except a pinned preview URL whose tag equals the head under test.
- Signed out, `?lang=en` on every path so names match the recipes.
- Local stock is live: the first read indexes public Devnet into the local D1. Journeys that need fixed stock route `/api/v3/inventory?**` to a fixture inside the test.

## Driving conventions

- Run journeys through `bun .agents/skills/verify-luster-web/scripts/verify.ts drive <spec> -g "<title>"` so `BASE_URL`, the trace and the report are set.
- Both engines by default: `desktop-chromium` at 1440 wide and `mobile-webkit` (iPhone 14, 390 wide).
- Prefer roles and accessible names, then the stable ids the page renders (`#m-action`, `#m-left`, `#draw-bar`, `#privy-modal-content`).
- Record the page with `bun .agents/skills/verify-luster-web/scripts/verify.ts look <path> --width 1440` and `--width 390` when a person needs to see it.

## Proof and skip reporting

- Keep `drive/<label>/report.json` and each `trace.zip` under `shots/verify-luster-web/<run-id>/`.
- A UI proof names the feature file, the test title, the engine and the URL that was driven.
- A journey whose precondition is missing (no wallet key, no preview, no network to Privy) is reported as not run, with the missing precondition. It is never reported as passed through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on the user-visible behavior, then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with verify.ts`, `Gotchas`.

## Features

| Feature | Needs beyond the baseline |
| --- | --- |
| [Gacha draw entry](./gacha-draw.md) | Network to `auth.privy.io`. A real draw needs a test wallet with Devnet SOL and an owner request. |
| [Market prize pool](./market-pool.md) | Nothing. Stock comes from a routed fixture. |
| [Coin sheet](./coin-sheet.md) | Nothing. |
| [Profile](./profile.md) | Signed-in recipes need `?signer=injected` with `e2e/wallet.ts` and seeded `localStorage`. |
| [Trade demo](./trade-demo.md) | Nothing. The test starts its own Worker harness from `dist/` unless `DEMO_PREVIEW_URL` is set. |
