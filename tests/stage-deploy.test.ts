import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { stageDeploy } from "../scripts/stage-deploy"

const release = "d24b8d22-23c8-4bf5-bdbe-9c823ebebaa0"

function build(root: string, name: string, filename: string) {
  const dist = join(root, "dist")
  const chunks = join(dist, "client/_next/static/chunks")
  const server = join(dist, "server")
  mkdirSync(chunks, { recursive: true })
  mkdirSync(server, { recursive: true })
  writeFileSync(join(chunks, filename), name)
  writeFileSync(join(chunks, "shared00.js"), "shared")
  writeFileSync(join(dist, "client/metadata.json"), name)
  writeFileSync(join(server, "index.js"), name)
  writeFileSync(
    join(server, "wrangler.json"),
    JSON.stringify({
      name: "luster-testnet",
      main: "index.js",
      assets: { directory: "../client" },
    }),
  )
  const maps = join(root, ".wrangler/client-errors")
  mkdirSync(join(maps, release), { recursive: true })
  writeFileSync(join(maps, "build.json"), JSON.stringify({ release }))
  writeFileSync(join(maps, release, filename + ".map"), "private")
  return dist
}

test("both stages serve both builds' chunks and keep their own Worker and public files", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-stage-"))
  try {
    const previous = build(join(root, "previous"), "old", "old00000.js")
    const nextBuild = join(root, "candidate")
    build(nextBuild, "new", "new00000.js")
    const rollout = join(root, "rollout")
    expect(stageDeploy(previous, nextBuild, rollout)).toEqual({ previous: 2, next: 2, union: 3 })
    for (const [stage, name] of [
      ["bridge", "old"],
      ["next", "new"],
    ]) {
      const dist = join(rollout, stage, "dist")
      expect(await Bun.file(join(dist, "server/index.js")).text()).toBe(name)
      expect(await Bun.file(join(dist, "client/metadata.json")).text()).toBe(name)
      for (const [file, content] of [
        ["old00000.js", "old"],
        ["new00000.js", "new"],
        ["shared00.js", "shared"],
      ])
        expect(await Bun.file(join(dist, "client/_next/static/chunks", file)).text()).toBe(content)
    }
    expect(
      await Bun.file(
        join(rollout, "next/.wrangler/client-errors", release, "new00000.js.map"),
      ).text(),
    ).toBe("private")
    expect(() => stageDeploy(previous, nextBuild, rollout)).toThrow("Rollout already exists")
    expect(stageDeploy(join(rollout, "bridge/dist"), nextBuild, join(root, "repeat")).union).toBe(3)
    expect(await Bun.file(join(previous, "client/_next/static/chunks/new00000.js")).exists()).toBe(
      false,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("a same-URL collision leaves no deployable output", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-stage-"))
  try {
    const previous = build(join(root, "previous"), "old", "collides.js")
    const nextBuild = join(root, "candidate")
    build(nextBuild, "new", "collides.js")
    const rollout = join(root, "rollout")
    expect(() => stageDeploy(previous, nextBuild, rollout)).toThrow(
      "Different content at /_next/static/chunks/collides.js",
    )
    expect(await Bun.file(join(rollout, "bridge/dist/server/index.js")).exists()).toBe(false)
    writeFileSync(join(nextBuild, "dist/client/_next/static/chunks/collides.js"), "old")
    expect(stageDeploy(previous, nextBuild, rollout).union).toBe(2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("the recorded sound reaches both stages, and any other unknown file stops the rollout", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-stage-"))
  try {
    const previous = build(join(root, "previous"), "old", "old00000.js")
    const nextBuild = join(root, "candidate")
    const files = join(build(nextBuild, "new", "new00000.js"), "client/_next/static")
    mkdirSync(join(files, "media"))
    const sound = "media/recorded.Df9qf4zN.m4a"
    writeFileSync(join(files, sound), "sound")
    const rollout = join(root, "rollout")
    expect(stageDeploy(previous, nextBuild, rollout)).toEqual({ previous: 2, next: 3, union: 4 })
    for (const stage of ["bridge", "next"])
      expect(await Bun.file(join(rollout, stage, "dist/client/_next/static", sound)).text()).toBe(
        "sound",
      )

    for (const name of [
      "media/recorded.m4a",
      "media/recorded.Df9qf4zN.mp3",
      "chunks/recorded.Df9qf4zN.m4a",
    ]) {
      writeFileSync(join(files, name), "unknown")
      expect(() => stageDeploy(previous, nextBuild, join(root, "stopped"))).toThrow(
        `Unexpected build asset: ${join(root, "stopped")}`,
      )
      expect(await Bun.file(join(root, "stopped/assets.json")).exists()).toBe(false)
      rmSync(join(files, name))
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
