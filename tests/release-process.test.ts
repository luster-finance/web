import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { heavyCommand } from "../scripts/release/process"

test("the heavy wrapper's execution timeout starts after its queue", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-release-wrapper-"))
  const wrapper = join(root, "heavy")
  const previous = process.env.LUSTER_RELEASE_HEAVY
  writeFileSync(wrapper, '#!/bin/sh\n/bin/sleep 0.65\nexec "$@"\n', { mode: 0o700 })
  process.env.LUSTER_RELEASE_HEAVY = wrapper
  try {
    expect(await heavyCommand("fixture", ["/bin/echo", "ran"], { timeout: 350 })).toEndWith("ran\n")
    expect(
      await heavyCommand("fixture", ["/bin/sleep", "1.5"], { timeout: 350 }).catch(
        (error: unknown) => error,
      ),
    ).toMatchObject({ message: expect.stringContaining("実行時間の上限") })
  } finally {
    if (previous === undefined) delete process.env.LUSTER_RELEASE_HEAVY
    else process.env.LUSTER_RELEASE_HEAVY = previous
    rmSync(root, { recursive: true, force: true })
  }
})
