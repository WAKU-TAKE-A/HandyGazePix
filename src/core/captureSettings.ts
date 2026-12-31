import type { CaptureSettings, SourceKind } from './types';

// Capture-condition settings (CaptureUnit.settings): which keys apply
// to which source kind, validation, pruning for GUI source switching,
// and the Axis VAPIX parameter mapping. Pure functions only; the
// platform layer applies the values (VisionCamera props / param.cgi).
//
// Applicability (decided design):
// - phone-front / phone-back / usb-uvc (VisionCamera): exposureBias,
//   zoom, flash, torch, photoQualityBalance. AE/AWB lock, ISO and
//   shutter-speed manual control do not exist in VisionCamera, so
//   aeLock / awbLock / iso / shutterSpeedUs are errors there, not
//   silently ignored settings.
// - axis-vapix: aeLock / awbLock (Exposure / WhiteBalance hold) and
//   every axis* key. iso / shutterSpeedUs stay unsupported.
// - onvif / image-file / folder: no settings at all; any key errors.

export const CAPTURE_MODE_VALUES = ['photo', 'snapshot'] as const;
export const FLASH_VALUES = ['off', 'on', 'auto'] as const;
export const PHOTO_QUALITY_BALANCE_VALUES = ['speed', 'balanced', 'quality'] as const;
export const AXIS_EXPOSURE_MODE_VALUES = ['auto', 'hold', 'flickerfree50', 'flickerfree60'] as const;
export const AXIS_WHITE_BALANCE_MODE_VALUES = [
  'auto', 'auto_indoor', 'auto_outdoor', 'hold', 'manual',
  'fixed_outdoor1', 'fixed_outdoor2', 'fixed_indoor', 'fixed_fluor1', 'fixed_fluor2',
] as const;

const VISION_CAMERA_KEYS = ['captureMode', 'exposureBias', 'zoom', 'flash', 'torch', 'photoQualityBalance'] as const;
const AXIS_KEYS = [
  'aeLock', 'awbLock',
  'axisExposureMode', 'axisWhiteBalanceMode',
  'axisExposureValue', 'axisBrightness', 'axisContrast', 'axisColorLevel',
  'axisSharpness', 'axisMaxGain', 'axisMaxExposureTimeUs',
  'axisRedBalance', 'axisBlueBalance',
  'axisResolution', 'axisCompression', 'axisCamera',
] as const;
/** Known keys no current source kind supports (manual ISO / shutter). */
const UNSUPPORTED_KEYS = ['iso', 'shutterSpeedUs'] as const;

export const CAPTURE_SETTING_KEYS: readonly string[] = [
  ...VISION_CAMERA_KEYS, ...AXIS_KEYS, ...UNSUPPORTED_KEYS,
];

const APPLICABLE: Record<SourceKind, readonly string[]> = {
  'phone-front': VISION_CAMERA_KEYS,
  'phone-back': VISION_CAMERA_KEYS,
  'usb-uvc': VISION_CAMERA_KEYS,
  'axis-vapix': AXIS_KEYS,
  onvif: [],
  'image-file': [],
  folder: [],
};

/** Setting keys that apply to a source kind, in GUI display order. */
export function applicableSettingKeys(kind: SourceKind): string[] {
  return [...(APPLICABLE[kind] ?? [])];
}

export interface CaptureSettingsIssue {
  path: string;
  message: string;
}

const BOOLEAN_KEYS = new Set(['torch', 'aeLock', 'awbLock']);
const ENUM_KEYS: Record<string, readonly string[]> = {
  captureMode: CAPTURE_MODE_VALUES,
  flash: FLASH_VALUES,
  photoQualityBalance: PHOTO_QUALITY_BALANCE_VALUES,
  axisExposureMode: AXIS_EXPOSURE_MODE_VALUES,
  axisWhiteBalanceMode: AXIS_WHITE_BALANCE_MODE_VALUES,
};
/** Axis numeric keys validated as integers 0-100. axisMaxExposureTimeUs
 * is exempt (microseconds) and axisCamera / axisCompression have their
 * own ranges below. */
const AXIS_0_100_KEYS = new Set([
  'axisExposureValue', 'axisBrightness', 'axisContrast', 'axisColorLevel',
  'axisSharpness', 'axisMaxGain', 'axisRedBalance', 'axisBlueBalance',
]);

