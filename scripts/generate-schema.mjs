// Generates schema/hgp.schema.json from src/core/unitCatalog.ts (and
// captureSettings.ts for the capture-condition settings), the single
// source of truth. Run: npm run generate:schema
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

execSync(
  'npx tsc src/core/unitCatalog.ts src/core/captureSettings.ts --module commonjs --target es2022 --moduleResolution node --outDir .test-build --skipLibCheck',
  { stdio: 'inherit' },
);
const require = createRequire(import.meta.url);
const { INSPECTION_TYPES, UNIT_KINDS, PREPROCESS_TYPES, MODEL_PARAM_DEFS, MODEL_KIND_LABELS } = require('../.test-build/unitCatalog.js');
const {
  applicableSettingKeys, FLASH_VALUES, PHOTO_QUALITY_BALANCE_VALUES,
  AXIS_EXPOSURE_MODE_VALUES, AXIS_WHITE_BALANCE_MODE_VALUES,
} = require('../.test-build/captureSettings.js');

const SOURCE_KINDS = ['phone-front', 'phone-back', 'usb-uvc', 'axis-vapix', 'onvif', 'image-file', 'folder'];

const NAME_PATTERN = '^[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]+$';

function unitTypeExtension(t) {
  return {
    kind: t.kind,
    ...(t.inspectionType ? { inspectionType: t.inspectionType } : {}),
    label: t.label,
    implemented: t.implemented,
    ...(t.note ? { note: t.note } : {}),
    params: t.params,
    outputs: t.outputs,
  };
}

