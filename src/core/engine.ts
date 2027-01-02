import { uid } from './defaults';
import { ExpressionEvaluator } from './expression';
import { applyPreprocessGroups, demoRaster, extractAreaRegion, extractRegions, geometrySim, measureBasic, profile } from './image';
import { profileRoiError } from './profile';
import { channelsFromGroups, dimensionsFromGroups, domainArea, domainFromGroups, effectiveRegion } from './domain';
import { regionClosing, regionComplement, regionConnection, regionDescriptor, regionDifference, regionDilation, regionErosion, regionFillHoles, regionIntersection, regionOpening, regionStats, regionTransform, regionTranslate, regionUnionAll, roiToRegion } from './region';
import type { FlowCase, FlowUnit, FrameRef, Job, Judgement, JudgementCondition, PreprocessGroup, RasterImage, RegionDescriptor, Roi, RunLengthRegion, RunResult, SystemDef, UnitResult, Value } from './types';
import { collectUnitNames } from './validate';
import { requiredModelKind, resolveModel, withResolvedModel } from './models';
import { classifyCorrection, roiOutsideImage, transformRoi, type SimilarityTransform } from './positionCorrection';
import { formatLocalIso } from './debugLog';
import { buildOverlay, overlayLimitsFromRunLog, withScalarSummaries } from './overlay';
import { resolveByNameOrId } from './captureRefs';
import { findUnitType } from './unitCatalog';
import { effectiveWaitButtons, resolveWaitOutcome, type WaitHookResult } from './waitPrompt';
import { parseSetupList, type SetupConfirmOutcome } from './setupConfirm';
export type { SetupConfirmOutcome } from './setupConfirm';
import { isDetectionRoiInspectionType, isRoiProducerUnit, regionsFromDetectionResult } from './detectionRegions';
import { computeCropRects, type CropRectItem, type ImageSaveFormat, type ImageSaveMaskOutside, type ImageSaveTarget } from './imageSave';
import { EntityTracker, type CrossLineMode, type TrackOutputMode } from './tracker';
/** Guidance-screen hook for state-machine blocks (work support).
 * Called once per state entry (never in simulation); the returned
 * promise resolves when the operator presses a button. The engine
 * races it against the continuous-monitoring poll interval and also
 * checks it after the state's units run, so a button press during
 * execution wins over an automatic transition. Resolving with
 * action 'timeout' means "no button" (e.g. the sheet was replaced by
 * the next state) and monitoring simply continues. */
