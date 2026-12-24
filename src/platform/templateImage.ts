import type { TemplateRect } from '../core/types';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';

// Native crop for template creation: expo-image-manipulator crops at
// full resolution (the inspection image is never shrunk) and saves
// PNG, so the template carries no JPEG recompression. The result size
// is verified against the requested rectangle; a mismatch (e.g. an
// EXIF-rotated source whose stored pixels differ from the displayed
// orientation) is an explicit error, never a silently shifted template.
export async function cropTemplateImage(
  sourceUri: string,
  rect: TemplateRect,
  destUri: string,
): Promise<string> {
  const manipulator = loadNativeModule('image-manipulator');
  if (!manipulator?.manipulateAsync) {
    throw new Error('expo-image-manipulatorを読み込めませんでした。テンプレートの切り取りができません');
  }
  const result = await manipulator.manipulateAsync(
    sourceUri,
    [{ crop: { originX: rect.x, originY: rect.y, width: rect.width, height: rect.height } }],
    { compress: 1, format: manipulator.SaveFormat.PNG },
  );
  if (!result?.uri) throw new Error('テンプレート切り取り結果にファイルがありません');
  if (result.width !== rect.width || result.height !== rect.height) {
    throw new Error(
      `切り取り結果のサイズ（${result.width}×${result.height}）が指定範囲（${rect.width}×${rect.height}）と一致しません。元画像の向き（EXIF）を確認してください`,
    );
  }
  const FileSystem = require('expo-file-system/legacy');
  if (result.uri !== destUri) await FileSystem.copyAsync({ from: result.uri, to: destUri });
  logDebug('info', 'model', 'template_cropped', { rect, destUri });
  return destUri;
}
