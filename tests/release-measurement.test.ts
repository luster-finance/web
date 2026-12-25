import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  addMeasurement,
  config,
  configPath,
  stageDist,
  verifyMeasurement,
  type WorkerConfig,
} from "../scripts/release/artifacts"
import { stages } from "../scripts/release/process"

const vars = {
  GA4_MEASUREMENT_ID: "G-ABCDEFGHIJ",
  GA4_FRAME_ORIGIN: "https://frame.example.invalid",
}
const settings: WorkerConfig = {
  name: "luster-testnet",
  main: "index.js",
  workers_dev: false,
  preview_urls: false,
  compatibility_date: "2026-01-01",
  vars: { ...vars, QUOTE_BUYERS: "*" },
}
let rollout: string
const write = (stage: string, value: WorkerConfig) =>
  writeFileSync(configPath(stageDist(rollout, stage)), JSON.stringify(value))

beforeEach(() => {
  rollout = mkdtempSync(join(tmpdir(), "luster-release-measurement-"))
  for (const stage of stages) {
    mkdirSync(join(stageDist(rollout, stage), "server"), { recursive: true })
    write(stage, settings)
  }
})
afterEach(() => rmSync(rollout, { recursive: true, force: true }))

const failure = (action: () => void) => {
  try {
    action()
  } catch (error) {
    return (error as Error).message
  }
  return undefined
}

test("all three versions pass with both values", () => {
  expect(failure(() => verifyMeasurement(rollout, settings))).toBeUndefined()
})

for (const stage of stages) {
  for (const name of ["GA4_MEASUREMENT_ID", "GA4_FRAME_ORIGIN"]) {
    test.each([
      ["absent", undefined],
      ["empty", ""],
      ["blank", " \n"],
      ["different", "G-ZZZZZZZZZZ"],
    ])(`${stage} fails when ${name} is %s`, (kind, value) => {
      write(stage, { ...settings, vars: { ...settings.vars, [name]: value } })
      const message = failure(() => verifyMeasurement(rollout, settings))
      expect(message).toContain(stage)
      if (kind !== "different") expect(message).toContain(name)
    })
  }
}

test("a bridge built from a version without the values receives those of next", () => {
  write("bridge", { ...settings, main: "static-bridge.js", vars: { QUOTE_BUYERS: "old" } })
  addMeasurement(rollout)
  const path = configPath(stageDist(rollout, "bridge"))
  expect(config(path)).toEqual({
    ...settings,
    main: "static-bridge.js",
    vars: { QUOTE_BUYERS: "old", ...vars },
  })
  expect(readFileSync(path, "utf8")).toEndWith("\n")
})
