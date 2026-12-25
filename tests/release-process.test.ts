import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { command, heavyCommand } from "../scripts/release/process"

test.each([
  ["passes output through", '#!/bin/sh\n/bin/sleep 0.65\nexec "$@"\n'],
  [
    "prints the output at the end",
    '#!/bin/sh\n/bin/sleep 0.65\nout=$("$@") || exit\necho queued\nprintf "%s\\n" "$out"\n',
  ],
])("the execution timeout starts after the queue of a wrapper that %s", async (_name, source) => {
  const root = mkdtempSync(join(tmpdir(), "luster-release-wrapper-"))
  const wrapper = join(root, "heavy")
  const previous = process.env.LUSTER_RELEASE_HEAVY
  writeFileSync(wrapper, source, { mode: 0o700 })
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

test("a timed out process returns failure even if a descendant has not closed stdout", async () => {
  const root = mkdtempSync(join(tmpdir(), "luster-release-process-"))
  const pidFile = join(root, "descendant.pid")
  const script = `
    const { spawn } = require("node:child_process");
    const { writeFileSync } = require("node:fs");
    const tail = spawn("/bin/sleep", ["30"], { detached: true, stdio: ["ignore", 1, 2] });
    writeFileSync(process.env.FIXTURE_PID, String(tail.pid));
    tail.unref();
    setTimeout(() => {}, 30_000);
  `
  try {
    const result = await command("fixture", [process.execPath, "-e", script], {
      env: { FIXTURE_PID: pidFile },
      timeout: 1_000,
    }).catch((error: unknown) => error)
    expect(result).toMatchObject({ message: expect.stringContaining("実行時間の上限") })
    expect(existsSync(pidFile)).toBe(true)
  } finally {
    try {
      if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, "utf8")), "SIGTERM")
    } catch {
      // The fixture process may already have exited.
    }
    rmSync(root, { recursive: true, force: true })
  }
}, 17_000)
