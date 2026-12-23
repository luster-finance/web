"""usage: join.py <raw> <all> <design>
<raw> has record.json, the .webm files and the two header pictures. Writes every pair side by side and the table to
<all>, and one pair of videos and one sheet of frames for each move and browser to <design>, as .html for sheet.ts."""
import html
import json
import os
import re
import statistics
import subprocess
import sys

RAW, ALL, DESIGN = (path.rstrip("/") + "/" for path in sys.argv[1:4])
for path in (ALL, DESIGN):
    os.makedirs(path, exist_ok=True)
record = json.load(open(RAW + "record.json"))
clips = [row for row in record["rows"] if "frames" in row]
RATES = ((1, "normal", "通常"), (0.25, "slow", "4分の1"))
MOVES = (
    ("through", "1-account", "アカウントからAdd SOLへ、SP 390"),
    ("dismissed", "2-dismissed", "移る途中で閉じる、SP 390"),
    ("again", "3-result-sp", "結果からAdd SOLへ、SP 390"),
    ("again-wide", "4-result-pc", "結果からAdd SOLへ、PC 1440"),
)
SIDES = (("before", "修正前"), ("after", "修正後"))
BROWSERS = (("chromium", "Chromium"), ("webkit", "WebKit"))


def ffmpeg(*args):
    return subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True, capture_output=True, text=True).stdout


def light_of(path, crop):
    """The brightness of one part of every video frame, with the frame's time."""
    text = ffmpeg("-i", path, "-vf", f"crop={crop},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-", "-f", "null", "-")
    return list(zip(map(float, re.findall(r"pts_time:([\d.]+)", text)), map(float, re.findall(r"YAVG=([\d.]+)", text))))


def press_time(clip):
    """When the mark in the corner turns white. The clock is only a fallback, and it is reported."""
    seen = light_of(RAW + clip["name"] + ".webm", "6:6:1:1")
    black = next((i for i, (_, light) in enumerate(seen) if light < 45), None)
    white = next((t for t, light in seen[black:] if light > 75), None) if black is not None else None
    if white is None:
        print("NO MARK", clip["name"])
    return clip["pressed"] if white is None else white


def video_frames(clip, length):
    """The times of the video frames in the span, and of those that differ from the one before."""

    def times(filters):
        text = ffmpeg("-ss", f"{clip['seen']:.3f}", "-t", f"{length:.3f}", "-i", RAW + clip["name"] + ".webm", "-vf", filters, "-fps_mode", "passthrough", "-f", "framemd5", "-")
        base = [int(v) for v in re.search(r"#tb 0: (\d+)/(\d+)", text).groups()]
        return [int(line.split(",")[2]) * base[0] / base[1] * 1000 for line in text.splitlines() if line and line[0] != "#"]

    return times("null"), times("mpdecimate")


def gaps(times):
    steps = [b - a for a, b in zip(times, times[1:])]
    return (round(statistics.median(steps)), round(max(steps))) if steps else ("-", "-")


def end_of(clip):
    """The end of the judged span: the slower sheet at rest, or the dismissal."""
    return (clip["dismissed"] or 120 / clip["rate"]) if clip["move"] == "dismissed" else 400 / clip["rate"]


for clip in clips:
    clip["seen"] = press_time(clip)
    print(clip["name"], "pressed by the clock", clip["pressed"], "in the video", clip["seen"])
    clip["judged"] = [f for f in clip["frames"] if f[0] <= end_of(clip)] or clip["frames"][:1]
    clip["least"] = min(f[1] for f in clip["judged"])
    # A clip with fewer than half the frames of a 60 Hz screen says too little.
    clip["enough"] = len(clip["judged"]) >= end_of(clip) / 16.7 / 2
    if max(len(f) for f in clip["frames"]) < 4:
        print("NO TWO SHEETS", clip["name"])


def find(browser, move, rate, number, side):
    keys = (browser, move, rate, number, side)
    return next((c for c in clips if (c["engine"], c["move"], c["rate"], c["round"], c["side"]) == keys), None)


def join(before, after, target):
    wide = before["move"] == "again-wide"
    small = "scale=900:-2," if wide else ""
    inputs = []
    for clip in (before, after):
        inputs += ["-ss", f"{max(0, clip['seen'] - 0.5):.3f}", "-t", f"{clip['span'] / 1000 + 0.8:.3f}", "-i", RAW + clip["name"] + ".webm"]
    # The header is one picture, repeated for as long as the pair runs.
    inputs += ["-loop", "1", "-framerate", "25", "-i", RAW + ("header-wide.png" if wide else "header-phone.png")]
    ffmpeg(
        *inputs, "-filter_complex",
        f"[0:v]{small}setsar=1,pad=iw+20:ih:0:0:white[a];[1:v]{small}setsar=1[b];[a][b]hstack=inputs=2:shortest=1[pair];"
        "[2:v]setsar=1[head];[head][pair]vstack=inputs=2:shortest=1,format=yuv420p",
        "-c:v", "libx264", "-crf", "20", "-movflags", "+faststart", target,
    )


