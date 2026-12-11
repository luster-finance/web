# LUS-98 pack opening video

An AI-generated, photo-real opening for the Luster coin pack. The pack rests, the top seal tears from the notch in small stepped bursts, warm light leaks out and blooms over the frame, and the frame settles to a cream-edged glow for the hand-off to the result card. It is one 9:16 Veo master in two framings, each matched to the idle pack's size on its screen.

Base: this branch starts from `origin/release/testnet-v3-8857e596` (b46b19a), the release that ships `public/gacha/` and the `design-review` build. `main` has neither. Nothing under `src/` or `public/` changes.

## Files

| File                                                | What                                                                                                                              |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `opening-9x16.mp4`                                  | Mobile. 1080×1920, 4.708 s, 113 frames, 24 fps, H.264 High, yuv420p, BT.709 tagged, faststart, no audio. 1,774,262 bytes (CRF 18) |
| `opening-4x5.mp4`                                   | PC. 1080×1350, same timing and encoding. 1,758,160 bytes (CRF 18)                                                                 |
| `poster-9x16.webp`, `poster-4x5.webp`               | First frame (WebP q90)                                                                                                            |
| `end-9x16.webp`, `end-4x5.webp`                     | Last frame (WebP q90)                                                                                                             |
| `frames/{9x16,4x5}-*.png`                           | First, mid-tear, light start, light peak and last frame of each file                                                              |
| `contact-sheet.png`                                 | 12 evenly spaced frames of `opening-9x16.mp4`, labeled with their time                                                            |
| `compare/*.png`                                     | The real app at 1440×900 and 390×844: idle still next to video frame 0, last video frame next to the result card                  |
| `drafts/*-sheet.jpg`                                | Every Veo take, one frame per 0.25 s, for the take choice below                                                                   |
| `keyframes/`                                        | First keyframe, the three generated last-frame tries and the placed last keyframe                                                 |
| `finish.json`, `calls.jsonl`, `measure/layout.json` | Measured geometry and timing, the paid-call log, and the app layout measurements                                                  |
| `scripts/`                                          | Everything needed to make the files again (see Reproduce)                                                                         |

The CRF is the lowest that keeps each file at 2,000,000 bytes or less (`finish.ts` steps up from 16). The quality holds at CRF 18. The 9:16 file gets light grain in its filled border (see Framing), which costs it two CRF steps.

## Timing

| Beat                         | Output (ms)     | Output frame | Source frame (draft 3) |
| ---------------------------- | --------------- | ------------ | ---------------------- |
| Rest, identical to frame 0   | 0–583           | 0–14         | 0–28                   |
| Tear start                   | 625             | 15           | 29–30                  |
| Mid-tear                     | 1417            | 34           | 49                     |
| Light start                  | 2167            | 52           | 67                     |
| Light peak (brightest frame) | 3958            | 95           | 110                    |
| Last frame                   | 4667            | 112          | 143                    |
| **Suggested cross-fade**     | **3958 → 4667** | 95 → 112     |                        |

Start the cross-fade to the result card at the light peak: the frame is almost all light there, and on PC its bright center sits on the result coin. It then settles to the last frame, a soft glow over cream, which matches the cream sheet behind the card.

The retime only speeds up what does not move. The rest (source 0–29, static) plays at 2.01× so the tear starts at 600 ms. The tear and the light (source 29–110) play at 1×, so no moving frame is dropped or repeated. The settling glow after the peak (source 110–143) plays at 2×. No frame is looped or reversed. The tear runs about 1.58 s (600–2183 ms), so light starts at 2.17 s rather than the spec's 2.0 s, and the peak lands at 3.96 s rather than 3.8 s. I left those as generated rather than speed the tear by 1.13×, which would drop every eighth frame of the tear.

The beats are measured by `scripts/timing.ts` on the source take. Tear start: the top seal first differs from frame 0. Light start: the first of three frames in a row whose mean luma each rise by 0.5 levels or more, which matched the first visible hotspot at the opening. Light peak: the frame with the highest mean luma.

