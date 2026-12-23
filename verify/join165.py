"""usage: join.py <raw> <out>: judges every clip, and puts the same moves side by side
quick: release, #100 before, this head and an ordinary opening, lined up on the frame where Add SOL opens. late: release and this head, on the press."""
import json, os, re, subprocess, sys
RAW, OUT = (p.rstrip("/") + "/" for p in sys.argv[1:3])
os.makedirs(OUT, exist_ok=True)
data = json.load(open(RAW + "record.json")); clips = data["rows"]

def ffmpeg(*a):
    return subprocess.run(["ffmpeg", "-y", "-v", "error", *a], check=True, capture_output=True, text=True).stdout

def press(c):
    text = ffmpeg("-i", RAW + c["name"] + ".webm", "-vf", "crop=6:6:1:1,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-")
    seen = list(zip(map(float, re.findall(r"pts_time:([\d.]+)", text)), map(float, re.findall(r"YAVG=([\d.]+)", text))))
    black = next((i for i, (_, v) in enumerate(seen) if v < 45), None)
    white = next((t for t, v in seen[black:] if v > 75), None) if black is not None else None
    if white is None: print("NO MARK", c["name"])
    return c["clock"] if white is None else white

def judge(c):
    F = c["frames"]
    names = lambda f: [x.rsplit(":", 1)[0].replace("(closing)", "") for x in f["sheets"]]
    first = names(F[0])[0] if c["answer"] != "ordinary" else None
    r = {"name": c["name"], "frames": len(F), "max": max(f["dark"] for f in F), "end": F[-1]["dark"]}
    if first:
        gone = next((i for i, f in enumerate(F) if not f["sheets"]), None)
        r["cleared"] = gone is not None
        if gone is not None: r["label when gone"] = F[gone]["label"]; r["button in view"] = F[gone]["seen"]
    opened = next((i for i, f in enumerate(F) if any(n != first for n in names(f))), None)
    if opened is None: return {**r, "opened": None}
    before = F[opened - 1] if opened else {"ms": 0, "dark": 0}
    r["opened"] = c["opened"] = F[opened]["ms"]; r["two sheets"] = len(F[opened]["sheets"]) == 2; r["dark before"] = before["dark"]
    S = [(round(b["dark"] - a["dark"], 3), round(b["ms"] - a["ms"], 1), round(b["ms"] - F[opened]["ms"])) for a, b in zip([before] + F[opened:], F[opened:])]
    r["rise"] = max(S); r["rise in one 60 Hz frame"] = max((s for s in S if s[1] <= 21), default=None); r["fall"] = min(S)
    r["first frames"] = [[round(f["ms"] - F[opened]["ms"]), f["dark"]] for f in F[opened:opened + 9]]
    back = next((f["ms"] for f in F[opened:] if f["dark"] >= .43), None)
    r["ms until 0.43"] = back and round(back - F[opened]["ms"], 1)
    return r

for c in clips: c["seen"] = press(c)
with open(OUT + "judged.jsonl", "w") as f:
    for c in clips:
        r = judge(c); f.write(json.dumps(r, ensure_ascii=False) + "\n"); print("JUDGED", json.dumps(r, ensure_ascii=False))
by = {c["name"]: c for c in clips}
for c in clips:
    if c["side"] != "after" or c["answer"] == "ordinary": continue
    base = c["name"][:-len("-after")]; row = [by.get(base + "-before"), c]
    if c["answer"] == "quick": row.insert(1, by.get(base + "-now"))
    if c["answer"] == "quick": row.append(by.get(base.replace("-quick-", "-ordinary-") + "-after"))
    if None in row or any("opened" not in x for x in row): print("NO ROW", base); continue
    wide = c["size"] == "pc"; inputs = []; lead = .5 if c["answer"] == "quick" else .4
    length = (.7 + .5 / c["rate"]) if c["answer"] == "quick" else c["span"] / 1000 + .5
    for x in row:
        at = x["seen"] + (x["opened"] / 1000 if c["answer"] == "quick" else 0)
        inputs += ["-ss", f"{max(0, at - lead):.3f}", "-t", f"{length:.3f}", "-i", RAW + x["name"] + ".webm"]
    n = len(row); inputs += ["-loop", "1", "-framerate", "25", "-i", RAW + f"header-{c['size']}-{n}.png"]
    size = "scale=640:-2," if wide else ""
    parts = "".join(f"[{i}:v]{size}setsar=1" + (",pad=iw+20:ih:0:0:white" if i < n - 1 else "") + f"[v{i}];" for i in range(n))
    ffmpeg(*inputs, "-filter_complex", parts + "".join(f"[v{i}]" for i in range(n)) + f"hstack=inputs={n}:shortest=1[row];[{n}:v]setsar=1[head];[head][row]vstack=inputs=2:shortest=1,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", OUT + base + ".mp4")
print("STOPPED", data["stopped"])