function describe(value: unknown): string {
  if (typeof value === 'string') return `文字列「${value}」`;
  if (typeof value === 'number' || typeof value === 'boolean') return `${typeof value === 'number' ? '数値' : '真偽値'} ${String(value)}`;
  if (value === null) return 'null';
  if (Array.isArray(value)) return `配列（${value.length}件）`;
  return 'オブジェクト';
}

/** Type check for one known key. Returns an error message or null.
 * Enum membership counts as type here (the value domain is fixed). */
function typeError(key: string, value: unknown): string | null {
  if (BOOLEAN_KEYS.has(key)) {
    return typeof value === 'boolean' ? null : `${key}は真偽値でなければなりません（現在: ${describe(value)}）`;
  }
  const enumValues = ENUM_KEYS[key];
  if (enumValues) {
    return typeof value === 'string' && enumValues.includes(value)
      ? null
      : `${key}は ${enumValues.join(' / ')} のいずれかでなければなりません（現在: ${describe(value)}）`;
  }
  if (key === 'axisResolution') {
    return typeof value === 'string' ? null : `axisResolutionは文字列（例: 1920x1080）でなければなりません（現在: ${describe(value)}）`;
  }
  // Every remaining known key is numeric.
  return typeof value === 'number' && Number.isFinite(value)
    ? null
    : `${key}は有限の数値でなければなりません（現在: ${describe(value)}）`;
}

/** Range check for one known key whose type already passed. */
function rangeError(key: string, value: unknown): string | null {
  const n = value as number;
  if (key === 'zoom' && !(n > 0)) return `zoomは正の数でなければなりません（現在: ${n}）`;
  if ((key === 'iso' || key === 'shutterSpeedUs') && !(n > 0)) return `${key}は正の数でなければなりません（現在: ${n}）`;
  if (AXIS_0_100_KEYS.has(key) && (!Number.isInteger(n) || n < 0 || n > 100)) {
    return `${key}は0〜100の整数でなければなりません（現在: ${n}）`;
  }
  if (key === 'axisCompression' && (!Number.isInteger(n) || n < 0 || n > 100)) {
    return `axisCompressionは0〜100の整数でなければなりません（現在: ${n}）`;
  }
  if (key === 'axisCamera' && (!Number.isInteger(n) || n < 1)) {
    return `axisCameraは1以上の整数でなければなりません（現在: ${n}）`;
  }
  if (key === 'axisMaxExposureTimeUs' && (!Number.isInteger(n) || n <= 0)) {
    return `axisMaxExposureTimeUsは正の整数（μs）でなければなりません（現在: ${n}）`;
  }
  if (key === 'axisResolution') {
    const m = /^(\d+)x(\d+)$/.exec(value as string);
    if (!m || Number(m[1]) <= 0 || Number(m[2]) <= 0) {
      return `axisResolutionは「幅x高さ」形式（例: 1920x1080）でなければなりません（現在: ${describe(value)}）`;
    }
  }
  return null;
}

/**
 * Validate capture settings against a source kind. Errors: unknown
 * keys, keys that do not apply to the kind (including the currently
 * unsupported lock / iso / shutter keys), type and range violations,
 * and contradictions (aeLock together with axisExposureMode, awbLock
 * together with axisWhiteBalanceMode -- the lock is just a shorthand
 * for the mode, so specifying both is ambiguous).
 *
 * `kind` undefined = type-only validation (used when the capture
 * condition's source cannot be resolved: applicability and ranges
 * cannot be judged, but malformed values still error). `basePath`
 * prefixes issue paths (default 'settings').
 */
