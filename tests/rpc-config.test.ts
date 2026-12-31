import { expect, mock, test } from "bun:test"

import { rpcClient } from "../worker/v3/indexer"

test.each([
  ["base address", "https://primary.example", "https://primary.example", null],
  ["service path", "https://primary.example/public", "https://primary.example/public", null],
  [
    "configured provider",
    " , https://fixture.quiknode.pro/fixture%2Dtoken/, ",
    "https://fixture.quiknode.pro/",
    "fixture-token",
  ],
] as const)("connects using the %s configuration", async (_name, input, url, token) => {
  const request = mock(async (_url: string, _init: RequestInit) => Response.json({ result: 42 }))
  expect(await rpcClient(input, request).call("getSlot", [])).toBe(42)
  expect(request).toHaveBeenCalledTimes(1)
  const [[target, init]] = request.mock.calls
  expect(target).toBe(url)
  expect(new Headers(init.headers).get("x-token")).toBe(token)
  expect(init.redirect).toBe("error")
})

test.each([
  ["a", ""],
  ["b", [" , ", ""]],
  ["c", "malformed-fixture"],
  ["d", "http://secondary.example"],
  ["e", "https://secondary.example/rpc?fixture=value"],
  ["f", "https://primary.example/a/../rpc"],
  ["g", "https://fixture.quiknode.pro/fixture%ZZ"],
  ["h", "https://fixture.quiknode.pro/fixture%20token"],
] satisfies [string, string | string[]][])(
  "returns an unavailable service for configuration example %s",
  async (_name, input) => {
    const request = mock(async () => Response.json({ result: 42 }))
    const result = await rpcClient(input, request)
      .call("getSlot", [])
      .catch((error: unknown) => error)
    expect(result).toBeInstanceOf(Error)
    expect(request).not.toHaveBeenCalled()
  },
)
