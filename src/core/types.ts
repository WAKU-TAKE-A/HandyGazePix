export type Judgement = 'OK' | 'NG' | 'ERROR' | 'BUSY';
export type Scalar = number | string | boolean | null;
export type Value = Scalar | Scalar[] | Record<string, unknown> | unknown[];
export type SourceKind = 'phone-front' | 'phone-back' | 'usb-uvc' | 'axis-vapix' | 'onvif' | 'image-file' | 'folder';
export type FocusMode = 'tap' | 'center' | 'continuous' | 'manual-distance';
export interface ImageSource { id:string; name:string; kind:SourceKind; uri?:string; deviceId?:string; usernameRef?:string; capabilities:string[]; snapshotUrl?:string; authMode?:'none'|'basic'|'digest'; username?:string; credentialRef?:string; timeoutMs?:number; folderOrder?:'name'|'modified'; fileExtensions?:string[]; moveAfterReadUri?:string; }
/** Per-capture-condition camera settings. Every field is optional;
 * absent = leave the device as-is (backward compatible: a capture
 * condition without `settings` behaves exactly as before). Which
 * keys apply depends on the resolved source kind and is enforced by
 * core/captureSettings.ts (validateCaptureSettings): a key that does
 * not apply to the source kind is a validation error, never a
 * silently ignored setting. */
export interface CaptureSettings {
  // phone-front / phone-back / usb-uvc (VisionCamera)
  captureMode?:'photo'|'snapshot'; exposureBias?:number; zoom?:number; flash?:'off'|'on'|'auto'; torch?:boolean; photoQualityBalance?:'speed'|'balanced'|'quality';
  // Lock / manual: unsupported on phone / UVC (VisionCamera has no
  // AE/AWB lock, ISO, or shutter-speed manual API). On Axis, aeLock /
  // awbLock map to Exposure=hold / WhiteBalance=hold (false = auto).
  // Unsupported on ONVIF / image-file / folder; iso / shutterSpeedUs
  // are currently unsupported on every kind.
  aeLock?:boolean; awbLock?:boolean; iso?:number; shutterSpeedUs?:number;
  // Axis only (VAPIX param.cgi ImageSource.I0.Sensor.* + snapshot params)
  axisExposureMode?:'auto'|'hold'|'flickerfree50'|'flickerfree60';
  axisWhiteBalanceMode?:'auto'|'auto_indoor'|'auto_outdoor'|'hold'|'manual'|'fixed_outdoor1'|'fixed_outdoor2'|'fixed_indoor'|'fixed_fluor1'|'fixed_fluor2';
  axisExposureValue?:number; axisBrightness?:number; axisContrast?:number; axisColorLevel?:number; axisSharpness?:number; axisMaxGain?:number; axisMaxExposureTimeUs?:number; axisRedBalance?:number; axisBlueBalance?:number;
  axisResolution?:string; axisCompression?:number; axisCamera?:number;
}
export interface CaptureUnit { id:string; name:string; sourceId:string; sourceName?:string; focusMode:FocusMode; manualFocusDistanceCm?:number; settings?:CaptureSettings; }
/** System ROI (JSON-managed shapes) or a produced region ROI
 * (shape 'region': regionFile references the saved run-length file;
 * `region` is the in-memory runtime form, never written to JSON). */
export interface Roi { id:string; name:string; shape:'rect'|'rotated-rect'|'circle'|'polygon'|'annulus'|'free'|'line'|'polyline'|'region'; regionFile?:string; region?:RunLengthRegion; x:number; y:number; width:number; height:number; angle?:number; points?:{x:number;y:number}[]; lineWidth?:number; innerRadius?:number; maskMode:'inside'|'outside'; masterImageId?:string; masterImageName?:string; captureConditionName?:string; anchor?:'full'|'center'|'top-left'|'top-right'|'bottom-right'|'bottom-left'|'arbitrary'; canvasWidth?:number; canvasHeight?:number; }
/** Run-length region: flat Int32Array of [y,x0,x1) run triples sorted by
 * (y,x0) plus a sparse row index (rowYs[k] = y of the k-th occupied row,
 * rowStarts[k] = first run index of that row, rowStarts[rowYs.length] =
 * run count). Runtime form only; in JSON a region is a file reference
 * (RegionDescriptor.file / Roi.regionFile). */
