// ONNX inference pre/post-processing (推測契約・判断待ち, 2026-12-19).
// Pure logic only: tensor in, measurements out. The platform layer
// (src/platform/onnxInspect.ts) owns the session, the image resize and the
// JPEG decode; everything here is testable with synthetic tensors.
//
// Contracts (guessed; see handygazepix-decision-pending.md item 5):
// - rf-detr detection: pred_logits [1,Q,C] + pred_boxes [1,Q,4]
//   (cxcywh normalized to the ROI crop), sigmoid scores, per-class NMS.
//   All C classes are real classes (no background class).
// - yolox detection: [1,N,5+C] already-decoded cxcywh in input pixels,
//   objectness * class score, per-class NMS. Raw grid/stride output that
//   still needs anchor decoding is NOT this contract.
// - classification (generic): [1,C] or [C] logits, softmax, top1/topK.
// - rf-detr-seg: pred_logits [1,Q,C] + pred_boxes [1,Q,4] +
//   pred_masks [1,Q,H,W] mask logits; best class per query, no NMS
//   (set prediction), mask binarized at sigmoid >= maskThreshold.
// - generic segmentation: [1,C,H,W] logits, per-pixel argmax, per-class
//   area ratio and centroid.
// Output shapes that do not match the contract are a reasoned error naming
// the expected and actual shapes; nothing is silently ignored.

import { maskGridToRunLengthRegion } from './detectionRegions';
import type { RunLengthRegion } from './types';

export interface OnnxTensor {
  data: ArrayLike<number>;
  dims: number[];
}

export type OnnxInspectionType = 'onnx-detection' | 'onnx-classification' | 'onnx-segmentation';

/** Where the model input came from, for mapping results back to the frame. */
export interface OnnxGeometry {
  /** ROI crop size in the original frame, px. */
  sourceWidth: number;
  sourceHeight: number;
  /** ROI crop top-left in the original frame, px. */
  offsetX: number;
  offsetY: number;
  /** Model input size the crop was resized to, px. */
  inputWidth: number;
  inputHeight: number;
  /** Original full-frame size, px (optional; defaults to offset + source size). */
  frameWidth?: number;
  frameHeight?: number;
}

export interface OnnxParams {
  modelUri: string;
  contract: string;
  inputWidth: number;
  inputHeight: number;
  mean: [number, number, number];
  std: [number, number, number];
  labels: string[];
  /** Detection / segmentation only. Classification always returns top1. */
  scoreThreshold?: number;
  /** Detection only. */
  nmsThreshold?: number;
  maxDetections?: number;
  /** Segmentation only. */
  maskThreshold?: number;
  /** Classification only. */
  topK?: number;
}

export interface Detection {
  label: string;
  index: number;
  score: number;
  /** Top-left and size in original-frame px. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Segment {
  label: string;
  index: number;
  score: number;
  /** Mask area / ROI crop area. */
  maskAreaRatio: number;
  /** Mask centroid in original-frame px. */
  centroidX: number;
  centroidY: number;
  /** Box in original-frame px (rf-detr-seg only). */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

// Defaults must match src/core/unitCatalog.ts (a test asserts this).
const IMAGENET_MEAN: [number, number, number] = [0.485, 0.456, 0.406];
const IMAGENET_STD: [number, number, number] = [0.229, 0.224, 0.225];

export const ONNX_CONTRACTS: Record<OnnxInspectionType, string[]> = {
  'onnx-detection': ['rf-detr', 'yolox'],
  'onnx-classification': ['generic'],
  'onnx-segmentation': ['rf-detr-seg', 'generic'],
};

export function parseLabels(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  return raw.split(',').map((s) => s.trim());
}

export function labelFor(labels: string[], index: number): string {
  const label = labels[index];
  return label ? label : String(index);
}

function numParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const v = params[key];
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`ONNXパラメータ ${key} が数値ではありません: ${String(v)}`);
  return n;
}

