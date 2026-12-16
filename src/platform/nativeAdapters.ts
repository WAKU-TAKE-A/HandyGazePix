import type { FlowUnit, FrameRef, Value } from '../core/types';
import { breadcrumb, logDebug } from './logger';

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
  | 'secure-store';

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
  }
}

export function loadNativeModule<T = any>(name: NativeModuleName): T | null {
  if (cache.has(name)) return cache.get(name) as T;
  if (states.get(name) === 'failed') return null;
  breadcrumb('native', `load_start:${name}`);
  const started = Date.now();
  try {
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
  if (['ocr', 'barcode', 'object-mlkit', 'pose-mlkit', 'face'].includes(type)) {
    const mlkit = loadNativeModule('mlkit');
    if (!mlkit?.analyze || !frame.uri) return null;
    return mlkit.analyze(type, frame.uri);
  }
  if (type.startsWith('onnx')) {
    const ort = loadNativeModule('onnx');
    const modelUri = String(unit.params?.modelUri ?? '');
    if (!ort || !modelUri) return null;
    const session = await ort.InferenceSession.create(modelUri);
    return {
      modelLoaded: true,
      inputs: session.inputNames as unknown as Value,
      outputs: session.outputNames as unknown as Value,
      note: '前処理・後処理契約はモデル登録時に検証',
    };
  }
  return null;
}