export interface RunLengthRegion { width:number; height:number; runs:Int32Array; rowYs:Int32Array; rowStarts:Int32Array; }
/** JSON descriptor of a region produced by a block (RetRoi[index]). */
export interface RegionDescriptor { name:string; kind:'runlength'; format:string; file:string; area:number; x:number; y:number; width:number; height:number; centroidX:number; centroidY:number; runCount:number; frameWidth:number; frameHeight:number; }
export interface PreprocessStep { id:string; type:string; enabled?:boolean; params:Record<string,number|string|boolean>; }
/** System-level preprocess definition (system block, like ROI). Job preprocess blocks reference it by name. */
export interface PreprocessDef { id:string; name:string; steps:PreprocessStep[]; }
/** System-level model definition (2026-12-24 user decision): matching
 * templates and ONNX models are system definitions referenced by name
 * from job blocks (FlowUnit.modelName), like ROI / preprocess. `file`
 * is the model/template file reference; `params` holds only what is
 * involved in generating the model (gradient threshold / feature cap
 * for templates; contract / input size / normalization / labels for
 * ONNX). Search and judgement parameters stay on the block. Legacy
 * params.templateUri / params.modelUri in jobs migrate to a model
 * definition on load/import (defaults.migrateModelUris). */
export type ModelKind = 'shape-template'|'ncc-template'|'orb-template'|'onnx';
/** Axis-aligned crop rectangle in source-image pixels (integers).
 * Template ranges are rectangles only (2026-12-24 judgement): a rotated
 * crop would bake an orientation into the template, while angle search
 * is a block-side search parameter. */
export interface TemplateRect { x:number; y:number; width:number; height:number; }
/** How a template model was made (2026-12-24 user policy): the template
 * is created by importing an image (file or capture) and setting a range
 * on it with the same drawing operation as a system ROI, but the result
 * is the model definition itself -- it is NOT a system ROI and NOT a
 * master image, and never appears in those lists. `file` is the kept
 * source image (app storage) so the range can be re-edited; `rect` is
 * the range in that image. The cropped image is ModelDef.file.
 * captureConditionName / sourceName are provenance only: the kept
 * source image is what re-editing uses, so deleting that capture
 * condition does not break the model. Absent = template file was picked
 * directly (legacy / direct file selection), still fully usable. */
export interface TemplateSource { file:string; width:number; height:number; origin:'file'|'capture'; rect:TemplateRect; captureConditionName?:string; sourceName?:string; createdAt?:string; }
export interface ModelDef { id:string; name:string; kind:ModelKind; file:string; params:Record<string,number|string|boolean>; templateSource?:TemplateSource; }
/** Internal runtime form of one preprocess block: its steps plus the
 * resolved system ROIs they apply inside (undefined = full frame).
 * Never written to setting JSON; blocks carry roiRefs names instead. */
export interface PreprocessGroup { steps:PreprocessStep[]; rois?:Roi[]; }
export type UnitKind = 'capture'|'preprocess'|'position-correction'|'mask-op'|'track'|'inspection'|'image-save'|'logic'|'switch'|'state-machine'|'repeat'|'break'|'continue'|'wait'|'setup-confirm'|'vibrate'|'arithmetic'|'job-call'|'job-end'|'communication'|'plc';
export interface JudgementCondition { output:string; min?:number; max?:number; equals?:Scalar; }
/** Job block. ROI/preprocess editing lives only in the system tabs: blocks
 * reference system definitions by name (roiRefs / preprocessRefName).
 * `rois` / `preprocess` are abolished in setting JSON (validator errors;
 * load/import migrates them); `rois` remains only as the internal runtime
 * carrier of the single resolved ROI handed to native inspectors. */
/** One transition out of a state-machine state: evaluated in order
 * after the state's units/job run; a missing/empty condition is
 * unconditional. `next` is a state name (case label). */
export interface StateTransition { condition?:string; next:string; }
/** Switch case, also reused as a state-machine state (label = state
 * name). The state-only fields are read only by kind='state-machine';
 * the validator warns when they appear on a switch case (they would
 * silently do nothing there), and vice versa for `condition`. */
