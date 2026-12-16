// Single source of truth for unit kinds, inspection types, parameters and
// outputs. The JSON Schema in schema/hgp.schema.json is generated from this
// catalog (scripts/generate-schema.mjs); the settings editor and the import
// validator read this catalog directly. Keep it truthful: a parameter listed
// here must actually be read by the engine, otherwise mark it unimplemented.
export type ParamType = 'number' | 'integer' | 'string' | 'boolean' | 'enum';
export interface ParamDef {
  key: string;
  label: string;
  type: ParamType;
  min?: number;
  max?: number;
  default?: number | string | boolean;
  unit?: string;
  options?: string[];
  effect: 'processing' | 'control' | 'communication';
  description?: string;
}
export interface OutputDef {
  key: string;
  label: string;
  type: 'number' | 'integer' | 'string' | 'boolean' | 'array' | 'object';
  unit?: string;
}
export interface UnitTypeDef {
  kind: string;
  inspectionType?: string;
  label: string;
  implemented: 'js' | 'native' | 'partial' | 'unimplemented';
  note?: string;
  params: ParamDef[];
  outputs: OutputDef[];
}

const num = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'number', effect: 'processing', ...extra,
});
const int = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'integer', effect: 'processing', ...extra,
});
const str = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'string', effect: 'processing', ...extra,
});
const bool = (key: string, label: string, extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'boolean', effect: 'processing', ...extra,
});
const en = (key: string, label: string, options: string[], extra: Partial<ParamDef> = {}): ParamDef => ({
  key, label, type: 'enum', options, effect: 'processing', ...extra,
});
const out = (key: string, label: string, type: OutputDef['type'] = 'number', unit?: string): OutputDef => ({
  key, label, type, unit,
});

