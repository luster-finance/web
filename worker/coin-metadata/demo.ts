import manifest from "../../docs/inventory-metadata.csv?raw"
import { asset } from "../../src/inventory/metadata"

export const demoByAddress = new Map(
  manifest
    .trim()
    .split("\n")
    .slice(1)
    .map((row) => {
      const [serial, address] = row.split(",")
      // Both the manifest's Devnet digest and finalized accounts identify the original publication.
      const path = `/inventory/v3/${serial.padStart(2, "0")}.json`
      const front = `/inventory/v3/images/${asset(Number(serial)).image}`
      return [address, { path, front }]
    }),
)
