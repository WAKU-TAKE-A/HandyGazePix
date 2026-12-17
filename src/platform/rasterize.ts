import type { RasterImage, Roi } from '../core/types';
import { roiBounds } from '../core/image';
import { loadNativeModule } from './nativeAdapters';
import { logDebug } from './logger';

// Inspection needs full resolution; shrinking the whole photo would destroy
// the measurement. Instead, crop the ROI bounding box natively at full
// resolution and decode only that region. With no ROI the full frame is
// decoded as-is.
export interface RasterRegion {
  raster: RasterImage;
  offsetX: number;
  offsetY: number;
}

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

export async function rasterizePhotoRegion(
  uri: string,
  width: number,
  height: number,
  roi?: Roi,
): Promise<RasterRegion | null> {
  const started = Date.now();
  try {
    const manipulator = loadNativeModule('image-manipulator');
    if (!manipulator) throw new Error('expo-image-manipulator not available');
    const b = roiBounds({ width, height }, roi);
    const cropW = b.x1 - b.x0;
    const cropH = b.y1 - b.y0;
    const actions =
      cropW < width || cropH < height
        ? [{ crop: { originX: b.x0, originY: b.y0, width: cropW, height: cropH } }]
        : [];
    let base64: string;
    if (actions.length === 0) {
      // No crop: decode the original file bytes, no JPEG recompression.
      const FileSystem = require('expo-file-system');
      base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
    } else {
      const result = await manipulator.manipulateAsync(uri, actions, {
        compress: 1,
        format: manipulator.SaveFormat.JPEG,
        base64: true,
      });
      if (!result.base64) throw new Error('manipulated image has no base64');
      base64 = result.base64;
    }
    // jpeg-js is pure JS; require lazily so startup stays light.
    const jpeg = require('jpeg-js');
    const decoded = jpeg.decode(base64ToBytes(base64), { useTArray: true });
    const raster: RasterImage = {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
    };
    logDebug('info', 'camera', 'rasterize_ok', {
      frame: `${width}x${height}`,
      region: `${raster.width}x${raster.height}@${b.x0},${b.y0}`,
      ms: Date.now() - started,
    });
    return { raster, offsetX: b.x0, offsetY: b.y0 };
  } catch (e) {
    logDebug('warn', 'camera', 'rasterize_failed', { error: e, ms: Date.now() - started });
    return null;
  }
}
