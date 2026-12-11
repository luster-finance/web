# LUS-98 pack opening video

An AI-generated, photo-real opening for the Luster coin pack: the pack at rest, the top seal tearing open in small bursts, warm light leaking out and blooming into a cream-edged white-gold frame that hands off to the result card. One 9:16 master. Mobile plays it as is and PC plays its 4:5 center crop.

Status: **storyboard, measurements and first keyframe only. No paid generation has run.** Paid calls wait for the owner's approval (Design Lead instruction, 2026-12-12). The video, posters, frames and comparisons are added to this folder after approval.

Base: this branch starts from `origin/release/testnet-v3-8857e596` (b46b19a), the release that ships `public/gacha/` and the `design-review` build. `main` has neither.

## Framing

The master is 1080×1920 (Veo 9:16 1080p; a 4K final is scaled down to it). The PC crop is `crop=1080:1350:0:285`, the central 4:5 area.

The pack keeps the size it has in `public/gacha/pack.webp`: 54.5% of the frame width (436 of 800 px in pack.webp, the same ratio the stage CSS uses, `--pack-width / .545`).

| Box                 | 9:16 master (px)           | 9:16 (%)               | 4:5 crop (px)              | 4:5 (%)                |
| ------------------- | -------------------------- | ---------------------- | -------------------------- | ---------------------- |
| Pack (x, y, w, h)   | 245.7, 476.3, 588.5, 946.6 | 22.8, 24.8, 54.5, 49.3 | 245.7, 191.3, 588.5, 946.6 | 22.8, 14.2, 54.5, 70.1 |
| Light peak target   | 540, 604                   | 50.0, 31.5             | 540, 319                   | 50.0, 23.6             |
| Result coin, mobile | 540, 472.5                 | 50.0, 24.6             | (not used)                 |                        |
| Result coin, PC     | 540, 695                   | 50.0, 36.2             | 540, 410                   | 50.0, 30.4             |

The pack sits 191 px below the top and 212 px above the bottom of the 4:5 area, so the PC crop cuts nothing; the torn strip has 191 px of headroom inside the crop.

One master cannot put the peak on both result coins: on mobile the coin is at 24.6% of the 9:16 height, on PC at 36.2%. The target, 31.5%, splits the error evenly: 38 CSS px on each (mobile 548.6 CSS px tall video, PC 560). The bloom is several hundred CSS px wide, so the coin lands inside its brightest area on both. The measured peak replaces this target after generation.

## Where the video plays (measured)

`bun run docs/mocks/lus-98/scripts/measure-layout.ts` against the design-review build ([layout.json](measure/layout.json)). CSS px, viewport origin.

| Viewport | Idle pack (`/?review=funded`) | Opening video content (`/?review=opening`) | Result coin (`/?review=result`) |
| -------- | ----------------------------- | ------------------------------------------ | ------------------------------- |
| 1440×900 | 999.5, 122.8, 261×419.6       | 496, 138, 448×560 (4:5, 0.415 CSS px/px)   | 638, 226.1, 164.1×164.1         |
| 390×844  | 136, 118.8, 118×189.7         | 40.7, 20, 308.6×548.6 (9:16, 0.286)        | 118.3, 78.3, 153.5×153.5        |

At 390 px the pack occupies CSS y 156–427 of the 20–569 opening area: not cut at the top or bottom. The opening plays in its own sheet, so the pack's screen position differs from the stage; frame 0 matches the idle still in look, angle and size within the frame.

## Storyboard and timing

Target timing for the delivered 24 fps file (about 4.5 s). The measured times replace these after generation.

| Beat                                                                                      | Start (ms) | End (ms) |
| ----------------------------------------------------------------------------------------- | ---------- | -------- |
| Rest: identical to the idle still, nothing moves                                          | 0          | 600      |
| Tear: top seal from the left notch to the right in small stepped bursts, strip curls back | 600        | 2000     |
| Light starts: warm white-gold light leaks from the opening and grows                      | 2000       | 3000     |
| Bloom: light covers the pack and most of the frame                                        | 3000       | 3800     |
| Peak and hold: almost all light, cream #F6F4EE at the edges                               | 3800       | ~4500    |
| Suggested cross-fade to the result card                                                   | 4000       | 4500     |