export interface StateGuidanceInfo{
 blockName:string; state:string; guidance?:string; states:string[];
 /** Milliseconds already spent in this state when the hook was called. */
 elapsedMs:number; buttons:string[];
}
export type StateGuidanceResult={action:'next'|'back'|'goto'|'end'|'timeout'; next?:string};
export interface EngineHooks{
 capture:(captureUnitId:string,unit?:FlowUnit,options?:{simulation?:boolean})=>Promise<FrameRef>;
 wait?:(unit:FlowUnit,signal:{cancelled:boolean})=>Promise<WaitHookResult>;
 onSetupConfirm?:(unit:FlowUnit)=>Promise<SetupConfirmOutcome>;
 onVibrate?:(pattern:string,repeat:number)=>void;
 onStateGuidance?:(info:StateGuidanceInfo)=>Promise<StateGuidanceResult>;
 communicate?:(unit:FlowUnit,ctx:RunContext)=>Promise<Record<string,Value>>;
 inspectNative?:(unit:FlowUnit,frame:FrameRef)=>Promise<Record<string,Value>|null>;
 loadRaster?:(frame:FrameRef,roi?:Roi)=>Promise<{raster:RasterImage;offsetX:number;offsetY:number}|null>;
 /** Save a produced run-length region to a file; returns the file
  * reference written into the output descriptor. Absent in simulation:
  * descriptors then carry an empty file reference. */
 saveRegion?:(info:{runId:string;jobName:string;blockName:string;index:number;region:RunLengthRegion})=>Promise<string>;
 /** Batch form of saveRegion: save every produced region of one block
  * at once (directory creation once, bounded-parallel writes, one
  * summary log line) and return file references in index order.
  * Preferred over saveRegion when both are set; file reference shape
  * (one file per RetRoi[i]) is unchanged. */
 saveRegions?:(info:{runId:string;jobName:string;blockName:string;regions:RunLengthRegion[]})=>Promise<string[]>;
 /** Save cropped images for an `image-save` block; returns saved file URIs. */
 saveCroppedImages?:(info:{runId:string;jobName:string;blockName:string;frame:FrameRef;crops:CropRectItem[];preprocessGroups:PreprocessGroup[];maskOutside:ImageSaveMaskOutside;format:ImageSaveFormat;quality:number;prefix:string;subdir:string})=>Promise<string[]>;
 /** Load a system ROI of shape 'region' from its regionFile reference. */
 loadRegion?:(file:string)=>Promise<RunLengthRegion>;
 onUnit?:(result:UnitResult,unit:FlowUnit)=>void;
 onUnitStart?:(unit:FlowUnit)=>void;
 onUnitLog?:(info:{stepIndex:number;unit:FlowUnit;result:UnitResult;frame?:FrameRef;rois?:Roi[];outputRegions?:RunLengthRegion[];preprocessGroups?:PreprocessGroup[];runId:string;jobName:string})=>Promise<void>;
 onRunStart?:()=>void;
 onRunEnd?:()=>void;
}
export class RunContext{
 variables=new Map<string,Value>(); outputs=new Map<string,Record<string,Value>>(); frames:FrameRef[]=[]; currentFrame?:FrameRef; frameByBlock=new Map<string,FrameRef>();preprocessByBlock=new Map<string,PreprocessGroup[]>();correctionByBlock=new Map<string,SimilarityTransform|null>(); regionsByBlock=new Map<string,RunLengthRegion[]>(); trackersByBlock=new Map<string,EntityTracker>(); runId=''; cancelled=false; depth=0; callStack:string[]=[]; callStackNames:string[]=[]; chainUnitNames:string[][]=[]; forceSaveLog=false; stepCounter=0; lastRoisByBlock=new Map<string,Roi[]>();
 constructor(public system:SystemDef,public job:Job,public simulation=false,initialVariables?:Record<string,Value>){for(const v of [...system.variables,...job.variables])this.variables.set(`${v.scope}.${v.name}`,v.initial.length===1?v.initial[0]:[...v.initial]);for(const [k,v] of Object.entries(initialVariables??{}))if(this.variables.has(k))this.variables.set(k,v)}
 resolve=(name:string):Value=>{if(this.variables.has(name))return this.variables.get(name)!;
  // Longest unit-name prefix wins: multi-ROI outputs are stored under
  // dotted keys ("ROI左半分.mean"), so 濃淡検査001.ROI左半分.mean must
  // split after the unit name, not at the last dot.
  for(const unit of [...this.outputs.keys()].sort((a,b)=>b.length-a.length)){
    if(!name.startsWith(unit+'.'))continue;
    const key=name.slice(unit.length+1);const out=this.outputs.get(unit)!;
    if(key in out)return out[key];
    if(key==='判定')return out.判定;
    if(key==='ok')return out.判定==='OK';
    if(key==='ng')return out.判定==='NG';
  }
  throw new Error(`参照できません: ${name}`)};
 eval=(expr:string)=>new ExpressionEvaluator(this.resolve).evaluate(expr);
}
function judgeScalarCondition(o:Record<string,Value>,cond:JudgementCondition):string|null{
 const val=o[cond.output];
 if(val===undefined)return `出力「${cond.output}」がありません`;
 if(cond.equals!==undefined)return val===cond.equals?null:`${cond.output}=${String(val)} が期待値 ${String(cond.equals)} と一致しません`;
 if(typeof val!=='number'||!Number.isFinite(val))return `${cond.output} が数値ではありません`;
 if(cond.min!==undefined&&val<cond.min)return `${cond.output}=${val} が下限 ${cond.min} 未満です`;
 if(cond.max!==undefined&&val>cond.max)return `${cond.output}=${val} が上限 ${cond.max} 超過です`;
 return null;
}
class BreakSignal{} class ContinueSignal{} class EndSignal{constructor(public judgement:Judgement){}}
export class ExecutionEngine{
 private busy=false;
 private activeCtx:RunContext|null=null;
 constructor(private system:SystemDef,private jobs:Job[],private hooks:EngineHooks){}
 get isBusy(){return this.busy}
 cancel(){if(this.activeCtx)this.activeCtx.cancelled=true}
 async run(jobId:string,simulation=false,options?:{forceSaveLog?:boolean;initialVariables?:Record<string,Value>}):Promise<RunResult>{if(this.busy)return{runId:uid('run'),jobId,jobName:jobId,judgement:'BUSY',startedAt:formatLocalIso(new Date()),finishedAt:formatLocalIso(new Date()),units:[],variables:{},frames:[],simulation};const job=this.jobs.find(j=>j.id===jobId);if(!job)throw new Error('ジョブがありません');this.busy=true;try{this.hooks.onRunStart?.();return await this.runJob(job,simulation,undefined,Boolean(options?.forceSaveLog),options?.initialVariables)}finally{this.activeCtx=null;try{this.hooks.onRunEnd?.()}finally{this.busy=false}}}
 async runMany(jobIds:string[],simulation=false){const out:RunResult[]=[];for(const id of jobIds)out.push(await this.run(id,simulation));return out}
 private async runJob(job:Job,simulation:boolean,parent?:RunContext,forceSaveLog=false,initialVariables?:Record<string,Value>):Promise<RunResult>{const startedAt=formatLocalIso(new Date());const ctx=parent??new RunContext(this.system,job,simulation,initialVariables);if(!parent){ctx.runId=uid('run');ctx.forceSaveLog=forceSaveLog;this.activeCtx=ctx}const previousJob=ctx.job;ctx.job=job;const results:UnitResult[]=[];let judgement:Judgement='OK';
  const names=[...collectUnitNames(job)];
  if(parent){const active=new Set(ctx.chainUnitNames.flat());const collision=names.filter(n=>active.has(n));if(collision.length)throw new Error(`ジョブ連鎖でユニット名が衝突します: ${collision.join(', ')}`)}
  ctx.chainUnitNames.push(names);
  ctx.callStack.push(job.id);
  ctx.callStackNames.push(job.name);
  let endedByJobEnd=false;const judgementReasons:string[]=[];
  try{await this.execUnits(job.units,ctx,results)}catch(e){if(e instanceof EndSignal){judgement=e.judgement;endedByJobEnd=true}else throw e}finally{ctx.callStack.pop();ctx.callStackNames.pop();ctx.chainUnitNames.pop();ctx.job=previousJob}
  // job-end's judgement IS the whole-job judgement (OK and NG alike):
  // the final judgement expression is not applied on top of it. Without
  // job-end, a blank final expression means always NG (decided spec).
  if(!endedByJobEnd){if(!job.finalJudgementExpression?.trim()){judgement='NG';judgementReasons.push('終了判定式が未設定のためNGです')}else try{judgement=ctx.eval(job.finalJudgementExpression)?'OK':'NG';if(judgement==='NG')judgementReasons.push(`終了判定式が成立しません: ${job.finalJudgementExpression}`)}catch(e){judgement='NG';judgementReasons.push(`終了判定式エラー: ${e instanceof Error?e.message:String(e)}`)}}
  return{runId:ctx.runId||uid('run'),jobId:job.id,jobName:job.name,judgement,startedAt,finishedAt:formatLocalIso(new Date()),units:results,judgementReasons:judgementReasons.length?judgementReasons:undefined,variables:Object.fromEntries(ctx.variables),frames:ctx.frames.map(f=>({...f,raster:undefined,domain:undefined})),simulation}}
 private async callSubJob(jobName:string|undefined,jobId:string|undefined,maxDepth:number,ctx:RunContext):Promise<RunResult>{
  const resolved=resolveByNameOrId(this.jobs,jobName,jobId,'ジョブ');
  if(!resolved.ok)throw new Error(`ジョブ呼出先が解決できません: ${resolved.reason}`);
  const target=resolved.value;
  if(ctx.callStack.includes(target.id))throw new Error(`ジョブの再帰呼び出しは禁止されています: ${[...ctx.callStackNames,target.name].join(' → ')}`);
  if(ctx.depth>=maxDepth)throw new Error('ジョブ連鎖の深さ上限');
  ctx.depth++;
  try{return await this.runJob(target,ctx.simulation,ctx)}finally{ctx.depth--}
 }
 private async execUnits(units:FlowUnit[],ctx:RunContext,results:UnitResult[]){for(const unit of units){if(ctx.cancelled)throw new EndSignal('NG');await this.execUnit(unit,ctx,results)}}
 private async execUnit(unit:FlowUnit,ctx:RunContext,results:UnitResult[]){this.hooks.onUnitStart?.(unit);const startedAt=formatLocalIso(new Date());let judgement:Judgement='OK';let outputs:Record<string,Value>={};let error:string|undefined;let blockError:string|undefined;
  ctx.regionsByBlock.delete(unit.name);ctx.lastRoisByBlock.delete(unit.name);
  try{
   if(unit.kind==='capture'){const frame=await this.hooks.capture(unit.captureUnitId??'',unit,{simulation:ctx.simulation});ctx.currentFrame=frame;ctx.frameByBlock.set(unit.name,frame);ctx.frames.push(frame);outputs={frameId:frame.id,sourceId:frame.sourceId,width:frame.width,height:frame.height,uri:frame.uri??'',...(ctx.simulation?{simulated:true}:{})}}
   else if(unit.kind==='preprocess'){if(!unit.captureBlockName)throw new Error('入力画像ブロックが未設定です');const src=ctx.frameByBlock.get(unit.captureBlockName);if(!src)throw new Error(`入力画像ブロック「${unit.captureBlockName}」の画像がありません`);if(!unit.preprocessRefName&&!unit.preprocess?.length)throw new Error('システム前処理が未選択です');const refSteps=unit.preprocessRefName?(()=>{const def=(ctx.system.preprocessDefs??[]).find(d=>d.name===unit.preprocessRefName);if(!def)throw new Error(`システム前処理「${unit.preprocessRefName}」がありません`);return def.steps})():[];const rois=await this.resolveBlockRois(unit,ctx,src);ctx.lastRoisByBlock.set(unit.name,rois);const groups:PreprocessGroup[]=[...(ctx.preprocessByBlock.get(unit.captureBlockName)??[]),{steps:[...refSteps,...(unit.preprocess??[])],rois:rois.length?rois:undefined}];ctx.preprocessByBlock.set(unit.name,groups);
    // Domain-carrying image: the preprocess ROI restricts the result
    // image's domain (outside = invalid), and grayscale etc. fix the
    // channel count at 1. Both are derived from the whole group list
    // and carried on the frame for downstream blocks / native path.
    const dims=src.width>0&&src.height>0?dimensionsFromGroups(groups,src.width,src.height):{width:src.width,height:src.height};
    const domain=src.width>0&&src.height>0?domainFromGroups(groups,src.width,src.height,src.domain):src.domain;
    const channels=channelsFromGroups(groups,src.channels??3);
    ctx.frameByBlock.set(unit.name,{...src,width:dims.width,height:dims.height,domain,channels});
    if(ctx.correctionByBlock.has(unit.captureBlockName))ctx.correctionByBlock.set(unit.name,ctx.correctionByBlock.get(unit.captureBlockName)!);outputs={width:dims.width,height:dims.height,roiCount:rois.length,roiNames:rois.map(r=>r.name),domainArea:domainArea(domain,dims.width,dims.height),channels}}
   else if(unit.kind==='position-correction'){outputs=await this.positionCorrection(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(outputs.positionCorrectionError&&unit.params?.allowFailure!==true)judgement='NG';if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='logic'){const targets=unit.targetBlockNames??[];if(!targets.length)throw new Error('AND/OR判定の対象ブロックが未設定です');let ok=0,ng=0;for(const name of targets){const out=ctx.outputs.get(name);if(!out)throw new Error(`対象ブロック「${name}」の判定がありません（先に実行してください）`);if(out.判定==='OK')ok++;else ng++}const op=String(unit.params?.operation??'and');let result=op==='or'?ok>0:op==='nand'?ng>0:op==='nor'?ok===0:op==='majority'?ok>ng:ng===0;if(unit.params?.invert===true)result=!result;outputs={okCount:ok,ngCount:ng,total:targets.length};judgement=result?'OK':'NG'}
   else if(unit.kind==='mask-op'){outputs=await this.runMaskOp(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='track'){outputs=await this.runTrack(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='image-save'){outputs=await this.runImageSave(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='inspection'){outputs=await this.inspect(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='arithmetic'){const lines=String(unit.params?.expression??'').split('\n').filter(Boolean);for(const line of lines){const m=line.match(/^\s*([\w\u3040-\u30ff\u3400-\u9fff.]+)\s*=\s*(.+)$/);if(!m)throw new Error(`代入式が不正です: ${line}`);const v=ctx.eval(m[2]);ctx.variables.set(m[1],v);outputs[m[1]]=v}}
   else if(unit.kind==='switch'){
    const cases=unit.cases??[];const defaults=cases.filter(c=>!c.condition);if(defaults.length>1)throw new Error(`defaultケース（条件なし）が${defaults.length}個あります。1個にしてください`);
    const chosen=cases.find(c=>c.condition&&Boolean(ctx.eval(c.condition)))??defaults[0];if(!chosen)throw new Error('分岐条件に一致するケースがなく、defaultケースもありません');
    const targetJob=typeof chosen.jobName==='string'?chosen.jobName.trim():'';
    if(targetJob){
     try{const r=await this.callSubJob(targetJob,undefined,Number(unit.params?.maxDepth??10),ctx);outputs={case:chosen.label??'',judgement:r.judgement,...(r.judgementReasons?.length?{judgementReasons:r.judgementReasons as unknown as Value}:{})};judgement=r.judgement==='OK'?'OK':'NG'}catch(e){blockError=e instanceof Error?e.message:String(e);outputs={case:chosen.label??'',error:blockError,judgementReasons:[blockError] as unknown as Value};judgement='NG'}
    }else{outputs={case:chosen.label??''};await this.execUnits(chosen.units,ctx,results)}
   }
   else if(unit.kind==='state-machine'){
    const sm=await this.runStateMachine(unit,ctx,results);
    outputs=sm.outputs;judgement=sm.judgement;
    if(sm.judgement==='NG')blockError=String((sm.outputs.judgementReasons as string[]|undefined)?.[0]??'状態遷移がNGで終了しました');
   }
   else if(unit.kind==='repeat'){
    const max=Number(unit.params?.maxCount??100);const count=Number(unit.params?.count??max);const timeout=Number(unit.params?.timeoutSeconds??0)*1000;const start=Date.now();
    const targetJob=typeof unit.params?.jobName==='string'?unit.params.jobName.trim():'';
    const stopOn=String(unit.params?.stopOn??'none');
    const maxDepth=Number(unit.params?.maxDepth??10);
    let iterations=0;let lastJudgement:Judgement|undefined;
    for(let i=0;i<Math.min(count,max);i++){
     if(ctx.cancelled)throw new EndSignal('NG');
     if(timeout&&Date.now()-start>timeout){judgement='NG';outputs.timeout=true;break}
     if(targetJob){
      try{const r=await this.callSubJob(targetJob,undefined,maxDepth,ctx);iterations++;lastJudgement=r.judgement;if(stopOn==='ok'&&r.judgement==='OK'){judgement='OK';break}if(stopOn==='ng'&&r.judgement!=='OK'){judgement='NG';break}}catch(e){blockError=e instanceof Error?e.message:String(e);outputs.error=blockError;outputs.judgementReasons=[blockError] as unknown as Value;judgement='NG';break}
     }else{
      try{await this.execUnits(unit.body??[],ctx,results);iterations++}catch(e){iterations++;if(e instanceof BreakSignal)break;if(e instanceof ContinueSignal)continue;throw e}
     }
     if(unit.params?.until&&Boolean(ctx.eval(String(unit.params.until))))break;
    }
    if(targetJob&&stopOn==='ok'&&lastJudgement!=='OK'&&!blockError)judgement='NG';
    outputs.iterations=iterations;
    if(lastJudgement!==undefined)outputs.lastJudgement=lastJudgement;
   }
   else if(unit.kind==='break')throw new BreakSignal();
   else if(unit.kind==='continue')throw new ContinueSignal();
   else if(unit.kind==='wait'){
    if(ctx.simulation){
     const buttons=effectiveWaitButtons(unit.params?.buttons);
     outputs={action:'simulated',button:buttons[0]??'次へ',buttonIndex:0,reason:String(unit.params?.message??'')};
    }else{
     const raw=this.hooks.wait?await this.hooks.wait(unit,ctx):'pressed';
     const outcome=resolveWaitOutcome(raw,unit.params);
     outputs={action:outcome.action,button:outcome.button,buttonIndex:outcome.buttonIndex,reason:outcome.reason};
     judgement=outcome.judgement;
     if(outcome.abort)throw new EndSignal('NG');
    }
   }
   else if(unit.kind==='setup-confirm'){
    const operators=parseSetupList(unit.params?.operators);
    const checks=parseSetupList(unit.params?.checks);
    if(ctx.simulation){
     outputs={operator:operators[0]??'',checksText:checks.join(','),allDone:true,action:'simulated'};
    }else{
     if(!this.hooks.onSetupConfirm)throw new Error('段取り確認シートを表示できません（onSetupConfirmフック未配線）');
     const outcome=await this.hooks.onSetupConfirm(unit);
     const checked=outcome.checked??[];
     outputs={operator:outcome.operator??'',checksText:checked.join(','),allDone:checks.every(c=>checked.includes(c)),action:outcome.action};
     if(outcome.action==='cancelled')throw new EndSignal('NG');
    }
   }
   else if(unit.kind==='vibrate'){
    const pattern=typeof unit.params?.pattern==='string'&&unit.params.pattern?unit.params.pattern:'success';
    const repeat=Math.min(10,Math.max(1,Math.round(Number(unit.params?.repeat??1))||1));
    if(!ctx.simulation){
     if(!this.hooks.onVibrate)throw new Error('振動できません（onVibrateフック未配線）');
     this.hooks.onVibrate(pattern,repeat);
    }
    outputs={pattern,repeat};
   }
   else if(unit.kind==='job-call'){try{const r=await this.callSubJob(typeof unit.params?.jobName==='string'?unit.params.jobName:undefined,typeof unit.params?.jobId==='string'?unit.params.jobId:undefined,Number(unit.params?.maxDepth??10),ctx);outputs={judgement:r.judgement,...(r.judgementReasons?.length?{judgementReasons:r.judgementReasons as unknown as Value}:{})};judgement=r.judgement==='OK'?'OK':'NG'}catch(e){blockError=e instanceof Error?e.message:String(e);outputs={error:blockError,judgementReasons:[blockError] as unknown as Value};judgement='NG'}}
   else if(unit.kind==='job-end')throw new EndSignal((unit.params?.judgement as Judgement)??'OK');
   else if(unit.kind==='communication'||unit.kind==='plc'){
    // Simulation never sends, but reports the success outputs the real
    // run would produce (sent / status / endCode) marked simulated, so
    // final expressions like 通信001.sent = true judge the same.
    outputs=ctx.simulation?(unit.kind==='plc'?{simulated:true,sent:true,endCode:0,values:[] as unknown as Value}:{simulated:true,sent:true,status:200,ok:true}):await (this.hooks.communicate?.(unit,ctx)??Promise.resolve({sent:true}));
    const j=this.judge(unit,outputs,ctx);judgement=j.judgement;
    if(outputs.ok===false){judgement='NG';outputs.judgementReasons=[...(outputs.judgementReasons as string[]??[]),`HTTPステータス ${String(outputs.status)} は成功ではありません`] as unknown as Value}
    if(typeof outputs.endCode==='number'&&outputs.endCode!==0){judgement='NG';outputs.judgementReasons=[...(outputs.judgementReasons as string[]??[]),`PLC終了コード ${outputs.endCode} は異常です`] as unknown as Value}
    if(outputs.sent===false)judgement='NG';
    if(j.reasons.length)outputs.judgementReasons=[...((outputs.judgementReasons as string[])??[]),...j.reasons] as unknown as Value;
   }
   else throw new Error(`未知のブロック種別です: ${String(unit.kind)}${unit.inspectionType?` / ${unit.inspectionType}`:''}`);
  }catch(e){if(e instanceof BreakSignal||e instanceof ContinueSignal||e instanceof EndSignal)throw e;judgement='NG';error=e instanceof Error?e.message:String(e);outputs.error=error}
  outputs.判定=judgement;
  // Overlay: drawing items in captured-image coordinates, generated
  // centrally from outputs/ROIs/regions (src/core/overlay.ts) and
  // stored as data on the result, so the run tab and saved logs can
  // redraw them over the image. Simulation takes the same path.
  const overlayFrameRef=unit.kind==='capture'?ctx.frameByBlock.get(unit.name):unit.captureBlockName?ctx.frameByBlock.get(unit.captureBlockName):ctx.currentFrame;
  let overlay:UnitResult['overlay'];let overlayFrame:UnitResult['overlayFrame'];let overlayTruncated:number|undefined;
  if(overlayFrameRef&&overlayFrameRef.width>0&&overlayFrameRef.height>0){
   overlayFrame={uri:overlayFrameRef.uri,width:overlayFrameRef.width,height:overlayFrameRef.height};
   const built=buildOverlay({unit,outputs,judgement,rois:ctx.lastRoisByBlock.get(unit.name)??[],regions:ctx.regionsByBlock.get(unit.name),frameWidth:overlayFrameRef.width,frameHeight:overlayFrameRef.height,limits:overlayLimitsFromRunLog(this.system.runLog)});
   if(built.items.length)overlay=built.items;
   if(built.truncated)overlayTruncated=built.truncated;
  }
  const result:UnitResult={unitId:unit.id,unitName:unit.name,judgement,outputs,error:error??blockError,startedAt,finishedAt:formatLocalIso(new Date()),overlay,overlayFrame,overlayTruncated};results.push(result);ctx.outputs.set(unit.name,outputs);
  if(this.hooks.onUnitLog&&(unit.saveLog||ctx.forceSaveLog)){
    ctx.stepCounter+=1;
    const frame=unit.kind==='capture'?ctx.frameByBlock.get(unit.name):unit.captureBlockName?ctx.frameByBlock.get(unit.captureBlockName):ctx.currentFrame;
    const rois=ctx.lastRoisByBlock.get(unit.name);
    const outputRegions=ctx.regionsByBlock.get(unit.name);
    const preprocessGroups=unit.kind==='preprocess'?ctx.preprocessByBlock.get(unit.name):unit.captureBlockName?ctx.preprocessByBlock.get(unit.captureBlockName):undefined;
    try{await this.hooks.onUnitLog({stepIndex:ctx.stepCounter,unit,result,frame,rois,outputRegions,preprocessGroups,runId:ctx.runId,jobName:ctx.job.name})}catch{/* logging failure must not fail inspection */}
  }
  this.hooks.onUnit?.(result,unit)}
 /** State-machine block (work support / work analysis, 2027-01-01).
  * Cases are states (label = state name); the current state lives in
  * a system variable (params.stateVariable) and is written back on
  * every transition, so it is visible in the settings tab and, when
  * the variable persists, survives an app restart. Every transition
  * is recorded as an event {from,to,at,stayMs,reason} and per-state
  * stay totals are accumulated, which is the raw data for work-time
  * analysis (core/aggregate.ts). Failure is a reasoned NG with the
  * event record still in the outputs, never a silent stop. */
 private async runStateMachine(unit:FlowUnit,ctx:RunContext,results:UnitResult[]):Promise<{outputs:Record<string,Value>;judgement:Judgement}>{
  const p=unit.params??{};
  const cases=unit.cases??[];
  const byName=new Map<string,FlowCase>(cases.map(c=>[c.label,c]));
  const events:{from:string;to:string;at:string;stayMs:number;reason:string}[]=[];
  const durations:Record<string,number>={};
  const reasons:string[]=[];
  let polls=0;let transitionCount=0;let buttonActions=0;
  const started=Date.now();
  let current='';let enteredAt=started;
  const history:string[]=[];
  const finish=(judgement:Judgement):{outputs:Record<string,Value>;judgement:Judgement}=>{
   if(current)durations[current]=(durations[current]??0)+Math.max(0,Date.now()-enteredAt);
   const outputs:Record<string,Value>={state:current,transitionCount,transitions:events as unknown as Value,stateDurations:durations as unknown as Value,transitionsText:events.map(e=>`${e.from}→${e.to}(${e.reason},${e.stayMs}ms)`).join(' '),stateDurationsText:Object.entries(durations).map(([s,ms])=>`${s}:${ms}ms`).join(' '),polls,elapsedMs:Date.now()-started,...(reasons.length?{judgementReasons:reasons as unknown as Value}:{})};
   const j=this.judge(unit,outputs,ctx);
   if(j.reasons.length){reasons.push(...j.reasons);outputs.judgementReasons=reasons as unknown as Value;return{outputs,judgement:'NG'}}
   return{outputs,judgement};
  };
  const fail=(reason:string)=>{reasons.push(reason);return finish('NG')};
  const stateVariable=typeof p.stateVariable==='string'?p.stateVariable.trim():'';
  if(!/^system\.[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]+$/.test(stateVariable))return fail(`状態変数（params.stateVariable）は system.名前 の形式で必須です（現在: ${stateVariable||'未設定'}）`);
  if(!ctx.variables.has(stateVariable))return fail(`状態変数「${stateVariable}」がシステム変数として宣言されていません（設定タブで文字列変数を追加してください）`);
  if(!cases.length)return fail('状態一覧（cases）が空です');
  if(byName.size!==cases.length)return fail('状態名（cases[].label）が重複しています');
  const initialState=typeof p.initialState==='string'?p.initialState.trim():'';
  if(initialState&&!byName.has(initialState))return fail(`開始状態「${initialState}」が状態一覧にありません`);
  const maxTransitions=Number(p.maxTransitions??100);
  if(!Number.isFinite(maxTransitions)||maxTransitions<1)return fail(`最大遷移回数（params.maxTransitions）が不正です: ${String(p.maxTransitions)}`);
  const timeoutMs=Number(p.timeoutSeconds??0)*1000;
  if(!Number.isFinite(timeoutMs)||timeoutMs<0)return fail(`全体タイムアウト（params.timeoutSeconds）が不正です: ${String(p.timeoutSeconds)}`);
  const continuous=p.continuous===true;
  const pollMs=Number(p.pollIntervalMs??500);
  if(continuous&&(!Number.isFinite(pollMs)||pollMs<=0))return fail(`監視間隔（params.pollIntervalMs）が不正です: ${String(p.pollIntervalMs)}`);
  const rawCurrent=ctx.variables.get(stateVariable);
  current=typeof rawCurrent==='string'?rawCurrent.trim():'';
  // Default: every run starts at initialState. Resuming from the
  // persisted state (e.g. after an app restart mid-work) is opt-in
  // via params.resumeState; otherwise a finished run would leave the
  // variable at the terminal state and the next run would end at once.
  if(p.resumeState!==true&&initialState){current=initialState;ctx.variables.set(stateVariable,current)}
  else if(!current){
   if(!initialState)return fail(`状態変数「${stateVariable}」が空で、開始状態（params.initialState）も未設定です`);
   current=initialState;ctx.variables.set(stateVariable,current);
  }else if(!byName.has(current)){
   return fail(`現在状態「${current}」が状態一覧にありません（状態変数を初期値に戻すか、開始状態から再開してください）`);
  }
  enteredAt=Date.now();
  // Guidance hook: one pending promise per state entry. It is raced
  // against the poll wait and checked after the state's units run,
  // so a press during execution wins over an automatic transition.
  let guidancePromise:Promise<StateGuidanceResult>|null=null;
  let guidanceStarted=false;
  const startGuidance=(kase:FlowCase)=>{
   guidanceStarted=true;
   // A state whose units contain a wait prompt shows that prompt
   // alone; opening the guidance sheet too would flash it and then
   // close it when the prompt opens. A state without guidance text
   // is transient (e.g. recording) and gets no sheet either.
   const hasWait=(kase.units??[]).some(u=>u.kind==='wait'||u.kind==='setup-confirm');
   if(ctx.simulation||!this.hooks.onStateGuidance||hasWait||!kase.guidance){guidancePromise=null;return}
   try{
    guidancePromise=this.hooks.onStateGuidance({blockName:unit.name,state:kase.label,guidance:kase.guidance,states:cases.map(c=>c.label),elapsedMs:Date.now()-enteredAt,buttons:['次へ','戻る','終了']});
    guidancePromise.catch(()=>{/* surfaced where it is awaited */});
   }catch(e){guidancePromise=Promise.reject(e);guidancePromise.catch(()=>{})}
  };
  const takeGuidance=async():Promise<StateGuidanceResult|null>=>{
   if(!guidancePromise)return null;
   const r=await Promise.race([guidancePromise,Promise.resolve(null)]);
   if(r)guidancePromise=null;
   return r;
  };
  // Wait up to ms, in slices so cancel stays responsive; returns a
  // button result, 'cancelled', or null when the wait elapsed.
  const waitSlice=async(ms:number):Promise<StateGuidanceResult|'cancelled'|null>=>{
   const end=Date.now()+ms;
   for(;;){
    if(ctx.cancelled)return 'cancelled';
    const remain=end-Date.now();
    if(remain<=0)return null;
    const sleep=new Promise<void>(resolve=>setTimeout(resolve,Math.min(remain,50)));
    if(guidancePromise){
     const r=await Promise.race([guidancePromise.then(v=>({button:v})),sleep.then(()=>null)]);
     if(r){guidancePromise=null;return r.button}
    }else await sleep;
   }
  };
  // Perform a transition; returns an error reason or null.
  const transition=(to:string,reason:string,pushHistory=true):string|null=>{
   if(!byName.has(to))return `遷移先の状態「${to}」が状態一覧にありません`;
   if(transitionCount+1>maxTransitions)return `最大遷移回数（${maxTransitions}回）を超えました（状態「${current}」から「${to}」へ遷移できません）`;
   const stayMs=Math.max(0,Date.now()-enteredAt);
   durations[current]=(durations[current]??0)+stayMs;
   events.push({from:current,to,at:formatLocalIso(new Date()),stayMs,reason});
   if(pushHistory)history.push(current);
   transitionCount++;
   current=to;enteredAt=Date.now();guidanceStarted=false;
   ctx.variables.set(stateVariable,to);
   return null;
  };
  type ButtonOutcome={kind:'transitioned'|'stay'}|{kind:'fail';result:{outputs:Record<string,Value>;judgement:Judgement}};
  const applyButton=(r:StateGuidanceResult,kase:FlowCase):ButtonOutcome=>{
   buttonActions++;
   if(buttonActions>maxTransitions)return{kind:'fail',result:fail(`ボタン遷移が最大遷移回数（${maxTransitions}回）を超えました`)};
   guidanceStarted=false;
   if(r.action==='end')return{kind:'fail',result:fail('手順提示画面の「終了」ボタンで終了しました')};
   if(r.action==='timeout')return{kind:'stay'};
   let target='';let pushHistory=true;
   if(r.action==='next'){
    target=kase.transitions?.[0]?.next??cases[cases.findIndex(c=>c.label===current)+1]?.label??'';
    if(!target)return{kind:'fail',result:fail(`状態「${current}」には「次へ」の遷移先がありません（遷移を定義するか、状態一覧の後ろに状態を追加してください）`)};
   }else if(r.action==='back'){
    const prev=history.pop();
    if(!prev)return{kind:'stay'}; // already at the first state: stay and keep monitoring
    target=prev;pushHistory=false;
   }else{ // goto
    target=typeof r.next==='string'?r.next:'';
    if(!byName.has(target))return{kind:'fail',result:fail(`ジャンプ先の状態「${target||'未指定'}」が状態一覧にありません`)};
    if(target===current)return{kind:'stay'};
   }
   const err=transition(target,'button',pushHistory);
   if(err)return{kind:'fail',result:fail(err)};
   return{kind:'transitioned'};
  };
  // Result compaction for monitoring: a long wait must not grow the
  // result list without bound (display and log would blow up). Each
  // poll that does not transition keeps only the latest result per
  // block; the poll count itself is in outputs.polls.
  const pollRepresentatives=new Map<string,UnitResult>();
  for(;;){
   if(ctx.cancelled)return fail('キャンセルされました');
   if(timeoutMs&&Date.now()-started>timeoutMs)return fail(`全体タイムアウト（${timeoutMs/1000}秒）を超えました（状態「${current}」）`);
   const kase=byName.get(current)!;
   const iterationStart=results.length;
   if(!guidanceStarted)startGuidance(kase);
   let stateError:string|null=null;
   try{
    const targetJob=typeof kase.jobName==='string'?kase.jobName.trim():'';
    if(targetJob)await this.callSubJob(targetJob,undefined,Number(p.maxDepth??10),ctx);
    else await this.execUnits(kase.units??[],ctx,results);
   }catch(e){
    if(e instanceof BreakSignal||e instanceof ContinueSignal||e instanceof EndSignal)throw e;
    stateError=e instanceof Error?e.message:String(e);
   }
   if(ctx.cancelled)return fail('キャンセルされました');
   if(timeoutMs&&Date.now()-started>timeoutMs)return fail(`全体タイムアウト（${timeoutMs/1000}秒）を超えました（状態「${current}」）`);
   if(stateError){
    if(kase.errorNext){const err=transition(kase.errorNext,'error');if(err)return fail(err);continue}
    return fail(`状態「${current}」でエラー: ${stateError}`);
   }
   if(kase.terminal)return finish('OK');
   // A button pressed while the state's units ran wins over the
   // automatic transition below.
   let pressed:StateGuidanceResult|null=null;
   try{pressed=await takeGuidance()}catch(e){return fail(`手順提示フックでエラー: ${e instanceof Error?e.message:String(e)}`)}
   if(pressed&&pressed.action!=='timeout'){
    const outcome=applyButton(pressed,kase);
    if(outcome.kind==='fail')return outcome.result;
    continue;
   }
   if(kase.timeoutSeconds!==undefined&&kase.timeoutSeconds>0&&Date.now()-enteredAt>=kase.timeoutSeconds*1000){
    if(kase.timeoutNext){const err=transition(kase.timeoutNext,'timeout');if(err)return fail(err);continue}
    return fail(`状態「${current}」がタイムアウト（${kase.timeoutSeconds}秒）しましたが、遷移先（timeoutNext）が未設定です`);
   }
   let matched:string|null=null;let conditionError:string|null=null;
   for(const t of kase.transitions??[]){
    if(!t.condition?.trim()){matched=t.next;break}
    try{if(ctx.eval(t.condition)){matched=t.next;break}}catch(e){conditionError=e instanceof Error?e.message:String(e);break}
   }
   if(conditionError){
    if(kase.errorNext){const err=transition(kase.errorNext,'error');if(err)return fail(err);continue}
    return fail(`状態「${current}」の遷移条件でエラー: ${conditionError}`);
   }
   if(matched){const err=transition(matched,'condition');if(err)return fail(err);continue}
   if(!continuous){
    // Manual step advance: a guidance state with no matching
    // transition waits for the operator's button instead of failing.
    // Without a guidance hook (or in simulation) it is a reasoned NG.
    if(!guidancePromise)return fail(`状態「${current}」で遷移条件に一致しません（連続監視が無効のため終了します）`);
    let waited:StateGuidanceResult|'cancelled'|null;
    try{
     const stateRemainMs=kase.timeoutSeconds&&kase.timeoutSeconds>0?kase.timeoutSeconds*1000-(Date.now()-enteredAt):Infinity;
     const overallRemainMs=timeoutMs?timeoutMs-(Date.now()-started):Infinity;
     waited=await waitSlice(Math.max(0,Math.min(stateRemainMs,overallRemainMs,2147483647)));
    }catch(e){return fail(`手順提示フックでエラー: ${e instanceof Error?e.message:String(e)}`)}
    if(waited==='cancelled')return fail('キャンセルされました');
    if(waited&&waited.action!=='timeout'){
     const outcome=applyButton(waited,kase);
     if(outcome.kind==='fail')return outcome.result;
     continue;
    }
    if(timeoutMs&&Date.now()-started>timeoutMs)return fail(`全体タイムアウト（${timeoutMs/1000}秒）を超えました（状態「${current}」）`);
    if(kase.timeoutNext){const err=transition(kase.timeoutNext,'timeout');if(err)return fail(err);continue}
    return fail(`状態「${current}」がタイムアウト（${kase.timeoutSeconds}秒）しましたが、遷移先（timeoutNext）が未設定です`);
   }
   // Compact this poll's results before waiting: replace the
   // previous representative of each block with the latest one.
   const iterationResults=results.splice(iterationStart);
   for(const r of iterationResults){
    const old=pollRepresentatives.get(r.unitName);
    if(old){const idx=results.indexOf(old);if(idx>=0)results.splice(idx,1)}
    pollRepresentatives.set(r.unitName,r);
    results.push(r);
   }
   // Continuous monitoring: wait one poll interval (bounded by the
   // state / overall deadlines), racing the guidance buttons, then
   // re-execute the same state.
   polls++;
   const stateRemainMs=kase.timeoutSeconds&&kase.timeoutSeconds>0?kase.timeoutSeconds*1000-(Date.now()-enteredAt):Infinity;
   const overallRemainMs=timeoutMs?timeoutMs-(Date.now()-started):Infinity;
   let waited:StateGuidanceResult|'cancelled'|null;
   try{waited=await waitSlice(Math.max(0,Math.min(pollMs,stateRemainMs,overallRemainMs)))}
   catch(e){return fail(`手順提示フックでエラー: ${e instanceof Error?e.message:String(e)}`)}
   if(waited==='cancelled')return fail('キャンセルされました');
   if(waited&&waited.action!=='timeout'){
    const outcome=applyButton(waited,kase);
    if(outcome.kind==='fail')return outcome.result;
   }
  }
 }
 private judge(unit:FlowUnit,o:Record<string,Value>,ctx:RunContext):{judgement:Judgement;reasons:string[]}{const p=unit.params??{};const reasons:string[]=[];
  if(o.positionCorrectionError&&p.allowPositionCorrectionFailure!==true&&!(unit.kind==='position-correction'&&p.allowFailure===true))reasons.push('位置補正失敗');
  for(const cond of unit.judgement??[]){const reason=judgeScalarCondition(o,cond);if(reason)reasons.push(reason)}
  if(unit.judgementExpression){try{const ok=new ExpressionEvaluator((name)=>{if(name in o)return o[name];return ctx.resolve(name)}).evaluate(unit.judgementExpression);if(!ok)reasons.push(`判定式が成立しません: ${unit.judgementExpression}`)}catch(e){reasons.push(`判定式エラー: ${e instanceof Error?e.message:String(e)}`)}}
  // Legacy judgement params (pre-judgement-list jobs)
  if(typeof o.mean==='number'&&(o.mean<Number(p.minMean??0)||o.mean>Number(p.maxMean??255)))reasons.push('meanが旧判定範囲外です');
  if(typeof o.count==='number'&&p.minCount!==undefined&&o.count<Number(p.minCount))reasons.push('countが旧判定下限未満です');
  if(unit.kind!=='position-correction'&&typeof o.score==='number'&&p.minScore!==undefined&&o.score<Number(p.minScore))reasons.push('scoreが旧判定下限未満です');
  return{judgement:reasons.length?'NG':'OK',reasons}}
 /** Resolve a block's ROI setting (roiRefs names + roiBlockName produced
  * ROIs) to concrete ROIs: anchor resolved against the frame, system
  * region ROIs loaded from their file reference, produced regions
  * (RetRoi[i]) handed over as shape 'region' ROIs carrying the runs, and
  * the position-correction transform applied when the input block is a
  * position-correction block. Empty array = no ROI setting. */
 private async resolveBlockRois(unit:FlowUnit,ctx:RunContext,frame:FrameRef):Promise<Roi[]>{
  if(unit.rois?.length)throw new Error('ブロック内ROI（rois）は廃止されました。システムROIとして定義し、roiRefsで参照してください');
  const refs:Roi[]=[];
  for(const n of unit.roiRefs??[]){
    const r=this.system.rois.find(x=>x.name===n);
    if(!r)throw new Error(`システムROI「${n}」がありません`);
    if(r.shape==='region'&&!r.region){
      if(!r.regionFile)throw new Error(`システムROI「${n}」はregionですがregionFileがありません`);
      if(!this.hooks.loadRegion)throw new Error(`システムROI「${n}」のregionファイル「${r.regionFile}」を読む経路がありません`);
      const region=await this.hooks.loadRegion(r.regionFile);
      const st=regionStats(region);
      refs.push({...r,region,x:st.x,y:st.y,width:Math.max(1,st.width),height:Math.max(1,st.height)});
    }else refs.push(r);
  }
  if(unit.roiBlockName){
    const producedRegions=ctx.regionsByBlock.get(unit.roiBlockName);
    if(producedRegions){
      const descriptors=(ctx.outputs.get(unit.roiBlockName)?.RetRoi??[]) as unknown as RegionDescriptor[];
      producedRegions.forEach((region,i)=>{
        const st=regionStats(region);
        refs.push({id:`${unit.roiBlockName}-RetRoi-${i}`,name:`RetRoi[${i}]`,shape:'region',region,regionFile:descriptors[i]?.file??'',x:st.x,y:st.y,width:Math.max(1,st.width),height:Math.max(1,st.height),maskMode:'inside'});
      });
    }else{
      const produced=ctx.outputs.get(unit.roiBlockName)?.rois;
      if(!Array.isArray(produced))throw new Error(`ROI出力ブロック「${unit.roiBlockName}」のROIがありません（先に実行してください）`);
      for(const r of produced as unknown as Roi[])refs.push(r);
    }
  }
  const names=refs.map(r=>r.name);
  if(new Set(names).size!==names.length)throw new Error('ROI名がブロック内で重複しています');
  const W=frame.width||0,H=frame.height||0;
  const resolveAnchor=(r:Roi):Roi=>{if(r.shape==='region'||!r.anchor||r.anchor==='arbitrary'||!W||!H)return r;const w=Math.min(r.width,W),h=Math.min(r.height,H);const pos={'full':{x:0,y:0,width:W,height:H},'center':{x:(W-w)/2,y:(H-h)/2,width:w,height:h},'top-left':{x:0,y:0,width:w,height:h},'top-right':{x:W-w,y:0,width:w,height:h},'bottom-right':{x:W-w,y:H-h,width:w,height:h},'bottom-left':{x:0,y:H-h,width:w,height:h}}[r.anchor];return{...r,...pos}};
  let effective=refs.map(resolveAnchor);
  const correction=unit.captureBlockName?ctx.correctionByBlock.get(unit.captureBlockName):undefined;
  if(correction){
    effective=effective.map(r=>{
      if(r.shape==='region'&&r.region){
        const transformed=regionTransform(r.region,correction,frame.width,frame.height);
        const st=regionStats(transformed);
        return{...r,region:transformed,x:st.x,y:st.y,width:Math.max(1,st.width),height:Math.max(1,st.height)};
      }
      return transformRoi(r,correction);
    });
    const outside=effective.find(r=>roiOutsideImage(r,frame.width,frame.height));if(outside)throw new Error(`位置補正後のROI「${outside.name}」が画像外です（ROI画像外）`);
  }
  return effective;
 }
 private async runMaskOp(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  // A named input block that produced no frame is a reasoned error,
  // never a silent fall-back to whatever frame happens to be current.
  if(unit.captureBlockName&&!ctx.frameByBlock.has(unit.captureBlockName))throw new Error(`入力画像ブロック「${unit.captureBlockName}」の画像がありません`);
  const frame=(unit.captureBlockName?ctx.frameByBlock.get(unit.captureBlockName):undefined)??ctx.currentFrame;
  // Domain restriction: when the input image carries a domain
  // (preprocess ROI), mask algebra sees domain pixels only — inputs
  // are intersected with the domain before the operation (so
  // connection splits at the domain boundary) and outputs are
  // intersected again after it (so complement / dilation cannot
  // create mask outside the domain). Without an input image (pure
  // mask algebra) or without a domain there is no restriction.
  const domain=frame?.domain;
  const restrict=(r:RunLengthRegion):RunLengthRegion=>domain?regionIntersection(r,domain):r;
  const correction=unit.captureBlockName?ctx.correctionByBlock.get(unit.captureBlockName):undefined;
  let width=frame?.width??0,height=frame?.height??0;
  const resolvedRois:Roi[]=[];
  const applyCorrection=(r:RunLengthRegion):RunLengthRegion=>{
    if(!width||!height){width=r.width;height=r.height}
    return correction?regionTransform(r,correction,width,height):r;
  };
  const resolveMaskRef=async(refName:string):Promise<RunLengthRegion[]>=>{
    const produced=ctx.regionsByBlock.get(refName);
    if(produced)return produced.map(r=>restrict(applyCorrection(r)));
    if(this.system.rois.some(x=>x.name===refName)){
      if(!width||!height)throw new Error('システムROIをマスク演算に使うには基準画像（captureBlockName）が必要です');
      const dummyFrame:FrameRef=frame??{id:'mask-frame',sourceId:'mask',width,height,timestamp:'',orientation:0,mirrored:false};
      const resolved=await this.resolveBlockRois({...unit,roiRefs:[refName],roiBlockName:undefined},ctx,dummyFrame);
      resolvedRois.push(...resolved);
      ctx.lastRoisByBlock.set(unit.name,resolvedRois);
      return resolved.map(r=>restrict(roiToRegion(r,width,height)));
    }
    throw new Error(`マスク入力「${refName}」が見つかりません（先行マスクブロックまたはシステムROIを指定してください）`);
  };
  const op=String(unit.params?.operation??'union');
  const connectivity=(String(unit.params?.connectivity??'8')==='4'?4:8) as 4|8;
  const radius=Math.max(1,Math.round(Number(unit.params?.radius??3)));
  const merge=(list:RunLengthRegion[])=>list.length===1?list[0]:regionUnionAll(list,width,height);
  const runUnary=(m:RunLengthRegion):RunLengthRegion[]=>{
    if(op==='complement')return[regionComplement(m)];
    if(op==='connection')return regionConnection(m,connectivity);
    if(op==='fill-holes')return[regionFillHoles(m)];
    if(op==='dilation')return[regionDilation(m,radius)];
    if(op==='erosion')return[regionErosion(m,radius)];
    if(op==='opening')return[regionOpening(m,radius)];
    if(op==='closing')return[regionClosing(m,radius)];
    throw new Error(`未知のマスク演算です: ${op}`);
  };
  let outRegions:RunLengthRegion[];
  if(unit.maskInput1||unit.maskInput2){
    const in1=unit.maskInput1?await resolveMaskRef(unit.maskInput1):[];
    const in2=unit.maskInput2?await resolveMaskRef(unit.maskInput2):[];
    if(op==='difference'){
      if(!in1.length||!in2.length)throw new Error('差分演算には第1入力（maskInput1）と第2入力（maskInput2）の両方が必要です');
      outRegions=[regionDifference(merge(in1),merge(in2))];
    }else if(op==='intersection'){
      if(!in1.length||!in2.length)throw new Error('交差演算には第1入力（maskInput1）と第2入力（maskInput2）の両方が必要です');
      outRegions=[regionIntersection(merge(in1),merge(in2))];
    }else if(op==='union'){
      const all=[...in1,...in2];
      if(!all.length)throw new Error('マスク演算の入力（maskInput1 / maskInput2）が未設定です');
      outRegions=[merge(all)];
    }else{
      if(!in1.length)throw new Error(`マスク演算（${op}）には第1入力（maskInput1）が必要です`);
      outRegions=runUnary(merge(in1));
    }
  }else{
    const inputs:RunLengthRegion[]=[];
    const pushRegion=(r:RunLengthRegion)=>{inputs.push(restrict(applyCorrection(r)))};
    if(unit.roiBlockName){
      const produced=ctx.regionsByBlock.get(unit.roiBlockName);
      if(!produced)throw new Error(`入力マスクブロック「${unit.roiBlockName}」の出力がありません`);
      for(const r of produced)pushRegion(r);
    }
    for(const name of unit.maskBlockNames??[]){
      const produced=ctx.regionsByBlock.get(name);
      if(!produced)throw new Error(`入力マスクブロック「${name}」の出力がありません`);
      for(const r of produced)pushRegion(r);
    }
    const sysRefs=unit.roiRefs??[];
    if(sysRefs.length){
      if(!width||!height)throw new Error('システムROIをマスク演算に使うには基準画像（captureBlockName）が必要です');
      const dummyFrame:FrameRef=frame??{id:'mask-frame',sourceId:'mask',width,height,timestamp:'',orientation:0,mirrored:false};
      const resolved=await this.resolveBlockRois({...unit,roiBlockName:undefined},ctx,dummyFrame);
      ctx.lastRoisByBlock.set(unit.name,resolved);
      for(const r of resolved)inputs.push(restrict(roiToRegion(r,width,height)));
    }
    if(!inputs.length)throw new Error('マスク演算の入力（maskInput1 / maskInput2 または roiBlockName / maskBlockNames / roiRefs）が未設定です');
    const merged=()=>merge(inputs);
    if(op==='union')outRegions=[merged()];
    else if(op==='intersection')outRegions=[inputs.slice(1).reduce((a,b)=>regionIntersection(a,b),inputs[0])];
    else if(op==='difference')outRegions=[inputs.length>=2?inputs.slice(1).reduce((a,b)=>regionDifference(a,b),inputs[0]):inputs[0]];
    else outRegions=runUnary(merged());
  }
  if(domain){
    outRegions=outRegions.map(restrict);
    // Connection after restriction can split a component at the
    // domain boundary; re-split so each RetRoi[i] stays connected.
    if(op==='connection')outRegions=outRegions.flatMap(r=>regionConnection(r,connectivity));
  }
  ctx.regionsByBlock.set(unit.name,outRegions);
  let files:string[]=outRegions.map(()=>'');
  if(!ctx.simulation&&this.hooks.saveRegions&&outRegions.length){
    files=await this.hooks.saveRegions({runId:ctx.runId,jobName:ctx.job.name,blockName:unit.name,regions:outRegions});
  }else if(!ctx.simulation&&this.hooks.saveRegion){
    const saveOne=this.hooks.saveRegion;let next=0;
    const workers=Array.from({length:Math.min(8,outRegions.length)},async()=>{
      while(next<outRegions.length){const i=next++;files[i]=await saveOne({runId:ctx.runId,jobName:ctx.job.name,blockName:unit.name,index:i,region:outRegions[i]})}
    });
    await Promise.all(workers);
  }
  const descriptors=outRegions.map((region,i)=>regionDescriptor(region,i,files[i]??''));
  const areas=descriptors.map(d=>d.area);
  return{count:outRegions.length,area:areas[0]??0,areas,RetRoi:descriptors as unknown as Value,rois:descriptors as unknown as Value};
 }
 private async runImageSave(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  if(!unit.captureBlockName)throw new Error('撮像ブロックが未設定です');
  const frame=ctx.frameByBlock.get(unit.captureBlockName);
  if(!frame)throw new Error(`撮像ブロック「${unit.captureBlockName}」の画像がありません`);
  const rois=(unit.roiBlockName||unit.roiRefs?.length)?await this.resolveBlockRois(unit,ctx,frame):[];
  if(unit.roiBlockName&&!rois.length)return{count:0,saved:false,file:'',files:[],width:0,height:0};
  const p=unit.params??{};
  const target=(p.target==='first'||p.target==='largest'?'first'===p.target?'first':'largest':'all') as ImageSaveTarget;
  const padding=Number(p.padding??0);
  const maxCount=Number(p.maxCount??10);
  const maskOutside=(p.maskOutside==='darken'?'darken':'none') as ImageSaveMaskOutside;
  const format=(p.format==='png'?'png':'jpg') as ImageSaveFormat;
  const quality=Number(p.quality??90);
  const prefix=typeof p.prefix==='string'?p.prefix:'';
  const subdir=typeof p.subdir==='string'?p.subdir:'';
  const crops=computeCropRects(rois,frame.width,frame.height,{target,padding,maxCount,domain:frame.domain});
  ctx.lastRoisByBlock.set(unit.name,crops.map((c,i)=>({id:`crop-${i}`,name:c.roiName,shape:'rect',x:c.x,y:c.y,width:c.width,height:c.height,maskMode:'inside'})));
  if(!crops.length)return{count:0,saved:false,file:'',files:[],width:0,height:0};
  if(ctx.simulation){
    return{simulated:true,count:crops.length,saved:true,file:'',files:[],width:crops[0].width,height:crops[0].height};
  }
  if(!this.hooks.saveCroppedImages)throw new Error('画像保存フック（saveCroppedImages）が未接続です');
  if(!frame.uri)throw new Error('撮像画像URIがありません（画像保存には実画像ファイルが必要です）');
  const preprocessGroups=ctx.preprocessByBlock.get(unit.captureBlockName)??[];
  const files=await this.hooks.saveCroppedImages({runId:ctx.runId,jobName:ctx.job.name,blockName:unit.name,frame,crops,preprocessGroups,maskOutside,format,quality,prefix,subdir});
  return{count:files.length,saved:files.length>0,file:files[0]??'',files,width:crops[0].width,height:crops[0].height};
 }
 private async runTrack(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  if(!unit.roiBlockName)throw new Error('追跡ブロックには入力ROI出力ブロック（roiBlockName）が必要です');
  const inputRegions=ctx.regionsByBlock.get(unit.roiBlockName)??[];
  const frameRef=unit.captureBlockName?ctx.frameByBlock.get(unit.captureBlockName):ctx.currentFrame;
  const frameW=frameRef?.width||inputRegions[0]?.width||0;
  const frameH=frameRef?.height||inputRegions[0]?.height||0;
  const triggerRois=unit.roiRefs?.length
    ? await this.resolveBlockRois({...unit,roiBlockName:undefined},ctx,frameRef??{id:'track-frame',sourceId:'track',width:frameW,height:frameH,timestamp:'',orientation:0,mirrored:false})
    : [];
  ctx.lastRoisByBlock.set(unit.name,triggerRois);
  let tracker=ctx.trackersByBlock.get(unit.name);
  if(!tracker){tracker=new EntityTracker();ctx.trackersByBlock.set(unit.name,tracker)}
  const p=unit.params??{};
  const res=tracker.update(inputRegions,frameW,frameH,{
    iouThreshold:Number(p.iouThreshold??0.2),
    maxDistanceRatio:Number(p.maxDistanceRatio??0.35),
    maxMissed:Number(p.maxMissed??3),
    minHits:Number(p.minHits??1),
    crossLine:String(p.crossLine??'none') as CrossLineMode,
    linePosition:Number(p.linePosition??0.5),
    outputMode:(p.outputMode==='crossed'?'crossed':'active') as TrackOutputMode,
    triggerRois,
  });
  ctx.regionsByBlock.set(unit.name,res.outputRegions);
  let files:string[]=res.outputRegions.map(()=>'');
  if(!ctx.simulation&&this.hooks.saveRegions&&res.outputRegions.length){
    files=await this.hooks.saveRegions({runId:ctx.runId,jobName:ctx.job.name,blockName:unit.name,regions:res.outputRegions});
  }else if(!ctx.simulation&&this.hooks.saveRegion){
    const saveOne=this.hooks.saveRegion;let next=0;
    const workers=Array.from({length:Math.min(8,res.outputRegions.length)},async()=>{
      while(next<res.outputRegions.length){const i=next++;files[i]=await saveOne({runId:ctx.runId,jobName:ctx.job.name,blockName:unit.name,index:i,region:res.outputRegions[i]})}
    });
    await Promise.all(workers);
  }
  const descriptors=res.outputRegions.map((region,i)=>regionDescriptor(region,i,files[i]??''));
  return{
    count:res.tracks.length,
    crossedCount:res.crossedTracks.length,
    totalCrossed:res.totalCrossed,
    enteredCount:res.enteredIds.length,
    exitedCount:res.exitedIds.length,
    tracks:res.tracks as unknown as Value,
    crossedTracks:res.crossedTracks as unknown as Value,
    RetRoi:descriptors as unknown as Value,
    rois:descriptors as unknown as Value,
  };
 }
 private async positionCorrection(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  // The frame is registered as-is in every path below (success,
  // classified failure, allowFailure), so its domain/channels carry
  // over unchanged: the image is not warped, ROI coordinates are.
  if(!unit.captureBlockName)throw new Error('入力画像ブロックが未設定です');
  const frame=ctx.frameByBlock.get(unit.captureBlockName);
  if(!frame)throw new Error(`入力画像ブロック「${unit.captureBlockName}」の画像がありません`);
  const master=(unit.masterImageName||unit.masterImageId)?(()=>{const r=resolveByNameOrId(this.system.masterImages??[],unit.masterImageName,unit.masterImageId,'マスター画像');if(!r.ok)throw new Error(r.reason);return r.value})():undefined;
  // Model definition (modelName) wins; a master image remains a valid
  // template source. Legacy params.templateUri migrates on load/import.
  let modelParams:Record<string,unknown>={};
  let templateUri=String(unit.params?.templateUri??'')||master?.uri||'';
  if(unit.modelName){
    const resolved=resolveModel(this.system,unit);
    if('error' in resolved)throw new Error(resolved.error);
    templateUri=resolved.model.file;
    modelParams=withResolvedModel(unit,resolved.model).params??{};
  }
  if(!templateUri)throw new Error('位置補正のモデル／マスター画像が未設定です（入力値無効）');
  const reference={x:Number(unit.params?.referenceX??(master?master.width/2:frame.width/2)),y:Number(unit.params?.referenceY??(master?master.height/2:frame.height/2))};
  const method=String(unit.params?.method??'orb');
  const searchRois=await this.resolveBlockRois(unit,ctx,frame);
  ctx.lastRoisByBlock.set(unit.name,searchRois);
  if(searchRois.length&&method!=='ncc')throw new Error(`位置補正のROI（探索範囲）はNCC方式のみ対応です（現在: ${method}）。ROIを外すか方式をnccにしてください`);
  const groups=ctx.preprocessByBlock.get(unit.captureBlockName)??[];
  const probeBase:FlowUnit={...unit,kind:'inspection',inspectionType:method==='ncc'?'matching-ncc':method==='shape'?'shape-matching':'feature-matching',params:{...modelParams,...unit.params,templateUri},preprocess:groups.flatMap(g=>g.steps),preprocessGroups:groups};
  // Multiple search ROIs: probe each, keep the best score (推測・判断待ち).
  let native:Record<string,Value>|null=null;
  let probeError:string|undefined;
  for(const roi of searchRois.length?searchRois:[undefined]){
    try{
      const found=await this.hooks.inspectNative?.({...probeBase,rois:roi?[roi]:[]},frame);
      if(found&&(!native||Number(found.score??0)>Number(native.score??0)))native=found;
    }catch(e){
      probeError=e instanceof Error?e.message:String(e);
    }
  }
  if(!native){
    if(unit.params?.allowFailure===true){
      ctx.frameByBlock.set(unit.name,frame);
      ctx.preprocessByBlock.set(unit.name,ctx.preprocessByBlock.get(unit.captureBlockName)??[]);
      ctx.correctionByBlock.set(unit.name,null);
      return{score:0,roiCount:searchRois.length,roiNames:searchRois.map(r=>r.name),positionCorrectionError:probeError??'基準未検出'};
    }
    throw new Error(probeError??'位置補正のネイティブ経路が使えません（実機・テンプレートを確認してください）');
  }
  // NCC returns top-left; convert to template centre.
  const raw={score:Number(native.score??0),centerX:method==='ncc'?Number(native.x??0)+reference.x:Number(native.x??native.centerX??0),centerY:method==='ncc'?Number(native.y??0)+reference.y:Number(native.y??native.centerY??0),angleDeg:Number(native.angle??0),scale:Number(native.scale??1),matches:native.matches!==undefined?Number(native.matches):undefined,inliers:native.inliers!==undefined?Number(native.inliers):undefined};
  const classified=classifyCorrection(raw,reference,{minScore:Number(unit.params?.minScore??0.3),maxAngleDeg:Number(unit.params?.maxAngleDeg??45),minScale:Number(unit.params?.minScale??0.5),maxScale:Number(unit.params?.maxScale??2)});
  ctx.frameByBlock.set(unit.name,frame);
  ctx.preprocessByBlock.set(unit.name,ctx.preprocessByBlock.get(unit.captureBlockName)??[]);
  if(classified.ok===false){ctx.correctionByBlock.set(unit.name,null);return{score:raw.score,roiCount:searchRois.length,roiNames:searchRois.map(r=>r.name),positionCorrectionError:`${classified.failure}: ${classified.detail}`}}
  const t=classified.transform;ctx.correctionByBlock.set(unit.name,t);
  return{dx:t.dx,dy:t.dy,angle:t.angleDeg,scale:t.scale,score:t.score,centerX:t.centerX,centerY:t.centerY,roiCount:searchRois.length,roiNames:searchRois.map(r=>r.name)};
 }
 private async inspect(rawUnit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  if(!rawUnit.captureBlockName)throw new Error('撮像ブロックが未設定です');const frame=ctx.frameByBlock.get(rawUnit.captureBlockName);
  if(!frame)throw new Error(rawUnit.captureBlockName?`撮像ブロック「${rawUnit.captureBlockName}」の画像がありません`:'撮像画像がありません');
  const correction=ctx.correctionByBlock.get(rawUnit.captureBlockName!);
  const effective=await this.resolveBlockRois(rawUnit,ctx,frame);
  ctx.lastRoisByBlock.set(rawUnit.name,effective);
  if(!effective.length)throw new Error(rawUnit.roiBlockName?`ROI出力ブロック「${rawUnit.roiBlockName}」のregionが0個です`:'ROIが未設定です');const list=effective;
  const out:Record<string,Value>={};
  if(ctx.correctionByBlock.has(rawUnit.captureBlockName!)&&!correction)out.positionCorrectionError='位置補正に失敗したため補正なしで実行しました';
  // Produced regions (area / blob): native and simulation paths return
  // them under the internal __regions key; the engine renumbers them
  // RetRoi[0..] across input ROIs, saves each to a file (when a save
  // hook exists), writes descriptors into the outputs, and keeps the
  // runs in the context for downstream roiBlockName blocks.
  if(!findUnitType(rawUnit.kind,rawUnit.inspectionType))throw new Error(`未知の検査種別です: ${String(rawUnit.inspectionType)}`);
  const produced:RunLengthRegion[]=[];
  const groups:PreprocessGroup[]=[...(ctx.preprocessByBlock.get(rawUnit.captureBlockName!)??[]),...(rawUnit.preprocess?.length?[{steps:rawUnit.preprocess}]:[])];
  for(const roi of list){
    // Measurement sees domain ∩ measurement ROI only. An empty
    // intersection is a reasoned NG, never silently widened.
    if(frame.width>0&&frame.height>0&&regionStats(effectiveRegion(roi,frame.domain,frame.width,frame.height)).area===0)throw new Error(`計測ROI「${roi.name}」とドメイン（前処理ROI）の交差が空です`);
    // Profile needs a projection axis: reject other ROI shapes before
    // either execution path can silently project onto the image axes.
    if(rawUnit.inspectionType==='profile'){const shapeError=profileRoiError(roi);if(shapeError)throw new Error(shapeError)}
    let unit:FlowUnit={...rawUnit,rois:roi?[roi]:[],preprocess:groups.flatMap(g=>g.steps),preprocessGroups:groups};
    if(requiredModelKind(rawUnit)){
      const legacyUri=String(rawUnit.params?.templateUri??rawUnit.params?.modelUri??'');
      if(rawUnit.modelName||!legacyUri){
        const resolved=resolveModel(this.system,rawUnit);
        if('error' in resolved)throw new Error(resolved.error);
        unit=withResolvedModel(unit,resolved.model);
      }
      // Legacy params.templateUri/modelUri: normally migrated on
      // load/import (validator warns); if one reaches the engine it
      // still runs as before rather than failing the inspection.
    }
    const native=await this.hooks.inspectNative?.(unit,frame);
    const one=native??await this.inspectOne(unit,frame,roi);
    let regions=(one as Record<string,unknown>).__regions as RunLengthRegion[]|undefined;
    delete (one as Record<string,unknown>).__regions;
    if(!regions&&isDetectionRoiInspectionType(rawUnit.inspectionType)){
      regions=regionsFromDetectionResult(rawUnit.inspectionType!,one,frame.width,frame.height);
    }
    if(regions){
      const base=produced.length;
      produced.push(...regions);
      const descriptors=regions.map((region,i)=>regionDescriptor(region,base+i));
      one.RetRoi=descriptors as unknown as Value;
      one.rois=descriptors as unknown as Value;
    }
    for(const [k,v] of Object.entries(one)){
      if(roi)out[`${roi.name}.${k}`]=v;
      if(list.length===1)out[k]=v;
    }
  }
  if(produced.length||isRoiProducerUnit(rawUnit)){
    ctx.regionsByBlock.set(rawUnit.name,produced);
    let files:string[]=produced.map(()=>'');
    if(!ctx.simulation&&this.hooks.saveRegions&&produced.length){
      files=await this.hooks.saveRegions({runId:ctx.runId,jobName:ctx.job.name,blockName:rawUnit.name,regions:produced});
    }else if(!ctx.simulation&&this.hooks.saveRegion){
      // Bounded-parallel fallback for single-region hooks: thousands of
      // components must not serialize one await (and one log) per file.
      const saveOne=this.hooks.saveRegion; let next=0;
      const workers=Array.from({length:Math.min(8,produced.length)},async()=>{
        while(next<produced.length){const i=next++;files[i]=await saveOne({runId:ctx.runId,jobName:ctx.job.name,blockName:rawUnit.name,index:i,region:produced[i]})}
      });
      await Promise.all(workers);
    }
    const descriptors=produced.map((region,i)=>regionDescriptor(region,i,files[i]??''));
    out.RetRoi=descriptors as unknown as Value;
    out.rois=descriptors as unknown as Value;
  }
  // Scalar summaries (labelsText / valuesText / detectionsText) so
  // CSV columns and judgement expressions can use array outputs.
  return withScalarSummaries(out);
 }
 private async inspectOne(unit:FlowUnit,frame:FrameRef,roiIn?:Roi):Promise<Record<string,Value>>{let roi=roiIn;let source=frame.raster;let offsetX=0,offsetY=0;
  if(!source&&this.hooks.loadRaster){const region=await this.hooks.loadRaster(frame,roi);if(region){source=region.raster;offsetX=region.offsetX;offsetY=region.offsetY;if(roi&&(offsetX||offsetY))roi={...roi,x:roi.x-offsetX,y:roi.y-offsetY,points:roi.points?.map(pt=>({x:pt.x-offsetX,y:pt.y-offsetY})),region:roi.region?regionTranslate(roi.region,-offsetX,-offsetY,source.width,source.height):undefined}}}
  const shift=(r:Roi):Roi=>(offsetX||offsetY)?{...r,x:r.x-offsetX,y:r.y-offsetY,points:r.points?.map(pt=>({x:pt.x-offsetX,y:pt.y-offsetY})),region:r.region?regionTranslate(r.region,-offsetX,-offsetY,source?.width??r.region.width,source?.height??r.region.height):undefined}:r;
  const groups=(unit.preprocessGroups??(unit.preprocess?.length?[{steps:unit.preprocess}]:[])).map(g=>({steps:g.steps,rois:g.rois?.map(shift)}));
  // A frame with a real image URI whose raster could not be loaded
  // is a reasoned error, never a silent measurement of the demo
  // image. The demo raster is only for image-less simulation.
  if(!source&&frame.uri)throw new Error('撮像画像を読み込めませんでした（シミュレーション経路でラスタ化に失敗）');
  const base=source??demoRaster(Math.min(frame.width||320,640),Math.min(frame.height||240,480));
  const processed=applyPreprocessGroups(base,groups);
  // Carry the domain/channels onto the raster the measurement sees.
  // applyPreprocessGroups already derives both from the groups (the
  // inspection block's own legacy preprocess steps included); the
  // frame's domain, shifted into crop coordinates, is intersected in
  // as well so a domain set on the frame is always honoured.
  let domain=processed.domain;
  if(frame.domain){
    const shifted=regionTranslate(frame.domain,-offsetX,-offsetY,processed.width,processed.height);
    domain=domain?regionIntersection(domain,shifted):shifted;
  }
  const raster:RasterImage={...processed,domain,channels:channelsFromGroups(groups,base.channels??3)};
  const type=unit.inspectionType??'gray';
  if(type==='gray')return measureBasic(raster,roi) as unknown as Record<string,Value>;
  if(type==='blob'||type==='area'){
    const opts={threshold:Number(unit.params?.threshold??128),invert:unit.params?.invert!==false,minArea:Math.max(1,Number(unit.params?.minArea??(type==='blob'?3:1))),maxArea:Math.max(0,Number(unit.params?.maxArea??0)),connectivity:(String(unit.params?.connectivity??'8')==='4'?4:8) as 4|8};
    const back=(region:RunLengthRegion)=>(offsetX||offsetY)?regionTranslate(region,offsetX,offsetY,frame.width,frame.height):region;
    if(type==='area'){
      const {region,components}=extractAreaRegion(raster,opts,roi);
      const st=regionStats(region);
      const meanGray=st.area?components.reduce((a,c)=>a+c.meanGray*c.area,0)/st.area:0;
      return{area:st.area,count:components.length,centroidX:st.centroidX+offsetX,centroidY:st.centroidY+offsetY,x:st.x+offsetX,y:st.y+offsetY,width:st.width,height:st.height,meanGray,__regions:[back(region)]} as unknown as Record<string,Value>;
    }
    const list=extractRegions(raster,opts,roi);
    const blobRows=list.map(({region,...rest})=>({...rest,centroidX:rest.centroidX+offsetX,centroidY:rest.centroidY+offsetY,x:rest.x+offsetX,y:rest.y+offsetY}));
    return{count:list.length,area:list[0]?.area??0,areas:list.map(c=>c.area),centroidX:blobRows[0]?.centroidX??0,centroidY:blobRows[0]?.centroidY??0,blobs:blobRows as unknown as Value,__regions:list.map(c=>back(c.region))} as unknown as Record<string,Value>;
  }
  if(type==='geometry')return geometrySim(unit,raster,roi);
  if(type==='profile'){const p=profile(raster,roi,unit.params?.direction==='y'?'y':'x',Number(unit.params?.smoothingWidth??1));return{edgePosition:p.edgePosition,edgeWidth:p.edgeWidth,peak:p.peak?.value??0,valley:p.valley?.value??0,mean:p.mean,min:p.min,max:p.max,profile:p.points as unknown as Value}}
  if(type.startsWith('onnx'))throw new Error('ONNX推論はネイティブ経路でのみ実行できます（モデル・実画像・ONNX Runtimeが必要です）');
  // Native-only inspections must not fabricate count=0 when the native
  // path is unavailable: "not measured" is NG with a reason, never a
  // silent OK (simulation included).
  throw new Error(`${type} はネイティブ経路でのみ実行できます（テンプレート未指定・ライブラリ未選定・実画像なし、またはネイティブモジュール未接続）`)}
}
