import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton as Button } from '../ui/AppButton';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';
import { decideCenterFocus, shouldPrefocus } from '../core/focusPlan';
import type { CaptureSettings } from '../core/types';

// VisionCamera is required only when this panel first renders (run tab),
// never at app startup. If the require crashes natively, the breadcrumb
// written by loadNativeModule identifies it on the next launch.
export interface CapturedPhoto {
  path: string;
  /** Stored pixel dimensions (sensor orientation; a portrait-held
   * shot still reports e.g. 4032x3024). Never swapped. */
  width: number;
  height: number;
  /** VisionCamera PhotoFile.orientation: on Android the device
   * orientation at capture ('portrait' | 'landscape-left' |
   * 'landscape-right' | 'portrait-upside-down'). Convert with
   * core/orientation.photoOrientationToDisplayRotation. */
  orientation?: string;
  isMirrored?: boolean;
}

export interface CenterFocusResult {
  /** prefocused: shot without waiting (preview prefocus in effect).
   * await-inflight: waited only for a prefocus started before the
   * press. fresh: ran center AF at press time and waited for it. */
  source: 'prefocused' | 'await-inflight' | 'fresh';
  waitedMs: number;
  prefocusAgeMs: number | null;
}

export interface CameraPanelHandle {
  /** Shoot with the panel's settings prop; options.flash overrides
   * settings.flash for this shot only. Unsupported / out-of-range
   * settings throw before the shutter, never silently ignored. */
  takePhoto: (options?: { flash?: 'off' | 'on' | 'auto' }) => Promise<CapturedPhoto | null>;
  takeSnapshot: (options?: { quality?: number }) => Promise<CapturedPhoto | null>;
  focusCenter: () => Promise<void>;
  /** Center AF for a capture: uses the preview prefocus when it is
   * still in effect instead of paying the AF wait after the press
   * (2026-12-28). Falls back to a fresh center AF when there is no
   * usable prefocus -- never silently skips AF. */
  focusCenterForCapture: () => Promise<CenterFocusResult>;
  requestPermission: () => Promise<boolean>;
  /** Resolves true once the camera session has started (preview running)
   * for the current position, false on timeout. Capture waits on this
   * after a position switch instead of focusing/shooting into a session
   * that is still starting (2026-12-25 first-capture latency work). */
  waitReady: (timeoutMs: number) => Promise<boolean>;
  isReady: () => boolean;
}

interface Props {
  position: 'back' | 'front' | 'external';
  onPermissionChange?: (granted: boolean) => void;
  /** Keep the session warm while hidden (result view on the run tab).
   * Defaults to true; the panel is only mounted where a camera is wanted. */
  isActive?: boolean;
  /** Preview fit. Default 'cover' (VisionCamera default, portrait
   * behaviour unchanged). Landscape passes 'contain' so the whole
   * sensor field is visible instead of cropped top/bottom. */
  resizeMode?: 'cover' | 'contain';
  /** Keep the center metering point focused during preview (the
   * selected job captures with a center-AF condition), so pressing
   * run shoots immediately instead of waiting ~600ms for AF.
   * Re-issued before CameraX's metering auto-cancel expires. */
  prefocusCenter?: boolean;
  /** Capture-condition settings (CaptureUnit.settings) for the
   * selected condition: exposureBias / zoom / torch /
   * photoQualityBalance go to the Camera props, flash to takePhoto.
   * Validated against the device capabilities; anything the device
   * or VisionCamera cannot honour is an explicit error. */
  settings?: CaptureSettings;
}

// Settings VisionCamera has no API for (no AE/AWB lock, no manual
// ISO / shutter in the JS API), and Axis-only keys. Their presence
// is an error, not a silent ignore: a condition written to lock
// exposure must not quietly shoot unlocked.
const UNSUPPORTED_SETTING_KEYS = ['aeLock', 'awbLock', 'iso', 'shutterSpeedUs'] as const;
const PHONE_SETTING_KEYS = [
  'captureMode', 'exposureBias', 'zoom', 'flash', 'torch', 'photoQualityBalance',
  ...UNSUPPORTED_SETTING_KEYS,
] as const;

function presentKeys(settings?: CaptureSettings): string[] {
  if (!settings) return [];
  return Object.entries(settings as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k]) => k);
}

