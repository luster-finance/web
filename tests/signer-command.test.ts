import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { signerCommand, signWithCommand } from "../e2e/signer-command"

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "signer-"))
  writeFileSync(
    join(dir, "fake.ts"),
    `const input = await Bun.stdin.text()
if (input === "cmVmdXNl") { console.error("amount"); process.exit(1) }
if (input === "bG91ZA==") { console.error("failed at /secret/key.json"); process.exit(1) }
if (input === "ZW1wdHk=") process.exit(0)
console.log(btoa("signed:" + atob(input)))`,
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const fake = () => ({ cwd: dir, command: [process.execPath, "fake.ts"] })
const refusal = (call: Promise<unknown>) => call.then(String, (error: Error) => error.message)

test("one transaction goes in and the signed one comes back", async () => {
  expect(atob(await signWithCommand(fake(), btoa("transaction")))).toBe("signed:transaction")
})

test("a refusal passes on its kind and nothing else the program printed", async () => {
  expect(await refusal(signWithCommand(fake(), btoa("refuse")))).toBe("The signer refused: amount")
  expect(await refusal(signWithCommand(fake(), btoa("loud")))).toBe("The signer refused: unknown")
  expect(await refusal(signWithCommand(fake(), btoa("empty")))).toBe(
    "The signer returned no transaction",
  )
  const missing = { cwd: dir, command: ["/no/such/program"] }
  expect(await refusal(signWithCommand(missing, "AA=="))).toBe("The signer refused: unknown")
})

test("the setting names both the folder and the program", () => {
  expect(signerCommand(JSON.stringify(fake()))).toEqual(fake())
  for (const setting of ["{}", '{"cwd":"/"}', '{"cwd":"/","command":[]}'])
    expect(() => signerCommand(setting)).toThrow("DRAW_SIGNER")
})