function thresholdParam(params: Record<string, unknown>, key: string, fallback: number): number {
  const n = numParam(params, key, fallback);
  if (n < 0 || n > 1) throw new Error(`ONNXパラメータ ${key} は0〜1でなければなりません（現在: ${n}）`);
  return n;
}

function positiveIntParam(
  params: Record<string, unknown>,
  key: string,
  fallback: number,
  max: number,
): number {
  const n = numParam(params, key, fallback);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error(`ONNXパラメータ ${key} は1〜${max}の整数でなければなりません（現在: ${n}）`);
  }
  return n;
}

/** Resolve and validate unit params. Throws a reasoned error, never guesses silently. */
export function resolveOnnxParams(
  type: OnnxInspectionType,
  params: Record<string, unknown> | undefined,
): OnnxParams {
  const p = params ?? {};
  const modelUri = typeof p.modelUri === 'string' ? p.modelUri.trim() : '';
  if (!modelUri) {
    throw new Error('ONNXモデルが未指定です（モデルタブで定義し、ブロックでmodelNameを選択してください）');
  }
  const contracts = ONNX_CONTRACTS[type];
  const contract = typeof p.contract === 'string' && p.contract !== '' ? p.contract : contracts[0];
  if (!contracts.includes(contract)) {
    throw new Error(
      `ONNX契約 contract=${contract} は ${type} では使えません（選択肢: ${contracts.join(' / ')}）`,
    );
  }
  const sizeDefault = type === 'onnx-classification' ? 224 : 640;
  const mean: [number, number, number] = [
    numParam(p, 'meanR', IMAGENET_MEAN[0]),
    numParam(p, 'meanG', IMAGENET_MEAN[1]),
    numParam(p, 'meanB', IMAGENET_MEAN[2]),
  ];
  const std: [number, number, number] = [
    numParam(p, 'stdR', IMAGENET_STD[0]),
    numParam(p, 'stdG', IMAGENET_STD[1]),
    numParam(p, 'stdB', IMAGENET_STD[2]),
  ];
  for (let c = 0; c < 3; c++) {
    if (!(std[c] > 0)) {
      throw new Error(`ONNXパラメータ std${'RGB'[c]} は正の数でなければなりません（現在: ${std[c]}）`);
    }
  }
  const out: OnnxParams = {
    modelUri,
    contract,
    inputWidth: positiveIntParam(p, 'inputWidth', sizeDefault, 4096),
    inputHeight: positiveIntParam(p, 'inputHeight', sizeDefault, 4096),
    mean,
    std,
    labels: parseLabels(p.labels),
  };
  if (type === 'onnx-detection' || type === 'onnx-segmentation') {
    out.scoreThreshold = thresholdParam(p, 'scoreThreshold', 0.5);
  }
  if (type === 'onnx-detection') {
    out.nmsThreshold = thresholdParam(p, 'nmsThreshold', 0.5);
    out.maxDetections = positiveIntParam(p, 'maxDetections', 100, 10000);
  }
  if (type === 'onnx-segmentation') {
    out.maskThreshold = thresholdParam(p, 'maskThreshold', 0.5);
  }
  if (type === 'onnx-classification') {
    out.topK = positiveIntParam(p, 'topK', 5, 1000);
  }
  return out;
}

export interface OnnxInputSizeResolution {
  /** Effective input size to resize to / build the tensor with, px. */
  width: number;
  height: number;
  /** Where the effective size came from, per dimension combined. */
  source: 'model' | 'defined' | 'mixed';
  /** A static model dimension differs from the defined value. */
  mismatch: boolean;
  /** At least one of height/width is a dynamic (symbolic) dimension. */
  dynamic: boolean;
  /**
   * False when the shape is not a readable 4D NCHW shape at all; the
   * defined size is used and the caller must say so (never silently).
   */
  shapeReadable: boolean;
  /** Static model dimensions, when the model fixes them. */
  modelWidth?: number;
  modelHeight?: number;
}

