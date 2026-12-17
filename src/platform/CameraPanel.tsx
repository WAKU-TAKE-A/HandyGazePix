import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';

// VisionCamera is required only when this panel first renders (run tab),
// never at app startup. If the require crashes natively, the breadcrumb
// written by loadNativeModule identifies it on the next launch.
export interface CameraPanelHandle {
  takePhoto: () => Promise<{ path: string; width: number; height: number } | null>;
  focusCenter: () => Promise<void>;
  requestPermission: () => Promise<boolean>;
}

interface Props {
  position: 'back' | 'front';
  onPermissionChange?: (granted: boolean) => void;
}

const CameraPanelInner = forwardRef<CameraPanelHandle, Props & { vc: any }>(function CameraPanelInner(
  { position, onPermissionChange, vc },
  ref,
) {
  const cameraRef = useRef<any>(null);
  const device = vc.useCameraDevice(position);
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
      logDebug('info', 'camera', 'take_photo_start', { position });
      const photo = await cameraRef.current.takePhoto({ flash: 'off' });
      logDebug('info', 'camera', 'take_photo_ok', { width: photo.width, height: photo.height });
      return photo;
    },
    focusCenter: async () => {
      await cameraRef.current?.focus({ x: 200, y: 200 }).catch((e: unknown) => {
        // A newer focus request cancels the previous one; that is normal.
        if (String((e as Error)?.message ?? e).includes('focus-canceled')) return;
        logDebug('warn', 'camera', 'focus_failed', { error: e });
      });
    },
    requestPermission: async () => {
      const granted = await requestPermission();
      logDebug('info', 'camera', 'permission_request', { granted });
      return granted;
    },
  }));

  if (!device || !hasPermission) {
    return (
      <View style={styles.center}>
        <Text>カメラ権限またはデバイスがありません</Text>
        <Button title="権限を許可" onPress={() => void requestPermission()} />
      </View>
    );
  }
  const Camera = vc.Camera;
  return <Camera ref={cameraRef} style={StyleSheet.absoluteFill} device={device} isActive photo />;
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
