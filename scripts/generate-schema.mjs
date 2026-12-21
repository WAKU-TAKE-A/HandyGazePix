// Generates schema/hgp.schema.json from src/core/unitCatalog.ts, the single
// source of truth. Run: npm run generate:schema
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

execSync(
  'npx tsc src/core/unitCatalog.ts --module commonjs --target es2022 --moduleResolution node --outDir .test-build --skipLibCheck',
  { stdio: 'inherit' },
);
const require = createRequire(import.meta.url);
const { INSPECTION_TYPES, UNIT_KINDS, PREPROCESS_TYPES } = require('../.test-build/unitCatalog.js');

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
  $defs: {
    name: { type: 'string', pattern: NAME_PATTERN, description: '半角英数・日本語・アンダースコアのみ。全角英数・半角カタカナ禁止。' },
    roi: {
      type: 'object',
      required: ['id', 'name', 'shape', 'x', 'y', 'width', 'height', 'maskMode'],
      properties: {
        id: { type: 'string' },
        name: { $ref: '#/$defs/name' },
        shape: { enum: ['rect', 'rotated-rect', 'circle', 'polygon', 'annulus', 'free', 'line', 'region'], description: 'region=ランレングスregion（HALCON region的ROI）。実体はファイルに保存し、regionFileで参照する。円・矩形等のシステムROIはJSON管理。' },
        regionFile: { type: 'string', description: 'shape=regionのとき必須。保存済みランレングスregionファイル（hgp-region-v1）への参照。ラン実体はJSONに書かない。' },
        x: { type: 'number' }, y: { type: 'number' },
        width: { type: 'number', exclusiveMinimum: 0 },
        height: { type: 'number', exclusiveMinimum: 0 },
        points: { type: 'array', items: { type: 'object', required: ['x', 'y'], properties: { x: { type: 'number' }, y: { type: 'number' } } } },
        angle: { type: 'number', description: 'rotated-rectの回転角（度、中心まわり）' },
        lineWidth: { type: 'number', exclusiveMinimum: 0, description: 'lineの太さ（px）' },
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
      description: '出力値ごとの上下限。min/max/equalsのいずれかが必要。outputはキー単体か配列セレクタ（widths[0]、widths[*]、widths[1:5]、widths[:10]、widths[5:]、rois[*].width）。aggregate既定はall。',
      properties: {
        roi: { type: 'string', description: '対象ROI名（roiRefsで参照したシステムROI名、またはroiBlockName経由のRetRoi[i]）。複数ROIではROIごとに別々の判定を持つ。' },
        output: { type: 'string' },
        aggregate: { enum: ['all', 'any', 'max', 'min', 'mean', 'count'], description: '配列判定の集約。all=全要素、any=1つでも、max/min/mean/count=集約値で比較。空配列はcount以外NG、範囲外添字はNG。' },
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
        inspectionType: { enum: INSPECTION_TYPES.map((t) => t.inspectionType) },
        method: { enum: ['mlkit', 'rf-detr', 'yolox', 'opencv', 'js'] },
        captureUnitId: { type: 'string' },
        captureUnitName: { $ref: '#/$defs/name', description: '撮像条件名での参照（推奨）' },
        captureBlockName: { $ref: '#/$defs/name', description: '検査対象の撮像／前処理／位置補正ブロック名。直前前提にしない。' },
        targetBlockNames: { type: 'array', items: { $ref: '#/$defs/name' }, description: 'AND/OR判定ブロックの対象ブロック名一覧。先行ブロックのみ。' },
        rois: { type: 'array', items: { $ref: '#/$defs/roi' }, description: '廃止。旧形式のブロック内ROIで、読み込み・インポート時にシステムROIへ移行されroiRefs参照に付け替えられる。新規作成では書かない（検証器がエラーにする）。' },
        roiBlockName: { $ref: '#/$defs/name', description: 'ROIを出力する先行ブロック名（エリア抽出・ブロブ・最小矩形/円のみ）。そのRetRoi[i]（ランレングスregion）出力をこのブロックの入力ROIとして使う（検査・前処理・位置補正ブロック）。全regionが対象で、個別選択は未対応。' },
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
          description: 'switch用。conditionの無いケースがdefault。',
          items: {
            type: 'object',
            required: ['id', 'label', 'units'],
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              condition: { type: 'string' },
              units: { type: 'array', items: { $ref: '#/$defs/unit' } },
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
        variables: { type: 'array', items: { $ref: '#/$defs/variable' } },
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
        variables: { type: 'array', items: { $ref: '#/$defs/variable' } },
        debugLog: {
          type: 'object',
          properties: {
            maxFileKiB: { type: 'integer', minimum: 64, maximum: 16384, default: 1024 },
            generations: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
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
