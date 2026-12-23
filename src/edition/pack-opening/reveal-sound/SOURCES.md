# 当選の音の素材の記録

`common.m4a`(67,643バイト)、`scarce.m4a`(79,806バイト)、`rare.m4a`(113,147バイト)、`grail.m4a`(176,269バイト)に入っている録音。どれもAAC、44.1kHzステレオ。素材はすべてCC0 1.0で、作者の表示は要らない。旋律と和音の進み方は自作で、既存の曲やパチンコの音は使っていない。

| 題名                                | 作者                                                       | URL                                           | ライセンス                                                   | 取得日     | 確かめた人 | 確認日     | 使った物                                   |
| ----------------------------------- | ---------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------ | ---------- | ---------- | ---------- | ------------------------------------------ |
| VSCO 2: Community Edition           | Versilian Studios / Sam Gossner、Ivy Audio / Simon Dalzell | https://versilian-studios.com/vsco-community/ | [CC0 1.0](http://creativecommons.org/publicdomain/zero/1.0/) | 2026-12-23 | Luster PM  | 2026-12-23 | 金管、弦、ハープ、鉄琴、打楽器の80ファイル |
| 7 quarters fall on wooden floor.wav | sethlind                                                   | https://freesound.org/s/264987/               | [CC0 1.0](http://creativecommons.org/publicdomain/zero/1.0/) | 2026-12-23 | Luster PM  | 2026-12-23 | コインが落ちる音の切り出し9個              |

- VSCO 2の取得元は、作者の[公開リポジトリ](https://github.com/sgossner/VSCO-2-CE)のcommit `440300901dfe9275fd84e0b7763af1f8443ae62e`。
- 264987の取得元は、Freesoundの運営元(MTG)が公開しているデータセット[FSD50K](https://zenodo.org/records/4060432)を1件ずつ置いた[Hugging Faceの写し](https://huggingface.co/datasets/Fhrozen/FSD50k)の`clips/dev/264987.wav`。データセットの`dev_clips_info_FSD50K.json`でも`license`はCC0 1.0になっている。
- 1ファイルごとのパスとSHA-256は[sources.ts](../../../../scripts/reveal-sound/sources.ts)にある。元の録音はリポジトリに入れない。

## 作り方

`bun scripts/reveal-sound/render.ts <録音を置くフォルダー>`で4本を書き出す(ffmpegが要る)。録音は初回だけ取得し、SHA-256が違えば止まる。音の時刻は、画面と同じ[fanfare.ts](../fanfare.ts)から読む。時刻を変えたら書き出し直す。

- 楽器は、録音ごとの音程のずれを直し、近い高さの録音から作る。響きは計算で足した残響。
- コインの音は、床の木の音を抑えるため2.6kHzより下を落とした。高さ、間隔、左右を1枚ずつ変え、同じ切り出しは間に6回はさむまで使わない。
- 昇格の低いうなり、風の音、衝突の390Hzから185Hzへ落ちる音は、計算で作った。
- 先頭に位置合わせの短いクリックを置いてAACにした。クリックは再生しない。

## 測った値

デコードした後の値。大きさは、いちばん大きい400ミリ秒のラウドネス(BS.1770)。

| 等級   | 大きさ(LUFS) | 山(dBFS) | 山の時刻 | 衝突の時刻       | 音割れ |
| ------ | ------------ | -------- | -------- | ---------------- | ------ |
| Common | -17.2        | -3.64    | 1,312ms  | 1,300ms          | 0      |
| Scarce | -16.1        | -4.17    | 1,612ms  | 1,600ms          | 0      |
| Rare   | -14.7        | -3.74    | 2,212ms  | 2,200ms          | 0      |
| Grail  | -13.2        | -3.73    | 5,658ms  | 3,400ms、5,600ms | 0      |
