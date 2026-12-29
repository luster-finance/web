import { dlopen, FFIType } from "bun:ffi"

import { ReleaseError } from "./process"

export const bridgeDeadline = 300_000
export const roundTimeout = 20_000

const mac = process.platform === "darwin"
const { symbols } = dlopen(mac ? "libSystem.B.dylib" : "libc.so.6", {
  clock_gettime: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
})
const clockContinuous = mac ? 6 : 7 // CLOCK_MONOTONIC on macOS, CLOCK_BOOTTIME on Linux.

/** All local processes share this clock, which also advances during system sleep. */
export function monotonicMs() {
  const timespec = new BigInt64Array(2)
  if (symbols.clock_gettime(clockContinuous, timespec) !== 0)
    throw new ReleaseError("公開用の単調時計を読み取れません。")
  return Number(timespec[0]) * 1_000 + Number(timespec[1]) / 1_000_000
}

export class TrafficWriteNotStarted extends ReleaseError {
  constructor() {
    super("bridgeの観測結果が有効な間にnextへの切り替えを始められませんでした。")
  }
}

export function requireTrafficDeadline(deadline: number) {
  if (!Number.isFinite(deadline) || monotonicMs() >= deadline) throw new TrafficWriteNotStarted()
}