Camera locked off, no cuts. The spec allows a push-in of at most 4% after the tear starts; the prompt asks for none, so any drift Veo adds is the only movement.

## Keyframes

1. **First** (`keyframes/first-9x16.png`, no model): `scripts/first-frame.ts` takes `pack-top-cream.png` from LUS-76 (`origin/docs/lus-76-gacha-media`, 2048×2731). That file is the 2.56× source of `pack.webp` (RMSE 0.6% after scaling) on exact #F6F4EE with the soft contact shadow the LUS-76 pack was made with. It is scaled to 1080 wide (Lanczos) and padded with #F6F4EE to 1080×1920. `pack.webp` itself is a cutout without a shadow; the shadow version is used because the spec asks for a short contact shadow and the live idle loop shows one.
2. **Last** (pending approval): `scripts/last-frame.ts` sends the first keyframe and `LAST_FRAME_PROMPT` to `gemini-3-pro-image` (generateContent, 9:16, 2K) and scales the answer to 1080×1920.

## Generation plan (pending approval)

| Step                         | Model                       | Settings                                        | Expected cost (USD) |
| ---------------------------- | --------------------------- | ----------------------------------------------- | ------------------- |
| Last keyframe, up to 3 tries | `gemini-3-pro-image`        | 9:16, 2K, 1 input image                         | 0.135 each          |
| Draft takes, 2–3             | `veo-3.1-fast-generate-001` | 9:16, 1080p (its maximum), 4 or 6 s, no audio   | 0.40 / 0.60 each    |
| Final take, 1                | `veo-3.1-generate-001`      | 9:16, 4K if accepted, else 1080p, 6 s, no audio | 2.40 (4K) / 1.20    |

Worst case with 8 s takes: USD 6.01. Budget: USD 20.

Prices (checked 2026-12-12): [Veo pricing](https://cloud.google.com/model-garden/pricing#veo), video-only rows, billed per generated second: Veo 3.1 Fast 1080p 0.10, Veo 3.1 1080p 0.20, Veo 3.1 4K 0.40. [Gemini 3 Pro Image](https://ai.google.dev/gemini-api/docs/pricing#gemini-3-pro-image): 0.134 per 1K/2K output image, 0.0011 per input image. The [Veo 3.1 model page](https://cloud.google.com/vertex-ai/generative-ai/docs/models/veo/3-1-generate) lists 4K output for `veo-3.1-generate-001` and 1080p maximum for the fast model; the REST parameter reference lists only 720p and 1080p, so the final tries 4K and falls back to 1080p if the request is rejected (a rejected request is not billed).

## Cost log

Every paid call is appended to `calls.jsonl` by the scripts, with its expected cost written before the call.

| #   | Call     | Cost (USD) |
| --- | -------- | ---------- |
|     | none yet | 0.00       |

**Total: USD 0.00**

## Prompts

All prompts live in [scripts/prompts.ts](scripts/prompts.ts) and are quoted here verbatim once generation runs. The last-frame prompt reuses the LUS-76 pack wording (cream #F6F4EE, soft key light from the upper left, quiet luxury product photography, no text or logos).

## Reproduce

```sh
bun install --frozen-lockfile
bunx vite build --mode design-review && bun run start --port 5191   # in another terminal
bun run docs/mocks/lus-98/scripts/measure-layout.ts docs/mocks/lus-98/.work/measure
bun run docs/mocks/lus-98/scripts/first-frame.ts
# Paid, only with approval:
CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/last-frame.ts a
CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/veo.ts draft-1 fast 6 1080p docs/mocks/lus-98/keyframes/last-a-9x16.png
```

`measure-layout.ts` uses the installed Google Chrome (`PW_CHANNEL`, default `chrome`) because Playwright's own Chromium cannot play H.264. The paid scripts refuse to run without `CONFIRM_PAID=1` and refuse any call that would take the logged total over USD 20. Keys and tokens are read from the environment and `gcloud` and are never written to disk or logs. Raw takes go to `.work/` (git-ignored).