/** Throw with the reason if the settings cannot be honoured by this
 * device. Called before takePhoto; the render path uses the same
 * check to withhold invalid Camera props and show the reason. */
function assertCameraSettings(
  device: any,
  settings: CaptureSettings | undefined,
  flash: 'off' | 'on' | 'auto',
): void {
  const keys = presentKeys(settings);
  if (keys.length === 0 && flash === 'off') return;
  if (!device) {
    throw new Error('カメラデバイスが確定していないため撮像条件の設定を検証・適用できません。プレビューが表示されてから撮像してください');
  }
  const unsupported = keys.filter((k) => (UNSUPPORTED_SETTING_KEYS as readonly string[]).includes(k));
  if (unsupported.length > 0) {
    throw new Error(
      `設定（${unsupported.join(', ')}）はスマホカメラでは適用できません。VisionCameraにAE/AWBロック・ISO・シャッター速度のAPIがありません。設定を外すか、Axisカメラを使ってください`,
    );
  }
  const foreign = keys.filter((k) => !(PHONE_SETTING_KEYS as readonly string[]).includes(k));
  if (foreign.length > 0) {
    throw new Error(
      `設定（${foreign.join(', ')}）はスマホカメラでは適用できません（Axisカメラ用設定です）。設定を外してください`,
    );
  }
  if (!settings) {
    if (flash !== 'off' && !device.hasFlash) {
      throw new Error('このカメラにはフラッシュがありません（hasFlash=false）。flash=offにしてください');
    }
    return;
  }
  if (settings.exposureBias !== undefined) {
    const v = settings.exposureBias;
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`exposureBiasが数値ではありません: ${String(v)}`);
    }
    if (typeof device.minExposure !== 'number' || typeof device.maxExposure !== 'number') {
      throw new Error('このカメラの露出補正範囲（minExposure/maxExposure）を取得できないためexposureBiasを検証できません');
    }
    if (v < device.minExposure || v > device.maxExposure) {
      throw new Error(
        `exposureBias ${v} はこのカメラの範囲（${device.minExposure}〜${device.maxExposure}）外です。範囲内の値にしてください`,
      );
    }
  }
  if (settings.zoom !== undefined) {
    const v = settings.zoom;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
      throw new Error(`zoomが正の数値ではありません: ${String(v)}`);
    }
    if (typeof device.minZoom !== 'number' || typeof device.maxZoom !== 'number') {
      throw new Error('このカメラのズーム範囲（minZoom/maxZoom）を取得できないためzoomを検証できません');
    }
    if (v < device.minZoom || v > device.maxZoom) {
      throw new Error(`zoom ${v} はこのカメラの範囲（${device.minZoom}〜${device.maxZoom}）外です。範囲内の値にしてください`);
    }
  }
  if (settings.torch !== undefined && typeof settings.torch !== 'boolean') {
    throw new Error(`torchが真偽値ではありません: ${String(settings.torch)}`);
  }
  if (settings.torch && !device.hasTorch) {
    throw new Error('このカメラにはトーチ（常時点灯ライト）がありません（hasTorch=false）。torchを外してください');
  }
  if (flash !== 'off' && flash !== 'on' && flash !== 'auto') {
    throw new Error(`flashの値が不正です: ${String(flash)}（off/on/auto）`);
  }
  if (flash !== 'off' && !device.hasFlash) {
    throw new Error('このカメラにはフラッシュがありません（hasFlash=false）。flash=offにしてください');
  }
  if (
    settings.captureMode !== undefined &&
    !['photo', 'snapshot'].includes(settings.captureMode as string)
  ) {
    throw new Error(
      `captureModeの値が不正です: ${String(settings.captureMode)}（photo/snapshot）`,
    );
  }
  if (
    settings.photoQualityBalance !== undefined &&
    !['speed', 'balanced', 'quality'].includes(settings.photoQualityBalance as string)
  ) {
    throw new Error(
      `photoQualityBalanceの値が不正です: ${String(settings.photoQualityBalance)}（speed/balanced/quality）`,
    );
  }
}

