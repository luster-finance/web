import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { localStore, type ReleaseRecord } from "../scripts/release/store"

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`

test("archive cleanup preserves the active rollout, ten recent releases and pending recovery", () => {
  const root = mkdtempSync(join(tmpdir(), "luster-release-retention-"))
  const archives = join(root, "versions")
  const expected = new Set<string>()
  try {
    const store = localStore(root)
    function record(number: number, result: ReleaseRecord["result"], keep: boolean) {
      const startedAt = new Date(number * 1_000).toISOString()
      const data: ReleaseRecord = {
        id: `web-${"a".repeat(12)}-${id(number)}`,
        sha: "a".repeat(40),
        url: "https://fixture.invalid",
        previous: id(number * 10),
        versions: {
          bridge: id(number * 10 + 1),
          next: id(number * 10 + 2),
          stop: id(number * 10 + 3),
        },
        observers: [],
        pages: [],
        startedAt,
        completedAt: startedAt,
        mergedAt: null,
        result,
        steps: {},
      }
      store.save(data)
      for (const version of [data.previous, ...Object.values(data.versions)]) {
        mkdirSync(join(archives, version))
        if (keep) expected.add(version)
      }
      return data
    }
    const active = record(1, "restored", true)
    const old = record(2, "released", false)
    for (let number = 3; number <= 11; number++) record(number, "released", true)
    const recent = record(12, "released", true)
    const pending = record(13, "switching", true)
    const removable = store.prune([active.versions.bridge!], recent.id)
    expect(new Set(readdirSync(archives))).toEqual(expected)
    expect(removable).toContain(store.runDirectory(old.id))
    expect(removable).not.toContain(store.runDirectory(pending.id))
    expect(readdirSync(join(root, "runs"))).toHaveLength(13)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
