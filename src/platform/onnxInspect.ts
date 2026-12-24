import type { FlowUnit, FrameRef, Value } from '../core/types';
import { filterOnnxResult, planMaskInput } from '../core/mlkitMask';
import {
  buildInputTensor,
  decodeClassification,
  decodeDetection,
  decodeSegmentation,
  resolveOnnxParams,
  type OnnxInspectionType,
  type OnnxTensor,
} from '../core/onnx';
import { logDebug } from './logger';
import { preprocessPreview } from './opencvInspect';
import { loadNativeModule } from './nativeAdapters';

// ONNX inference (推測契約・判断待ち, 2026-12-19). Preprocessing is an
// explicit model-contract resize, not a silent shrink of the inspection
// image: the mask (ROI ∩ domain) bounding box is cropped, outside the
// mask darkened, and resized to the model input
// size by expo-image-manipulator (library), decoded at that small size,
// and JS only touches the model-input-size pixels to build the NCHW
// tensor. Post-processing is pure logic in src/core/onnx.ts.
// Every failure is a reasoned error; there is no null return that would
// fall back to a fake JS result.

// Sessions are cached per model definition (cache key = hash of kind +
// file + model params, injected by the engine as __modelCacheKey);
// creating one per inspection would reload the model every run. A
// failed create is evicted so a fixed file can be retried without
// restarting the app.
const sessionCache = new Map<string, Promise<any>>();

