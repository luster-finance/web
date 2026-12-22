import re, sys
def swap(path, old, new, n=1):
    text = open(path).read()
    assert text.count(old) == n, (path, old, text.count(old))
    open(path, "w").write(text.replace(old, new))
css = "src/style.css"
kind = sys.argv[1]
if kind == "stuck":
    for x in "ab":
        swap(css, f"animation: route-enter-{x} 120ms var(--ease-out) }}", f"animation: route-enter-{x} 120ms var(--ease-out) forwards }}")
        swap(css, f"@keyframes route-enter-{x} {{ from {{ opacity: .4 }} }}", f"@keyframes route-enter-{x} {{ from {{ opacity: .4 }} to {{ opacity: .9 }} }}")
elif kind == "dims":
    for x in "ab":
        swap(css, f"@keyframes route-enter-{x} {{ from {{ opacity: .4 }} }}", f"@keyframes route-enter-{x} {{ from {{ opacity: .4 }} 40% {{ opacity: 1 }} 75% {{ opacity: .5 }} }}")
elif kind == "still":
    for x in "ab":
        swap(css, f"#content[data-route-enter={x}] {{ animation: route-enter-{x} 120ms var(--ease-out) }}", f"#content[data-route-enter={x}] {{ }}")
elif kind == "slow":
    swap("src/edition/pack-opening/effects.ts", "common: { hold: 600,", "common: { hold: 5600,")
elif kind == "closes":
    swap("src/edition/pack-opening/opening.ts", '["Escape", "Enter", " "].includes(event.key)', '["Enter", " "].includes(event.key)')
elif kind == "endless":
    for x in "ab":
        swap(css, f"animation: route-enter-{x} 120ms var(--ease-out) }}", f"animation: route-enter-{x} 120ms var(--ease-out) infinite }}")
elif kind == "never":
    swap("src/edition/pack-opening/opening.ts", 'setPhase("handoff")', 'await new Promise(() => {})')
elif kind == "blocks":
    swap("src/edition/pack-opening/opening.ts", 'setPhase("handoff")', 'for (const until = performance.now() + 7000; performance.now() < until; );\n    setPhase("handoff")')