/**
 * Decide the effective model input size from the session's input
 * metadata shape (NCHW: shape[2] = height, shape[3] = width) and the
 * size stored on the model definition (2026-12-26 device bug: an
 * RF-DETR Nano with a fixed 384x384 input was fed the defined
 * 640x640 and rejected it).
 *
 * A static dimension (positive integer) is the model's truth and wins
 * over the defined value; a disagreement sets `mismatch` so the caller
 * can log both values. A dynamic dimension (symbolic string, 0,
 * negative, or missing element) takes the defined value. A shape that
 * is not 4-dimensional, or carries an element that is neither a number
 * nor a string, is unreadable: defined size plus `shapeReadable:
 * false`, again for the caller to surface.
 */
export function resolveOnnxInputSize(
  shape: readonly (number | string)[] | null | undefined,
  definedWidth: number,
  definedHeight: number,
): OnnxInputSizeResolution {
  for (const [key, value] of [['inputWidth', definedWidth], ['inputHeight', definedHeight]] as const) {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`ONNX定義入力サイズ ${key} は正の整数でなければなりません（現在: ${value}）`);
    }
  }
  const defined: OnnxInputSizeResolution = {
    width: definedWidth,
    height: definedHeight,
    source: 'defined',
    mismatch: false,
    dynamic: false,
    shapeReadable: false,
  };
  if (!Array.isArray(shape) || shape.length !== 4) return defined;
  // Per dimension: positive integer = static, string / 0 / negative /
  // missing element = dynamic, anything else = unreadable shape.
  const dim = (value: number | string | undefined): number | 'dynamic' | 'unreadable' => {
    if (value === undefined || typeof value === 'string') return 'dynamic';
    if (typeof value !== 'number' || Number.isNaN(value)) return 'unreadable';
    if (value <= 0) return 'dynamic';
    return Number.isInteger(value) ? value : 'unreadable';
  };
  const height = dim(shape[2]);
  const width = dim(shape[3]);
  if (height === 'unreadable' || width === 'unreadable') return defined;
  const modelHeight = typeof height === 'number' ? height : undefined;
  const modelWidth = typeof width === 'number' ? width : undefined;
  return {
    width: modelWidth ?? definedWidth,
    height: modelHeight ?? definedHeight,
    source:
      modelWidth !== undefined && modelHeight !== undefined
        ? 'model'
        : modelWidth === undefined && modelHeight === undefined
          ? 'defined'
          : 'mixed',
    mismatch:
      (modelWidth !== undefined && modelWidth !== definedWidth) ||
      (modelHeight !== undefined && modelHeight !== definedHeight),
    dynamic: modelWidth === undefined || modelHeight === undefined,
    shapeReadable: true,
    modelWidth,
    modelHeight,
  };
}

/**
 * RGBA (already resized to the model input size by the platform layer) to
 * NCHW float32: (pixel/255 - mean) / std per RGB channel. This loop only
 * ever touches model-input-size data, never the full inspection image;
 * the resize itself is done by a library (expo-image-manipulator).
 */
export function buildInputTensor(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  mean: [number, number, number],
  std: [number, number, number],
): Float32Array {
  if (rgba.length < width * height * 4) {
    throw new Error(
      `ONNX入力画像データが不足しています: 期待 ${width}x${height} RGBA (${width * height * 4}要素)、実際 ${rgba.length}要素`,
    );
  }
  const plane = width * height;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) {
      out[c * plane + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
    }
  }
  return out;
}

export function buildInputTensorFromRgb(
  rgb: ArrayLike<number>,
  width: number,
  height: number,
  mean: [number, number, number],
  std: [number, number, number],
): Float32Array {
  if (rgb.length < width * height * 3) {
    throw new Error(
      `ONNX入力画像データが不足しています: 期待 ${width}x${height} RGB (${width * height * 3}要素)、実際 ${rgb.length}要素`,
    );
  }
  const plane = width * height;
  const out = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) {
      out[c * plane + i] = (rgb[i * 3 + c] / 255 - mean[c]) / std[c];
    }
  }
  return out;
}

