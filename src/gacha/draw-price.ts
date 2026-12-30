import setting from "./draw-price.json" with { type: "json" }

/**
 * The fixed price of one draw in lamports. The page shows it and the Worker signs it, both through this function.
 * Null when the setting is missing or invalid: show no price and sign no quote.
 */
export function drawPrice(): number | null {
  const lamports: unknown = setting.lamports
  return Number.isSafeInteger(lamports) && Number(lamports) > 0 ? Number(lamports) : null
}
