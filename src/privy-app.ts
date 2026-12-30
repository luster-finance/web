export function privyAppId(origin: string): string {
  return origin === "https://testnet.luster.finance"
    ? "cmxg0cqis00lw0gjtz1oy8b28"
    : "cmy8ch4rg01tr0gi3skg7ozay"
}
