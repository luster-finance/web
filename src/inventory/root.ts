/** SHA-256 commitment to the 100 serials, asset addresses and published metadata bytes. */
export const inventoryRoot = "a1b2bba4e48d203ed94e9534018da410501077ae10fa2256297b530e0e193f4c"
export function requireInventoryRoot(root: ArrayLike<number>) {
  if (Array.from(root, (byte) => byte.toString(16).padStart(2, "0")).join("") !== inventoryRoot)
    throw new Error("This pool does not match the published coin inventory.")
}