export function sigmoid(x: number): number {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

export function softmax(logits: ArrayLike<number>): number[] {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
  const out = new Array<number>(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    out[i] = Math.exp(logits[i] - max);
    sum += out[i];
  }
  for (let i = 0; i < logits.length; i++) out[i] /= sum;
  return out;
}

function iou(a: Detection, b: Detection): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/** Per-class NMS. Input need not be sorted; output is score-descending. */
export function nmsPerClass(detections: Detection[], iouThreshold: number): Detection[] {
  const sorted = [...detections].sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];
  for (const det of sorted) {
    if (kept.some((k) => k.index === det.index && iou(k, det) > iouThreshold)) continue;
    kept.push(det);
  }
  return kept;
}

function shapeError(contract: string, expected: string, outputs: Record<string, OnnxTensor>): Error {
  const actual = Object.entries(outputs)
    .map(([name, t]) => `${name}=[${t.dims.join(', ')}]`)
    .join(', ');
  return new Error(
    `ONNX出力形状が契約（${contract}）と合いません: 期待 ${expected}、実際 ${actual || '出力なし'}`,
  );
}

function checkDataLength(contract: string, name: string, tensor: OnnxTensor): void {
  const expected = tensor.dims.reduce((a, d) => a * d, 1);
  if (tensor.data.length < expected) {
    throw new Error(
      `ONNX出力 ${name} のデータ長が形状と合いません（契約: ${contract}）: 形状 [${tensor.dims.join(', ')}] には ${expected}要素が必要、実際 ${tensor.data.length}要素`,
    );
  }
}

/**
 * Pick an output tensor by name hint first, then by shape predicate.
 * Returns null when nothing matches; the caller raises the shape error
 * listing every output so the mismatch is diagnosable from the log.
 */
function pickOutput(
  outputs: Record<string, OnnxTensor>,
  nameHints: string | string[],
  shapeOk: (dims: number[]) => boolean,
): { name: string; tensor: OnnxTensor } | null {
  const hints = Array.isArray(nameHints) ? nameHints : [nameHints];
  const entries = Object.entries(outputs);
  const byName = entries.find(
    ([name, t]) => hints.some((h) => name.toLowerCase().includes(h)) && shapeOk(t.dims),
  );
  if (byName) return { name: byName[0], tensor: byName[1] };
  const byShape = entries.filter(([, t]) => shapeOk(t.dims));
  if (byShape.length === 1) return { name: byShape[0][0], tensor: byShape[0][1] };
  return null;
}

const isLogitsShape = (dims: number[]) => dims.length === 3 && dims[0] === 1 && dims[2] >= 1;
const isBoxesShape = (dims: number[]) => dims.length === 3 && dims[0] === 1 && dims[2] === 4;

function detectionResult(detections: Detection[]) {
  return {
    count: detections.length,
    bestScore: detections[0]?.score ?? 0,
    bestLabel: detections[0]?.label ?? '',
    detections,
  };
}

function decodeRfDetrDetection(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  const boxesPick = pickOutput(outputs, ['box', 'det'], isBoxesShape);
  const logitsPick = pickOutput(
    outputs,
    ['logit', 'label'],
    (dims) => isLogitsShape(dims) && dims !== boxesPick?.tensor.dims,
  );
  if (!logitsPick || !boxesPick || logitsPick.name === boxesPick.name) {
    throw shapeError('rf-detr', 'pred_logits [1,Q,C] + pred_boxes [1,Q,4]', outputs);
  }
  const [, queries, classes] = logitsPick.tensor.dims;
  if (boxesPick.tensor.dims[1] !== queries) {
    throw shapeError(
      'rf-detr',
      `pred_logits [1,Q,C] + pred_boxes [1,Q,4]（Q一致）`,
      outputs,
    );
  }
  checkDataLength('rf-detr', logitsPick.name, logitsPick.tensor);
  checkDataLength('rf-detr', boxesPick.name, boxesPick.tensor);
  const logits = logitsPick.tensor.data;
  const boxes = boxesPick.tensor.data;
  const threshold = params.scoreThreshold ?? 0.5;
  const candidates: Detection[] = [];
  for (let q = 0; q < queries; q++) {
    const cx = boxes[q * 4];
    const cy = boxes[q * 4 + 1];
    const w = boxes[q * 4 + 2];
    const h = boxes[q * 4 + 3];
    if (!(w > 0) || !(h > 0)) continue;
    for (let c = 0; c < classes; c++) {
      const score = sigmoid(logits[q * classes + c]);
      if (score < threshold) continue;
      candidates.push({
        label: labelFor(params.labels, c),
        index: c,
        score,
        x: geo.offsetX + (cx - w / 2) * geo.sourceWidth,
        y: geo.offsetY + (cy - h / 2) * geo.sourceHeight,
        width: w * geo.sourceWidth,
        height: h * geo.sourceHeight,
      });
    }
  }
  const kept = nmsPerClass(candidates, params.nmsThreshold ?? 0.5).slice(
    0,
    params.maxDetections ?? 100,
  );
  return detectionResult(kept);
}