export interface FlowCase { id:string; label:string; condition?:string; jobName?:string; units:FlowUnit[]; terminal?:boolean; guidance?:string; transitions?:StateTransition[]; timeoutSeconds?:number; timeoutNext?:string; errorNext?:string; }
export interface FlowUnit { id:string; name:string; kind:UnitKind; saveLog?:boolean; captureUnitId?:string; captureUnitName?:string; masterImageId?:string; masterImageName?:string; captureBlockName?:string; targetBlockNames?:string[]; maskInput1?:string; maskInput2?:string; maskBlockNames?:string[]; judgement?:JudgementCondition[]; judgementExpression?:string; inspectionType?:string; method?:string; rois?:Roi[]; roiRefs?:string[]; roiBlockName?:string; preprocess?:PreprocessStep[]; preprocessRefName?:string; modelName?:string; preprocessGroups?:PreprocessGroup[]; params?:Record<string,unknown>; cases?:FlowCase[]; body?:FlowUnit[]; }
export interface VariableDef { id:string; name:string; scope:'job'|'system'; type:'number'|'string'|'boolean'|'datetime'; initial:Scalar[]; persist?:boolean; keepPrevious?:boolean; }
export interface Job { id:string; name:string; version:number; units:FlowUnit[]; variables:VariableDef[]; finalJudgementExpression:string; imageSave:'OK'|'NG'|'all'|'none'; }
export interface MasterImage { id:string; name:string; uri:string; width:number; height:number; origin:'capture'|'file'; sourceId?:string; sourceName?:string; captureConditionName?:string; createdAt:string; }
export interface SystemDef { version:number; sources:ImageSource[]; captureUnits:CaptureUnit[]; rois:Roi[]; preprocessDefs?:PreprocessDef[]; models?:ModelDef[]; masterImages?:MasterImage[]; variables:VariableDef[]; debugLog?:{maxFileKiB:number; generations:number}; runLog?:{overlayMaxMasks:number; overlayMaxRunsPerMask:number; overlayMaxBlobs:number}; resultPageSize?:number; repeatRunCount?:number; }
/** Frame / raster with a domain: `domain` is the valid region of the
 * image (preprocess ROI = domain restriction; outside is invalid/blank,
 * neither 0 nor the raw image). Undefined domain = full frame valid.
 * `channels` is 1 after grayscale/binarization etc.; a 1-channel image
 * never goes back to color. Undefined channels = 3 (color). Both are
 * runtime-only, derived deterministically from the preprocess groups;
 * never written to setting JSON. */
/** width/height are the orientation-normalized pixel dimensions:
 * EXIF rotation is baked into the pixels right after capture
 * (2026-12-27, platform/normalizeImage.ts), so `orientation` is 0
 * and display / ML Kit / OpenCV / ONNX / overlay share these
 * coordinates. Non-zero only on the old-APK fallback, where it is
 * the clockwise rotation turning stored pixels into display
 * orientation (src/core/orientation.ts). */
export interface FrameRef { id:string; sourceId:string; uri?:string; width:number; height:number; timestamp:string; orientation:number; mirrored:boolean; raster?:RasterImage; domain?:RunLengthRegion; channels?:1|3; }
export interface RasterImage { width:number; height:number; data:Uint8ClampedArray; domain?:RunLengthRegion; channels?:1|3; }
/** One thing a block draws on the captured image, in captured-image
 * pixel coordinates. Blocks never write display code: the engine turns
 * each block's outputs into these items (src/core/overlay.ts) and the
 * run tab / log redraw them over the image. Stored as data in the run
 * log (never baked into the image), so a saved log can be redrawn.
 * 'region' carries capped run-length runs ([y,x0,x1) triples, flat)
 * for redraw plus the region file reference when one was saved. */
export type OverlayItem =
 | { kind:'rect'; x:number; y:number; width:number; height:number; angle?:number; label?:string; color?:string }
 | { kind:'circle'; x:number; y:number; radius:number; label?:string; color?:string }
 | { kind:'region'; x:number; y:number; width:number; height:number; area?:number; runs?:number[]; file?:string; label?:string; color?:string }
 | { kind:'point'; x:number; y:number; label?:string; color?:string }
 | { kind:'line'; x1:number; y1:number; x2:number; y2:number; label?:string; color?:string }
 | { kind:'text'; x:number; y:number; text:string; color?:string };
/** The image an overlay belongs to (size for coordinate scaling, uri
 * for redraw; the uri may be a cache file that no longer exists). */
export interface OverlayFrame { uri?:string; width:number; height:number; }
export interface UnitResult { unitId:string; unitName:string; judgement:Judgement; outputs:Record<string,Value>; error?:string; startedAt:string; finishedAt:string; overlay?:OverlayItem[]; overlayFrame?:OverlayFrame; overlayTruncated?:number; }
export interface RunResult { runId:string; jobId:string; jobName:string; judgement:Judgement; judgementReasons?:string[]; startedAt:string; finishedAt:string; units:UnitResult[]; variables:Record<string,Value>; frames:FrameRef[]; simulation:boolean; logDir?:string; }
