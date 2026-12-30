import { expect, test } from "bun:test"

import { rpcConfigCompatibility } from "../worker/v3/rpc-config"

test.each([
  ["a single HTTPS candidate", "https://primary.example", "はい"],
  [
    "the same comma separation and trimming as the client",
    [" , https://primary.example/rpc ", "https://fixture.quiknode.pro/fixture%2Dtoken/, "],
    "はい",
  ],
  ["a missing input", undefined, "未評価"],
  ["an empty input", "", "いいえ"],
  ["an empty candidate list", [" , ", ""], "いいえ"],
  ["a malformed candidate", "malformed-fixture", "いいえ"],
  ["a non-HTTPS candidate", "http://secondary.example", "いいえ"],
  [
    "a later incompatible candidate",
    "https://primary.example,https://secondary.example/rpc?fixture=value",
    "いいえ",
  ],
  ["a path normalized by the URL parser", "https://primary.example/a/../rpc", "いいえ"],
  ["a token that cannot be decoded", "https://fixture.quiknode.pro/fixture%ZZ", "いいえ"],
  ["a token outside the header format", "https://fixture.quiknode.pro/fixture%20token", "いいえ"],
] as const)("%s gives only the aggregate verdict", (_name, input, verdict) => {
  expect(rpcConfigCompatibility(input)).toBe(verdict)
})
