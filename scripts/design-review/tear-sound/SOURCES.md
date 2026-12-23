# 素材Bの記録

`recorded.m4a`(30,805バイト、AAC、44.1kHzモノラル)の元の録音。取得日はすべて2026-12-23。

| 題名                            | 作者           | 元のURL                         | ライセンス                                                   | 使った数 |
| ------------------------------- | -------------- | ------------------------------- | ------------------------------------------------------------ | -------- |
| Packet Rustling and Opening.wav | sophiehall3535 | https://freesound.org/s/248039/ | [CC0 1.0](http://creativecommons.org/publicdomain/zero/1.0/) | 粒16     |
| tinfoil 04.wav                  | Anthousai      | https://freesound.org/s/337520/ | [CC0 1.0](http://creativecommons.org/publicdomain/zero/1.0/) | 粒8      |
| tinfoil 05.wav                  | Anthousai      | https://freesound.org/s/337524/ | [CC0 1.0](http://creativecommons.org/publicdomain/zero/1.0/) | 粒8      |

## 取得元とライセンスの確認

- Freesoundの運営元(MTG)が公開しているデータセット[FSD50K](https://zenodo.org/records/4060432)から使った。配布ページは「音ごとに作者が決めたライセンスが付く」とし、CC0の件数も載せている。
- 上の3件は、同じページの`FSD50K.metadata.zip`にある`dev_clips_info_FSD50K.json`と`eval_clips_info_FSD50K.json`で、`license`が`http://creativecommons.org/publicdomain/zero/1.0/`になっていることを確認した。
- 音声は、同じデータセットを1件ずつ置いている[Hugging Faceの写し](https://huggingface.co/datasets/Fhrozen/FSD50k)から取得した(`clips/eval/248039.wav`、`clips/dev/337520.wav`、`clips/dev/337524.wav`)。
- **Freesoundの個別ページのライセンス表示は、まだ人の目で見ていない。** 自動の取得を一部のAIに断っているため、製品に入れる前に上の3つのURLをブラウザーで開いて確かめる。

## 加工

`measure/build-recorded.ts`が次を行う。元の録音のフォルダーを渡せば、同じファイルを作り直せる。

1. モノラルの44.1kHzにし、450Hzと1,900Hzのハイパス、12kHzのローパスをかける。
2. 直前の12msより2倍以上大きい立ち上がりを探し、鋭い順に24msずつ切り出す。山の大きさをそろえる。
3. 最後の一裂きは、同じ32個の粒を密からまばらへ並べ、明るい音から暗い音へローパスを動かして作る。**200ms続く裂け音の録音ではない。**
4. 先頭に位置合わせの短いクリックを置き、45msおきに並べてAACにする。クリックは再生しない。
