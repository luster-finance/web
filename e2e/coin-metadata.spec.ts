import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { expect, test } from "@playwright/test"

import { sha256 } from "../scripts/coin-media"
import { imagePath } from "../src/inventory/physical"
import {
  correctedMedia,
  frontOnly,
  legacyAsset,
  syntheticAsset,
  syntheticMedia,
  unknownAsset,
} from "../tests/fixtures/coin-metadata/fixture"
import { startCatalogFixture } from "./coin-metadata-fixture"
test("all mapped Demo addresses use the pinned original URIs", async ({ request }) => {
  const csv = readFileSync(new URL("../docs/inventory-metadata.csv", import.meta.url), "utf8")
  const rows = csv.trim().split("\n").slice(1)
  expect(rows).toHaveLength(100)
  for (let offset = 0; offset < rows.length; offset += 16) {
    await Promise.all(
      rows.slice(offset, offset + 16).map(async (row) => {
        const [, address, digest, uri] = row.split(",")
        const alias = await request.get(`/metadata/${address}`, { maxRedirects: 0 })
        const path = new URL(uri).pathname.replace("/inventory/", "/inventory/v3/")
        expect(alias.status(), address).toBe(302)
        expect(alias.headers().location, address).toBe(path)
        if (address === legacyAsset) {
          const metadata = await request.get(path)
          expect(metadata.status()).toBe(200)
          expect(sha256(await metadata.body())).toBe(digest)
        }
      }),
    )
  }
  const front = await request.get(`/front/${legacyAsset}?width=512`, { maxRedirects: 0 })
  expect(front.status()).toBe(302)
  expect(front.headers().location).toBe("/inventory/v3/images/owl.webp")
  const image = await request.get(front.headers().location)
  expect(await image.body()).toEqual(
    execFileSync("tar", [
      "-xOzf",
      "assets/published-inventory.tar.gz",
      "inventory/v3/images/owl.webp",
    ]),
  )
  expect((await request.get(`/back/${legacyAsset}`)).status()).toBe(404)
})

test("an existing coin URL still opens the existing coin sheet", async ({ page }, testInfo) => {
  const errors: string[] = []
  const coldIndex: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() !== "error") return
    const url = message.location().url
    const path = URL.canParse(url) ? new URL(url).pathname : ""
    if (
      message.text().includes("status of 503") &&
      ["/api/assets/1", "/api/inventory", "/api/events"].includes(path)
    )
      coldIndex.push(url)
    else errors.push(message.text())
  })
  await page.goto("/coins/01?lang=en")
  await expect(page).toHaveURL(/[?&]coin=01(?:&|$)/)
  const coin = page.getByRole("dialog", { name: "Theron Owl" })
  await expect(coin).toBeVisible()
  await expect
    .poll(() =>
      coin
        .locator(".coin-photo img")
        .evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0)),
    )
    .toBeGreaterThan(0)
  const path = testInfo.outputPath("existing-coin.png")
  await page.screenshot({ path })
  await testInfo.attach("Existing demo coin sheet", { path, contentType: "image/png" })
  if (coldIndex.length)
    await testInfo.attach("Existing index HTTP 503", {
      body: JSON.stringify(coldIndex),
      contentType: "application/json",
    })
  expect(errors).toEqual([])
})

test("address endpoints reject invalid addresses, widths and write methods", async ({
  request,
}) => {
  expect((await request.get("/metadata/abc")).status()).toBe(400)
  expect((await request.get(`/front/${legacyAsset}?width=513`)).status()).toBe(400)
  expect((await request.post(`/metadata/${legacyAsset}`)).status()).toBe(405)
})