def sheet(before, after, name, title):
    """Before above and after below, at the same moments, with the brightest frame before the fix marked."""
    folder = f"{DESIGN}frames-{name}"
    os.makedirs(folder, exist_ok=True)
    brightest = min(before["judged"], key=lambda f: f[1])
    # The clip's frames are 40 ms apart, so the brightest one is looked for in the picture around its time. The strip
    # is an empty part of the page's header; a full-height result covers it on the phone.
    mark = round(brightest[0] / 40) * 40
    if before["move"] != "again":
        strip = light_of(RAW + before["name"] + ".webm", "80:16:700:12" if before["move"] == "again-wide" else "80:16:150:12")
        near = [(light, round((t - before["seen"]) * 1000)) for t, light in strip if abs((t - before["seen"]) * 1000 - brightest[0]) <= 85]
        if near:
            mark = max(near)[1]
    moments = sorted({-80, -40, *range(0, 481, 40), *range(560, 1201, 80), 1400, 1600, 2000, mark})
    cells = []
    for at in moments:
        pair = ""
        for clip, (side, side_name) in zip((before, after), SIDES):
            picture = f"{side}-{moments.index(at):02d}.jpg"
            width = 300 if clip["move"] == "again-wide" else 170
            ffmpeg("-ss", f"{max(0, clip['seen'] + at / 1000 + 0.004):.3f}", "-i", RAW + clip["name"] + ".webm", "-frames:v", "1", "-vf", f"scale={width * 2 if width == 170 else width}:-2", "-q:v", "3", f"{folder}/{picture}")
            nearest = min(clip["frames"], key=lambda f: abs(f[0] - at))
            # Before the press one sheet is at rest with its own shade.
            dark = 0.45 if at < 0 else brightest[1] if at == mark and side == "before" else nearest[1]
            chosen = " class=brightest" if at == mark and side == "before" else ""
            pair += f"<figure{chosen}><img src='frames-{name}/{picture}'><figcaption><b>{side_name}</b> 暗さ {dark:.3f}</figcaption></figure>"
        normal = f"通常の速さなら {round(at / 4)}ms" if at > 0 else ("押した瞬間" if at == 0 else "押す前")
        cells.append(f"<section><h2>{at}ms <small>{normal}</small></h2>{pair}</section>")
    columns, width = (6, 300) if before["move"] == "again-wide" else (10, 170)
    closing = f"閉じる操作は{round(before['dismissed'])}ms(修正前)と{round(after['dismissed'])}ms(修正後)。" if before["dismissed"] and after["dismissed"] else ""
    page = f"""<!doctype html><html lang="ja"><meta charset="utf-8"><style>
body {{ margin: 0; padding: 20px; width: {columns * (width + 14)}px; font: 14px/1.5 "IPAGothic", "IPAPGothic", sans-serif; color: #201e19; background: #fff }}
h1 {{ font-size: 22px; margin: 0 }} p {{ margin: 4px 0 16px }}
main {{ display: grid; grid-template-columns: repeat({columns}, {width}px); gap: 22px 14px }}
h2 {{ font-size: 17px; margin: 0 0 4px; border-bottom: 1px solid #ccc }} small {{ font-size: 11px; font-weight: 400; display: block }}
figure {{ margin: 0 0 6px; padding: 3px; border: 3px solid transparent }} img {{ display: block; width: 100% }}
figcaption {{ font-size: 12px }} .brightest {{ border-color: #d0021b; background: #fff0f0 }} .brightest figcaption::after {{ content: " 最も明るい"; color: #d0021b; font-weight: 700 }}
</style><h1>{html.escape(title)}</h1>
<p>上が修正前(release 81c5273)、下が修正後(#100 4d1c75f)。4分の1の速さの録画から、同じ時刻のコマを並べた。時刻は、押した瞬間からのms。暗さは、その時刻に最も近い画面のコマの記録。条件は0.45±0.02。赤い枠は、修正前で最も明るいコマ。{closing}</p>
<main>{"".join(cells)}</main></html>"""
    open(f"{DESIGN}{name}-frames.html", "w").write(page)
    print("SHEET", name, "brightest", brightest[:2], "shown at", mark)


def show(value):
    return "-" if value is None else f"{value:.3f}"


rows = ["| 操作 | ブラウザ | 速さ | 回 | 版 | 画面のコマ | 間隔の中央値 | 間隔の最大 | 落ちたコマ | 判定したコマ | 暗さの最小 | 暗さの最大 | 判定 | 動画のコマ | 変化したコマ | 変化の間隔の中央値 | 変化の間隔の最大 |",
        "| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |"]
totals = ["| 操作 | ブラウザ | 速さ | 修正前: 判定できた本数 | 修正前: 外れた本数 | 修正前の最小 | 修正後: 判定できた本数 | 修正後: 外れた本数 | 修正後の最小〜最大 |",
          "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |"]
