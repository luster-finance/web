"""usage: join.py <raw> <out>: judges every clip, and puts release and fix side by side, cut at the press"""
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
    r = {"name": c["name"], "frames": len(F), "max": max(f["dark"] for f in F), "end": F[-1]["dark"]}
    names = lambda f: [x.rsplit(":", 1)[0].replace("(closing)", "") for x in f["sheets"]]
    first = names(F[0])[0]
    opened = next((i for i, f in enumerate(F) if i and any(n != first for n in names(f))), None)
    gone = next((i for i, f in enumerate(F) if not f["sheets"]), None)
    r["cleared"] = gone is not None
    if gone is not None:
        r["label when the result had gone"] = F[gone]["label"]; r["button in view"] = F[gone]["seen"]
    if opened is None: return {**r, "opened": None}
    r["opened"] = F[opened]["ms"]; r["dark before"] = F[opened - 1]["dark"]
    steps = [(round(b["dark"] - a["dark"], 3), round(b["ms"] - a["ms"], 1), round(b["ms"])) for a, b in zip(F[opened - 1:], F[opened:])]
    r["biggest rise (step, gap ms, at)"] = max(steps); r["biggest fall"] = min(steps)
    r["frames until 0.43"] = sum(f["dark"] < .43 for f in F[opened:])
    back = next((f["ms"] for f in F[opened:] if f["dark"] >= .43), None)
    r["ms until 0.43"] = back and round(back - F[opened]["ms"], 1)
    return r

for c in clips: c["seen"] = press(c)
with open(OUT + "judged.jsonl", "w") as f:
    for c in clips:
        r = judge(c); f.write(json.dumps(r, ensure_ascii=False) + "\n"); print("JUDGED", json.dumps(r, ensure_ascii=False))
pairs = {}
for c in clips: pairs.setdefault(c["name"].rsplit("-", 1)[0], {})[c["side"]] = c
for name, p in pairs.items():
    if len(p) < 2: print("NO PAIR", name); continue
    wide = "-pc-" in name; inputs = []
    for side in ("before", "after"):
        c = p[side]; inputs += ["-ss", f"{max(0, c['seen'] - .4):.3f}", "-t", f"{c['span'] / 1000 + .6:.3f}", "-i", RAW + c["name"] + ".webm"]
    inputs += ["-loop", "1", "-framerate", "25", "-i", RAW + ("header-wide.png" if wide else "header-phone.png")]
    small = "scale=900:-2," if wide else ""
    ffmpeg(*inputs, "-filter_complex", f"[0:v]{small}setsar=1,pad=iw+20:ih:0:0:white[a];[1:v]{small}setsar=1[b];[a][b]hstack=inputs=2:shortest=1[pair];[2:v]setsar=1[head];[head][pair]vstack=inputs=2:shortest=1,format=yuv420p", "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", OUT + name + ".mp4")
    if name.endswith("-quarter-1"):
        # One picture every 160 ms of the quarter-speed video: 40 ms at the normal speed.
        ffmpeg("-i", OUT + name + ".mp4", "-vf", f"fps=6.25,scale={640 if wide else 330}:-2,tile={'4x7' if wide else '8x4'}:padding=8:color=white", "-frames:v", "1", OUT + name + ".png")
print("STOPPED", data["stopped"])