## Framing and geometry

Both files match the idle pack's size on screen (the acceptance rule: no size jump when the still turns into video). The idle pack is 261×419.6 CSS px at 1440×900 and 118×189.7 at 390×844 ([layout.json](measure/layout.json)).

- **PC (`opening-4x5.mp4`)**: a 1008×1260 crop of the master at (36, 210), scaled 1.0714× to 1080×1350. In today's opening sheet (448×560 CSS) the pack measures 261.6×420.7 CSS px. The crop starts at y 210 so the pack and its whole contact shadow (which fades out at master y 1470) stay inside.
- **Mobile (`opening-9x16.mp4`)**: the master scaled **0.7019×** about the end peak and placed at (163, 149), so the pack is 118.0×189.8 CSS px in today's 390 px opening sheet and the end peak sits on the mobile result coin. The border is filled from the edge pixels, smoothed and lightly grained so it reads as the same cream.

Pack box in frame 0 and light peak, in file px and percent of the frame:

| File               | Pack box x, y, w, h (px)    | Pack box (%)           | Light peak, last frame | Light peak, brightest frame (3958 ms) |
| ------------------ | --------------------------- | ---------------------- | ---------------------- | ------------------------------------- |
| `opening-9x16.mp4` | 335.4, 483.3, 413.0, 664.4  | 31.1, 25.2, 38.2, 34.6 | 540, 472 (50.0, 24.6%) | 544, 567 (50.4, 29.5%)                |
| `opening-4x5.mp4`  | 224.7, 285.3, 630.5, 1014.2 | 20.8, 21.1, 58.4, 75.1 | 538, 268 (49.8, 19.9%) | 543, 413 (50.3, 30.6%)                |

The light peak is the centroid of the brightest pixels after a blur (`scripts/peak.ts`). Offsets from the result coin center in today's sheets (mobile coin at 24.6% of the 9:16 height, PC coin at 30.4% of the 4:5 height):

- Mobile: the last-frame peak is 0.1 CSS px off the coin. The brightest frame is 27 CSS px below it.
- PC: the brightest frame is 1 CSS px off the coin. The last-frame peak is **59 CSS px above** it, because the pack-size match and the full shadow fix the crop. With the cross-fade starting at the peak, the coin appears where the light is brightest on both screens.

If the web plays the video over the stage with the pack boxes aligned, use the pack box rows above. On PC `opening-4x5.mp4` then displays at 261/630.5 = 0.414 CSS px per file px, and on mobile `opening-9x16.mp4` at 118/413 = 0.286.

## Comparisons (real app)

`scripts/compare.ts` copied the two files over `public/gacha/opening-*.mp4`, built the design-review Worker, took the screenshots and restored `public/` (`git status` stays clean).

- [compare/1440-idle-vs-frame0.png](compare/1440-idle-vs-frame0.png), [compare/390-idle-vs-frame0.png](compare/390-idle-vs-frame0.png): the pack in frame 0 has the idle pack's size. Its position differs only because today's opening plays in a centered sheet.
- [compare/1440-end-vs-result.png](compare/1440-end-vs-result.png), [compare/390-end-vs-result.png](compare/390-end-vs-result.png): the last frame next to the result card on the same cream sheet.

In Chrome the video background renders as #F7F5EF against the sheet's #F6F4EE, one level apart. ffmpeg decodes the same files about 2 levels darker, so the PNGs in `frames/` read slightly darker than the app shows them.

## Take choice