export function validateCaptureSettings(
  kind: SourceKind | undefined,
  settings: unknown,
  basePath = 'settings',
): CaptureSettingsIssue[] {
  if (settings === undefined) return [];
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) {
    return [{ path: basePath, message: `settingsはオブジェクトでなければなりません（現在: ${describe(settings)}）` }];
  }
  const issues: CaptureSettingsIssue[] = [];
  const applicable = kind === undefined ? null : new Set(applicableSettingKeys(kind));
  for (const [key, value] of Object.entries(settings)) {
    const path = `${basePath}.${key}`;
    if (!CAPTURE_SETTING_KEYS.includes(key)) {
      issues.push({ path, message: `未知の撮像設定キーです: ${key}` });
      continue;
    }
    if (applicable && !applicable.has(key)) {
      issues.push({
        path,
        message: (UNSUPPORTED_KEYS as readonly string[]).includes(key)
          ? `${key}は未対応です（手動ISO／シャッター速度を設定できる画像ソースがありません）`
          : key === 'aeLock' || key === 'awbLock'
            ? `${key}は${kind}では未対応です（AE/AWBロックはAxisカメラでのみ使えます）`
            : `${key}は${kind}には適用できません`,
      });
      continue;
    }
    const tErr = typeError(key, value);
    if (tErr) {
      issues.push({ path, message: tErr });
      continue;
    }
    if (kind !== undefined) {
      const rErr = rangeError(key, value);
      if (rErr) issues.push({ path, message: rErr });
    }
  }
  if (kind !== undefined) {
    const s = settings as CaptureSettings;
    if (s.aeLock !== undefined && s.axisExposureMode !== undefined) {
      issues.push({
        path: `${basePath}.aeLock`,
        message: 'aeLockとaxisExposureModeは同時指定できません（aeLockはaxisExposureModeのhold/autoの略記です。どちらか一方にしてください）',
      });
    }
    if (s.awbLock !== undefined && s.axisWhiteBalanceMode !== undefined) {
      issues.push({
        path: `${basePath}.awbLock`,
        message: 'awbLockとaxisWhiteBalanceModeは同時指定できません（awbLockはaxisWhiteBalanceModeのhold/autoの略記です。どちらか一方にしてください）',
      });
    }
  }
  return issues;
}

/**
 * Keep only the keys that apply to `kind` (GUI source switching: the
 * settings of the old source kind must not ride along and error, or
 * silently do nothing, on the new one). Unknown and unsupported keys
 * are dropped. When both a lock shorthand and its explicit Axis mode
 * are present, the explicit mode wins and the lock is dropped, so the
 * result never carries the contradiction. Returns undefined when
 * nothing remains, so the JSON simply omits `settings`.
 */
export function pruneCaptureSettings(
  kind: SourceKind,
  settings: CaptureSettings | undefined,
): CaptureSettings | undefined {
  if (!settings) return undefined;
  const applicable = new Set(applicableSettingKeys(kind));
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined || !applicable.has(key)) continue;
    out[key] = value;
  }
  if (out.axisExposureMode !== undefined) delete out.aeLock;
  if (out.axisWhiteBalanceMode !== undefined) delete out.awbLock;
  return Object.keys(out).length ? (out as CaptureSettings) : undefined;
}

/** Axis snapshot (jpg/image.cgi) query parameters from the settings. */
export function axisSnapshotParams(settings: CaptureSettings | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!settings) return out;
  if (settings.axisResolution !== undefined) out.resolution = settings.axisResolution;
  if (settings.axisCompression !== undefined) out.compression = String(settings.axisCompression);
  if (settings.axisCamera !== undefined) out.camera = String(settings.axisCamera);
  return out;
}

const AXIS_PARAM_PREFIX = 'root.ImageSource.I0.Sensor.';

/**
 * Axis param.cgi update parameters (root.ImageSource.I0.Sensor.*).
 * aeLock / awbLock are the shorthand for Exposure / WhiteBalance
 * hold (true) vs auto (false); an explicit axisExposureMode /
 * axisWhiteBalanceMode takes precedence if both are somehow present
 * (validation rejects that combination, this is only a safe order).
 */
export function axisParamUpdates(settings: CaptureSettings | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!settings) return out;
  const exposure = settings.axisExposureMode
    ?? (settings.aeLock === undefined ? undefined : settings.aeLock ? 'hold' : 'auto');
  if (exposure !== undefined) out[`${AXIS_PARAM_PREFIX}Exposure`] = exposure;
  const whiteBalance = settings.axisWhiteBalanceMode
    ?? (settings.awbLock === undefined ? undefined : settings.awbLock ? 'hold' : 'auto');
  if (whiteBalance !== undefined) out[`${AXIS_PARAM_PREFIX}WhiteBalance`] = whiteBalance;
  const numeric: [keyof CaptureSettings, string][] = [
    ['axisExposureValue', 'ExposureValue'],
    ['axisBrightness', 'Brightness'],
    ['axisContrast', 'Contrast'],
    ['axisColorLevel', 'ColorLevel'],
    ['axisSharpness', 'Sharpness'],
    ['axisMaxGain', 'MaxGain'],
    ['axisMaxExposureTimeUs', 'MaxExposureTime'],
    ['axisRedBalance', 'RedBalance'],
    ['axisBlueBalance', 'BlueBalance'],
  ];
  for (const [key, param] of numeric) {
    const value = settings[key];
    if (value !== undefined) out[`${AXIS_PARAM_PREFIX}${param}`] = String(value);
  }
  return out;
}
