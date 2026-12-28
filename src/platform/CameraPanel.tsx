import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton as Button } from '../ui/AppButton';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';
import { decideCenterFocus, shouldPrefocus } from '../core/focusPlan';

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
  takePhoto: () => Promise<CapturedPhoto | null>;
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
}

const CameraPanelInner = forwardRef<CameraPanelHandle, Props & { vc: any }>(function CameraPanelInner(
  { position, onPermissionChange, isActive = true, resizeMode = 'cover', prefocusCenter = false, vc },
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

  useEffect(() => {
    onPermissionChange?.(hasPermission);
  }, [hasPermission, onPermissionChange]);

  useEffect(() => {
    logDebug('info', 'camera', 'panel_mounted', { position, hasPermission, hasDevice: Boolean(device) });
    return () => logDebug('info', 'camera', 'panel_unmounted');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useImperativeHandle(ref, () => ({
    takePhoto: async () => {
      if (!cameraRef.current) {
        logDebug('warn', 'camera', 'take_photo_without_camera');
        return null;
      }
      const started = Date.now();
      logDebug('info', 'camera', 'take_photo_start', { position, ready: readyRef.current });
      const photo = await cameraRef.current.takePhoto({ flash: 'off' });
      logDebug('info', 'camera', 'take_photo_ok', {
        width: photo.width,
        height: photo.height,
        orientation: photo.orientation,
        isMirrored: photo.isMirrored,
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
});
