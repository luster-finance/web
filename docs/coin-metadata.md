# Physical coin metadata

The public Worker looks up Metaplex Core assets by their 32-byte Solana address. The address-based JSON and side routes follow [Collector Crypt's public metadata pattern](https://docs.collectorcrypt.com/metadata). Physical coins use the [Metaplex Core JSON schema](https://www.metaplex.com/docs/smart-contracts/core/json-schema) with `schema: "luster.physical-coin"` and `schema_version: 1`. The first `properties.files` entry is the WebP front and matches `image`. A back entry appears only when a back has been approved. Each URL includes the SHA-256 of its 1024 px variant (or full-size bytes for a smaller source) in the current catalog release.

Metaplex lists PNG, GIF and JPG/JPEG under the required primary image field. Luster's issued Devnet demo [Theron Owl #01](https://testnet.luster.finance/inventory/v3/01.json) uses WebP successfully over HTTP, and local Chromium renders the physical fixture. Before the first physical release, verify that the primary WebP renders in the target wallets (Phantom, Solflare and Backpack). If a target wallet fails, switch the primary image to a supported format before publishing. Record whether each wallet also shows the secondary image. This wallet verification is pending. [Metaplex Core ecosystem support](https://www.metaplex.com/docs/smart-contracts/core/ecosystem-support)

## Publication and rollback

The reviewed [release catalog](../public/coin-catalog/release.json) is the source for public descriptions, coin attributes, media, and optional grading evidence. The finalized chain is authoritative for collection and current ownership. Ownership, quotes, sales, buybacks, odds and availability come from their existing live APIs. Keep customer and shipping data out of the catalog.

The catalog and its media are one Worker Static Assets release. This reuses `ASSETS` and publishes the validated snapshot and files in the same Worker version. It takes no extra storage binding. The release network and origin must match the trusted Worker settings `COIN_METADATA_NETWORK` and `COIN_METADATA_ORIGIN`. Their defaults are `devnet` and `https://testnet.luster.finance`. Mainnet needs an approved HTTPS origin and Mainnet release. The checked-in catalog starts empty.

1. A catalog maintainer gets approval for the coin facts, exact images and any public references, then adds the approved Core collection to `collections` if needed. Choose a permanent `luster-…` item ID.
2. Use `<canonical origin>/metadata/<Core asset address>` as the new asset URI. Coordinate issuance before preparation so the CLI can verify the finalized account. Existing Devnet demo assets keep their historical URIs and byte digests.
3. Supply the [input fields](../src/inventory/physical.ts) in a JSON file. Use `kind: "physical"`, the permanent `itemId`, `asset`, `collection`, `name`, `description`, and `attributes` with `denomination` and `metal`. Omit unknown issuer, mint, period and year. Optional public fields are `externalUrl`, `source`, and `grading` with `service`, `number`, `grade` and a public HTTPS certificate `proof`. Give `frontFile` and, when available, `backFile` as paths relative to the JSON file.
4. Supply approved single-frame WebP files with no EXIF or XMP, up to 8 MiB and 4096 px per axis. Install ImageMagick 7 with WebP support. Preparation preserves the full-size bytes and carries the embedded ICC color profile into the 512 and 1024 px derivatives. The checked-in bytes and SHA-256 names pin the output across tool versions.
5. Set `COIN_METADATA_RPC_URL` to a trusted HTTPS RPC for the target cluster. Run the commands below. Preparation checks the cluster genesis, the Core asset, its Core collection, and the canonical URI at finalized commitment before staging any files. The build verifies the catalog, file contents, hashes and derivative widths offline. Submit the generated catalog and media in the same PR for maintainer review and the normal Worker release.

```sh
bun scripts/coin-catalog.ts prepare /path/to/approved-coin.json
bun scripts/coin-catalog.ts check
bun run check
bun run deploy:dry
```

Correct public text, grading or photos by preparing the same item again. Re-supply `frontFile` and all public fields you want to keep. The input replaces the full record. Omitted `externalUrl`, `source`, `grading`, `attributes.issuer`, `attributes.mint`, `attributes.period`, and `attributes.year` are removed. An omitted `backFile` keeps the approved back. Supply a new `backFile` to replace it, or explicitly set `"backFile": null` to withdraw the back from the current record.

Corrections retain the item ID, asset, collection and stable metadata URI. A changed default photo variant changes its digest URL and the JSON ETag. Keep already released media and their `retainedMedia` references so previously fetched JSON can still retrieve the exact images it linked to. The `/front` and `/back` aliases follow the current catalog row.

If preparation is interrupted while writing, the previous catalog remains active until all image files have been staged and the new catalog is renamed into place. If `.coin-catalog-prepare/` remains, read its `pid` file and check the process with `ps -p <pid>`. Wait while a preparation is running. Once you confirm no preparation process or other operator is using the worktree, remove `.coin-catalog-prepare/` from the repository root and rerun the same `prepare` command. Check with the other operator if the PID is missing or belongs to an unknown process. The retry re-stages the same hash paths from the approved input. A broken file that cannot be reproduced from those inputs must be restored from the reviewed release before retrying.

To undo a correction, restore the prior catalog row in a new reviewed release and keep both revisions' media and digests. An immediate release-wide rollback restores the previous Worker and its assets. Its catalog and redirects take effect when the 60-second cache entries revalidate. Hashes that first shipped in the newer Worker will return 404 from the older Worker on a cache miss. The catalog-row rollback keeps those URLs available.

## HTTP reference

All routes accept unauthenticated `GET` and `HEAD`. Metadata accepts no query. The front and back routes accept one `width` value.

| Route or status                                 | Behavior                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/metadata/{assetAddress}`                      | Physical Core JSON, cacheable for 60 seconds, with a SHA-256 ETag. For a mapped Devnet demo asset, 302 to its pinned `/inventory/v3/` JSON.                                                                                                       |
| `/front/{assetAddress}`, `/back/{assetAddress}` | 302 to the same side's published WebP, cacheable for 60 seconds. Use `?width=512`, `?width=1024` (default), or `?width=full`. A source smaller than the requested width returns its full bytes. Demo fronts always use the original illustration. |
| `/coin-media/{network}/{sha256}.webp`           | Published physical media revision, immutable for one year, with a SHA-256 ETag.                                                                                                                                                                   |
| `304`                                           | Matching `If-None-Match` for physical JSON or revisioned media.                                                                                                                                                                                   |
| `400`                                           | Invalid address or query.                                                                                                                                                                                                                         |
| `404`                                           | `asset_not_found` for an unknown asset. `side_not_available` for a known asset without that side. A missing side has no image fallback.                                                                                                           |
| `405`                                           | Unsupported method. `Allow: GET, HEAD`.                                                                                                                                                                                                           |
| `503`                                           | Catalog, binding, configuration, or referenced file unavailable. Errors use `Cache-Control: no-store`.                                                                                                                                            |

## Local checks

To run the preparation regressions locally, install ImageMagick 7 with WebP support and run `bun test tests/coin-catalog.test.ts`. These two tests skip on a local checkout without `magick` on `PATH`. GitHub Actions installs the checksum-pinned [ImageMagick 7.1.2-34 release](https://github.com/ImageMagick/ImageMagick/releases/tag/7.1.2-34) and requires the preparation tests to run.

Build with `bun run build`, then run `bun run start --host 127.0.0.1 --port 4173`. The checked-in Devnet demo map works on this local Worker.

```sh
base=http://127.0.0.1:4173
coin=Bc2btSP2LgwjdHvoUDnPSfcQNj4SAM2qBGQWvKr9v2iE
curl -i "$base/metadata/$coin"
curl -IL "$base/front/$coin?width=512"
curl -i "$base/back/$coin"
BASE_URL="$base" bun run playwright test coin-metadata.spec.ts --project=desktop-chromium
```

The Playwright test uses an isolated copy of the built Worker with ephemeral Static Assets for a synthetic physical record, both sides, and failure cases. It also checks the public demo routes on the regular local Worker.
