import type { PreprocessGroup } from '../core/types';
import {
  buildSavedImageFileName,
  sanitizePathSegment,
  type CropRectItem,
  type ImageSaveFormat,
  type ImageSaveMaskOutside,
} from '../core/imageSave';
import { copyFile, ensureDir, getExternalFilesDir } from '../../modules/hgp-vision';
import { loadNativeModule } from './nativeAdapters';
import { preprocessPreview } from './opencvInspect';
import { logDebug } from './logger';

export interface SaveCroppedImagesInput {
  runId: string;
  jobName: string;
  blockName: string;
  frame: { uri?: string; width: number; height: number; domain?: any };
  crops: CropRectItem[];
  preprocessGroups: PreprocessGroup[];
  maskOutside: ImageSaveMaskOutside;
  format: ImageSaveFormat;
  quality: number;
  prefix: string;
  subdir: string;
}

function stripScheme(uri: string): string {
  return uri.replace(/^file:\/\//, '');
}

let fsCache: any = null;
function fs(): any {
  if (!fsCache) fsCache = require('expo-file-system/legacy');
  return fsCache;
}

export async function saveCroppedImages(info: SaveCroppedImagesInput): Promise<string[]> {
  const { frame, crops, preprocessGroups, maskOutside, format, quality, prefix, subdir, blockName } = info;
  if (!frame.uri) {
    throw new Error('画像保存には撮像画像URIが必要です');
  }
  const manipulator = loadNativeModule('image-manipulator');
  if (!manipulator?.manipulateAsync) {
    throw new Error('expo-image-manipulatorを読み込めませんでした。画像保存ができません');
  }

  const extDir = getExternalFilesDir();
  const rootBase = (extDir
    ? `${stripScheme(extDir)}/saved_images`
    : `${stripScheme(fs().documentDirectory)}saved_images`
  ).replace(/\/+$/, '');
  const cleanSubdir = subdir ? sanitizePathSegment(subdir, '') : '';
  const dirPath = cleanSubdir ? `${rootBase}/${cleanSubdir}` : rootBase;
  ensureDir(dirPath);

  const hasEnabledPreprocess = preprocessGroups.some((g) => g.steps.some((s) => s.enabled !== false));
  const saveFormat = format === 'png' ? manipulator.SaveFormat.PNG : manipulator.SaveFormat.JPEG;
  const compress = format === 'png' ? 1 : Math.max(0.01, Math.min(1, quality / 100));

  let baseUri = frame.uri;
  if (hasEnabledPreprocess && maskOutside !== 'darken') {
    baseUri = await preprocessPreview(
      frame.uri,
      preprocessGroups,
      loadNativeModule('opencv'),
      { width: frame.width, height: frame.height },
      { domain: frame.domain, format: format === 'png' ? 'png' : 'jpeg' },
    );
  }

  const now = new Date();
  const saved: string[] = [];
  for (let i = 0; i < crops.length; i++) {
    const crop = crops[i];
    let srcUri = baseUri;
    if (maskOutside === 'darken' && (crop.region || hasEnabledPreprocess)) {
      srcUri = await preprocessPreview(
        frame.uri,
        preprocessGroups,
        loadNativeModule('opencv'),
        { width: frame.width, height: frame.height },
        { domain: frame.domain, mask: crop.region, format: format === 'png' ? 'png' : 'jpeg' },
      );
    }

    const actions: any[] = [];
    if (crop.x !== 0 || crop.y !== 0 || crop.width !== frame.width || crop.height !== frame.height) {
      actions.push({
        crop: { originX: crop.x, originY: crop.y, width: crop.width, height: crop.height },
      });
    }

    const result = await manipulator.manipulateAsync(srcUri, actions, {
      compress,
      format: saveFormat,
    });
    if (!result?.uri) {
      throw new Error(`画像保存の切り抜き処理に失敗しました（#${i + 1}）`);
    }

    const fileName = buildSavedImageFileName(prefix, blockName, i, crops.length, format, now);
    const destPath = `${dirPath}/${fileName}`;
    copyFile(stripScheme(result.uri), destPath);
    saved.push(`file://${destPath}`);
  }

  logDebug('info', 'job', 'image_saved', {
    block: blockName,
    count: saved.length,
    dir: `file://${dirPath}/`,
    format,
    maskOutside,
  });
  return saved;
}
