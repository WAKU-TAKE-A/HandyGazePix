# HandyGazePix AIエージェント向け契約

このフォルダは、AIエージェントが話し言葉の依頼からHandyGazePixのフロー（ジョブ）を作り、インポートしてテストできるようにするための契約一式です。

## ファイル

- `hgp.schema.json` — JSON Schema＋拡張項目（`x-unitTypes` に全ユニット種別のパラメータ・出力項目・実装状態、`x-preprocessTypes` に前処理種別）。`src/core/unitCatalog.ts` から `npm run generate:schema` で生成される。手で編集しない。
- `examples/job-gray-blob.json` — 撮像→前処理（システム前処理「前処理定義001」を参照）→濃淡→ブロブ→待機の最小ジョブ例。前処理の手順はジョブ内には書かず、システム側の前処理定義に置く。

## ジョブの書き方

パッケージ形式で書きます。アセット（モデル・マスター画像）が無ければJSON単体でよいです。

```json
{
  "format": "handygazepix",
  "schemaVersion": 2,
  "kind": "job",
  "payload": {
    "id": "job-example",
    "name": "外観検査",
    "version": 1,
    "imageSave": "NG",
    "finalJudgementExpression": "濃淡検査.判定 = OK",
    "variables": [],
    "units": [
      { "id": "u-capture", "name": "撮像", "kind": "capture", "captureUnitName": "撮像ユニット1_背面" },
      {
        "id": "u-gray", "name": "濃淡検査", "kind": "inspection", "inspectionType": "gray",
        "params": {},
        "judgement": [{ "output": "mean", "min": 20, "max": 240 }]
      }
    ]
  }
}
```

## 規則

- ユニット名は1ジョブ内でユニーク。別ジョブの同名は可。ジョブ呼出で連鎖するときに同名がぶつかるとエラー。
- 名前に使える文字は半角英数・日本語・アンダースコアのみ。全角英数・半角カタカナ・ハイフン・空白・ドットは禁止。
- 式はユニット名で参照する。例: `濃淡検査.判定 = OK and ブロブ検査.count >= 1`。変数は `job.NG数`、`system.累計NG数`。
- パラメータは種別ごとに `x-unitTypes` の定義に従う。未知キーは警告で無視される。型・範囲違反はエラー。
- 判定は `judgement` の上下限リストが基本（`output` はその検査の出力キー）。足りなければ `judgementExpression` を追加できる。
- 撮像ユニット・呼出先ジョブは名前で参照する（`captureUnitName`、`params.jobName`）。
- 認証情報（パスワード等）はJSONに含めない。参照名だけ書く。
- `implemented: "unimplemented"` の種別は実行しても結果が出ない。`"partial"` は注記を読むこと。

## 検証とテスト（インポート前）

```bash
npm run validate -- path/to/job.json        # スキーマ・名前・参照の検証
node scripts/simulate-job.mjs path/to/job.json   # デモ画像でヘッドレス実行
```

検証エラーは一覧で返るので、直して再実行すること。警告は取り込みを止めない。

## インポート時の扱い

- 同名ジョブは別名（`名前_2`）で追加され、既存ジョブは壊れない。
- 参照先が無い撮像ユニットは再割り当てを求められる。
- IDは振り直され、参照も追随する。
