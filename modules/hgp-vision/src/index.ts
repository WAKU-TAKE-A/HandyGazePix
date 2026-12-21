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

export async function shapeMatch(
  templatePath: string,
  imagePath: string,
  options: ShapeOptions = {},
): Promise<ShapeResult> {
  return native.shapeMatch(templatePath, imagePath, options);
}
