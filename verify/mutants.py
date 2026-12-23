"""Takes one part of pressEnd away at a time, and checks that exactly the tests for that part notice.
Usage: mutants.py <checkout of the fix> <playwright project>"""
import json, os, re, subprocess, sys, time, urllib.request

root, project = sys.argv[1:]
path = os.path.join(root, "src/edition/sheet.ts")
source = open(path).read()
env = dict(os.environ, CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH="scripts/design-review/wrangler.pack.jsonc")
KEEPS = "keeps the sheet through"
LIST = '["pointerup", "pointercancel", "dragstart", "contextmenu", "blur"]'
# name: text to take out, what to put there, the tests that must fail
MUTANTS = {
    "nothing": (LIST, LIST, None),
    # A tap that closed the sheet never ends either, so on a phone nothing lets the sheet go.
    "pointerup": (LIST, LIST.replace('"pointerup", ', ""), "when released|click|" + KEEPS),
    "the end of the wait for a finger's click": ("setTimeout(resolve, 300)", "setTimeout(() => {}, 300)", "click never"),
    "the wait for a finger's click": ('pointerType === "mouse") {', "pointerType) {", "until a finger's click"),
    **{
        type: (LIST, LIST.replace(f', "{type}"', ""), f"lets the sheet go on {type}$")
        for type in ["pointercancel", "dragstart", "contextmenu", "blur"]
    },
    "the check of the blur's target": ('if (event.type === "blur" && event.target !== window) return\n', "", KEEPS),
    "the check of the pointer": ("(event as PointerEvent).pointerId !== pointerId", "false", KEEPS),
}


def titles(suite):
    for spec in suite.get("specs", []):
        yield spec["title"], spec["ok"]
    for child in suite.get("suites", []):
        yield from titles(child)


wrong = 0
for number, (name, (old, new, expected)) in enumerate(MUTANTS.items()):
    assert source.count(old) == 1, name
    assert name == "nothing" or old != new, name
    open(path, "w").write(source.replace(old, new))
    subprocess.run(["bunx", "vite", "build", "--mode", "design-review"], cwd=root, env=env, check=True, stdout=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{5190 + number}"
    server = subprocess.Popen(
        ["node", "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", str(5190 + number), "--strictPort"],
        cwd=root, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(url + "/design-review").read()
                break
            except OSError:
                time.sleep(0.5)
        else:
            raise SystemExit(f"{name}: the server did not start")
        run = subprocess.run(
            ["bunx", "playwright", "test", "sheet-focus.spec.ts", f"--project={project}", "--grep", "outlasts Add SOL",
             "--retries=0", "--reporter=json", "--trace=off"],
            cwd=root, env=dict(env, BASE_URL=url, DESIGN_REVIEW_URL=url), capture_output=True, text=True,
        )
    finally:
        server.terminate()
        server.wait()
    result = dict(pair for suite in json.loads(run.stdout)["suites"] for pair in titles(suite))
    failed = {title for title, ok in result.items() if not ok}
    meant = {title for title in result if expected and re.search(expected, title)}
    right = len(result) == 10 and failed >= meant and (not failed if name == "nothing" else bool(meant))
    wrong += not right
    print(f"MUTANT {project}, without {name}: {'as meant' if right else 'WRONG'}, {len(result)} tests, {len(failed)} failed, {len(meant)} of them meant to", flush=True)
    for title, ok in result.items():
        print("   ", "pass" if ok else "FAIL", title.removeprefix("design review a press that outlasts Add SOL's exit "), flush=True)
open(path, "w").write(source)
sys.exit(bool(wrong))
