import { asset } from "../inventory/metadata"

export function coinName(serial: number) {
  const { mint, designName } = asset(serial)
  return `${mint} ${designName}`
}
