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
  angleStartDeg?: number;
  angleEndDeg?: number;
  angleStepDeg?: number;
  scaleMin?: number;
  scaleMax?: number;
  scoreThreshold?: number;
}

export interface ShapeResult {
  ok: boolean;
  error?: string;
  score?: number;
  x?: number;
  y?: number;
  angleDeg?: number;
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
