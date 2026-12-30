import type { FlowUnit, FrameRef, Value } from '../core/types';
import { NativeModules } from 'react-native';
import { breadcrumb, logDebug } from './logger';
import { inspectWithOpenCV, prepareMaskedGrayBuffer, prepareMaskedInput } from './opencvInspect';
import { MLKIT_TYPES, localizeMlkitResult, planMaskInput, pointInPlanMask } from '../core/mlkitMask';
import { inspectWithOnnx } from './onnxInspect';
import { shapeMatchOptions } from '../core/models';

// Native modules are loaded lazily, one at a time, only when actually used.
// A breadcrumb is persisted before each require(), so if a module crashes the
// process natively, the next launch shows which module was being loaded.
export type NativeModuleName =
  | 'vision-camera'
  | 'opencv'
  | 'onnx'
  | 'mlkit'
  | 'tcp'
  | 'udp'
  | 'mqtt'
  | 'sqlite'
  | 'document-picker'
  | 'image-picker'
  | 'zip-archive'
  | 'secure-store'
  | 'image-manipulator'
  | 'hgp-vision';

export const NATIVE_MODULE_NAMES: NativeModuleName[] = [
  'vision-camera',
  'opencv',
  'onnx',
  'mlkit',
  'tcp',
  'udp',
  'mqtt',
  'sqlite',
  'document-picker',
  'image-picker',
  'zip-archive',
  'secure-store',
  'image-manipulator',
  'hgp-vision',
];

export type NativeModuleState = 'unknown' | 'ok' | 'failed';

const cache = new Map<NativeModuleName, unknown>();
const states = new Map<NativeModuleName, NativeModuleState>();

function requireModule(name: NativeModuleName): unknown {
  switch (name) {
    case 'vision-camera':
      return require('react-native-vision-camera');
    case 'opencv':
      return require('react-native-fast-opencv');
    case 'onnx':
      return require('onnxruntime-react-native');
    case 'mlkit':
      return require('../../modules/mlkit/src');
    case 'tcp':
      return require('react-native-tcp-socket');
    case 'udp':
      return require('react-native-udp');
    case 'mqtt':
      return require('mqtt');
    case 'sqlite':
      return require('expo-sqlite');
    case 'document-picker':
      return require('expo-document-picker');
    case 'image-picker':
      return require('expo-image-picker');
    case 'zip-archive':
      return require('react-native-zip-archive');
    case 'secure-store':
      return require('expo-secure-store');
    case 'image-manipulator':
      return require('expo-image-manipulator');
    case 'hgp-vision':
      return require('../../modules/hgp-vision/src');
  }
}

export function loadNativeModule<T = any>(name: NativeModuleName): T | null {
  if (cache.has(name)) return cache.get(name) as T;
  if (states.get(name) === 'failed') return null;
  breadcrumb('native', `load_start:${name}`);
  const started = Date.now();
  try {
    // onnxruntime-react-native calls NativeModules.Onnxruntime.install() at
    // import time and crashes the process if the package was not registered.
    // Check first so a missing registration becomes a failed state, not a crash.
    if (name === 'onnx' && typeof NativeModules.Onnxruntime?.install !== 'function') {
      throw new Error('NativeModules.Onnxruntime is not registered (OnnxruntimePackage missing)');
    }
    const mod = requireModule(name);
    cache.set(name, mod);
    states.set(name, 'ok');
    logDebug('info', 'native', `load_ok:${name}`, { ms: Date.now() - started });
    return mod as T;
  } catch (e) {
    states.set(name, 'failed');
    logDebug('error', 'native', `load_failed:${name}`, { ms: Date.now() - started, error: e });
    return null;
  }
}

// Check one module explicitly (settings screen). Never bulk-load at startup.
export function checkNativeModule(name: NativeModuleName): NativeModuleState {
  loadNativeModule(name);
  return states.get(name) ?? 'unknown';
}

export function nativeModuleStates(): Record<NativeModuleName, NativeModuleState> {
  const out = {} as Record<NativeModuleName, NativeModuleState>;
  for (const name of NATIVE_MODULE_NAMES) out[name] = states.get(name) ?? 'unknown';
  return out;
}

export async function inspectNative(unit: FlowUnit, frame: FrameRef): Promise<Record<string, Value> | null> {
  const type = unit.inspectionType ?? '';
  const started = Date.now();
  try {
    const result = await inspectNativeInner(unit, frame);
    logDebug('info', 'native', `inspect_done:${type}`, { ms: Date.now() - started, handled: result !== null });
    return result;
  } catch (e) {
    logDebug('error', 'native', `inspect_failed:${type}`, { ms: Date.now() - started, error: e });
    throw e;
  }
}

