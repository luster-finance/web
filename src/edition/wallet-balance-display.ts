export function solAmount(lamports: number | null) {
  if (lamports === null) return "— SOL"
  const whole = Math.floor(lamports / 1e9).toLocaleString("en-US")
  const fraction = String(lamports % 1e9)
    .padStart(9, "0")
    .replace(/0+$/, "")
  return (fraction ? whole + "." + fraction : whole) + " SOL"
}

export const solBalance = (lamports: number | null) =>
  lamports === null ? "— SOL" : (lamports / 1e9).toFixed(4) + " SOL"