test("physical JSON and image routes resolve against an isolated built Worker", async ({
  request,
  page,
}, testInfo) => {
  const worker = await startCatalogFixture("healthy")
  try {
    const { origin } = worker
    const url = `${origin}/metadata/${syntheticAsset}`
    const response = await request.get(url, { headers: { "X-Forwarded-Host": "example.net" } })
    expect(response.status()).toBe(200)
    expect(response.headers()["content-type"]).toContain("application/json")
    expect(response.headers()["cache-control"]).toContain("max-age=60")
    const etag = response.headers().etag
    const head = await request.head(url)
    expect(head.status()).toBe(200)
    expect(head.headers().etag).toBe(etag)
    expect((await head.body()).byteLength).toBe(0)
    expect((await request.get(url, { headers: { "If-None-Match": `W/${etag}` } })).status()).toBe(
      304,
    )
    const metadata = await response.json()
    const front = `${origin}/front/${syntheticAsset}`
    const back = `${origin}/back/${syntheticAsset}`
    const frontImage = origin + imagePath("mainnet", sha256(syntheticMedia["1024"]))
    const backImage = origin + imagePath("mainnet", sha256(syntheticMedia.back))
    expect(metadata.schema).toBe("luster.physical-coin")
    expect(metadata.schema_version).toBe(1)
    expect(metadata.name).toBe("Synthetic fixture coin")
    expect(metadata.image).toBe(frontImage)
    expect(metadata.properties.files).toEqual([
      { uri: frontImage, type: "image/webp" },
      { uri: backImage, type: "image/webp" },
    ])
    for (const [width, bytes] of Object.entries(syntheticMedia)) {
      const target = width === "back" ? `${back}?width=512` : `${front}?width=${width}`
      const alias = await request.get(target, { maxRedirects: 0 })
      expect(alias.status()).toBe(302)
      expect(alias.headers().location).toBe(imagePath("mainnet", sha256(bytes)))
      expect(alias.headers()["cache-control"]).toContain("max-age=60")
      const immutableUrl = origin + alias.headers().location
      const image = await request.get(immutableUrl)
      expect(image.headers()["content-type"]).toBe("image/webp")
      expect(image.headers()["cache-control"]).toContain("immutable")
      expect(await image.body()).toEqual(bytes)
      const head = await request.head(immutableUrl)
      expect(head.headers().etag).toBe(`"${sha256(bytes)}"`)
      expect((await head.body()).length).toBe(0)
      const cached = await request.get(immutableUrl, {
        headers: { "If-None-Match": head.headers().etag },
      })
      expect(cached.status()).toBe(304)
    }
    expect(await (await request.get(front)).body()).toEqual(syntheticMedia["1024"])
    expect(await (await request.get(back)).body()).toEqual(syntheticMedia.back)
    const frontOnlyJson = await (await request.get(`${origin}/metadata/${frontOnly}`)).json()
    expect(frontOnlyJson.properties.files).toHaveLength(1)
    for (const [path, code] of [
      [`/back/${frontOnly}`, "side_not_available"],
      [`/back/${unknownAsset}`, "asset_not_found"],
      [`/metadata/${legacyAsset}`, "asset_not_found"],
      [`/metadata/${syntheticAsset}.json`, "invalid_address"],
      [`/metadata/${syntheticAsset}/extra`, "route_not_found"],
      ["/coin-catalog/release.json", "route_not_found"],
      [imagePath("devnet", sha256(syntheticMedia.full)), "media_not_found"],
    ]) {
      const result = await request.get(origin + path)
      expect(result.status()).toBe(code === "invalid_address" ? 400 : 404)
      expect(result.headers()["cache-control"]).toBe("no-store")
      expect(await result.json()).toEqual({ code })
    }

    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text())
    })
    await page.goto(url)
    await expect(page).toHaveURL(url)
    await expect(page.locator("pre")).toContainText("Synthetic fixture coin")
    const jsonCapture = testInfo.outputPath("physical-metadata.png")
    await page.screenshot({ path: jsonCapture, clip: { x: 0, y: 0, width: 1350, height: 160 } })
    await testInfo.attach("Synthetic metadata JSON", {
      path: jsonCapture,
      contentType: "image/png",
    })
    await page.goto(metadata.image)
    await expect(page).toHaveURL(frontImage)
    await expect(page.locator("img")).toBeVisible()
    const frontCapture = testInfo.outputPath("physical-front.png")
    await page.screenshot({ path: frontCapture })
    await testInfo.attach("Synthetic front image", { path: frontCapture, contentType: "image/png" })
    expect(errors).toEqual([])
  } finally {
    await worker.close()
  }
})