function decodeYoloxDetection(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  const pick = pickOutput(
    outputs,
    'output',
    (dims) => dims.length === 3 && dims[0] === 1 && dims[2] >= 6,
  );
  if (!pick) throw shapeError('yolox', '[1,N,5+C]（C>=1）', outputs);
  checkDataLength('yolox', pick.name, pick.tensor);
  const [, anchors, stride] = pick.tensor.dims;
  const classes = stride - 5;
  const data = pick.tensor.data;
  const threshold = params.scoreThreshold ?? 0.5;
  const scaleX = geo.sourceWidth / geo.inputWidth;
  const scaleY = geo.sourceHeight / geo.inputHeight;
  const candidates: Detection[] = [];
  for (let n = 0; n < anchors; n++) {
    const base = n * stride;
    const cx = data[base];
    const cy = data[base + 1];
    const w = data[base + 2];
    const h = data[base + 3];
    const objectness = data[base + 4];
    if (!(w > 0) || !(h > 0)) continue;
    for (let c = 0; c < classes; c++) {
      const score = objectness * data[base + 5 + c];
      if (score < threshold) continue;
      candidates.push({
        label: labelFor(params.labels, c),
        index: c,
        score,
        x: geo.offsetX + (cx - w / 2) * scaleX,
        y: geo.offsetY + (cy - h / 2) * scaleY,
        width: w * scaleX,
        height: h * scaleY,
      });
    }
  }
  const kept = nmsPerClass(candidates, params.nmsThreshold ?? 0.5).slice(
    0,
    params.maxDetections ?? 100,
  );
  return detectionResult(kept);
}

export function decodeDetection(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  return params.contract === 'yolox'
    ? decodeYoloxDetection(outputs, params, geo)
    : decodeRfDetrDetection(outputs, params, geo);
}

export function decodeClassification(outputs: Record<string, OnnxTensor>, params: OnnxParams) {
  const pick = pickOutput(
    outputs,
    'logit',
    (dims) =>
      (dims.length === 1 && dims[0] >= 1) ||
      (dims.length === 2 && dims[0] === 1 && dims[1] >= 1),
  );
  if (!pick) throw shapeError('generic分類', '[1,C] または [C]', outputs);
  checkDataLength('generic分類', pick.name, pick.tensor);
  const classes = pick.tensor.dims[pick.tensor.dims.length - 1];
  const logits = Array.from({ length: classes }, (_, i) => pick.tensor.data[i]);
  const probs = softmax(logits);
  const ranked = probs
    .map((score, index) => ({ label: labelFor(params.labels, index), score, index }))
    .sort((a, b) => b.score - a.score);
  const topK = ranked.slice(0, Math.min(params.topK ?? 5, classes));
  return { label: topK[0].label, score: topK[0].score, index: topK[0].index, topK };
}