async function inspectNativeInner(unit: FlowUnit, frame: FrameRef): Promise<Record<string, Value> | null> {
  const type = unit.inspectionType ?? '';
  if (MLKIT_TYPES.includes(type)) {
    const mlkit = loadNativeModule('mlkit');
    if (!mlkit?.analyze || !frame.uri) return null;
    // ROI ∩ domain mask: crop to the mask's bounding rectangle, darken
    // the non-processing area, apply preprocess, then translate result
    // coordinates back to captured-image pixels (core/mlkitMask).
    const prepared = await prepareMaskedInput(unit, frame, loadNativeModule('opencv'));
    const raw = await mlkit.analyze(type, prepared.uri);
    return localizeMlkitResult(type, raw, prepared.plan, prepared.offsetX, prepared.offsetY);
  }
  if (type.startsWith('onnx')) {
    // No null return: model unspecified / load failure / shape mismatch are
    // reasoned errors from inspectWithOnnx, never a silent JS fallback.
    return inspectWithOnnx(
      unit,
      frame,
      loadNativeModule('onnx'),
      loadNativeModule('image-manipulator'),
    );
  }
  if (type === 'feature-matching' || type === 'shape-matching') {
    const vision = loadNativeModule('hgp-vision');
    const templateUri = String(unit.params?.templateUri ?? '');
    if (!vision || !templateUri || !frame.uri) return null;
    // Mask (measurement ROI ∩ domain) + preprocess apply to the scene
    // image exactly as for ML Kit: crop to the mask bounding
    // rectangle, darken the non-processing area, translate the centre
    // back to captured-image pixels, and treat a centre outside the
    // mask as not found. Previously the raw frame went to hgp-vision
    // and ROI / domain / preprocess had no effect at all.
    const plan = planMaskInput(unit, frame);
    let offsetX = 0;
    let offsetY = 0;
    let result: any;
    const orbOpts = {
      cacheKey: typeof unit.params?.__modelCacheKey === 'string' ? unit.params.__modelCacheKey : undefined,
      nfeatures: Number(unit.params?.maxFeatures ?? 1000),
      ratioThreshold: Number(unit.params?.ratioThreshold ?? 0.75),
      ransacThreshold: Number(unit.params?.ransacThreshold ?? 3),
    };
    const shapeOpts = shapeMatchOptions(unit.params);
    if (!plan.needsProcessing) {
      result =
        type === 'feature-matching'
          ? await vision.orbMatch(templateUri, frame.uri, orbOpts)
          : await vision.shapeMatch(templateUri, frame.uri, shapeOpts);
    } else if (
      (type === 'feature-matching' && typeof vision.orbMatchBuffer === 'function') ||
      (type === 'shape-matching' && typeof vision.shapeMatchBuffer === 'function')
    ) {
      const preparedBuf = await prepareMaskedGrayBuffer(unit, frame, loadNativeModule('opencv'));
      offsetX = preparedBuf.offsetX;
      offsetY = preparedBuf.offsetY;
      result =
        type === 'feature-matching'
          ? await vision.orbMatchBuffer(templateUri, preparedBuf.gray, preparedBuf.width, preparedBuf.height, orbOpts)
          : await vision.shapeMatchBuffer(templateUri, preparedBuf.gray, preparedBuf.width, preparedBuf.height, shapeOpts);
    } else {
      const prepared = await prepareMaskedInput(unit, frame, loadNativeModule('opencv'));
      offsetX = prepared.offsetX;
      offsetY = prepared.offsetY;
      result =
        type === 'feature-matching'
          ? await vision.orbMatch(templateUri, prepared.uri, orbOpts)
          : await vision.shapeMatch(templateUri, prepared.uri, shapeOpts);
    }
    for (const st of result.stages ?? []) {
      logDebug(result.ok ? 'info' : 'warn', 'native', `${type}:${st.stage}`, { ms: st.ms, detail: st.detail });
    }
    if (!result.ok) {
      const errMsg = String(result.error ?? `${type} failed`);
      if (type === 'feature-matching' && /no descriptors extracted|not enough good matches|homography estimation failed/i.test(errMsg)) {
        return { score: 0, x: 0, y: 0, angle: 0, scale: 1, matches: 0, inliers: 0 };
      }
      throw new Error(errMsg);
    }
    const centerX = (result.center?.x ?? result.x ?? 0) + offsetX;
    const centerY = (result.center?.y ?? result.y ?? 0) + offsetY;
    if (!pointInPlanMask(plan, centerX, centerY)) {
      // Matched in the darkened non-processing area: not found, the
      // same output shape as an ORB no-match.
      const notFound: Record<string, Value> = {
        score: 0, x: 0, y: 0, angle: 0, scale: 1,
      };
      if (type === 'feature-matching') {
        notFound.matches = 0;
        notFound.inliers = 0;
      }
      return notFound;
    }
    const base: Record<string, Value> = {
      score: result.score ?? 0,
      x: centerX,
      y: centerY,
      angle: result.angleDeg ?? 0,
      scale: result.scale ?? 1,
    };
    if (type === 'feature-matching') {
      base.matches = result.matches ?? 0;
      base.inliers = result.inliers ?? 0;
    }
    return base;
  }
  const opencv = loadNativeModule('opencv');
  if (opencv) {
    const result = await inspectWithOpenCV(unit, frame, opencv);
    if (result) return result;
  }
  return null;
}