export const INSPECTION_TYPES: UnitTypeDef[] = [
  {
    kind: 'inspection', inspectionType: 'gray', label: '濃淡検査', implemented: 'js',
    params: [],
    outputs: [out('mean', '平均濃淡'), out('min', '最小濃淡'), out('max', '最大濃淡'), out('count', '画素数', 'integer', 'px'), out('meanR', '平均R'), out('meanG', '平均G'), out('meanB', '平均B')],
  },
  {
    kind: 'inspection', inspectionType: 'area-color', label: 'エリア＋色', implemented: 'js',
    note: '濃淡検査と同じ測定値を返す。色判定はjudgementのmeanR/meanG/meanB上下限で行う。',
    params: [],
    outputs: [out('mean', '平均濃淡'), out('min', '最小濃淡'), out('max', '最大濃淡'), out('count', '画素数', 'integer', 'px'), out('meanR', '平均R'), out('meanG', '平均G'), out('meanB', '平均B')],
  },
  {
    kind: 'inspection', inspectionType: 'blob', label: 'ブロブ', implemented: 'js',
    params: [int('threshold', '2値化しきい値', { min: 0, max: 255, default: 128, description: 'この値以下の画素をブロブとして数える' })],
    outputs: [out('count', 'ブロブ数', 'integer'), out('area', '最大ブロブ面積', 'integer', 'px'), out('centroidX', '重心X', 'number', 'px'), out('centroidY', '重心Y', 'number', 'px'), out('blobs', 'ブロブ一覧', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'profile', label: 'プロファイル', implemented: 'js',
    params: [en('direction', '投影方向', ['x', 'y'], { default: 'x' })],
    outputs: [out('edgePosition', 'エッジ位置', 'number', 'px'), out('edgeWidth', 'エッジ幅', 'number', 'px'), out('peak', 'ピーク値'), out('valley', '谷値'), out('mean', '平均'), out('min', '最小'), out('max', '最大'), out('profile', 'プロファイル点列', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'matching-ncc', label: '形状マッチング（NCC）', implemented: 'partial',
    note: 'テンプレート画像の登録は未実装。現在はデモ画像との照合。',
    params: [],
    outputs: [out('score', '相関スコア'), out('x', '位置X', 'number', 'px'), out('y', '位置Y', 'number', 'px')],
  },
  {
    kind: 'inspection', inspectionType: 'ocr', label: '文字認識', implemented: 'native',
    note: 'ML Kit（日本語）を使用。methodはmlkit。',
    params: [],
    outputs: [out('text', '認識文字列', 'string'), out('count', 'テキストブロック数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'barcode', label: 'コード読取', implemented: 'native',
    note: 'ML Kitバーコードスキャンを使用。methodはmlkit。',
    params: [],
    outputs: [out('count', '読取数', 'integer'), out('values', '読取値一覧', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'object-mlkit', label: '物体検出（ML Kit）', implemented: 'native',
    params: [],
    outputs: [out('count', '検出数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'pose-mlkit', label: '姿勢検出（ML Kit）', implemented: 'native',
    params: [],
    outputs: [out('count', 'ランドマーク数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'face', label: '顔検出', implemented: 'native',
    params: [],
    outputs: [out('count', '顔数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'analog-meter', label: 'アナログメーター', implemented: 'unimplemented',
    note: '処理は未実装。実行するとcount:0が返る。中心・角度パラメータは将来用で現在は効かないため定義しない。',
    params: [],
    outputs: [out('count', '検出数', 'integer')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-detection', label: 'ONNX物体検出', implemented: 'partial',
    note: 'モデルの読み込み確認まで。前処理・後処理契約はモデル登録時に検証する。',
    params: [str('modelUri', 'モデルURI', { default: '' })],
    outputs: [out('modelLoaded', 'モデル読込', 'boolean'), out('inputs', '入力名一覧', 'array'), out('outputs', '出力名一覧', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-segmentation', label: 'セグメンテーション', implemented: 'partial',
    note: 'モデルの読み込み確認まで。マスク面積判定は未実装。',
    params: [str('modelUri', 'モデルURI', { default: '' })],
    outputs: [out('modelLoaded', 'モデル読込', 'boolean'), out('inputs', '入力名一覧', 'array'), out('outputs', '出力名一覧', 'array')],
  },
  {
    kind: 'inspection', inspectionType: 'onnx-classification', label: 'ONNX分類', implemented: 'partial',
    note: 'モデルの読み込み確認まで。',
    params: [str('modelUri', 'モデルURI', { default: '' })],
    outputs: [out('modelLoaded', 'モデル読込', 'boolean'), out('inputs', '入力名一覧', 'array'), out('outputs', '出力名一覧', 'array')],
  },
];

export const UNIT_KINDS: UnitTypeDef[] = [
  {
    kind: 'capture', label: '撮像', implemented: 'js',
    note: 'captureUnitIdでシステム登録の撮像ユニットを指定する。',
    params: [],
    outputs: [out('frameId', 'フレームID', 'string'), out('sourceId', 'ソースID', 'string'), out('width', '幅', 'integer', 'px'), out('height', '高さ', 'integer', 'px'), out('uri', '画像URI', 'string')],
  },
  { kind: 'inspection', label: '検査', implemented: 'js', note: 'inspectionTypeで検査種別を指定する。種別ごとの定義はINSPECTION_TYPES参照。', params: [], outputs: [] },
  {
    kind: 'switch', label: '分岐', implemented: 'js',
    note: 'cases配列に条件とユニット列を持つ。conditionの無いケースがdefault。フォールスルーしない。',
    params: [],
    outputs: [out('case', '選択ケース', 'string')],
  },
  {
    kind: 'repeat', label: '繰り返し', implemented: 'js',
    note: 'body配列のユニット列を繰り返す。',
    params: [
      int('count', '回数', { min: 0, max: 100000, default: 3, effect: 'control' }),
      int('maxCount', '最大回数', { min: 0, max: 100000, default: 100, effect: 'control' }),
      num('timeoutSeconds', 'タイムアウト', { min: 0, default: 60, unit: 's', effect: 'control' }),
      str('until', '終了条件式', { default: '', effect: 'control', description: '成立したら繰り返しを抜ける式' }),
    ],
    outputs: [out('timeout', 'タイムアウト', 'boolean')],
  },
  { kind: 'break', label: 'break', implemented: 'js', params: [], outputs: [] },
  { kind: 'continue', label: 'continue', implemented: 'js', params: [], outputs: [] },
  {
    kind: 'wait', label: '手動待機', implemented: 'js',
    params: [
      str('message', '表示文', { default: 'ステップ2', effect: 'control' }),
      num('timeoutSeconds', 'タイムアウト（0で無効）', { min: 0, default: 0, unit: 's', effect: 'control' }),
      en('timeoutAction', 'タイムアウト時の動作', ['ng-next', 'abort'], { default: 'ng-next', effect: 'control' }),
    ],
    outputs: [out('action', '操作', 'string'), out('reason', '理由', 'string')],
  },
  {
    kind: 'arithmetic', label: '四則演算', implemented: 'js',
    params: [str('expression', '代入式（複数行可）', { default: '', effect: 'control', description: '例: job.NG数 = job.NG数 + 1' })],
    outputs: [],
  },
  {
    kind: 'job-call', label: 'ジョブ呼出', implemented: 'js',
    note: 'params.jobNameで呼出先ジョブ名を指定する（旧jobIdも読む）。連鎖時にユニット名衝突をチェックする。',
    params: [
      str('jobName', '呼出先ジョブ名', { default: '', effect: 'control' }),
      int('maxDepth', '深さ上限', { min: 1, max: 100, default: 10, effect: 'control' }),
    ],
    outputs: [out('judgement', '呼出先判定', 'string')],
  },
  {
    kind: 'job-end', label: 'ジョブ終了', implemented: 'js',
    params: [en('judgement', '終了判定', ['OK', 'NG'], { default: 'OK', effect: 'control' })],
    outputs: [],
  },
  {
    kind: 'communication', label: '通信', implemented: 'js',
    params: [
      en('protocol', 'プロトコル', ['http', 'tcp', 'udp', 'mqtt'], { default: 'http', effect: 'communication' }),
      str('url', 'URL（http/mqtt）', { default: '', effect: 'communication' }),
      str('host', 'ホスト（tcp/udp）', { default: '', effect: 'communication' }),
      int('port', 'ポート（tcp/udp）', { min: 1, max: 65535, effect: 'communication' }),
      str('topic', 'トピック（mqtt）', { default: 'inspection/result', effect: 'communication' }),
      en('method', 'HTTPメソッド', ['GET', 'POST', 'PUT', 'DELETE'], { default: 'POST', effect: 'communication' }),
      str('payload', '送信データ', { default: '{}', effect: 'communication' }),
    ],
    outputs: [out('sent', '送信完了', 'boolean'), out('status', 'HTTPステータス', 'integer'), out('ok', 'HTTP成功', 'boolean')],
  },
  {
    kind: 'plc', label: 'PLC（三菱MC）', implemented: 'js',
    params: [
      en('series', 'シリーズ', ['Q', 'iQ-R'], { default: 'Q', effect: 'communication' }),
      en('frame', 'フレーム', ['3E-binary', '4E-binary', '3E-ascii', '4E-ascii'], { default: '3E-binary', effect: 'communication', description: '現在は3Eバイナリのみ実装' }),
      str('host', 'ホスト', { default: '192.168.0.10', effect: 'communication' }),
      int('port', 'ポート', { min: 1, max: 65535, default: 5000, effect: 'communication' }),
      str('device', 'デバイス', { default: 'D', effect: 'communication' }),
      int('address', 'アドレス', { min: 0, default: 100, effect: 'communication' }),
      en('operation', '操作', ['read', 'write'], { default: 'read', effect: 'communication' }),
      int('count', '点数', { min: 1, max: 960, default: 1, effect: 'communication' }),
      int('value', '書込値', { default: 0, effect: 'communication' }),
    ],
    outputs: [out('endCode', '終了コード', 'integer'), out('values', '読出値一覧', 'array')],
  },
];

export const PREPROCESS_TYPES: { type: string; label: string; params: ParamDef[] }[] = [
  { type: 'blur', label: 'ぼかし', params: [int('radius', '半径', { min: 0, max: 50, default: 2, unit: 'px' })] },
  { type: 'smoothed-difference', label: '平滑化差分', params: [int('smallRadius', '小半径', { min: 0, max: 50, default: 1, unit: 'px' }), int('largeRadius', '大半径', { min: 1, max: 100, default: 5, unit: 'px' }), num('offset', 'オフセット', { min: 0, max: 255, default: 128 })] },
  { type: 'threshold', label: '2値化', params: [int('threshold', 'しきい値', { min: 0, max: 255, default: 128 })] },
  { type: 'adaptive-threshold', label: '適応的2値化', params: [int('threshold', 'しきい値', { min: 0, max: 255, default: 128 })] },
  { type: 'invert', label: '反転', params: [] },
  { type: 'contrast', label: 'コントラスト', params: [num('factor', '係数', { min: 0, max: 10, default: 1.2 })] },
  { type: 'edge', label: 'エッジ抽出', params: [] },
  { type: 'lens-distortion', label: 'レンズ歪み補正', params: [num('amount', '補正量', { min: -100, max: 100, default: 0 })] },
  { type: 'color-extract', label: '色抽出', params: [num('hue', '色相', { min: 0, max: 360, default: 0 })] },
];

export function findUnitType(kind: string, inspectionType?: string): UnitTypeDef | null {
  if (kind === 'inspection') return INSPECTION_TYPES.find((t) => t.inspectionType === inspectionType) ?? null;
  return UNIT_KINDS.find((t) => t.kind === kind) ?? null;
}

// Legacy judgement params read by older jobs. New jobs use the judgement list.
export const LEGACY_JUDGEMENT_PARAMS = ['minMean', 'maxMean', 'minCount', 'minScore', 'allowPositionCorrectionFailure'];
