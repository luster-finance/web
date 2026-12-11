# LUS-76 gacha media

Pack art, the opening animation and the tier reveal stills for the LUS-76 gacha mocks. There is no text in any asset; names and values are overlaid in HTML. `contact-sheet.png` shows every still and four frames from each video.

## Naming

The repo has one gacha: the Luster Demo Edition pool (`src/inventory/metadata.ts`). It draws from four tiers, Grail, Rare, Scarce and Common (`src/gacha/prizes.ts`). There is only one gacha, so the three packs are tier editions of the same pack. Each pack edition and its reveal card use the same colors:

| Pack              | Reveal card     | Repo tier           | Material and foil                     | Coin on the card |
| ----------------- | --------------- | ------------------- | ------------------------------------- | ---------------- |
| `pack-standard-*` | `reveal-common` | Common (and Scarce) | Pearl white, brushed silver           | Lion (common)    |
| `pack-premium-*`  | `reveal-rare`   | Rare                | Warm graphite, platinum               | Laureate (rare)  |
| `pack-top-*`      | `reveal-top`    | Grail               | Ink `#16140F`, antique gold `#A8823A` | Nymph (grail)    |

## Files

| File                                      | Size                 | Notes                                                                                                                    |
| ----------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pack-{standard,premium,top}-cream.png`   | 2048×2731            | Front 3:4 on flat `#F6F4EE` with a soft contact shadow                                                                   |
| `pack-{standard,premium,top}-cutout.png`  | 2048×2731            | Same placement on a transparent background, no shadow                                                                    |
| `reveal-{common,rare,top}.png`            | 1620×2025            | Final card frame, 4:5. The same composition as the last frame of `opening-4x5.mp4`, at 1.5×                              |
| `card-{common,rare,top}-cutout.png`       | 840×1176             | The card alone on a transparent background, for building the result screen in HTML                                       |
| `opening-4x5.mp4`, `opening-9x16.mp4`     | 1080×1350, 1080×1920 | 7.0 s, 30 fps, H.264. Top pack: shimmer, shake, tear, light, card rises, pack drops away, card settles, one luster sweep |
| `idle-loop-4x5.mp4`, `idle-loop-9x16.mp4` | 1080×1350, 1080×1920 | 2.5 s seamless loop of the closed top pack: slow float and one foil shimmer pass                                         |

Opening timeline: 0–0.8 s pack enters, 0.35–1.25 s foil shimmer, 1.25–2.3 s shake, 2.2–2.9 s the top strip tears off and light comes out, 2.6–3.9 s the card rises, 3.2–4.5 s the pack drops out of frame, 3.7–5.2 s the card comes forward and settles, 5.5–6.3 s luster sweep, then a hold until 7.0 s. The motion uses the brand ease `cubic-bezier(0.4, 0, 0.2, 1)` and never bounces.

## How they were made

- The packs are Gemini 3 Pro Image (`gemini-3-pro-image`, 2K, 3:4) generations. The standard pack took two rounds. The premium and top packs are edits of the standard pack, so all three share the same shape and camera. The backgrounds were cut out (rembg, `isnet-general-use`), and each pack was placed, scaled about 1.03×, on a 2048×2731 canvas of exact `#F6F4EE`.
- The cards, coin placement, opening animation and idle loop are rendered in code (Pillow and NumPy, encoded with ffmpeg `h264_videotoolbox`) from those packs and the existing coin photos in `public/inventory/images/`. The coins are not generated, so they cannot be warped.
- The coins and designs are the fictional Demo Edition coins. Mark these assets `ILLUSTRATIVE` in demos, as the brand DESIGN.md in `luster-finance/lp` requires for generated imagery.
