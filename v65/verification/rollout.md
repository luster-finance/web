# 段階配信のローカル予行

旧版は実配信v65 8f66bde9-c9f6-403c-bd25-b0445f78fba4、製品コミット013949c77ea95e5bc37c677f1f7634ca5c357c74。保全アーカイブのSHA-256 bec8c155c45a1a4d6cf352e85c8023c19fd22d991a7898c7e4c659b0e0bace0fと、その配信記録に対応する rollout/next/dist を使用した。配信時マニフェストのSHA-256 67d3380554c8545cfeeb3e70d87674087d757f6baa5857e0cf37a0e324d51e3eと旧全675アセットのパス・SHA-256の一致を確認。展開した旧ファイルと生成した非公開マップは制限されたローカル作業先に保持。

候補はPR head 0527a69a9e23f1fa3f0e46c899870e7ee52fd711を既存の通常本番ビルドで作成。新ビルド382、旧675、和集合682件。ブリッジと次版の双方でWrangler dry runが成功し、ローカルWorkerに対する deployment-stages.spec.ts は2件成功。両ステージで和集合682ファイルのMIME・全バイトのSHA-256、存在しないJSとソースマップの404・no-store・空本文を確認した。実際の配信用ビルドはTech Leadがマージ後の製品SHAで作成する。

[配信記録・チェックサム](rollout-input.json)・[dry run](stage-dry-summary.txt)・[配信アセット数](stage-counts.json)・[E2E](stage-e2e.log)。
