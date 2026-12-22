"""Takes the early reading of coin pages away from Gacha and leaves it on Market."""
p = "src/edition/coin-grid.ts"
s = open(p).read()
old = "  if (catalog && signal) prefetchVisibleCoins(catalog, signal)\n"
assert s.count(old) == 1
open(p, "w").write(s.replace(old, "  if (market && catalog && signal) prefetchVisibleCoins(catalog, signal)\n"))