const CameraPanelInner = forwardRef<CameraPanelHandle, Props & { vc: any }>(function CameraPanelInner(
  { position, onPermissionChange, isActive = true, resizeMode = 'cover', prefocusCenter = false, settings, vc },
  ref,
) {
  const cameraRef = useRef<any>(null);
  const layoutRef = useRef({ width: 0, height: 0 });
  // Readiness: onStarted fires when the session is running. A position
  // change restarts the session, so readiness resets until the next
  // onStarted. mountedAt/positionChangedAt anchor the timing logs.
  const mountedAtRef = useRef(Date.now());
  const positionChangedAtRef = useRef(Date.now());
  const readyRef = useRef(false);
  const readyWaitersRef = useRef<Array<() => void>>([]);
  const setReady = (ready: boolean) => {
    readyRef.current = ready;
    if (ready) {
      const waiters = readyWaitersRef.current;
      readyWaitersRef.current = [];
      waiters.forEach((w) => w());
    }
  };
  useEffect(() => {
    positionChangedAtRef.current = Date.now();
    setReady(false);
    // A different camera has no center-AF state from the old one.
    lastCenterFocusAtRef.current = null;
  }, [position]);
  // Prefocus state: completion time of the last center focus and the
  // in-flight center focus promise (core/focusPlan decides from
  // these whether a capture must wait for AF).
  const lastCenterFocusAtRef = useRef<number | null>(null);
  const centerFocusInFlightRef = useRef<Promise<void> | null>(null);
  const focusAt = async (x: number, y: number, kind: 'center' | 'tap' = 'tap') => {
    const started = Date.now();
    const run = (async () => {
      await cameraRef.current?.focus({ x, y }).catch((e: unknown) => {
        // A newer focus request cancels the previous one; that is normal.
        if (String((e as Error)?.message ?? e).includes('focus-canceled')) return;
        logDebug('warn', 'camera', 'focus_failed', { error: e, x, y, kind });
      });
      if (kind === 'center') lastCenterFocusAtRef.current = Date.now();
      logDebug('info', 'camera', 'focus_done', { ms: Date.now() - started, ready: readyRef.current, kind });
    })();
    if (kind === 'center') {
      centerFocusInFlightRef.current = run;
      void run.finally(() => {
        if (centerFocusInFlightRef.current === run) centerFocusInFlightRef.current = null;
      });
    }
    await run;
  };
  const focusCenterNow = async () => {
    const { width, height } = layoutRef.current;
    await focusAt(width > 0 ? width / 2 : 200, height > 0 ? height / 2 : 200, 'center');
  };
  // Preview prefocus loop: while the run-tab preview is up for a
  // center-AF job, keep the center metering point focused so the
  // shutter press does not pay the AF wait. Polls cheaply; the
  // decision itself is core/focusPlan.shouldPrefocus.
  useEffect(() => {
    if (!prefocusCenter || !isActive) return;
    const tick = () => {
      if (shouldPrefocus({
        now: Date.now(),
        lastCenterFocusAt: lastCenterFocusAtRef.current,
        centerFocusInFlight: centerFocusInFlightRef.current !== null,
        ready: readyRef.current && Boolean(cameraRef.current),
      })) {
        void focusCenterNow();
      }
    };
    tick();
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefocusCenter, isActive, position]);
  // External (USB UVC) cameras have no fixed position slot; pick the first
  // device VisionCamera reports as 'external'. Both hooks run unconditionally.
  const devices = vc.useCameraDevices();
  const builtinDevice = vc.useCameraDevice(position === 'external' ? 'back' : position);
  const device =
    position === 'external' ? devices.find((d: any) => d.position === 'external') : builtinDevice;
  const { hasPermission, requestPermission } = vc.useCameraPermission();

  // Validate the condition settings against this device once per
  // render. Invalid settings are withheld from the Camera props
  // (an out-of-range zoom/exposure must not reach the native side)
  // and shown on the preview; takePhoto re-checks and throws.
  let settingsError: string | null = null;
  if (device && presentKeys(settings).length > 0) {
    try {
      assertCameraSettings(device, settings, settings?.flash ?? 'off');
    } catch (e) {
      settingsError = String((e as Error)?.message ?? e);
    }
  }
  const appliedSettings = settingsError ? undefined : settings;
  const settingsLogKeyRef = useRef<string>('');
  useEffect(() => {
    if (!device || presentKeys(settings).length === 0) return;
    const key = `${device.id ?? position}:${JSON.stringify(settings)}:${settingsError ?? ''}`;
    if (settingsLogKeyRef.current === key) return;
    settingsLogKeyRef.current = key;
    logDebug(settingsError ? 'warn' : 'info', 'camera', settingsError ? 'settings_invalid' : 'settings_applied', {
      position,
      settings,
      error: settingsError ?? undefined,
      device: {
        hasFlash: device.hasFlash,
        hasTorch: device.hasTorch,
        supportsFocus: device.supportsFocus,
        minExposure: device.minExposure,
        maxExposure: device.maxExposure,
        minZoom: device.minZoom,
        maxZoom: device.maxZoom,
      },
    });
  }, [device, settings, settingsError, position]);

  useEffect(() => {
    onPermissionChange?.(hasPermission);
  }, [hasPermission, onPermissionChange]);

  useEffect(() => {
    logDebug('info', 'camera', 'panel_mounted', { position, hasPermission, hasDevice: Boolean(device) });
    return () => logDebug('info', 'camera', 'panel_unmounted');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    takePhoto: async (options?: { flash?: 'off' | 'on' | 'auto' }) => {
      const flash = options?.flash ?? settings?.flash ?? 'off';
      // Throws with the reason before the shutter when the condition
      // cannot be honoured (unsupported key, no flash/torch, or
      // exposure/zoom outside this device's range).
      assertCameraSettings(device, settings, flash);
      if (!cameraRef.current) {
        logDebug('warn', 'camera', 'take_photo_without_camera');
        return null;
      }
      const started = Date.now();
      if (presentKeys(settings).length > 0 || flash !== 'off') {
        logDebug('info', 'camera', 'settings_applied', {
          position,
          settings,
          flash,
          device: device
            ? {
                hasFlash: device.hasFlash,
                hasTorch: device.hasTorch,
                supportsFocus: device.supportsFocus,
                minExposure: device.minExposure,
                maxExposure: device.maxExposure,
                minZoom: device.minZoom,
                maxZoom: device.maxZoom,
              }
            : undefined,
        });
      }
      logDebug('info', 'camera', 'take_photo_start', { position, ready: readyRef.current, flash, settings });
      const photo = await cameraRef.current.takePhoto({ flash });
      logDebug('info', 'camera', 'take_photo_ok', {
        width: photo.width,
        height: photo.height,
        orientation: photo.orientation,
        isMirrored: photo.isMirrored,
        flash,
        settings,
        ms: Date.now() - started,
      });
      return {
        path: photo.path,
        width: photo.width,
        height: photo.height,
        orientation: photo.orientation,
        isMirrored: photo.isMirrored,
      };
    },
    takeSnapshot: async (options?: { quality?: number }) => {
      assertCameraSettings(device, settings, 'off');
      if (!cameraRef.current) {
        logDebug('warn', 'camera', 'take_snapshot_without_camera');
        return null;
      }
      const quality = Math.max(1, Math.min(100, Math.round(options?.quality ?? 85)));
      const started = Date.now();
      logDebug('info', 'camera', 'take_snapshot_start', { position, ready: readyRef.current, quality });
      const snap = await cameraRef.current.takeSnapshot({ quality });
      logDebug('info', 'camera', 'take_snapshot_ok', {
        width: snap.width,
        height: snap.height,
        orientation: snap.orientation,
        isMirrored: snap.isMirrored,
        quality,
        ms: Date.now() - started,
      });
      return {
        path: snap.path,
        width: snap.width,
        height: snap.height,
        orientation: snap.orientation,
        isMirrored: snap.isMirrored,
      };
    },
    focusCenter: focusCenterNow,
    focusCenterForCapture: async () => {
      const started = Date.now();
      const decision = decideCenterFocus({
        now: started,
        lastCenterFocusAt: lastCenterFocusAtRef.current,
        centerFocusInFlight: centerFocusInFlightRef.current !== null,
      });
      if (decision.action === 'prefocused') {
        logDebug('info', 'camera', 'focus_prefocused', { prefocusAgeMs: decision.ageMs });
        return { source: 'prefocused', waitedMs: 0, prefocusAgeMs: decision.ageMs };
      }
      if (decision.action === 'await-inflight' && centerFocusInFlightRef.current) {
        await centerFocusInFlightRef.current;
        const waitedMs = Date.now() - started;
        logDebug('info', 'camera', 'focus_awaited_inflight', { waitedMs, prefocusAgeMs: decision.ageMs });
        return { source: 'await-inflight', waitedMs, prefocusAgeMs: decision.ageMs };
      }
      await focusCenterNow();
      const waitedMs = Date.now() - started;
      logDebug('info', 'camera', 'focus_fresh_at_capture', { waitedMs, prefocusAgeMs: decision.ageMs });
      return { source: 'fresh', waitedMs, prefocusAgeMs: decision.ageMs };
    },
    requestPermission: async () => {
      const granted = await requestPermission();
      logDebug('info', 'camera', 'permission_request', { granted });
      return granted;
    },
    waitReady: (timeoutMs: number) =>
      new Promise<boolean>((resolve) => {
        if (readyRef.current) return resolve(true);
        const timer = setTimeout(() => resolve(readyRef.current), timeoutMs);
        readyWaitersRef.current.push(() => {
          clearTimeout(timer);
          resolve(true);
        });
      }),
    isReady: () => readyRef.current,
  }));

  if (!hasPermission) {
    return (
      <View style={styles.center}>
        <Text>カメラ権限がありません</Text>
        <Button title="権限を許可" onPress={() => void requestPermission()} />
      </View>
    );
  }
  if (!device) {
    return (
      <View style={styles.center}>
        <Text>{position === 'external' ? '外部カメラが見つかりません' : 'カメラデバイスがありません'}</Text>
        {position === 'external' ? <Text>USBカメラを接続してください（接続すると自動で表示されます）</Text> : null}
      </View>
    );
  }
  const Camera = vc.Camera;
  // Tap-to-focus: tapping the preview focuses at that point. This is the
  // 'tap' focus mode; 'center' uses focusCenter() above and
  // 'continuous' leaves the device autofocusing without a focus call.
  return (
    <>
    <Pressable
      style={StyleSheet.absoluteFill}
      onLayout={(e) => { layoutRef.current = e.nativeEvent.layout; }}
      onPress={(e) => { void focusAt(e.nativeEvent.locationX, e.nativeEvent.locationY); }}
    >
      <Camera
        ref={cameraRef}
        style={StyleSheet.absoluteFill}
        device={device}
        isActive={isActive}
        resizeMode={resizeMode}
        photo
        exposure={appliedSettings?.exposureBias}
        zoom={appliedSettings?.zoom}
        torch={appliedSettings?.torch === undefined ? undefined : appliedSettings.torch ? 'on' : 'off'}
        photoQualityBalance={appliedSettings?.photoQualityBalance}
        onInitialized={() =>
          logDebug('info', 'camera', 'camera_initialized', {
            position,
            msSinceMount: Date.now() - mountedAtRef.current,
            msSincePositionChange: Date.now() - positionChangedAtRef.current,
          })
        }
        onStarted={() => {
          setReady(true);
          logDebug('info', 'camera', 'camera_started', {
            position,
            msSinceMount: Date.now() - mountedAtRef.current,
            msSincePositionChange: Date.now() - positionChangedAtRef.current,
          });
        }}
        onStopped={() => {
          // Also fires when a screen rotation resizes the preview
          // surface; readiness drops until onStarted, and capture
          // waits via waitReady before shooting (App.tsx).
          setReady(false);
          logDebug('info', 'camera', 'camera_stopped', { position });
        }}
        onError={(e: unknown) => logDebug('error', 'camera', 'camera_error', { error: e })}
      />
    </Pressable>
    {settingsError ? (
      <View pointerEvents="none" style={styles.settingsError}>
        <Text style={styles.settingsErrorText}>{settingsError}</Text>
      </View>
    ) : null}
    </>
  );
});

export const CameraPanel = forwardRef<CameraPanelHandle, Props>(function CameraPanel(props, ref) {
  const vc = loadNativeModule('vision-camera');
  if (!vc) {
    return (
      <View style={styles.center}>
        <Text>VisionCameraを読み込めませんでした。ログタブを確認してください。</Text>
      </View>
    );
  }
  return <CameraPanelInner ref={ref} vc={vc} {...props} />;
});

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 16 },
  settingsError: {
    position: 'absolute', left: 8, right: 8, bottom: 8,
    backgroundColor: 'rgba(160,0,0,0.85)', borderRadius: 6, padding: 8,
  },
  settingsErrorText: { color: '#fff', fontSize: 12 },
});
