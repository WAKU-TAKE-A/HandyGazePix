// Image orientation normalization (2026-12-27).
//
// Camera JPEGs store landscape pixels plus an EXIF rotation tag.
// Consumers disagreed about coordinates: RN Image and ML Kit apply
// EXIF (display coordinates), OpenCV imdecode does not (stored
// coordinates), and the result view stretched the EXIF-rotated image
// into the stored-aspect box, looking squashed vertically.
//
// Fix: right after capture, bake the EXIF transform into the pixels
// natively (hgp-vision normalizeImageOrientation; no JS pixel loops,
// no downscaling, JPEG quality 95, identity copies the file as-is).
// The normalized file has no EXIF rotation left, so display, ML Kit,
// OpenCV, ONNX, overlay and log images share one coordinate system.
// FrameRef width/height are the normalized dimensions, orientation 0.
import { uid } from '../core/defaults';
import { normalizeImageOrientation } from '../../modules/hgp-vision';
import { logDebug } from './logger';

export interface NormalizedImage {
  uri: string;
  width: number;
  height: number;
  /** True when the file is known to carry no EXIF rotation (either
   * rotated now or already identity). False only on the fallback
   * paths below, where the caller keeps the old orientation value. */
  orientationBaked: boolean;
  exifOrientation?: number;
  rotationDeg?: number;
}

function fs(): any {
  return require('expo-file-system/legacy');
}

/** Normalize one captured/imported image. Throws a reasoned error
 * when the native normalizer ran but failed (unreadable image);
 * falls back with a warning log when normalization is unavailable
 * (old APK) or the URI cannot be materialised as a local file. */
export async function normalizeCapturedImage(
  uri: string,
  width: number,
  height: number,
  context: string,
): Promise<NormalizedImage> {
  let localUri = uri;
  if (!/^file:\/\//i.test(uri)) {
    // content:// etc.: materialise into cache first.
    try {
      const dir = `${fs().cacheDirectory}captures/`;
      await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
      const ext = (uri.split('?')[0].match(/\.([A-Za-z0-9]{1,5})$/)?.[1] || 'jpg').toLowerCase();
      localUri = `${dir}${uid('src')}.${ext}`;
      await fs().copyAsync({ from: uri, to: localUri });
    } catch (e) {
      logDebug('warn', 'capture', 'orientation_normalize_skipped', {
        context, uri, reason: `ローカルファイル化できませんでした: ${String((e as Error)?.message ?? e)}`,
      });
      return { uri, width, height, orientationBaked: false };
    }
  }
  const dir = `${fs().cacheDirectory}captures/`;
  await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  const isPng = /\.png($|\?)/i.test(localUri);
  const dst = `${dir}${uid('norm')}.${isPng ? 'png' : 'jpg'}`;
  const res = await normalizeImageOrientation(localUri, dst);
  if (res === null) {
    logDebug('warn', 'capture', 'orientation_normalize_unavailable', {
      context, uri: localUri,
      reason: 'ネイティブ正規化がありません（旧APK）。APK再ビルドで有効化されます',
    });
    return { uri: localUri, width, height, orientationBaked: false };
  }
  if (!res.ok) {
    throw new Error(`画像の向き正規化に失敗しました（${context}）: ${res.error ?? '不明なエラー'}`);
  }
  const outWidth = Number(res.width ?? 0);
  const outHeight = Number(res.height ?? 0);
  if (!(outWidth > 0) || !(outHeight > 0)) {
    throw new Error(`画像の向き正規化後の寸法が不正です（${context}: ${outWidth}x${outHeight}）`);
  }
  if (!res.exifOrientation) {
    logDebug('warn', 'capture', 'orientation_exif_unreadable', {
      context, uri: localUri, width: outWidth, height: outHeight,
    });
  }
  logDebug('info', 'capture', 'orientation_normalized', {
    context,
    exifOrientation: res.exifOrientation ?? null,
    rotationDeg: res.rotationDeg ?? 0,
    flipHorizontal: res.flipHorizontal ?? false,
    normalized: res.normalized ?? false,
    width: outWidth,
    height: outHeight,
  });
  return {
    uri: res.normalized ? dst : localUri,
    width: outWidth,
    height: outHeight,
    orientationBaked: true,
    exifOrientation: res.exifOrientation,
    rotationDeg: res.rotationDeg,
  };
}
