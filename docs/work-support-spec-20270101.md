# 作業支援・作業解析 実装指示（2027-01-01）

ユーザー決定: 状態遷移ブロック＋イベント記録、連続監視（自動遷移＋ボタン遷移の両方）、
手順提示画面、集計・レポートを全部実装する。現在状態はシステム変数に持つ。
JS/TS層のみ（OTA可能範囲）。ネイティブ変更はしない。

## 1. 状態遷移ブロック kind='state-machine'
- params: stateVariable（例 system.状態、必須）, initialState, maxTransitions（既定100）,
  timeoutSeconds（全体、0=なし）, continuous（bool、連続監視）, pollIntervalMs（既定500）
- cases を状態一覧として流用し、各ケースに任意フィールドを追加:
  terminal?:boolean（入ったら終了）, guidance?:string（手順提示文）,
  transitions?:{condition?:string; next:string}[]（上から評価、conditionなしは無条件）,
  timeoutSeconds?:number, timeoutNext?:string, errorNext?:string
  （既存 label=状態名, units, jobName はそのまま使う）
- 実行: 現在状態は stateVariable の値。空/未定義なら initialState から開始し書き戻す。
  状態の units（または jobName）を実行 → transitions を順に評価 → 一致したら遷移し変数へ書き戻す。
  terminal 状態に入ったら OK で終了（その状態の units は実行する）。
  一致なし: continuous なら pollIntervalMs 待って同じ状態を再実行（監視ループ）。
  continuous でなければエラー（NG、理由明記）。
  状態 timeoutSeconds 超過で timeoutNext へ。units が例外なら errorNext があれば遷移、なければ NG。
  maxTransitions 超過・全体timeout・キャンセルは NG（理由明記）。
- ボタン遷移: エンジンフック onStateGuidance(info) を追加。
  info={blockName,state,guidance,states,elapsedMs,buttons} を渡し、
  Promise<{action:'next'|'back'|'goto'|'end'|'timeout',next?:string}> を受ける。
  continuous の待機中は pollInterval とボタン押下を競合させる。
  next=transitions の先頭（または一覧の次の状態）へ強制遷移、back=直前の状態へ、
  goto=指定状態へ、end=NGで終了。ボタン遷移もイベント記録に残す（reason='button'）。
  シミュレーションではフックを呼ばず、遷移条件だけで進む（一致なしは NG で理由明記）。
- 出力 outputs: state（最終状態）, transitions（[{from,to,at,stayMs,reason}]）,
  stateDurations（{状態名: 合計ms}）, transitionCount, judgementReasons（NG時）
- 検証 validate: stateVariable 必須・system. 形式、initialState が一覧にある、
  transitions/timeoutNext/errorNext の遷移先が一覧にある、状態名重複なし、
  terminal が1つ以上あること（警告でも可、判断は実装者。理由をコメントに）。
  到達不能状態は警告。
- カタログ・ラベル・スキーマ生成・ブロック追加テンプレート・設定UI（UnitSettingsEditor）に
  switch と同等の編集UIを用意する。状態の追加/削除（✕）/並び替え、遷移の追加/削除、
  遷移先は選択一覧、条件は式入力（ExpressionInput 流用可）。

## 2. 手順提示画面
- App 側で onStateGuidance を実装し、実行中は現在の状態名・guidance・経過時間・
  ボタン（次へ／戻る／終了、状態一覧へのジャンプは任意）を大きく表示する。
  ボタン色は主操作=青背景白文字、キャンセル系=白背景青文字青枠。
- 連続監視でない状態遷移でも、guidance がある状態では提示してよい（ボタンは任意）。

## 3. 集計・レポート
- ログタブ（または実行タブ）に集計表示を追加: 保存済み実行（loadRuns）から
  ジョブ別に実行回数・OK率・平均実行時間。state-machine の outputs がある実行については
  状態別滞在時間の平均・最大・回数を集計表示する。
- 集計ロジックは src/core に純関数として置き、単体テストを付ける。

## 受け入れ条件
- npm run typecheck 通過、npm test 全通過（新規テスト含む: 遷移・terminal・timeout・
  errorNext・maxTransitions・ボタン遷移・イベント記録・集計）。
- 既存の挙動を壊さない。JS_BUILD を 2026-12-23.46 に上げる。
- push・OTA・PR作成はしない（マネージャーが行う）。判断待ち事項は最終報告に列挙する。
- ダミー値・黙ったフォールバック禁止。できない場合は理由付きエラー。
