## ELI5

<!-- Explain in plain language what this change means to someone unfamiliar with the project. -->

## What Changed

<!-- Describe what people saw before, what they will see now, and how the change produces that result. -->

## Why

<!-- What problem does this solve? Which alternative did you consider, and why did you choose this approach? -->

## Linked Issue

<!-- Paste the full URL of the related issue, for example https://linear.app/luster-finance/issue/LUS-123 or https://github.com/luster-finance/web/issues/123. If there is no issue yet, create one first. -->

https://linear.app/luster-finance/issue/LUS-NUMBER

## Visual Proof

<!-- For a visible or interaction change, embed the before and after screenshots or recordings side by side. Use seeded data, fixtures, or mockups only. Upload attachments to the PR. If there is no visual or interaction change, replace the table with N/A and a reason. -->

| Before | After |
| ------ | ----- |
|        |       |

## Testing

<!-- List the local steps, commands, and results so a reviewer can repeat them. For page or API changes, check the local Workers build. For signing, retries, or receipts, record the unit test results. Run the Devnet Playwright suites only when explicitly requested, using a dedicated test key. Record the results or why you skipped them. -->

- [ ] I tested the change locally.
- [ ] I added or updated automated tests, or explained why none were needed.
- [ ] I confirmed every added test fails without the change, or noted that I added no tests.

## Performance

<!-- Describe the cost, including how you measured or estimated it. If there is no impact, complete the sentence below. -->

None, because

## Risk

**Level:** <!-- Low, Medium, or High. -->
<!-- State what could break, who would notice, and how to roll back. Mention effects a revert cannot undo. -->

## Notes

<!-- Call out changes to pre-sign message checks, request IDs and retries, Worker-only secrets, or the contract and IDL that the web client expects. -->

## Checklist

- [ ] This PR is small and focused.
- [ ] I explained what changed, how it works, and why I chose it.
- [ ] I described the risk and how to roll back.
- [ ] I attached before and after evidence or gave a reason for N/A.
- [ ] All screenshots and recordings use seeded data, fixtures, or mockups only.
- [ ] I reviewed the change for correctness, security, and performance.
- [ ] `bun run check` passes. For a page or API change, I also ran `bun run deploy:dry` and checked the result with `bun run start`.
