# HandyGazePix

スマホ向け汎用画像検査プラットフォーム。Expo SDK 55 / React Native 0.83 / VisionCamera 4.7.3 前提で、preview APK + OTA 運用を想定する。

## 実装範囲

- 画像ソース登録: スマホ前後、USB UVC、Axis VAPIX、ONVIF、画像ファイル、フォルダ
- システム撮像ユニット、ジョブ、縦一列フロー編集、switch、繰り返し、break/continue、手動待機、ジョブ呼出、ジョブ終了
- 変数、式、四則演算、終了判定
- 濃淡、エリア＋色、ブロブ、プロファイル、NCC、前処理（平滑化差分、ぼかし、2値化、反転、コントラスト、エッジ、色抽出、レンズ歪み補正）
- ML Kit 自前 Expo モジュール: 文字認識、バーコード/QR、物体検出、姿勢検出、顔検出
- ONNX Runtime / OpenCV / TCP / UDP / MQTT / 三菱 MC プロトコル連携
- SQLite ログ、横持ち CSV、ジョブ JSON エクスポート、シミュレーション実行

## 開発

```bash
npm install
npm run typecheck
npm test
npx expo start --dev-client
```

ネイティブモジュールを含むため Expo Go では動作しない。preview または development build が必要。

## 未検証

- Pixel 6a 実機での AF、USB UVC の Camera2 列挙
- OpenCV 0.4.8、ONNX Runtime、TCP/UDP、zip の Android 実ビルド
- ML Kit 自前モジュールの Android 実ビルド
- Axis / ONVIF / PLC 実機

## 委任事項の既定

- PLC: 3Eバイナリ基本、4E/ASCIIは接続プロファイル切替、監視100ms、立ち上がりエッジ、ハンドシェイク任意
- 認証情報: `expo-secure-store` に分離し、定義JSONとエクスポートには含めない
- AI拡張: セグメンテーションはマスク面積、姿勢はランドマーク数・角度・距離、顔は人数・領域で判定
- アナログメーター: 中心・開始角・終了角・目盛値を手動設定し、針検出で読む
- 7セグ/DeepOCR: ONNX持ち込みモデルを基本とし、OpenCVルールベースを補助にできる
- OpenCV: まず既存ライブラリでビルド確認し、不足関数や`.so`競合があれば自前Android C++モジュールへ一本化
- 参照中画像ソース削除: 削除禁止ではなく欠落状態として残し、再割り当て待ちにする
- 位置補正変換: 後段へ変換行列を渡せるようにする
- 位置補正失敗時: マスター座標ROIを未変換で適用せず、測定無効として既定NG
- 画像保存none: その実行はシミュレーション不可として理由表示
- ジョブ連鎖エラー/深さ上限: 子ジョブNGとして呼び出し元へ戻り、続きを実行
- ログ保持: 90日または500MB、保存画像2GBを目安に古いものから削除
- CSV列: ユニットID＋出力名で同名衝突を回避し、ジョブ版ハッシュを記録

PNGアセットは `assets-src/*.png.b64` として保持し、`npm install` 時のpostinstallで `assets/*.png` へ復元します。
