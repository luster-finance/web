"""usage: join.py <dir with record.json and .webm> <out>
Puts before and after side by side, and writes the frame intervals and the darkness of every painted frame."""
import json
import os
import re
import statistics
import subprocess
import sys

D, OUT = sys.argv[1].rstrip("/") + "/", sys.argv[2].rstrip("/") + "/"
os.makedirs(OUT, exist_ok=True)
record = json.load(open(D + "record.json"))
clips = [row for row in record["rows"] if "frames" in row]
RATES = ((1, "normal", "通常"), (0.25, "slow", "4分の1"))
MOVES = (("through", "アカウントからAdd SOLへ"), ("dismissed", "移る途中で閉じる"), ("again", "結果からAdd SOLへ、SP 390"), ("again-wide", "結果からAdd SOLへ、PC 1440"))
SIDES = (("before", "修正前"), ("after", "修正後"))
BROWSERS = (("chromium", "Chromium"), ("webkit", "WebKit"))


def video_frames(path, start, length):
    """The times of the video frames in the span, and of those that differ from the one before."""

    def times(filters):
        text = subprocess.run(
            ["ffmpeg", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", path, "-vf", filters, "-fps_mode", "passthrough", "-f", "framemd5", "-"],
            check=True, capture_output=True, text=True,
        ).stdout
        base = [int(v) for v in re.search(r"#tb 0: (\d+)/(\d+)", text).groups()]
        return [int(line.split(",")[2]) * base[0] / base[1] * 1000 for line in text.splitlines() if line and line[0] != "#"]

    return times("null"), times("mpdecimate")


def press_time(clip):
    """When the mark in the corner turns white. The clock is only a fallback, and it is reported."""
    text = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", f"{D}{clip['name']}.webm", "-vf", "crop=6:6:1:1,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-"],
        check=True, capture_output=True, text=True,
    ).stdout
    seen = list(zip(map(float, re.findall(r"pts_time:([\d.]+)", text)), map(float, re.findall(r"YAVG=([\d.]+)", text))))
    black = next((i for i, (_, light) in enumerate(seen) if light < 45), None)
    white = next((t for t, light in seen[black:] if light > 75), None) if black is not None else None
    if white is None:
        print("NO MARK", clip["name"])
    return clip["pressed"] if white is None else white


def gaps(times):
    steps = [b - a for a, b in zip(times, times[1:])]
    return (round(statistics.median(steps)), round(max(steps))) if steps else (None, None)


for clip in clips:
    clip["seen"] = press_time(clip)
    print(clip["name"], "pressed by the clock", clip["pressed"], "in the video", clip["seen"])

table = ["| ブラウザ | 操作 | 速さ | 回 | 版 | 画面のコマ | 間隔の中央値 | 間隔の最大 | 落ちたコマ | 暗さの最小 | 暗さの最大 | 0.45±0.02の外 | 動画のコマ | 変化したコマ | 変化の間隔の中央値 | 変化の間隔の最大 |",
         "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"]
