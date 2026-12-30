import { requireNativeModule } from 'expo-modules-core';

export interface LogStage {
  stage: string;
  ms: number;
  detail?: string;
}

export interface PingResult {
  ok: boolean;
  opencvVersion?: string;
  error?: string;
  stages: LogStage[];
}

export interface OrbOptions {
  nfeatures?: number;
  ratioThreshold?: number;
  ransacThreshold?: number;
  /**
   * Opaque key identifying the template model definition and the
   * parameters that affect template keypoint/descriptor extraction
   * (computed by the JS side as a hash). When non-empty, the native side
   * caches the template keypoints/descriptors in-process, keyed by this
   * value plus the template file's size and modification time, so a
   * replaced template file invalidates the entry. Omit or pass an empty
   * string to recompute on every call.
   */
  cacheKey?: string;
}

export interface OrbResult {
  ok: boolean;
  error?: string;
  templateKeypoints?: number;
  imageKeypoints?: number;
  matches?: number;
  inliers?: number;
  score?: number;
  corners?: { x: number; y: number }[];
  center?: { x: number; y: number };
  angleDeg?: number;
  stages: LogStage[];
}

export interface ShapeOptions {
  /** Search angle range in degrees, clockwise positive. Default -30..30. */
  angleStartDeg?: number;
  angleEndDeg?: number;
  /** Coarse angle grid step in degrees; refinement goes finer. Default 5. */
  angleStepDeg?: number;
  /** Template size multiplier range in the search image. Default 0.9..1.1. */
  scaleMin?: number;
  scaleMax?: number;
  /** Coarse scale grid step; refinement goes finer. Default 0.05. */
  scaleStep?: number;
  /** Minimum mean gradient-direction cosine (0..1) to accept. Default 0.7. */
  scoreThreshold?: number;
  /**
   * Template edge strength threshold, in normalized Sobel gradient
   * magnitude (Sobel magnitude / 4 after 3x3 blur, roughly the gray-level
   * step across an edge). Lower it for low-contrast templates. Default 10.
   */
  gradientThreshold?: number;
  /** Cap on scattered template edge points used. Default 128. */
  maxFeatures?: number;
  /**
   * Opaque key identifying the template model definition and the
   * parameters that affect template gradient-feature extraction
   * (computed by the JS side as a hash). When non-empty, the native side
   * caches the template gradient features in-process, keyed by this
   * value plus the template file's size and modification time, so a
   * replaced template file invalidates the entry. Omit or pass an empty
   * string to recompute on every call.
   */
  cacheKey?: string;
}

export interface ShapeResult {
  ok: boolean;
  error?: string;
  /** Mean max(0, cos(gradient direction difference)), 0..1. */
  score?: number;
  /** Matched template center in search-image pixels. */
  x?: number;
  y?: number;
  /** Template rotation in the image, degrees clockwise positive. */
  angleDeg?: number;
  /** Template size multiplier in the search image. */
  scale?: number;
  stages: LogStage[];
}

const native = requireNativeModule('HgpVision');

export async function ping(): Promise<PingResult> {
  return native.ping();
}

export async function orbMatch(
  templatePath: string,
  imagePath: string,
  options: OrbOptions = {},
): Promise<OrbResult> {
  return native.orbMatch(templatePath, imagePath, options);
}

export async function orbMatchBuffer(
  templatePath: string,
  grayBytes: Uint8Array,
  width: number,
  height: number,
  options: OrbOptions = {},
): Promise<OrbResult> {
  return native.orbMatchBuffer(templatePath, grayBytes, width, height, options);
}

export async function shapeMatch(
  templatePath: string,
  imagePath: string,
  options: ShapeOptions = {},
): Promise<ShapeResult> {
  return native.shapeMatch(templatePath, imagePath, options);
}

export async function shapeMatchBuffer(
  templatePath: string,
  grayBytes: Uint8Array,
  width: number,
  height: number,
  options: ShapeOptions = {},
): Promise<ShapeResult> {
  return native.shapeMatchBuffer(templatePath, grayBytes, width, height, options);
}

export interface AdbRequestEvent {
  requestId: string;
  method: string;
  path: string;
  body: string;
}

export function getExternalFilesDir(): string {
  return typeof native.getExternalFilesDir === 'function' ? native.getExternalFilesDir() : '';
}

export function ensureDir(path: string): boolean {
  return typeof native.ensureDir === 'function' ? Boolean(native.ensureDir(path)) : false;
}

export function writeTextFile(path: string, content: string): boolean {
  return typeof native.writeTextFile === 'function' ? Boolean(native.writeTextFile(path, content)) : false;
}

export function copyFile(from: string, to: string): boolean {
  return typeof native.copyFile === 'function' ? Boolean(native.copyFile(from, to)) : false;
}

export function listDir(path: string): string[] {
  return typeof native.listDir === 'function' ? (native.listDir(path) as string[]) : [];
}

export function deletePath(path: string): boolean {
  return typeof native.deletePath === 'function' ? Boolean(native.deletePath(path)) : false;
}

export function getImageDimensions(path: string): { width: number; height: number } {
  if (typeof native.getImageDimensions === 'function') {
    const res = native.getImageDimensions(path);
    return { width: Number(res?.width ?? 0), height: Number(res?.height ?? 0) };
  }
  return { width: 0, height: 0 };
}

export function renderOverlayImage(srcPath: string, dstPath: string, overlayJson: string): boolean {
  return typeof native.renderOverlayImage === 'function'
    ? Boolean(native.renderOverlayImage(srcPath, dstPath, overlayJson))
    : false;
}

export function isAdbEnabled(): boolean {
  return typeof native.isAdbEnabled === 'function' ? Boolean(native.isAdbEnabled()) : false;
}

export function startAdbBridge(port = 18765): boolean {
  return typeof native.startAdbBridge === 'function' ? Boolean(native.startAdbBridge(port)) : false;
}

export function stopAdbBridge(): void {
  if (typeof native.stopAdbBridge === 'function') native.stopAdbBridge();
}

export function resolveAdbResponse(requestId: string, statusCode: number, jsonBody: string): void {
  if (typeof native.resolveAdbResponse === 'function') {
    native.resolveAdbResponse(requestId, statusCode, jsonBody);
  }
}

export function addAdbRequestListener(cb: (event: AdbRequestEvent) => void): { remove: () => void } {
  if (typeof native.addListener === 'function') {
    return native.addListener('onAdbRequest', cb);
  }
  return { remove: () => {} };
}

export interface NormalizeOrientationResult {
  ok: boolean;
  error?: string;
  /** True when pixels were actually rotated/flipped. */
  normalized?: boolean;
  exifOrientation?: number;
  rotationDeg?: number;
  flipHorizontal?: boolean;
  width?: number;
  height?: number;
}

/** Bake EXIF orientation into pixels, writing dst with no EXIF
 * rotation left. Returns null when the native side predates this
 * function (old APK + OTA JS); the caller logs and falls back. */
export async function normalizeImageOrientation(
  srcPath: string,
  dstPath: string,
): Promise<NormalizeOrientationResult | null> {
  if (typeof native.normalizeImageOrientation !== 'function') return null;
  return native.normalizeImageOrientation(srcPath, dstPath);
}
