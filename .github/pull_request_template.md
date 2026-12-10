## ELI5

<!-- Simple high-level explanation, in plain language. No jargon. -->

## What Changed

<!-- Describe the change clearly and keep scope tight. Cover the before and after as the user experiences it, and the mechanism you changed — not just the symptom. -->

## Why

<!-- What problem does this solve, and why is this approach better than the alternatives you considered? Name the Linear issue (LUS-xx) if there is one. -->

## Linked Issue

<!-- Link the issue this PR addresses if there is one. Do not open needless issues just to link them. Write N/A if none. -->

Fixes #

## Visual Proof

<!-- REQUIRED for UI / behavior changes: attach a BEFORE and AFTER that can easily be switched between. Prefer video when interaction matters. Cover mobile and desktop, and each affected language when copy changes. -->
<!-- If there is truly no visual or interaction change, write exactly `N/A` and briefly say why. -->
<!-- Never commit attachments to the repo; upload them (drag and drop, or `gh image`). -->

## Testing

<!-- How did you verify this? Steps a reviewer can follow. Wallet signing, retry or receipt changes also need the Devnet Playwright tests (`v3-draw.devnet`, `pay.devnet`). -->

- [ ] I manually tested these changes locally (`bun run deploy:dry` then `bun run start` for page and API changes)
- [ ] Automated tests added/updated, or explained why not below
- [ ] Every added test fails without this change

## Performance

<!-- Required. Does this change make anything run more often, do more work, or use more memory? Name hot paths, scale, and how you measured or reasoned (e.g. Worker CPU per request, RPC or CoinGecko calls, client bundle size, layout shift). If you find a real performance problem, fix it in this PR. Most PRs need one line: finish the sentence below. -->

None, because

## Risk

<!-- What could this break, and for whom? Name the riskiest part and what users would see if it went wrong. Call out anything that crosses a boundary (D1 index data, cookies, Worker bindings, Solana programs and IDL, CoinGecko or RPC APIs, published inventory URLs). Say how to back it out: a plain revert, or what a revert would not undo (a deploy, an on-chain transaction, a published metadata file). -->

**Level:** <!-- Low, Medium, or High -->

## Notes

<!-- Anything reviewers should know. Reviewers here always check:
- Wallet and payments: the message is verified before signing, and request IDs are saved and retried, so a failed or repeated request never charges twice or loses a receipt.
- Secrets: the quote signing key and CoinGecko API key are read only from Worker bindings; code in `src/pay/` is shared with the browser and must not reference them.
- Contracts: program, IDL, client, addresses and the matching tests change together.
- Published V3 metadata (`public/inventory/v3/`) follows docs/inventory-v3.md and is never changed after publishing.
- Localization: copy works in all four languages and prices in all five currencies.
- Docs: moved paths update docs/STRUCTURE.md, runtime or binding changes update docs/TECHNOLOGY.md, and command changes update README.md.
- No shared Devnet draws and no production deploy unless the owner asked. -->

## Checklist

- [ ] This PR is small and focused
- [ ] I explained what changed and why (ELI5, the before/after, the mechanism, and why over the alternatives)
- [ ] I stated the risk: what could break, for whom, and how to back it out
- [ ] Before/after screenshots or videos attached for UI changes, or `N/A` with reason
- [ ] Screenshots/videos use seeded data, fixtures or mockups only
- [ ] Self-reviewed for correctness, security, and performance
- [ ] `bun run check` and `bun run deploy:dry` pass (or CI will cover; local preferred)