function getSession(ort: any, modelUri: string, cacheKey?: string): Promise<any> {
  const key = cacheKey || modelUri;
  let cached = sessionCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        return await ort.InferenceSession.create(modelUri);
      } catch (e) {
        sessionCache.delete(key);
        throw new Error(
          `ONNXモデルを読み込めませんでした（${modelUri}）: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    })();
    sessionCache.set(key, cached);
  }
  return cached;
}

// Same small helper as rasterize.ts (kept local to avoid an import cycle
// through nativeAdapters).
function base64ToBytes(b64: string): Uint8Array {
  const table = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = table.indexOf(clean[i]);
    const b = table.indexOf(clean[i + 1]);
    const c = clean[i + 2] === '=' ? 0 : table.indexOf(clean[i + 2]);
    const d = clean[i + 3] === '=' ? 0 : table.indexOf(clean[i + 3]);
    out[o++] = (a << 2) | (b >> 4);
    if (clean[i + 2] !== '=') out[o++] = ((b & 15) << 4) | (c >> 2);
    if (clean[i + 3] !== '=') out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
}

export async function inspectWithOnnx(
  unit: FlowUnit,
  frame: FrameRef,
  ort: any,
  manipulator: any,
): Promise<Record<string, Value>> {
  const type = unit.inspectionType as OnnxInspectionType;
  // Params first: an unspecified model or bad contract is reported as such
  // even if a native module is also missing.
  const params = resolveOnnxParams(type, unit.params);
  if (!ort?.InferenceSession || !ort?.Tensor) {
    throw new Error('ONNX Runtimeモジュールが読み込めません（設定タブで読み込み確認してください）');
  }
  if (!manipulator?.manipulateAsync) {
    throw new Error('expo-image-manipulatorが読み込めません（モデル入力へのリサイズに必要です）');
  }
  if (!frame.uri) {
    throw new Error('撮像画像URIがありません（ONNX推論には実画像ファイルが必要です）');
  }
  const activeGroups = unit.preprocessGroups?.filter((g) => g.steps.some((s) => s.enabled !== false)) ?? [];
  const legacySteps = (unit.preprocess ?? []).some((s: any) => s.enabled !== false)
    ? (unit.preprocess ?? [])
    : [];
  // Mask the model sees: measurement ROI ∩ domain (planMaskInput,
  // shared with ML Kit / ORB / shape). An empty mask is a reasoned
  // error, never a silent full-frame input. The crop is the mask's
  // bounding rectangle (not the ROI's: a domain that cuts the ROI
  // shrinks the crop), and outside the mask is darkened to 25% so
  // non-rectangular ROI / domain pixels never enter the model at full
  // brightness. Detection/segmentation results whose centre/centroid
  // lies outside the mask are dropped after decoding.
  const plan = planMaskInput(unit, frame);
  let inputUri = frame.uri;
  if (plan.needsProcessing) {
    inputUri = await preprocessPreview(
      frame.uri,
      activeGroups.length ? activeGroups : legacySteps,
      loadNativeModule('opencv'),
      { width: frame.width, height: frame.height },
      { domain: frame.domain, mask: plan.region },
    );
  }

  const b = plan.bounds;
  const cropWidth = b.x1 - b.x0;
  const cropHeight = b.y1 - b.y0;
  if (!(cropWidth > 0) || !(cropHeight > 0)) {
    throw new Error(`ROI範囲が空です（${cropWidth}x${cropHeight}）。ROIと画像サイズを確認してください`);
  }

  const started = Date.now();
  const actions: any[] = [];
  if (cropWidth < frame.width || cropHeight < frame.height) {
    actions.push({ crop: { originX: b.x0, originY: b.y0, width: cropWidth, height: cropHeight } });
  }
  // Explicit model-contract resize (aspect ratio is not preserved; no
  // letterbox). Done by the library, never by a JS pixel loop over the
  // full-resolution image.
  actions.push({ resize: { width: params.inputWidth, height: params.inputHeight } });
  let manipulated: any;
  try {
    manipulated = await manipulator.manipulateAsync(inputUri, actions, {
      compress: 1,
      format: manipulator.SaveFormat.JPEG,
      base64: true,
    });
  } catch (e) {
    throw new Error(
      `モデル入力へのリサイズに失敗しました（${cropWidth}x${cropHeight} -> ${params.inputWidth}x${params.inputHeight}）: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!manipulated?.base64) throw new Error('リサイズ結果に画像データがありません');
  // jpeg-js is pure JS; require lazily so startup stays light (rasterize.ts
  // does the same). The decoded image is model-input size only.
  const jpeg = require('jpeg-js');
  const decoded = jpeg.decode(base64ToBytes(manipulated.base64), { useTArray: true });
  if (decoded.width !== params.inputWidth || decoded.height !== params.inputHeight) {
    throw new Error(
      `リサイズ結果のサイズがモデル入力と合いません: 期待 ${params.inputWidth}x${params.inputHeight}、実際 ${decoded.width}x${decoded.height}`,
    );
  }
  const input = buildInputTensor(
    decoded.data,
    params.inputWidth,
    params.inputHeight,
    params.mean,
    params.std,
  );

  const session = await getSession(ort, params.modelUri, typeof unit.params?.__modelCacheKey === 'string' ? unit.params.__modelCacheKey : undefined);
  const inputName = session.inputNames?.[0];
  if (!inputName) {
    throw new Error(`ONNXモデルに入力がありません（${params.modelUri}）`);
  }
  const tensor = new ort.Tensor('float32', input, [1, 3, params.inputHeight, params.inputWidth]);
  let rawOutputs: Record<string, any>;
  try {
    rawOutputs = await session.run({ [inputName]: tensor });
  } catch (e) {
    throw new Error(
      `ONNX推論に失敗しました（契約: ${params.contract}、入力: ${inputName} [1, 3, ${params.inputHeight}, ${params.inputWidth}]）: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const outputs: Record<string, OnnxTensor> = {};
  for (const [name, value] of Object.entries(rawOutputs ?? {})) {
    if (!value || !Array.isArray(value.dims) || !value.data) {
      throw new Error(`ONNX出力 ${name} がテンソルではありません（dims/dataがありません）`);
    }
    outputs[name] = { data: value.data, dims: value.dims };
  }

  const geometry = {
    sourceWidth: cropWidth,
    sourceHeight: cropHeight,
    offsetX: b.x0,
    offsetY: b.y0,
    inputWidth: params.inputWidth,
    inputHeight: params.inputHeight,
  };
  const decodedResult =
    type === 'onnx-detection'
      ? decodeDetection(outputs, params, geometry)
      : type === 'onnx-classification'
        ? decodeClassification(outputs, params)
        : decodeSegmentation(outputs, params, geometry);
  const result = filterOnnxResult(type, decodedResult as unknown as Record<string, Value>, plan);
  logDebug('info', 'native', `onnx_inspect:${type}`, {
    contract: params.contract,
    ms: Date.now() - started,
    outputs: Object.entries(outputs).map(([name, t]) => `${name}=[${t.dims.join(',')}]`),
  });
  return result;
}