details = []
for browser, browser_name in BROWSERS:
    for move, move_name in MOVES:
        for rate, speed, speed_name in RATES:
            for number in (1, 2, 3):
                pair = {c["side"]: c for c in clips if (c["engine"], c["move"], c["rate"], c["round"]) == (browser, move, rate, number)}
                name = f"{browser}-{move}-{speed}-{number}"
                for side, side_name in SIDES:
                    clip = pair.get(side)
                    if not clip:
                        table.append(f"| {browser_name} | {move_name} | {speed_name} | {number} | {side_name} | 止まったため記録なし |" + " |" * 10)
                        continue
                    frames = clip["frames"]
                    # The span judged: to the end of the slower sheet's motion, or to the dismissal.
                    end = (clip["dismissed"] or 120 / rate) if move == "dismissed" else 400 / rate
                    judged = [f for f in frames if f[0] <= end] or frames[:1]
                    times = [0] + [f[0] for f in frames]
                    missed = sum(max(0, round((b - a) / 16.7) - 1) for a, b in zip(times, times[1:]))
                    middle, longest = gaps(times)
                    dark = [f[1] for f in judged]
                    if max(len(f) for f in frames) < 4:
                        print("NO TWO SHEETS", clip["name"])
                    outside = sum(not 0.43 <= v <= 0.47 for v in dark)
                    every, changed = video_frames(f"{D}{clip['name']}.webm", clip["seen"], 0.4 / rate)
                    v_middle, v_longest = gaps(changed)
                    table.append(
                        f"| {browser_name} | {move_name} | {speed_name} | {number} | {side_name} | {len(frames)} | {middle} | {longest} | {missed} "
                        f"| {min(dark):.3f} | {max(dark):.3f} | {outside} / {len(dark)} | {len(every)} | {len(changed)} | {v_middle} | {v_longest} |"
                    )
                    closing = f"、閉じる操作 {clip['dismissed']}ms" if clip["dismissed"] else ""
                    details.append(f"\n### {browser_name}、{move_name}、{speed_name}、{number}回目、{side_name}{closing}\n\n```\n" + "\n".join(" ".join(map(str, f)) for f in frames) + "\n```")
                if len(pair) < 2:
                    continue
                inputs = []
                small = "scale=900:-2," if move == "again-wide" else ""
                for side, _ in SIDES:
                    clip = pair[side]
                    inputs += ["-ss", f"{max(0, clip['seen'] - 0.32):.3f}", "-t", f"{clip['span'] / 1000 + 0.6:.3f}", "-i", f"{D}{clip['name']}.webm"]
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex",
                     f"[0:v]{small}pad=iw+20:ih:0:0:white[a];[1:v]{small}null[b];[a][b]hstack=inputs=2,format=yuv420p",
                     "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", f"{OUT}{name}.mp4"],
                    check=True,
                )
                fps = 25 if rate == 1 else 8
                subprocess.run(
                    ["ffmpeg", "-y", "-v", "error", "-ss", "0.24", "-i", f"{OUT}{name}.mp4", "-vf", f"fps={fps},scale={600 if small else 300}:-1,tile={'3x6' if small else '6x3'}:padding=6:color=white", "-frames:v", "1", f"{OUT}{name}.png"],
                    check=True,
                )
notes = f"""
数え方
- 動画はどれも左が修正前、右が修正後。画面の左上の小さな印が黒から白に変わる時が、Add SOLを押した時。左右はこの印で合わせた。時刻は、Add SOLを押してからのms。
- 画面のコマ: ページのrequestAnimationFrameが呼ばれた回数。間隔はその差。落ちたコマは、60Hz(16.7ms)で並ぶはずのコマのうち、間に入らなかった数の合計。
- 暗さ: コマごとに、開いているシートの暗幕の色の濃さと不透明度を読み、重ねた結果。移る場合は押してから400ms(4分の1の速さでは1600ms)まで、途中で閉じる場合は閉じる操作までを判定した。
- 動画のコマ: 録画は25コマ/秒(40ms間隔)で固定。押してから400ms(4分の1では1600ms)の間の数。変化したコマは、直前のコマと絵が違うものだけを数えた(ffmpegのmpdecimate)。
- 止まったブラウザ: {len(record['stopped'])}回{''.join(chr(10) + '  - ' + s for s in record['stopped'])}
"""
open(OUT + "frames.md", "w").write("# LUS-165 録画の記録\n\n" + "\n".join(table) + "\n" + notes + "\n## 全コマの暗さ\n\n各行: 押してからのms、暗さ、シートごとの暗幕の濃さ\n" + "\n".join(details) + "\n")
print("\n".join(table) + "\n" + notes)
for row in record["rows"]:
    if "wide" in row:
        print(row["name"], json.dumps(row["wide"]))