| Take        | Model, output                         | Verdict                                                                                                                                                     |
| ----------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| draft-1     | veo-3.1-fast-generate-001, 1080p, 6 s | The tear cuts diagonally into the front and a large flap with the gold frame line folds over it. Rejected                                                   |
| draft-2     | same                                  | Straight tear under the crimp, but the strip falls forward over the front; small lens-flare starburst. Rejected                                             |
| **draft-3** | same                                  | **Delivered.** Small stepped tears at the notch, the top opens with nothing folding over the front, smooth light from the top center, clean cream-edged end |
| final-1     | veo-3.1-generate-001, 4K, 6 s         | Ragged stepped tear, but a large corner flap folds over the right front; rays and a starburst. Rejected                                                     |
| final-2     | same, revised prompt                  | Corner flap over the right front again, with a starburst. Rejected                                                                                          |

Per the Design Lead's rule, the delivered video is **draft 3, a fast-model take at 1080p**, not a standard-model take. Neither standard take kept the front panel clear. No take shows a thin strip curling back: in draft 3 the torn top opens and settles without a visible curl. Frame 0 of draft 3 differs from the first keyframe by RMSE 2.6% (Veo re-renders it), and its pack box is within 1 px of the keyframe's.

## Models and keyframes

1. **First keyframe** (`keyframes/first-9x16.png`, no model, `scripts/first-frame.ts`): `pack-top-cream.png` from LUS-76 (`origin/docs/lus-76-gacha-media`, 2048×2731) is the 2.56× source of `pack.webp` (RMSE 0.6% after scaling) on exact #F6F4EE with its soft contact shadow. It is scaled to 1080 wide (Lanczos) and padded with #F6F4EE to 1080×1920. The pack is 54.5% of the width, as in `pack.webp`.
2. **Last keyframe** (`gemini-3-pro-image`, generateContent, 9:16, 2K, input: the first keyframe; `scripts/last-frame.ts`). Three tries:
   - a: the pack outline, seals and frame lines stayed visible; peak at 50% height.
   - b: no pack, but a tan vignette inside a cream border; peak at 37.5%.
   - c: a clean glow with cream edges and no pack; peak at 39.4%. Used.
3. **Placing the last keyframe** (`scripts/place-last.ts`, free): try c was shifted 284 px up and 1 px right so its peak sits on the mobile coin (540, 472 = 24.6%). The emptied bottom band is filled from the edge rows and blended with a blurred copy. The residual row variation is sd 0.34 levels, below the image's own noise.
4. **Video** (`scripts/veo.ts`): Vertex AI `predictLongRunning` on `us-central1`, image-to-video with `image` = first keyframe and `lastFrame` = `keyframes/last-9x16.png`. Parameters: `aspectRatio` 9:16, `resolution` 1080p (fast; its maximum) or 4k (standard; accepted), `durationSeconds` 6, `generateAudio` false, `sampleCount` 1, `compressionQuality` optimized, `negativePrompt`. The first call asked for `lossless`, which failed with "Generated video is large, an output storage uri is required", so every take used `optimized` and came back inline.

Request fields were checked against the Vertex AI docs on 2026-12-12 (first and last frame guide, VideoGenerationModelParams) and the Gemini API generateContent reference. The docs disagree on 4K for `veo-3.1-generate-001`: the model page lists it and the parameter reference does not. The API accepted 4K and returned 2160×3840.

## Cost log