picks, details = [], []
for move, short, move_name in MOVES:
    for browser, browser_name in BROWSERS:
        for rate, speed, speed_name in RATES:
            cells = {}
            for side, side_name in SIDES:
                group = [c for number in (1, 2, 3) if (c := find(browser, move, rate, number, side))]
                judged = [c for c in group if c["enough"]]
                off = [c for c in judged if any(not 0.43 <= f[1] <= 0.47 for f in c["judged"])]
                cells[side] = (
                    f"{len(judged)} / {len(group)}",
                    f"{len(off)} / {len(judged)}" if judged else "コマ不足で判定なし",
                    min((c["least"] for c in judged), default=None),
                    max((f[1] for c in judged for f in c["judged"]), default=None),
                )
                for clip in group:
                    times = [0] + [f[0] for f in clip["frames"]]
                    missed = sum(max(0, round((b - a) / 16.7) - 1) for a, b in zip(times, times[1:]))
                    dark = [f[1] for f in clip["judged"]]
                    bad = sum(not 0.43 <= v <= 0.47 for v in dark)
                    verdict = (f"外れ({bad}コマ)" if bad else "外れなし") if clip["enough"] else "コマ不足で判定なし"
                    every, changed = video_frames(clip, 0.4 / rate)
                    values = (move_name, browser_name, speed_name, clip["round"], side_name, len(clip["frames"]), *gaps(times), missed, len(dark), show(min(dark)), show(max(dark)), verdict, len(every), len(changed), *gaps(changed))
                    rows.append("| " + " | ".join(map(str, values)) + " |")
                    closing = f"、閉じる操作 {clip['dismissed']}ms" if clip["dismissed"] else ""
                    lines = "\n".join(" ".join(map(str, f)) for f in clip["frames"])
                    details.append(f"\n### {move_name}、{browser_name}、{speed_name}、{clip['round']}回目、{side_name}{closing}\n\n```\n{lines}\n```")
            b, a = cells["before"], cells["after"]
            totals.append(f"| {move_name} | {browser_name} | {speed_name} | {b[0]} | {b[1]} | {show(b[2])} | {a[0]} | {a[1]} | {show(a[2])}〜{show(a[3])} |")
            pairs = [(x, y) for number in (1, 2, 3) if (x := find(browser, move, rate, number, "before")) and (y := find(browser, move, rate, number, "after"))]
            for x, y in pairs:
                join(x, y, f"{ALL}{short}-{browser}-{speed}-{x['round']}.mp4")
            if not pairs:
                continue
            # Chosen by rule: the round whose darkness before the fix fell lowest, the earlier one in a tie.
            x, y = min(pairs, key=lambda p: (p[0]["least"], p[0]["round"]))
            name = f"{short}-{browser}"
            join(x, y, f"{DESIGN}{name}-{speed}.mp4")
            picks.append(f"- {name}-{speed}.mp4: {x['round']}回目(修正前の最小 {show(x['least'])})")
            if speed == "slow":
                sheet(x, y, name, f"{move_name}、{browser_name}")
stops = "".join("\n  - " + line for line in record["stopped"])
notes = f"""
数え方
- 動画とコマ一覧は、画面の左上の小さな印が黒から白に変わる時を、押した瞬間として前後をそろえた。印は録画のためだけに足したもの。
- 画面のコマ: ページのrequestAnimationFrameが呼ばれた回数。間隔はその差(ms)。落ちたコマは、60Hz(16.7ms)で並ぶはずのコマのうち、間に入らなかった数の合計。
- 暗さ: コマごとに、開いているシートの暗幕の色の濃さと不透明度を読み、重ねた結果。押してから次のシートが開き切る400ms(4分の1の速さでは1600ms)まで、途中で閉じる場合は閉じる操作までを判定した。
- 判定できた本数: 判定する間に、60Hzで描かれるはずのコマの半分以上が記録された本数。半分に届かないものは「コマ不足で判定なし」とし、外れ0本に数えない。
- 動画のコマ: 録画は25コマ/秒(40ms間隔)で固定。押してから400ms(4分の1では1600ms)の間の数。変化したコマは、直前のコマと絵が違うものだけを数えた(ffmpegのmpdecimate)。間隔はms。
- 止まったブラウザ: {len(record['stopped'])}回{stops}
"""
chosen = "\n選んだ回(修正前で最も明るくなった回。同じ値なら先の回)\n" + "\n".join(picks) + "\n"
table = "\n".join(totals)
every_row = "\n".join(rows)
open(ALL + "frames.md", "w").write(f"# LUS-165 録画の記録\n\n{table}\n\n{every_row}\n{notes}{chosen}\n## 全コマの暗さ\n\n各行: 押してからのms、暗さ、シートごとの暗幕の濃さ\n" + "\n".join(details) + "\n")
open(DESIGN + "table.md", "w").write(f"# LUS-165 移る間の暗さ\n\n{table}\n{notes}{chosen}")
print(f"{table}\n\n{every_row}\n{notes}{chosen}")
for row in record["rows"]:
    if "wide" in row:
        print(row["name"], json.dumps(row["wide"]))
