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
// Known limitation, recorded not fixed (2026-12-26): consumers that
// apply EXIF (RN Image display, ML Kit InputImage.fromFilePath) work
// in display coordinates, while the OpenCV path (imdecode of the raw
// stored pixels) works in stored coordinates. They agree only when
// orientation is 0 ('landscape-left' capture). FrameRef.orientation
// now carries the real value so a later fix can tell the cases apart
// instead of guessing; until then, portrait captures can have ML Kit
// / display coordinates rotated relative to OpenCV coordinates.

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
