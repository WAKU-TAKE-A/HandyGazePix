// Capture orientation (2026-12-26, portrait/landscape switching).
//
// FrameRef.orientation definition: the clockwise rotation in degrees
// (0 / 90 / 180 / 270) that must be applied to the STORED pixels to get
// the display orientation (the orientation the scene was seen in when
// captured). width/height on a FrameRef stay the stored dimensions;
// they are never swapped. Mirroring is separate (FrameRef.mirrored).
//
// Basis (VisionCamera 4.7.3, Android -- this app's platform):
// - PhotoFile.width/height are the stored JPEG dimensions
//   (CameraSession+Photo.kt reads them back from the file). Camera
//   sensors are landscape, so a portrait-held shot still stores e.g.
//   4032x3024; the display orientation lives only in the EXIF tag that
//   CameraX writes from ImageCapture.targetRotation.
// - PhotoFile.orientation on Android is the DEVICE orientation at
//   capture time, not an EXIF value: CameraSession+Photo.kt returns
//   Orientation.fromSurfaceRotation(photoOutput.targetRotation), and
//   with the default outputOrientation='device' the targetRotation is
//   OrientationManager.outputOrientation, which follows the physical
//   device rotation (OrientationEventListener). Orientation.kt defines
//   the strings by the home-button position: 'portrait' = home button
//   at the bottom, 'landscape-left' = home button on the left (device
//   rotated clockwise, top edge pointing right), 'landscape-right' =
//   home button on the right (device rotated counter-clockwise),
//   'portrait-upside-down' = home button at the top.
//   (PhotoFile.d.ts describes the iOS meaning -- display orientation
//   relative to the sensor, derived from EXIF in
//   PhotoCaptureDelegate.swift -- which differs. This mapping is for
//   the Android value; do not reuse it for iOS without re-deriving.)
// - The stored pixels' "up" is fixed relative to the device: with the
//   usual landscape sensor (sensor orientation 90 degrees, e.g.
//   Pixel), a portrait-held shot needs a 90-degree clockwise rotation
//   to display (EXIF 6). Rotating the device clockwise into
//   'landscape-left' brings the stored pixels upright as-is (EXIF 1,
//   no rotation); 'landscape-right' stores them upside down (EXIF 3,
//   180 degrees); 'portrait-upside-down' needs 270 degrees clockwise
//   (EXIF 8). Each 90-degree clockwise device rotation therefore
//   subtracts 90 degrees from the rotation the stored pixels need.
//
// Normalization (2026-12-27): captured images are rotated natively
// right after capture (platform/normalizeImage.ts +
// hgp-vision normalizeImageOrientation) so the stored file itself is
// in display orientation with no EXIF rotation left. Display, ML Kit,
// OpenCV and ONNX therefore share one coordinate system, and
// FrameRef width/height/orientation describe the normalized image
// (orientation 0). The mapping above remains for logging and for the
// fallback when the native normalizer is unavailable (old APK).

export type PhotoOrientation =
  | 'portrait'
  | 'landscape-left'
  | 'portrait-upside-down'
  | 'landscape-right';

/** Clockwise degrees to rotate stored pixels into display
 * orientation, or null for an unrecognised / missing value (the
 * caller logs the raw string and decides; never silently invent 0
 * here, since 0 is a real case: 'landscape-left'). */
export function photoOrientationToDisplayRotation(
  orientation: string | null | undefined,
): number | null {
  switch (orientation) {
    case 'portrait':
      return 90;
    case 'landscape-left':
      return 0;
    case 'landscape-right':
      return 180;
    case 'portrait-upside-down':
      return 270;
    default:
      return null;
  }
}

/** Dimensions after applying a display rotation to stored pixels:
 * 90 / 270 swap width and height, 0 / 180 keep them. */
export function displayDimensions(
  width: number,
  height: number,
  displayRotation: number,
): { width: number; height: number } {
  const normalized = ((displayRotation % 360) + 360) % 360;
  return normalized === 90 || normalized === 270
    ? { width: height, height: width }
    : { width, height };
}

/** EXIF Orientation tag (1-8) to the pixel transform that makes the
 * stored pixels display correctly: rotate clockwise by rotationDeg,
 * then flip horizontally when flipHorizontal (the native side applies
 * them in that order). null for missing/unknown values.
 * 1 identity, 2 flip H, 3 rot180, 4 flip V (= rot180 + flip H),
 * 5 transpose (= rot90 + flip H), 6 rot90, 7 transverse
 * (= rot270 + flip H), 8 rot270. */
export function exifOrientationToTransform(
  exif: number | null | undefined,
): { rotationDeg: number; flipHorizontal: boolean } | null {
  switch (exif) {
    case 1: return { rotationDeg: 0, flipHorizontal: false };
    case 2: return { rotationDeg: 0, flipHorizontal: true };
    case 3: return { rotationDeg: 180, flipHorizontal: false };
    case 4: return { rotationDeg: 180, flipHorizontal: true };
    case 5: return { rotationDeg: 90, flipHorizontal: true };
    case 6: return { rotationDeg: 90, flipHorizontal: false };
    case 7: return { rotationDeg: 270, flipHorizontal: true };
    case 8: return { rotationDeg: 270, flipHorizontal: false };
    default: return null;
  }
}

/** Guard against claiming normalization that did not happen
 * (invariants §1/§5): when the native normalizer is unavailable
 * (old APK) or the image could not be materialised locally, the
 * stored pixels may still carry EXIF rotation. Paths that register
 * coordinates against the image (master images, template sources,
 * file/folder/network capture) must stop with a reason instead of
 * proceeding as if orientation were 0. */
export function assertOrientationBaked(orientationBaked: boolean, context: string): void {
  if (!orientationBaked) {
    throw new Error(
      `画像の向き正規化ができませんでした（${context}）。EXIF回転が残っている可能性があるため、座標系がずれたまま進めません。APKを更新するか、向き正規化済みの画像を使ってください`,
    );
  }
}

/** FrameRef.orientation for a camera capture: 0 only when the
 * rotation was actually baked into the pixels. On the old-APK
 * fallback the known display rotation is recorded as-is (explicit,
 * warning-logged by the caller); an unknown rotation is an error,
 * never a fabricated 0. */
export function frameOrientation(
  orientationBaked: boolean,
  displayRotation: number | null,
  context: string,
): number {
  if (orientationBaked) return 0;
  if (displayRotation !== null) return displayRotation;
  throw new Error(
    `画像の向き正規化ができず、撮像時の向きも不明です（${context}）。座標系を確定できないため撮像を中止します。APKを更新してください`,
  );
}