const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'handygazepix/hgp.schema.json',
  title: 'HandyGazePix システム・ジョブ定義',
  description:
    'AIエージェント向け契約。システム・ジョブ・ユニットはこのスキーマに従うJSONで表す。' +
    '未知キーは警告（無視）、型・範囲違反と参照切れはエラー。' +
    'ユニット名は1ジョブ内でユニーク、式はユニット名で参照する（例: 濃淡検査.判定 = OK）。',
  'x-schemaVersion': 2,
  'x-unitTypes': [...UNIT_KINDS, ...INSPECTION_TYPES].map(unitTypeExtension),
  'x-preprocessTypes': PREPROCESS_TYPES,
  'x-modelTypes': Object.entries(MODEL_KIND_LABELS).map(([kind, label]) => ({ kind, label, params: MODEL_PARAM_DEFS[kind] ?? [] })),
  'x-captureSettings': {
    description: '撮像条件settingsで画像ソース種別ごとに使えるキー。適用外キー・未対応キー（iso/shutterSpeedUsは全種別、aeLock/awbLockはAxis以外）・aeLockとaxisExposureMode等の同時指定は検証器がエラーにする。',
    applicableByKind: Object.fromEntries(SOURCE_KINDS.map((kind) => [kind, applicableSettingKeys(kind)])),
  },
  $defs: {
    name: { type: 'string', pattern: NAME_PATTERN, description: '半角英数・日本語・アンダースコアのみ。全角英数・半角カタカナ禁止。' },
    roi: {
      type: 'object',
      required: ['id', 'name', 'shape', 'x', 'y', 'width', 'height', 'maskMode'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        shape: { enum: ['rect', 'rotated-rect', 'circle', 'polygon', 'annulus', 'free', 'line', 'polyline', 'region'], description: 'polyline=フリーライン（閉じない折れ線。points＋lineWidthの帯状領域）。free=フリーハンド閉領域とは別物。region=ランレングスregion（ランレングス表現のROI）。実体はファイルに保存し、regionFileで参照する。円・矩形等のシステムROIはJSON管理。' },
        regionFile: { type: 'string', description: 'shape=regionのとき必須。保存済みランレングスregionファイル（hgp-region-v1）への参照。ラン実体はJSONに書かない。' },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number', minimum: 0, description: 'line / polylineは外接矩形の幅で、軸平行な線では0になり得る。それ以外は正の数（検証器で確認）' },
        height: { type: 'number', minimum: 0, description: 'line / polylineは外接矩形の高さで、軸平行な線では0になり得る。それ以外は正の数（検証器で確認）' },
        points: { type: 'array', description: 'polygon / free / line / polylineの点列。line・polylineは2点以上必須（検証器で確認）', items: { type: 'object', required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } } } },
        angle: { type: 'number', description: 'rotated-rectの回転角（度、中心まわり）' },
        lineWidth: { type: 'number', exclusiveMinimum: 0, description: 'line / polylineの太さ（px）。線分列への距離がlineWidth/2以内の画素がROI内' },
        innerRadius: { type: 'number', minimum: 0, maximum: 1 },
        maskMode: { enum: ['inside', 'outside'] },
        anchor: { enum: ['full', 'center', 'top-left', 'top-right', 'bottom-right', 'bottom-left', 'arbitrary'], description: '撮像条件にぶら下がらないROIの決め方。中央・四隅は幅高さだけ設定し画像サイズに追随。' },
        captureConditionName: { $ref: '#/$defs/name', description: 'ROIがぶら下がる撮像条件。無ければanchorで決める。' },
        masterImageName: { $ref: '#/$defs/name' },
      },
      additionalProperties: true,
    },
    preprocessStep: {
      type: 'object',
      required: ['id', 'type', 'params'],
      properties: {
        id: { type: 'string' },
        type: { enum: PREPROCESS_TYPES.map((t) => t.type) },
        enabled: { type: 'boolean', description: '省略時は有効。falseのステップは実行・プレビュー・シミュレーションで飛ばす。' },
        params: { type: 'object', additionalProperties: true, description: '種別ごとのパラメータはx-preprocessTypes参照' },
      },
      additionalProperties: true,
    },
    judgementCondition: {
      type: 'object',
      required: ['output'],
      description: '出力値ごとの上下限。min/max/equalsのいずれかが必要。',
      properties: {
        output: { type: 'string' },
        min: { type: 'number' },
        max: { type: 'number' },
        equals: { type: ['number', 'string', 'boolean', 'null'] },
      },
      additionalProperties: true,
    },
    variable: {
      type: 'object',
      required: ['id', 'name', 'scope', 'type', 'initial'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        scope: { enum: ['job', 'system'] },
        type: { enum: ['number', 'string', 'boolean', 'datetime'] },
        initial: { type: 'array', description: '初期値。変数は基本的に配列として扱い、単一値は要素1つ。' },
        persist: { type: 'boolean' },
        keepPrevious: { type: 'boolean' },
      },
      additionalProperties: true,
    },
    imageSource: {
      type: 'object',
      required: ['id', 'name', 'kind'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        kind: { enum: ['phone-front', 'phone-back', 'usb-uvc', 'axis-vapix', 'onvif', 'image-file', 'folder'] },
        uri: { type: 'string' },
        deviceId: { type: 'string' },
        usernameRef: { type: 'string', description: '認証情報への参照名。パスワード自体は含めない。' },
        snapshotUrl: { type: 'string', description: 'ネットワークカメラのスナップショットGET URL。空ならAxis VAPIX既定パス等を組み立てる。' },
        authMode: { enum: ['none', 'basic', 'digest'] },
        username: { type: 'string' },
        credentialRef: { type: 'string', description: 'SecureStoreキー名のみ。パスワード平文は禁止（検証器がエラーにする）。' },
        timeoutMs: { type: 'integer', minimum: 1 },
        folderOrder: { enum: ['name', 'modified'] },
        fileExtensions: { type: 'array', items: { type: 'string' } },
        moveAfterReadUri: { type: 'string', description: 'フォルダ読み込み後の移動先（VE読み込み後移動フォルダー）。' },
        capabilities: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: true,
    },
    captureSettings: {
      type: 'object',
      description: '撮像条件ごとのカメラ設定。全キー任意で、省略時はデバイス現状のまま（設定なしの旧JSONはそのまま有効）。使えるキーは参照先画像ソースの種別で決まる（x-captureSettings.applicableByKind）。スマホ/USB（VisionCamera）はexposureBias/zoom/flash/torch/photoQualityBalanceのみで、AE/AWBロック・ISO・シャッター手動は未対応（書くと検証エラー）。AxisはaeLock/awbLock（Exposure/WhiteBalanceのhold、falseはauto）とaxis*キー。ONVIF/ファイル/フォルダは設定不可。aeLockとaxisExposureMode、awbLockとaxisWhiteBalanceModeの同時指定は矛盾としてエラー。',
      properties: {
        exposureBias: { type: 'number', description: '露出補正（スマホ/USB）。有限の数値' },
        zoom: { type: 'number', exclusiveMinimum: 0, description: 'ズーム倍率（スマホ/USB）' },
        flash: { enum: [...FLASH_VALUES], description: 'フラッシュ（スマホ/USB）' },
        torch: { type: 'boolean', description: 'トーチ常時点灯（スマホ/USB）' },
        photoQualityBalance: { enum: [...PHOTO_QUALITY_BALANCE_VALUES], description: '画質／速度バランス（スマホ/USB）' },
        aeLock: { type: 'boolean', description: 'AEロック（Axisのみ。Exposure=hold、falseはauto）。axisExposureModeと同時指定不可' },
        awbLock: { type: 'boolean', description: 'AWBロック（Axisのみ。WhiteBalance=hold、falseはauto）。axisWhiteBalanceModeと同時指定不可' },
        iso: { type: 'number', exclusiveMinimum: 0, description: 'ISO感度。現在は全種別で未対応（書くと検証エラー）' },
        shutterSpeedUs: { type: 'number', exclusiveMinimum: 0, description: 'シャッター速度μs。現在は全種別で未対応（書くと検証エラー）' },
        axisExposureMode: { enum: [...AXIS_EXPOSURE_MODE_VALUES], description: 'Axis露出モード（param.cgi ImageSource.I0.Sensor.Exposure）' },
        axisWhiteBalanceMode: { enum: [...AXIS_WHITE_BALANCE_MODE_VALUES], description: 'Axisホワイトバランスモード（param.cgi ImageSource.I0.Sensor.WhiteBalance）' },
        axisExposureValue: { type: 'integer', minimum: 0, maximum: 100 },
        axisBrightness: { type: 'integer', minimum: 0, maximum: 100 },
        axisContrast: { type: 'integer', minimum: 0, maximum: 100 },
        axisColorLevel: { type: 'integer', minimum: 0, maximum: 100 },
        axisSharpness: { type: 'integer', minimum: 0, maximum: 100 },
        axisMaxGain: { type: 'integer', minimum: 0, maximum: 100 },
        axisMaxExposureTimeUs: { type: 'integer', minimum: 1, description: '最大露出時間μs（param.cgi MaxExposureTime）' },
        axisRedBalance: { type: 'integer', minimum: 0, maximum: 100 },
        axisBlueBalance: { type: 'integer', minimum: 0, maximum: 100 },
        axisResolution: { type: 'string', pattern: '^\\d+x\\d+$', description: 'スナップショット解像度（例: 1920x1080）' },
        axisCompression: { type: 'integer', minimum: 0, maximum: 100, description: 'スナップショット圧縮率' },
        axisCamera: { type: 'integer', minimum: 1, description: 'スナップショットのカメラ番号' },
      },
      additionalProperties: false,
    },
    captureUnit: {
      type: 'object',
      required: ['id', 'name', 'sourceId', 'focusMode'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        sourceId: { type: 'string' },
        sourceName: { $ref: '#/$defs/name' },
        focusMode: { enum: ['tap', 'center', 'continuous', 'manual-distance'] },
        manualFocusDistanceCm: { type: 'number', minimum: 0 },
        settings: { $ref: '#/$defs/captureSettings' },
      },
      additionalProperties: true,
    },
    unit: {
      type: 'object',
      required: ['id', 'name', 'kind'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name', description: '1ジョブ内でユニーク。式はこの名前で参照する。' },
        kind: { enum: UNIT_KINDS.map((t) => t.kind) },
        saveLog: { type: 'boolean', description: 'このブロックの実行結果（数値・途中画像）を実行日時フォルダへ保存する' },
        inspectionType: { enum: INSPECTION_TYPES.map((t) => t.inspectionType) },
        method: { enum: ['mlkit', 'rf-detr', 'yolox', 'opencv', 'js'] },
        captureUnitId: { type: 'string' },
        captureUnitName: { $ref: '#/$defs/name', description: '撮像条件名での参照（推奨）' },
        captureBlockName: { $ref: '#/$defs/name', description: '検査対象の撮像／前処理／位置補正ブロック名。直前前提にしない。' },
        targetBlockNames: { type: 'array', items: { $ref: '#/$defs/name' }, description: 'AND/OR判定ブロックの対象ブロック名一覧。先行ブロックのみ。' },
        maskInput1: { $ref: '#/$defs/name', description: 'マスク演算ブロックの第1入力（先行マスクブロック名またはシステムROI名）。差分演算では被減数。' },
        maskInput2: { $ref: '#/$defs/name', description: 'マスク演算ブロックの第2入力（先行マスクブロック名またはシステムROI名）。差分演算では減数。' },
        maskBlockNames: { type: 'array', items: { $ref: '#/$defs/name' }, description: 'マスク演算ブロックの入力マスクブロック名一覧（複数指定可）。先行ブロックのみ。' },
        rois: { type: 'array', items: { $ref: '#/$defs/roi' }, description: '廃止。旧形式のブロック内ROIで、読み込み・インポート時にシステムROIへ移行されroiRefs参照に付け替えられる。新規作成では書かない（検証器がエラーにする）。' },
        roiBlockName: { $ref: '#/$defs/name', description: 'ROIを出力する先行ブロック名（エリア抽出・ブロブ・最小矩形/円・OCR・コード読取・検出/セグメンテーション・マスク演算・track）。そのRetRoi[i]（ランレングスregion）出力をこのブロックの入力ROIとして使う（検査・前処理・位置補正・マスク演算・track・画像保存ブロック）。全regionが対象で、個別選択は未対応。' },
        roiRefs: { type: 'array', items: { $ref: '#/$defs/name' }, description: 'システムROIへの名前参照（初期名ROI001形式）。編集はROIタブのみで、ジョブのブロックでは選択（参照）だけ。参照先を直すと全ジョブに効く。検査ブロックは必須でROI内を計測、前処理ブロックは任意でROI内だけに適用（未設定は全画面、複数指定時は順に適用）、位置補正ブロックは任意で探索範囲（未設定は全画面）。撮像・非画像ブロックでは使えない（検証器がエラー）。' },
        masterImageId: { type: 'string' },
        masterImageName: { $ref: '#/$defs/name', description: 'マスター画像名での参照。ROIはこのマスター画像に対して定義される。' },
        preprocess: { type: 'array', items: { $ref: '#/$defs/preprocessStep' }, description: '廃止。旧形式のブロック内ステップで、読み込み・インポート時にシステム前処理定義へ移行される。新規作成では書かない。' },
        preprocessRefName: { $ref: '#/$defs/name', description: 'システム前処理定義への名前参照（前処理ブロックのみ）。参照先を直すと全ジョブに効く。' },
        params: { type: 'object', additionalProperties: true, description: '種別ごとのパラメータはx-unitTypes参照。未知キーは警告で無視される。' },
        judgement: { type: 'array', items: { $ref: '#/$defs/judgementCondition' } },
        judgementExpression: { type: 'string', description: '任意の追加判定式。出力キーをそのまま参照できる（例: count >= 1）。' },
        cases: {
          type: 'array',
          description: 'switch用ケース／state-machine用状態一覧。switchではconditionの無いケースがdefault。state-machineではlabel=状態名で、現在状態はparams.stateVariable（system.名前、必須）に持ち遷移ごとに書き戻す。terminal/guidance/transitions/timeoutSeconds/timeoutNext/errorNextはstate-machine専用（switchに書くと検証警告）、conditionはswitch専用。',
          items: {
            type: 'object',
            required: ['id', 'label', 'units'],
            properties: {
              id: { type: 'string' },
              label: { type: 'string', description: 'switchのケース名／state-machineの状態名（半角英数・日本語・アンダースコア、状態名は重複不可）' },
              condition: { type: 'string', description: 'switch専用。分岐条件式（空はdefault）' },
              jobName: { type: 'string', description: '呼出先ジョブ名（指定時はunitsの代わりにジョブを実行）' },
              units: { type: 'array', items: { $ref: '#/$defs/unit' } },
              terminal: { type: 'boolean', description: 'state-machine専用。trueの状態に入るとunits/jobNameを実行してOKで終了する' },
              guidance: { type: 'string', description: 'state-machine専用。手順提示画面に大きく表示する指示文' },
              transitions: {
                type: 'array',
                description: 'state-machine専用。状態の処理後に上から評価する遷移一覧。conditionなしは無条件。ボタン遷移（次へ/戻る/ジャンプ/終了）も可能で、イベント記録にreason=buttonで残る',
                items: {
                  type: 'object',
                  required: ['next'],
                  properties: {
                    condition: { type: 'string', description: '遷移条件式（省略時は無条件）' },
                    next: { type: 'string', description: '遷移先の状態名（状態一覧に必須）' },
                  },
                  additionalProperties: true,
                },
              },
              timeoutSeconds: { type: 'number', minimum: 0, description: 'state-machine専用。この状態の滞在上限秒。超過でtimeoutNextへ（未設定の遷移先ではNG）' },
              timeoutNext: { type: 'string', description: 'state-machine専用。状態タイムアウト時の遷移先の状態名' },
              errorNext: { type: 'string', description: 'state-machine専用。状態の処理・遷移条件が例外を投げたときの遷移先の状態名' },
            },
            additionalProperties: true,
          },
        },
        body: { type: 'array', items: { $ref: '#/$defs/unit' }, description: 'repeat用ユニット列' },
      },
      additionalProperties: true,
    },
    job: {
      type: 'object',
      required: ['id', 'name', 'units', 'finalJudgementExpression'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        version: { type: 'integer', minimum: 1 },
        units: { type: 'array', items: { $ref: '#/$defs/unit' } },
        models: {
          type: 'array',
          description: 'システムモデル定義。形状/NCC/ORBテンプレートとONNXモデル。ジョブのブロックがmodelNameで名前参照する。paramsはモデル生成に関わるものだけ（探索・判定パラメータはブロック側）。編集はモデルタブのみ。旧params.templateUri/modelUriはインポート・読み込み時にここへ自動変換される。',
          items: {
            type: 'object',
            required: ['id', 'name', 'kind', 'file'],
            properties: {
              id: { type: 'string' },
              name: { $ref: '#/$defs/name' },
              kind: { enum: Object.keys(MODEL_KIND_LABELS), description: Object.entries(MODEL_KIND_LABELS).map(([k, v]) => `${k}=${v}`).join(' / ') },
              file: { type: 'string', description: 'モデルファイル（切り取り済みテンプレート画像／.onnx）のパスまたはURI' },
              templateSource: {
                type: 'object',
                description: 'テンプレート作成記録（形状/NCC/ORBのみ、ONNXには付けない）。ファイルまたは撮像から取り込んだ元画像を保持し、その上の矩形範囲を切り取ってfileにした。範囲設定の描画操作はシステムROIと同じだが、これはモデル定義自体でありシステムROI・マスター画像には登録されない。省略時はファイル直接選択（従来形式）でそのまま使える。captureConditionName/sourceNameは由来の記録で参照ではない（撮像条件を消してもモデルは壊れない）。',
                required: ['file', 'width', 'height', 'origin', 'rect'],
                properties: {
                  file: { type: 'string', description: '保持した元画像（アプリ内保存）のパスまたはURI。再編集はこの画像上で行う' },
                  width: { type: 'integer', minimum: 1, description: '元画像の幅px' },
                  height: { type: 'integer', minimum: 1, description: '元画像の高さpx' },
                  origin: { enum: ['file', 'capture'], description: '取り込み方法' },
                  rect: {
                    type: 'object',
                    description: '元画像ピクセル座標の切り取り矩形（整数、最小4×4、元画像内に収まること。検証器で確認）。矩形のみで回転矩形は使わない（角度探索はブロック側パラメータ）',
                    required: ['x', 'y', 'width', 'height'],
                    properties: {
                      x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 },
                      width: { type: 'integer', minimum: 4 }, height: { type: 'integer', minimum: 4 },
                    },
                    additionalProperties: true,
                  },
                  captureConditionName: { type: 'string', description: '撮像時の撮像条件名（由来記録）' },
                  sourceName: { type: 'string', description: '取り込み元（画像ソース名等、由来記録）' },
                  createdAt: { type: 'string' },
                },
                additionalProperties: true,
              },
              params: { type: 'object', description: 'kindごとのモデル生成パラメータ。' + Object.entries(MODEL_PARAM_DEFS).map(([kind, defs]) => `${kind}: ${defs.map((d) => d.key).join(', ') || 'なし'}`).join(' / '), additionalProperties: true },
            },
            additionalProperties: true,
          },
        },
        variables: { type: 'array', items: { $ref: '#/$defs/variable' } },
        resultPageSize: { type: 'integer', minimum: 1, maximum: 500, default: 20, description: '結果ブロックを一度に表示する数' },
        repeatRunCount: { type: 'integer', minimum: 1, maximum: 1000, default: 5, description: '規定回数実行の回数' },
        finalJudgementExpression: { type: 'string', description: '例: 濃淡検査.判定 = OK and ブロブ検査.判定 = OK' },
        imageSave: { enum: ['OK', 'NG', 'all', 'none'] },
      },
      additionalProperties: true,
    },
    system: {
      type: 'object',
      required: ['sources', 'captureUnits'],
      properties: {
        version: { type: 'integer', minimum: 1 },
        sources: { type: 'array', items: { $ref: '#/$defs/imageSource' } },
        captureUnits: { type: 'array', items: { $ref: '#/$defs/captureUnit' } },
        rois: { type: 'array', description: 'システムROI定義（システムブロック、初期名ROI001形式）。ジョブのブロックがroiRefsで名前参照する。編集はROIタブのみ。', items: { $ref: '#/$defs/roi' } },
        preprocessDefs: { type: 'array', description: 'システム前処理定義（システムブロック）。ジョブの前処理ブロックがpreprocessRefNameで名前参照する。', items: { type: 'object', required: ['id', 'name', 'steps'], properties: { id: { type: 'string' }, name: { $ref: '#/$defs/name' }, steps: { type: 'array', items: { $ref: '#/$defs/preprocessStep' } } }, additionalProperties: true } },
        masterImages: {
          type: 'array',
          description: 'マスター画像。ROIはマスター画像に対して描く。複数登録可。',
          items: {
            type: 'object',
            required: ['id', 'name', 'uri', 'width', 'height', 'origin'],
            properties: {
              id: { type: 'string' },
              name: { $ref: '#/$defs/name' },
              uri: { type: 'string' },
              width: { type: 'integer', minimum: 1 },
              height: { type: 'integer', minimum: 1 },
              origin: { enum: ['capture', 'file'] },
              sourceId: { type: 'string' },
              sourceName: { type: 'string', description: '何のソースからのマスター画像か' },
              captureConditionName: { $ref: '#/$defs/name', description: 'マスター画像がぶら下がる撮像条件' },
              createdAt: { type: 'string' },
            },
            additionalProperties: true,
          },
        },
        models: {
          type: 'array',
          description: 'システムモデル定義。形状/NCC/ORBテンプレートとONNXモデル。ジョブのブロックがmodelNameで名前参照する。paramsはモデル生成に関わるものだけ（探索・判定パラメータはブロック側）。編集はモデルタブのみ。旧params.templateUri/modelUriはインポート・読み込み時にここへ自動変換される。',
          items: {
            type: 'object',
            required: ['id', 'name', 'kind', 'file'],
            properties: {
              id: { type: 'string' },
              name: { $ref: '#/$defs/name' },
              kind: { enum: Object.keys(MODEL_KIND_LABELS), description: Object.entries(MODEL_KIND_LABELS).map(([k, v]) => `${k}=${v}`).join(' / ') },
              file: { type: 'string', description: 'モデルファイル（切り取り済みテンプレート画像／.onnx）のパスまたはURI' },
              templateSource: {
                type: 'object',
                description: 'テンプレート作成記録（形状/NCC/ORBのみ、ONNXには付けない）。ファイルまたは撮像から取り込んだ元画像を保持し、その上の矩形範囲を切り取ってfileにした。範囲設定の描画操作はシステムROIと同じだが、これはモデル定義自体でありシステムROI・マスター画像には登録されない。省略時はファイル直接選択（従来形式）でそのまま使える。captureConditionName/sourceNameは由来の記録で参照ではない（撮像条件を消してもモデルは壊れない）。',
                required: ['file', 'width', 'height', 'origin', 'rect'],
                properties: {
                  file: { type: 'string', description: '保持した元画像（アプリ内保存）のパスまたはURI。再編集はこの画像上で行う' },
                  width: { type: 'integer', minimum: 1, description: '元画像の幅px' },
                  height: { type: 'integer', minimum: 1, description: '元画像の高さpx' },
                  origin: { enum: ['file', 'capture'], description: '取り込み方法' },
                  rect: {
                    type: 'object',
                    description: '元画像ピクセル座標の切り取り矩形（整数、最小4×4、元画像内に収まること。検証器で確認）。矩形のみで回転矩形は使わない（角度探索はブロック側パラメータ）',
                    required: ['x', 'y', 'width', 'height'],
                    properties: {
                      x: { type: 'integer', minimum: 0 }, y: { type: 'integer', minimum: 0 },
                      width: { type: 'integer', minimum: 4 }, height: { type: 'integer', minimum: 4 },
                    },
                    additionalProperties: true,
                  },
                  captureConditionName: { type: 'string', description: '撮像時の撮像条件名（由来記録）' },
                  sourceName: { type: 'string', description: '取り込み元（画像ソース名等、由来記録）' },
                  createdAt: { type: 'string' },
                },
                additionalProperties: true,
              },
              params: { type: 'object', description: 'kindごとのモデル生成パラメータ。' + Object.entries(MODEL_PARAM_DEFS).map(([kind, defs]) => `${kind}: ${defs.map((d) => d.key).join(', ') || 'なし'}`).join(' / '), additionalProperties: true },
            },
            additionalProperties: true,
          },
        },
        variables: { type: 'array', items: { $ref: '#/$defs/variable' } },
        debugLog: {
          type: 'object',
          properties: {
            maxFileKiB: { type: 'integer', minimum: 64, maximum: 16384, default: 1024 },
            generations: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
          },
          additionalProperties: true,
        },
        runLog: {
          type: 'object',
          description: 'ブロックログ出力のオーバーレイ描画上限',
          properties: {
            overlayMaxMasks: { type: 'integer', minimum: 1, maximum: 200, default: 20 },
            overlayMaxRunsPerMask: { type: 'integer', minimum: 100, maximum: 50000, default: 3000 },
            overlayMaxBlobs: { type: 'integer', minimum: 1, maximum: 5000, default: 500 },
          },
          additionalProperties: true,
        },
      },
      additionalProperties: true,
    },
    package: {
      type: 'object',
      required: ['format', 'schemaVersion', 'kind', 'payload'],
      properties: {
        format: { const: 'handygazepix' },
        schemaVersion: { type: 'integer', minimum: 1 },
        kind: { enum: ['job', 'units', 'system'] },
        exportedAt: { type: 'string' },
        payload: { description: 'kindに応じてjob / unit配列 / system' },
        assets: { type: 'object', description: 'アセットがある場合はzip化し、manifest.jsonとassets/に分ける' },
      },
      additionalProperties: true,
    },
  },
  oneOf: [{ $ref: '#/$defs/package' }, { $ref: '#/$defs/job' }, { $ref: '#/$defs/system' }],
};

mkdirSync('schema', { recursive: true });
writeFileSync('schema/hgp.schema.json', `${JSON.stringify(schema, null, 2)}\n`);
console.log('wrote schema/hgp.schema.json');