Prices: [Veo](https://cloud.google.com/model-garden/pricing#veo), video-only rows, billed per generated second (Veo 3.1 Fast 1080p USD 0.10/s, Veo 3.1 4K USD 0.40/s). [Gemini 3 Pro Image](https://ai.google.dev/gemini-api/docs/pricing#gemini-3-pro-image): USD 0.134 per 2K output image plus USD 0.0011 per input image. Each expected cost was printed before its call, and every call is in [calls.jsonl](calls.jsonl).

| #   | Time (UTC)       | Call                                       | Result                    | USD                   |
| --- | ---------------- | ------------------------------------------ | ------------------------- | --------------------- |
| 1   | 2026-12-11 17:54 | gemini-3-pro-image, last keyframe try a    | image                     | 0.135                 |
| 2   | 17:55            | gemini-3-pro-image, try b                  | image                     | 0.135                 |
| 3   | 17:56            | gemini-3-pro-image, try c                  | image (used)              | 0.135                 |
| 4   | 17:58            | veo-3.1-fast, draft-1, 1080p 6 s, lossless | failed: needs storage URI | 0.00 (0.60 if billed) |
| 5   | 18:00            | veo-3.1-fast, draft-1, 1080p 6 s           | video                     | 0.60                  |
| 6   | 18:02            | veo-3.1-fast, draft-2, 1080p 6 s           | video                     | 0.60                  |
| 7   | 18:04            | veo-3.1-fast, draft-3, 1080p 6 s           | video (delivered)         | 0.60                  |
| 8   | 18:09            | veo-3.1-generate, final-1, 4K 6 s          | video                     | 2.40                  |
| 9   | 18:16            | veo-3.1-generate, final-2, 4K 6 s          | video                     | 2.40                  |

**Total: USD 7.01**, or USD 7.61 if Google bills call 4. Call 4 returned an error and no video; Google does not bill failed operations, but the operation ran. Budget: USD 20 (owner's cap); the Design Lead capped this round at USD 8.

## Finishing (ffmpeg)

`scripts/finish.ts` does all of it and writes the exact commands to [finish.json](finish.json). It needs an ffmpeg with libx264 and libwebp: the local Homebrew and mise builds have neither, so it uses the binary in the `imageio-ffmpeg==0.8.2` wheel through `uvx` (override with `FFMPEG`). Steps:

1. Extract the take's 144 frames at 1080×1920 and hard-link them in the retimed order (rest 2.01×, tear and light 1×, tail 2×; nearest frame).
2. Grade `colorchannelmixer=rr=0.992`: Veo drifted the background from #F6F4EE to #F8F4EE.
3. Frame and encode:

```sh
# 4:5
ffmpeg -framerate 24 -i seq/%04d.png -filter_complex '[0:v]colorchannelmixer=rr=0.992,crop=1008:1260:36:210,scale=1080:1350:flags=lanczos,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p' -frames:v 113 -c:v libx264 -preset veryslow -crf 18 -profile:v high -aq-mode 3 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -r 24 -an -movflags +faststart opening-4x5.mp4
# 9:16 (mobile-mask.png: white border, black content inset 40 px, blurred 25 px)
ffmpeg -framerate 24 -i seq/%04d.png -loop 1 -i mobile-mask.png -filter_complex '[0:v]colorchannelmixer=rr=0.992,scale=758:1348:flags=lanczos,format=gbrp,pad=1080:1920:163:149:color=0xF6F4EE,fillborders=left=163:right=159:top=149:bottom=423:mode=smear,split[a][b];[b]scale=27:48:flags=area,scale=1080:1920:flags=bicubic,noise=alls=3:allf=t+u[blur];[1:v]format=gbrp[mask];[a][blur][mask]maskedmerge,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p' -frames:v 113 -c:v libx264 -preset veryslow -crf 18 -profile:v high -aq-mode 3 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv -r 24 -an -movflags +faststart opening-9x16.mp4
```

4. Frames with `select=eq(n\,N)`, posters and end frames with `cwebp -q 90`, and the contact sheet with `magick montage`.

The BT.709 matrix and tags matter: the untagged first encode rendered its background in Chrome as #F9F6F0, a visible box on the #F6F4EE sheet. `format=gbrp` before `pad` matters too: without it `fillborders` left the border flat.

## Reproduce

```sh
bun install --frozen-lockfile && bunx playwright install chromium
bunx vite build --mode design-review && bun run start --port 5191          # in another terminal
bun run docs/mocks/lus-98/scripts/measure-layout.ts docs/mocks/lus-98/.work/measure
bun run docs/mocks/lus-98/scripts/first-frame.ts
CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/last-frame.ts c          # paid, then:
bun run docs/mocks/lus-98/scripts/place-last.ts docs/mocks/lus-98/keyframes/last-c-9x16.png docs/mocks/lus-98/keyframes/last-9x16.png
CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/veo.ts draft-3 fast 6 1080p docs/mocks/lus-98/keyframes/last-9x16.png   # paid
bun run docs/mocks/lus-98/scripts/finish.ts docs/mocks/lus-98/.work/draft-3.mp4
bun run docs/mocks/lus-98/scripts/compare.ts
```

A new take differs from draft 3 (no seed was set), so check its beats with `scripts/timing.ts` and its sheet before finishing. The paid scripts refuse to run without `CONFIRM_PAID=1` and refuse any call that would take the logged total over USD 20. Keys and tokens are read from the environment and `gcloud` and are never written. Playwright uses the installed Google Chrome (`PW_CHANNEL`, default `chrome`) because its own Chromium cannot play H.264. The local preview serves video without range requests, so `compare.ts` plays to the end instead of seeking. Raw takes and intermediates live in `.work/` (git-ignored).

## Prompts

Verbatim from [scripts/prompts.ts](scripts/prompts.ts). The last-frame prompts reuse the LUS-76 pack wording (exact cream #F6F4EE, soft diffused key light from the upper left, quiet luxury product photography, no text or logos).

### Last keyframe, try a (gemini-3-pro-image)

`LAST_FRAME_PROMPT_A`

```text
Edit this product photograph into the final frame of the same pack-opening shot. Keep the same studio, the same locked-off straight-on camera at eye level, the same framing and the same plain seamless warm cream background, exact color #F6F4EE. The top seal of the pack has been torn open and an intense, soft, warm white-gold light pours out of the opening and blooms until it covers the pack and almost the whole frame. The brightest point is a soft white core of light centered horizontally, about one quarter (25 percent) of the frame height down from the top edge of the frame, exactly where the torn top edge of the pack was. The light washes the pack out completely: no part of the pack, its seals, its frame lines or its emblem is recognisable. From the bright core the light falls off smoothly and evenly into plain cream #F6F4EE, so the outer border of the frame is pure #F6F4EE. The light is soft and creamy like an overexposed studio glow: no rays, no lens flare streaks, no sparkles, no particles, no rings. Nothing recognisable inside the light: no coin, no card, no object, no shapes, no text, no letters, no numbers, no logos, no hands, no people. Calm, quiet luxury product photography, photorealistic.
```

### Last keyframe, try b

`LAST_FRAME_PROMPT_B`

```text
Transform this product photograph into the last frame of the same locked-off shot, a moment later. The pack has been torn open at its top seal and an overwhelming soft, warm white-gold light has burst out of the opening and now fills almost the entire frame. The pack is completely lost inside the light and is no longer visible at all: no outline, no silhouette, no seals, no crimped edges, no frame lines, no emblem, no shadow. The brightest point of the light, a soft pure white core, is centered horizontally and placed high in the frame, one quarter of the frame height from the top edge, at the same height as the top seal of the pack in the input image, not in the middle of the frame. From that core the light falls off smoothly and evenly in every direction as a large soft warm glow, white at the core, pale warm gold around it. Only near the four edges of the frame does it fade back into plain seamless warm cream, exact color #F6F4EE, so the outer border of the frame is pure #F6F4EE. The light is soft and creamy like an overexposed studio glow: no rays, no lens flare streaks, no sparkles, no particles, no rings, no hard edges. Nothing recognisable anywhere in the frame: no coin, no card, no object, no shapes, no text, no letters, no numbers, no logos, no hands, no people. Calm, quiet luxury product photography, photorealistic.
```

### Last keyframe, try c (used)

`LAST_FRAME_PROMPT`

```text
Transform this product photograph into the last frame of the same locked-off shot, a moment later. The pack has been torn open at its top seal and a soft, warm white-gold light has burst out of the opening and now fills most of the frame. The pack is completely lost inside the light and is no longer visible at all: no outline, no silhouette, no seals, no frame lines, no emblem, no shadow. The light is one single soft round glow. Its center, a soft pure white core, is centered horizontally and placed high in the frame: the center of the glow is exactly one quarter of the way down from the top edge of the frame, at the same height as the top seal of the pack in the input image. The lower half of the frame is clearly less bright than the upper part. From the core outward the color goes smoothly from pure white to very pale warm gold and then to plain warm cream, exact color #F6F4EE, which fills the edges and corners of the frame. Nothing in the frame is ever darker than the cream background: no darker band, no vignette, no tan or brown areas, no border, no frame, no rectangle, no hard edges. Soft and creamy like an overexposed studio glow: no rays, no lens flare streaks, no sparkles, no particles, no rings. Nothing recognisable anywhere in the frame: no coin, no card, no object, no shapes, no text, no letters, no numbers, no logos, no hands, no people. Calm, quiet luxury product photography, photorealistic.
```

### Video, draft-1

`VIDEO_PROMPT_1`

```text
Studio product photograph come to life, one continuous locked-off shot: the camera never moves, no zoom, no pan, no cuts. A single sealed collectible coin pack stands upright, front view, perfectly centered, on a plain seamless warm cream background, exact color #F6F4EE. The pack is a real, thick laminated pouch in deep warm near-black ink satin with a soft satin sheen, a fine tone-on-tone guilloche engraving, a thin antique gold foil double frame line and a gold coin emblem stamped in the center, with heat-crimped serrated seals along the top and bottom edges and one small tear notch on the upper left. Soft diffused key light from the upper left, a short soft contact shadow beneath the pack. First the pack rests completely still. Then the top seal tears open on its own, starting at the small notch on the upper left and running across to the right in small stepped bursts: a short tear, a tiny pause, a short tear, a tiny pause, the foil flexing slightly with each burst and a thin torn strip curling back along the top edge. When the tear reaches the right edge, warm white-gold light begins to leak out of the opening and grows. Then the light blooms smoothly until it covers the pack and most of the frame, brightest right at the torn top edge in the center, fading to plain cream at the edges. Nothing comes out of the pack. Calm, premium, photorealistic, crisp focus, neutral color.
```

### Video, draft-2

`VIDEO_PROMPT_2`

```text
Studio product photograph come to life, one continuous locked-off shot: the camera never moves, no zoom, no pan, no cuts. A single sealed collectible coin pack stands upright, front view, perfectly centered, on a plain seamless warm cream background, exact color #F6F4EE. The pack is a real, thick laminated pouch in deep warm near-black ink satin with a soft satin sheen, a fine tone-on-tone guilloche engraving, a thin antique gold foil double frame line and a gold coin emblem stamped in the center, with heat-crimped serrated seals along the top and bottom edges and one small tear notch on the upper left. Soft diffused key light from the upper left, a short soft contact shadow beneath the pack. First the pack rests completely still. Then the top seal tears open on its own along a straight horizontal line just below the crimped top seal, starting at the small notch on the upper left and running across to the right in small stepped bursts: a short tear, a tiny pause, a short tear, a tiny pause, the foil flexing slightly with each burst. Only the thin crimped seal strip above the line comes loose and curls up and back behind the pack like a ribbon; the front panel, its gold frame lines and the emblem stay flat and intact, nothing folds down over the front. When the tear reaches the right edge, warm white-gold light begins to leak out of the opening and grows. Then the light blooms smoothly until it covers the pack and most of the frame, brightest right at the torn top edge in the center, fading to plain cream at the edges. Nothing comes out of the pack. Calm, premium, photorealistic, crisp focus, neutral color.
```

### Video, draft-3 (delivered) and final-1

`VIDEO_PROMPT_3`

```text
Studio product photograph come to life, one continuous locked-off shot: the camera never moves, no zoom, no pan, no cuts. A single sealed collectible coin pack stands upright, front view, perfectly centered, on a plain seamless warm cream background, exact color #F6F4EE. The pack is a real, thick laminated pouch in deep warm near-black ink satin with a soft satin sheen, a fine tone-on-tone guilloche engraving, a thin antique gold foil double frame line and a gold coin emblem stamped in the center, with heat-crimped serrated seals along the top and bottom edges and one small tear notch on the upper left. Soft diffused key light from the upper left, a short soft contact shadow beneath the pack. First the pack rests completely still. Then the top seal tears open on its own along a straight horizontal line just below the crimped top seal, starting at the small notch on the upper left and running across to the right in small stepped bursts: a short tear, a tiny pause, a short tear, a tiny pause, the foil flexing slightly with each burst. Only the thin crimped seal strip above the line comes loose; it lifts upward and curls backward, away from the camera, over the top and behind the pack, like a thin ribbon, never toward the camera. The front panel, its gold frame lines and the emblem stay flat and intact; nothing folds down over the front. When the tear reaches the right edge, soft warm white-gold light, without any flare or starburst, begins to leak out of the opening and grows. Then the light blooms smoothly until it covers the pack and most of the frame, brightest right at the torn top edge in the center, fading to plain cream at the edges. Nothing comes out of the pack. Calm, premium, photorealistic, crisp focus, neutral color.
```

### Video, final-2

`VIDEO_PROMPT`

```text
Studio product photograph come to life, one continuous locked-off shot: the camera never moves, no zoom, no pan, no cuts. A single sealed collectible coin pack stands upright, front view, perfectly centered, on a plain seamless warm cream background, exact color #F6F4EE. The pack is a real, thick laminated pouch in deep warm near-black ink satin with a soft satin sheen, a fine tone-on-tone guilloche engraving, a thin antique gold foil double frame line and a gold coin emblem stamped in the center, with heat-crimped serrated seals along the top and bottom edges and one small tear notch on the upper left. Soft diffused key light from the upper left, a short soft contact shadow beneath the pack. First the pack rests completely still. Then the top seal tears open on its own along a straight horizontal line just below the crimped top seal, starting at the small notch on the upper left and running across to the right in small stepped bursts: a short tear, a tiny pause, a short tear, a tiny pause, the foil flexing slightly with each burst. The torn top strip is only the thin crimped seal above the line; it stays attached at the right end and bends back away from the camera, over the top and behind the pack, like a thin ribbon. The front panel stays flat and uncovered the whole time: nothing folds over it, no flap, no corner turns down, and its gold frame lines and the emblem stay intact. When the tear reaches the right edge, warm white-gold light begins to leak out of the opening and grows. The light is a soft diffuse glow, like light through frosted glass, with no lens flare, no rays and no starburst. Then the glow blooms smoothly until it covers the pack and most of the frame, brightest right at the torn top edge in the center, fading to plain cream at the edges. Nothing comes out of the pack. Calm, premium, photorealistic, crisp focus, neutral color.
```

### Negative prompt, draft-1 and draft-2

`VIDEO_NEGATIVE_PROMPT_1`

```text
hands, fingers, people, face, text, letters, numbers, logo, watermark, coin or card coming out of the pack, prize, object emerging from the light, sparkles, confetti, particles, lens flare streaks, light rays, camera shake, camera movement, zoom, pan, rotation, cut, pack moving, pack spinning, pack falling, cartoon, illustration, CGI look
```

### Negative prompt, draft-3, final-1 and final-2

`VIDEO_NEGATIVE_PROMPT`

```text
hands, fingers, people, face, text, letters, numbers, logo, watermark, coin or card coming out of the pack, prize, object emerging from the light, sparkles, confetti, particles, lens flare, starburst, light rays, flap folding over the front, camera shake, camera movement, zoom, pan, rotation, cut, pack moving, pack spinning, pack falling, cartoon, illustration, CGI look
```
