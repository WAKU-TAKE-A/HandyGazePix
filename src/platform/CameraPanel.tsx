import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton as Button } from '../ui/AppButton';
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
  position: 'back' | 'front' | 'external';
  onPermissionChange?: (granted: boolean) => void;
}

const CameraPanelInner = forwardRef<CameraPanelHandle, Props & { vc: any }>(function CameraPanelInner(
  { position, onPermissionChange, vc },
  ref,
) {
  const cameraRef = useRef<any>(null);
  const layoutRef = useRef({ width: 0, height: 0 });
  const focusAt = async (x: number, y: number) => {
    await cameraRef.current?.focus({ x, y }).catch((e: unknown) => {
      // A newer focus request cancels the previous one; that is normal.
      if (String((e as Error)?.message ?? e).includes('focus-canceled')) return;
      logDebug('warn', 'camera', 'focus_failed', { error: e, x, y });
    });
  };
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
      logDebug('info', 'camera', 'take_photo_start', { position });
      const photo = await cameraRef.current.takePhoto({ flash: 'off' });
      logDebug('info', 'camera', 'take_photo_ok', { width: photo.width, height: photo.height });
      return photo;
    },
    focusCenter: async () => {
      const { width, height } = layoutRef.current;
      await focusAt(width > 0 ? width / 2 : 200, height > 0 ? height / 2 : 200);
    },
    requestPermission: async () => {
      const granted = await requestPermission();
      logDebug('info', 'camera', 'permission_request', { granted });
      return granted;
    },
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
      <Camera ref={cameraRef} style={StyleSheet.absoluteFill} device={device} isActive photo />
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
