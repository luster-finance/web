# Before/after table from measure-navigation summaries: viewport (first window, the gate), Event Timing, bodyFull.
import json, sys
pairs = [("SP390 RTT150 CPU4x", "before-v9-cand-150", "c571-390-150"), ("SP390 RTT400 CPU4x", "before-v9-cand-400", "c571-390-400"), ("PC1440 RTT150 CPU4x", "before-v9-cand-pc-150", "c571-1440-150")]
def load(path):
    return {(r["visit"], r["to"]): r for r in json.load(open(path))["summary"]}
out = ["| 条件 | 訪問 | 画面 | n | 最初の画面 viewport | Event Timing presented | 本文全体 bodyFull |", "| --- | --- | --- | --- | --- | --- | --- |"]
name = {"/": "Gacha", "/market": "Market", "/profile": "Profile"}
for label, b, a in pairs:
    try:
        before = load(f".local/evid/measure/{b}.json"); after = load(f"shots/lus-117/{a}.json")
    except FileNotFoundError:
        continue
    for key in [("first", "/market"), ("first", "/profile"), ("repeat", "/market"), ("repeat", "/profile"), ("repeat", "/")]:
        if key not in after: continue
        x, y = before.get(key, {}), after[key]
        cell = lambda c: f"{x.get(c, '—')} → **{y[c]}**" if c == "viewport" else f"{x.get(c, '—')} → {y[c]}"
        out.append(f"| {label} | {'初回' if key[0] == 'first' else '再訪'} | {name[key[1]]} | {y['n']} | {cell('viewport')} | {cell('presented')} | {cell('bodyFull')} |")
print("\n".join(out))
