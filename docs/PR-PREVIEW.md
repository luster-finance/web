# Web PR previews

Review-ready pull requests from the same repository build the exact head in GitHub Actions.
Marking a draft ready starts the build, and returning to draft cancels a build in progress.
**Announce Web PR preview** runs from the default branch when a PR build is requested or completed.
It checks the isolated Worker and updates one bot comment with the current SHA and either a
verified fixed URL or an awaiting-upload status.

GitHub skips the build's `pull_request` trigger while a PR has merge conflicts. The announcement
also checks existing bot comments on open same-repository PRs on a five-minute schedule. When the
head advances, it updates the same comment with the new SHA and removes the previous fixed link.
The scheduled run also picks up a matching upload. If the SHA, status, and fixed URL stay the same,
the comment keeps its original workflow run link.

GitHub applies a [default event policy for public repositories](https://blog.github.com/changelog/2026-12-02-github-actions-will-block-pull-request-target-by-default-in-affected-public-repo/)
that can block `pull_request_target`. The schedule works with the announcement's existing
permissions and needs no event policy change. The configured interval is five minutes. GitHub can
delay or drop scheduled runs and gives no update deadline. [GitHub schedule behavior](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

## Publish a reviewed head

Use a clean checkout of the reviewed commit. Build and verify it before running Wrangler with
your existing Cloudflare authorization. The numeric ID is the Web PR number.

```sh
set -e
pr=123
sha=$(git rev-parse HEAD)
test "$sha" = "$(gh pr view "$pr" -R luster-finance/web --json headRefOid --jq .headRefOid)"
bun install --frozen-lockfile
bun run build --mode pr-preview
bun run wrangler deploy --config dist/server/wrangler.json --dry-run
bun run wrangler preview --config dist/server/wrangler.json --ignore-base-config \
  --name "pr-$pr" --tag "$sha" --var "PREVIEW_HEAD_SHA:$sha" --json
```

Run the upload only after the head check and dry run succeed. The upload returns a PR-scoped
Preview URL and a fixed Deployment URL. Keep the fixed URL for evidence and use its
`/__pr-preview` response to check the SHA. Wrangler stores the tag on the deployment record, and
the explicit variable makes the same SHA available to the preview runtime.
After publication, wait for the scheduled announcement or rerun **Build Web PR preview** to
trigger an announcement on completion. The announcement links the fixed URL only when both
endpoints report the current PR SHA and the same Cloudflare version ID.

## Verify conflict recovery after rollout

1. Use two separate review-ready verification PRs from this repository. Use a scratch base derived from `main`
   for one PR and a scratch base derived from the active release for the other. Keep the preview
   build workflow on the verification branches. Use a change to a documentation line for each PR.
2. Record the bot comment ID and head SHA after each build. An existing approved fixed deployment
   for the verification PR can also prove removal of **Ready** and the fixed link.
3. Edit the same line differently on the verification base. Push two documentation commits to
   the PR head while GitHub reports a conflict. Verify that the build skips the conflicting
   heads and a scheduled announcement shows the latest SHA and **Awaiting approved preview
   upload** in the same comment. Check that the old fixed link is gone.
4. Resolve the conflict on the PR head. Verify that the build and its `workflow_run` announcement
   resume and the comment ID stays the same. If a reviewed upload is available, verify that
   **Ready** links to the fixed endpoint that reports the new SHA. Rerun an older build to check
   that its completion cannot restore the previous SHA or fixed link.

`bun test tests/pr-preview.test.ts` exercises the comment updates for main and release, including
delayed build notifications. The GitHub event delivery steps require the workflow on the default
branch.

## Isolation and rollout

The public `luster-web-pr-preview` Worker uses bundled static assets and version metadata.
Wallet login and signing are disabled. Write requests are rejected, and data-dependent inventory
screens reuse the release design-review fixtures. Its Wrangler file declares no storage, secrets,
routes or cron.

`/purchase-review` lists every state of the new purchase screens. They use the sample data in
`scripts/pr-preview/purchase*.ts`, open by URL parameters and never reach a wallet or an RPC. The production build
leaves them out, and `scripts/check-public-build.ts` fails when their markers appear in it.
The wallet signature timeout is available at `/?purchase=signature-timeout`. With `login=email` it shows what a buyer
who signed in by email or Google reads instead: the notice opens at once, and after about 5 seconds it adds that they
can draw again. `wait=7` keeps the first sentence for 7 seconds.

The review list links to both rent policies. Use `?purchase=refunded&rent=returned` for the
fee and refund notice, and `?check=matched&rent=returned` for the Proof note. Use
`rent=before` or omit `rent` for the current policy. The preview chooses the policy
before rendering the page. The production Worker uses its rollout settings.

A buyer who signed in by email or Google is at `/?purchase=ready&login=email`. The simulated approval follows the
page's own decision, so it stays away only while the price and the fee are on screen and have not gone up. Add
`fee=late` to press before the fee is on screen, or `fee=raised` for a fee that goes up after the press. Without
`login=email` the simulated approval always opens.

`/?purchase=ready&review=draw-again` starts at the result of a delivered coin: the preview skips the first pack with the
pack's own Skip button. Add `fee=pending` for a fee that stays loading, or `fee=unavailable` for one that stays "—". Draw
again then works as in the live site. With `fee=pending` the press lets the fee answer, and the simulated approval opens.
With `fee=unavailable` no purchase starts and a notice says that the page can't check now. Both also open with
`login=email`.

`/profile?pack=unopened&coins=none` is a first-time buyer who has not opened a pack, and
`/profile?pack=unopened&check=matched` is one who already has a coin. A press on the pack opens it at Gacha, and Profile
no longer shows it after the coin is seen. The sample saves nothing: a reload brings the pack back, and another tab
never hears of it. `e2e/draw-account.spec.ts` covers those with saved records.

The list also opens the result's expanded Proof with `?draw-proof=checking`,
`?draw-proof=unavailable`, or `?draw-proof=mismatch`. All three use sample answers.

## Full-screen pack samples

Open**全画面パックの確認**on `/purchase-review` and choose a language. Each sample
starts with a simulated purchase already recorded.

| URL on the fixed preview                    | What to do                                                                                                                                                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/?purchase=ready&review=pack-refund-reads` | Leave Gacha open. The refund notice stays while two unavailable readings alternate with two older pending readings. No pack opens.                                                                                                                      |
| `/?purchase=ready&review=pack-load-pending` | Wait for **Your pack** and read the message. Close it to return to Gacha. This sample keeps the result pending.                                                                                                                                         |
| `/?purchase=ready&review=pack-load-ready`   | Wait for the result card. Its result was ready before the opening code's deadline.                                                                                                                                                                      |
| `/?purchase=ready&review=pack-load-arrives` | Leave **Your pack** open. It switches to the result about 12–15 seconds after the page starts reading the purchase. On a second visit, close it first and use **See it** in the notice.                                                                 |
| `/?purchase=ready&review=pack-index-first`  | Close **Your pack** while the result is pending. Check **Recent pulls**, wait for **See it**, and check the row again. It shows the other pulls but holds the buyer's coin until the result has been shown. Close the result card to see it in the row. |

For the counts, use the `pack condition preview` E2E in `e2e/purchase.preview.spec.ts`.
The two-tab case uses the saved records in the normal browser fixture. From the repository root run
`bunx playwright test e2e/pack-conditions.spec.ts --project=desktop-chromium -g 'pressing Draw now after another tab'`
with a local fixed-data Worker. The two cases report signatures and sends per press.

POST requests, including quote requests, return 405. The one exception is `/api/design-rpc`, a fixture that
answers the sample wallet's balance.

Use `/?purchase=ready&balance=empty&login=email&lang=en` to review Add SOL from the Account menu or from Draw now.
The sheet uses the sample Luster wallet and shares its balance fixture with the purchase panel. Choose the Faucet
guide to inspect the official link. Replace `login=email` with `wallet=external` to see the external-wallet
notice and the return action in the same sheet.

Install the announcement workflow and its script on the default branch. Port the read-only build
workflow, preview config and build mode to active release branches. The announcement discovers
open PRs for the build's head branch, including those targeting a release.
Once the default-branch workflow and this build port are in place, open a review-ready release PR,
mark a draft ready, or push a new commit to a review-ready PR. Check the build run and the
announcement, publish the reviewed head, and check that the announcement links the fixed URL
after reconciliation.
Temporarily disabling the two workflows stops automated checks
and comments. Previously shared fixed URLs are part of the separate Worker's deployment history.

LP and Docs use Cloudflare's [Workers Builds GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/).
Connecting this public repo directly would let arbitrary same-repository branch build commands run
with a Cloudflare deploy token. Web's build job has source read permissions and no Cloudflare
credentials. The comment job has PR write permission and only executes code from the default-branch
commit. It reads GitHub metadata and public preview endpoints without downloading build artifacts.