function segmentationResult(segments: Segment[], regions?: RunLengthRegion[]) {
  const best = segments[0];
  const out: {
    count: number;
    bestLabel: string;
    bestScore: number;
    maskAreaRatio: number;
    centroidX: number;
    centroidY: number;
    segments: Segment[];
    __regions?: RunLengthRegion[];
  } = {
    count: segments.length,
    bestLabel: best?.label ?? '',
    bestScore: best?.score ?? 0,
    maskAreaRatio: best?.maskAreaRatio ?? 0,
    centroidX: best?.centroidX ?? 0,
    centroidY: best?.centroidY ?? 0,
    segments,
  };
  if (regions) out.__regions = regions;
  return out;
}

function decodeRfDetrSegmentation(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  const masksPick = pickOutput(
    outputs,
    'mask',
    (dims) => dims.length === 4 && dims[0] === 1 && dims[2] >= 1 && dims[3] >= 1,
  );
  const boxesPick = pickOutput(outputs, ['box', 'det'], isBoxesShape);
  const logitsPick = pickOutput(
    outputs,
    ['logit', 'label'],
    (dims) => isLogitsShape(dims) && dims !== boxesPick?.tensor.dims,
  );
  if (!logitsPick || !boxesPick || !masksPick || logitsPick.name === boxesPick.name) {
    throw shapeError(
      'rf-detr-seg',
      'pred_logits [1,Q,C] + pred_boxes [1,Q,4] + pred_masks [1,Q,H,W]',
      outputs,
    );
  }
  const [, queries, classes] = logitsPick.tensor.dims;
  const [, maskQueries, maskH, maskW] = masksPick.tensor.dims;
  if (boxesPick.tensor.dims[1] !== queries || maskQueries !== queries) {
    throw shapeError(
      'rf-detr-seg',
      'pred_logits [1,Q,C] + pred_boxes [1,Q,4] + pred_masks [1,Q,H,W]（Q一致）',
      outputs,
    );
  }
  checkDataLength('rf-detr-seg', logitsPick.name, logitsPick.tensor);
  checkDataLength('rf-detr-seg', boxesPick.name, boxesPick.tensor);
  checkDataLength('rf-detr-seg', masksPick.name, masksPick.tensor);
  const logits = logitsPick.tensor.data;
  const boxes = boxesPick.tensor.data;
  const masks = masksPick.tensor.data;
  const threshold = params.scoreThreshold ?? 0.5;
  const maskThreshold = params.maskThreshold ?? 0.5;
  const frameWidth = geo.frameWidth ?? Math.ceil(geo.offsetX + geo.sourceWidth);
  const frameHeight = geo.frameHeight ?? Math.ceil(geo.offsetY + geo.sourceHeight);
  const entries: { segment: Segment; region: RunLengthRegion }[] = [];
  for (let q = 0; q < queries; q++) {
    let bestClass = 0;
    let bestScore = -1;
    for (let c = 0; c < classes; c++) {
      const score = sigmoid(logits[q * classes + c]);
      if (score > bestScore) {
        bestScore = score;
        bestClass = c;
      }
    }
    if (bestScore < threshold) continue;
    const cx = boxes[q * 4];
    const cy = boxes[q * 4 + 1];
    const w = boxes[q * 4 + 2];
    const h = boxes[q * 4 + 3];
    // Mask statistics over model-output-size data (data化後の配列計算).
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    const maskBase = q * maskH * maskW;
    const maskBits = new Uint8Array(maskH * maskW);
    for (let y = 0; y < maskH; y++) {
      for (let x = 0; x < maskW; x++) {
        if (sigmoid(masks[maskBase + y * maskW + x]) >= maskThreshold) {
          maskBits[y * maskW + x] = 1;
          count++;
          sumX += x;
          sumY += y;
        }
      }
    }
    const region = maskGridToRunLengthRegion(
      maskBits,
      maskW,
      maskH,
      geo.offsetX,
      geo.offsetY,
      geo.sourceWidth,
      geo.sourceHeight,
      frameWidth,
      frameHeight,
    );
    const boxX = geo.offsetX + (cx - w / 2) * geo.sourceWidth;
    const boxY = geo.offsetY + (cy - h / 2) * geo.sourceHeight;
    entries.push({
      segment: {
        label: labelFor(params.labels, bestClass),
        index: bestClass,
        score: bestScore,
        maskAreaRatio: count / (maskH * maskW),
        // Empty mask: fall back to the box centre rather than (0,0).
        centroidX:
          count > 0
            ? geo.offsetX + ((sumX / count + 0.5) / maskW) * geo.sourceWidth
            : geo.offsetX + cx * geo.sourceWidth,
        centroidY:
          count > 0
            ? geo.offsetY + ((sumY / count + 0.5) / maskH) * geo.sourceHeight
            : geo.offsetY + cy * geo.sourceHeight,
        x: boxX,
        y: boxY,
        width: w * geo.sourceWidth,
        height: h * geo.sourceHeight,
      },
      region,
    });
  }
  entries.sort((a, b) => b.segment.score - a.segment.score);
  return segmentationResult(
    entries.map((e) => e.segment),
    entries.map((e) => e.region),
  );
}

