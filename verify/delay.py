# Copies a spec over e2e/opening.spec.ts and holds every opening for 5 s of real time.
import sys

text = open(sys.argv[1]).read()
before = '  return (await opening(page).getAttribute("data-opening-id"))!\n'
assert text.count(before) == 1
after = """  const id = (await opening(page).getAttribute("data-opening-id"))!
  await new Promise((resolve) => setTimeout(resolve, 5000))
  return id
"""
open("e2e/opening.spec.ts", "w").write(text.replace(before, after))
