import { spawn } from "node:child_process"

/**
 * An outside program that signs for the test buyer, so no test ever reads a key. `DRAW_SIGNER` holds both parts as
 * JSON: `{"cwd": "...", "command": ["program", "argument", ...]}`.
 */
export type SignerCommand = { cwd: string; command: string[] }

export function signerCommand(setting: string): SignerCommand {
  const { cwd, command }: Partial<SignerCommand> = JSON.parse(setting)
  if (typeof cwd !== "string" || !Array.isArray(command) || !command.length)
    throw new Error("DRAW_SIGNER needs a cwd and a command")
  return { cwd, command }
}

/**
 * Hands over one unsigned transaction in base64 and returns the signed one. A refusal carries only the kind the
 * program names, never its location or its other output.
 */
export async function signWithCommand({ cwd, command }: SignerCommand, unsigned: string) {
  const [program, ...args] = command
  const child = spawn(program!, args, { cwd, stdio: ["pipe", "pipe", "pipe"] })
  const text = { stdout: "", stderr: "" }
  for (const name of ["stdout", "stderr"] as const)
    child[name].setEncoding("utf8").on("data", (part: string) => (text[name] += part))
  child.stdin.on("error", () => {}) // A program that refuses early closes its input.
  child.stdin.end(unsigned)
  const code = await new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(null))
    child.on("close", resolve)
  })
  if (code !== 0) {
    const kind = /^[a-z-]{1,40}$/.exec(text.stderr.trim())?.[0] ?? "unknown"
    throw new Error("The signer refused: " + kind)
  }
  const signed = text.stdout.trim()
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signed)) throw new Error("The signer returned no transaction")
  return signed
}