function decodeGenericSegmentation(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  const pick = pickOutput(
    outputs,
    'output',
    (dims) => dims.length === 4 && dims[0] === 1 && dims[1] >= 1 && dims[2] >= 1 && dims[3] >= 1,
  );
  if (!pick) throw shapeError('genericセグメンテーション', '[1,C,H,W]', outputs);
  checkDataLength('genericセグメンテーション', pick.name, pick.tensor);
  const [, classes, height, width] = pick.tensor.dims;
  const data = pick.tensor.data;
  const plane = height * width;
  const counts = new Array<number>(classes).fill(0);
  const sumX = new Array<number>(classes).fill(0);
  const sumY = new Array<number>(classes).fill(0);
  const classMap = new Int32Array(plane);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let bestClass = 0;
      let bestValue = data[i];
      for (let c = 1; c < classes; c++) {
        const v = data[c * plane + i];
        if (v > bestValue) {
          bestValue = v;
          bestClass = c;
        }
      }
      classMap[i] = bestClass;
      counts[bestClass]++;
      sumX[bestClass] += x;
      sumY[bestClass] += y;
    }
  }
  const frameWidth = geo.frameWidth ?? Math.ceil(geo.offsetX + geo.sourceWidth);
  const frameHeight = geo.frameHeight ?? Math.ceil(geo.offsetY + geo.sourceHeight);
  const entries: { segment: Segment; region: RunLengthRegion }[] = [];
  for (let c = 0; c < classes; c++) {
    if (counts[c] === 0) continue;
    const ratio = counts[c] / plane;
    const maskBits = new Uint8Array(plane);
    for (let i = 0; i < plane; i++) {
      if (classMap[i] === c) maskBits[i] = 1;
    }
    const region = maskGridToRunLengthRegion(
      maskBits,
      width,
      height,
      geo.offsetX,
      geo.offsetY,
      geo.sourceWidth,
      geo.sourceHeight,
      frameWidth,
      frameHeight,
    );
    entries.push({
      segment: {
        label: labelFor(params.labels, c),
        index: c,
        // generic契約ではbestScore/segment scoreはクラス面積比（note参照）。
        score: ratio,
        maskAreaRatio: ratio,
        centroidX: geo.offsetX + ((sumX[c] / counts[c] + 0.5) / width) * geo.sourceWidth,
        centroidY: geo.offsetY + ((sumY[c] / counts[c] + 0.5) / height) * geo.sourceHeight,
      },
      region,
    });
  }
  entries.sort((a, b) => b.segment.maskAreaRatio - a.segment.maskAreaRatio);
  return segmentationResult(
    entries.map((e) => e.segment),
    entries.map((e) => e.region),
  );
}

export function decodeSegmentation(
  outputs: Record<string, OnnxTensor>,
  params: OnnxParams,
  geo: OnnxGeometry,
) {
  return params.contract === 'generic'
    ? decodeGenericSegmentation(outputs, params, geo)
    : decodeRfDetrSegmentation(outputs, params, geo);
}