test("If-None-Match treats quoted tags as whole values", async ({ request }) => {
  const worker = await startCatalogFixture("healthy")
  try {
    for (const path of [
      `/metadata/${syntheticAsset}`,
      imagePath("mainnet", sha256(syntheticMedia["1024"])),
    ]) {
      const url = worker.origin + path
      const current = await request.get(url)
      expect(current.status()).toBe(200)
      const etag = current.headers().etag
      const bytes = await current.body()
      const cases = [
        { value: '"a,*,b"', status: 200 },
        { value: '"other", *', status: 200 },
        { value: "W/*", status: 200 },
        { value: '"other,tag", "different"', status: 200 },
        { value: "*", status: 304 },
        { value: `"other,tag",\t${etag}`, status: 304 },
        { value: `"other,tag", , W/${etag},`, status: 304 },
      ]
      for (const { value, status } of cases) {
        const result = await request.get(url, { headers: { "If-None-Match": value } })
        expect(result.status(), `${path} with ${value}`).toBe(status)
        expect(result.headers().etag).toBe(etag)
        expect(await result.body()).toEqual(status === 304 ? Buffer.alloc(0) : bytes)
      }
    }
  } finally {
    await worker.close()
  }
})

test("a photo-only correction revalidates Core JSON and preserves old image URLs", async ({
  request,
}) => {
  const originalWorker = await startCatalogFixture("photo-original")
  const { origin } = originalWorker
  const url = `${origin}/metadata/${syntheticAsset}`
  const original = await (async () => {
    try {
      const response = await request.get(url)
      expect(response.status()).toBe(200)
      return { metadata: await response.json(), etag: response.headers().etag }
    } finally {
      await originalWorker.close()
    }
  })()
  const correctedWorker = await startCatalogFixture("photo-corrected", Number(new URL(origin).port))
  try {
    const response = await request.get(url, { headers: { "If-None-Match": original.etag } })
    expect(response.status()).toBe(200)
    expect(response.headers().etag).not.toBe(original.etag)
    const metadata = await response.json()
    const revisedFront = origin + imagePath("mainnet", sha256(correctedMedia.front))
    const revisedBack = origin + imagePath("mainnet", sha256(correctedMedia.back))
    expect(metadata).toEqual({
      ...original.metadata,
      image: revisedFront,
      properties: {
        ...original.metadata.properties,
        files: [
          { uri: revisedFront, type: "image/webp" },
          { uri: revisedBack, type: "image/webp" },
        ],
      },
    })
    expect(original.metadata.image).toBe(original.metadata.properties.files[0].uri)
    for (const [uri, bytes] of [
      [original.metadata.image, syntheticMedia["1024"]],
      [original.metadata.properties.files[1].uri, syntheticMedia.back],
      [revisedFront, correctedMedia.front],
      [revisedBack, correctedMedia.back],
    ] as const) {
      expect(uri).toBe(origin + imagePath("mainnet", sha256(bytes)))
      const image = await request.get(uri)
      expect(image.status()).toBe(200)
      expect(image.headers().etag).toBe(`"${sha256(bytes)}"`)
      expect(await image.body()).toEqual(bytes)
    }
  } finally {
    await correctedWorker.close()
  }
})

for (const mode of ["wrong-network", "missing-source", "missing-media"] as const) {
  test(`configured Worker returns a noncacheable 503 for ${mode}`, async ({ request }) => {
    const worker = await startCatalogFixture(mode)
    try {
      const url = `${worker.origin}/front/${syntheticAsset}`
      const response = await request.get(url, { maxRedirects: 0 })
      expect(response.status()).toBe(503)
      expect(response.headers()["cache-control"]).toBe("no-store")
      expect(response.headers().location).toBeUndefined()
      expect(await response.json()).toEqual({ code: "metadata_unavailable" })
    } finally {
      await worker.close()
    }
  })
}
