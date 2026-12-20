import { uid } from './defaults';
import { ExpressionEvaluator } from './expression';
import { applyPreprocessGroups, blobs, demoRaster, geometrySim, measureBasic, profile } from './image';
import type { FlowUnit, FrameRef, Job, Judgement, PreprocessGroup, RasterImage, Roi, RunResult, SystemDef, UnitResult, Value } from './types';
import { collectUnitNames } from './validate';
import { judgeCondition } from './arrayJudgement';
import { classifyCorrection, roiOutsideImage, transformRoi, type SimilarityTransform } from './positionCorrection';
import { formatLocalIso } from './debugLog';
export interface EngineHooks{
 capture:(captureUnitId:string,unit?:FlowUnit)=>Promise<FrameRef>;
 wait?:(unit:FlowUnit,signal:{cancelled:boolean})=>Promise<'pressed'|'timeout'|'cancelled'>;
 communicate?:(unit:FlowUnit,ctx:RunContext)=>Promise<Record<string,Value>>;
 inspectNative?:(unit:FlowUnit,frame:FrameRef)=>Promise<Record<string,Value>|null>;
 loadRaster?:(frame:FrameRef,roi?:Roi)=>Promise<{raster:RasterImage;offsetX:number;offsetY:number}|null>;
 onUnit?:(result:UnitResult,unit:FlowUnit)=>void;
 onUnitStart?:(unit:FlowUnit)=>void;
}
export class RunContext{
 variables=new Map<string,Value>(); outputs=new Map<string,Record<string,Value>>(); frames:FrameRef[]=[]; currentFrame?:FrameRef; frameByBlock=new Map<string,FrameRef>();preprocessByBlock=new Map<string,PreprocessGroup[]>();correctionByBlock=new Map<string,SimilarityTransform|null>(); cancelled=false; depth=0; chainUnitNames:string[][]=[];
 constructor(public system:SystemDef,public job:Job,public simulation=false){for(const v of [...system.variables,...job.variables])this.variables.set(`${v.scope}.${v.name}`,v.initial.length===1?v.initial[0]:[...v.initial])}
 resolve=(name:string):Value=>{if(this.variables.has(name))return this.variables.get(name)!;const dot=name.lastIndexOf('.');if(dot>0){const unit=name.slice(0,dot),key=name.slice(dot+1);const out=this.outputs.get(unit);if(out&&key in out)return out[key];if(key==='判定'&&out)return out.判定;if(key==='ok'&&out)return out.判定==='OK';if(key==='ng'&&out)return out.判定==='NG'}throw new Error(`参照できません: ${name}`)};
 eval=(expr:string)=>new ExpressionEvaluator(this.resolve).evaluate(expr);
}
class BreakSignal{} class ContinueSignal{} class EndSignal{constructor(public judgement:Judgement){}}
export class ExecutionEngine{
 private busy=false;
 constructor(private system:SystemDef,private jobs:Job[],private hooks:EngineHooks){}
 get isBusy(){return this.busy}
 async run(jobId:string,simulation=false):Promise<RunResult>{if(this.busy)return{runId:uid('run'),jobId,jobName:jobId,judgement:'BUSY',startedAt:formatLocalIso(new Date()),finishedAt:formatLocalIso(new Date()),units:[],variables:{},frames:[],simulation};const job=this.jobs.find(j=>j.id===jobId);if(!job)throw new Error('ジョブがありません');this.busy=true;try{return await this.runJob(job,simulation)}finally{this.busy=false}}
 async runMany(jobIds:string[],simulation=false){const out:RunResult[]=[];for(const id of jobIds)out.push(await this.run(id,simulation));return out}
 private async runJob(job:Job,simulation:boolean,parent?:RunContext):Promise<RunResult>{const startedAt=formatLocalIso(new Date());const ctx=parent??new RunContext(this.system,job,simulation);const previousJob=ctx.job;ctx.job=job;const results:UnitResult[]=[];let judgement:Judgement='OK';
  const names=[...collectUnitNames(job)];
  if(parent){const active=new Set(ctx.chainUnitNames.flat());const collision=names.filter(n=>active.has(n));if(collision.length)throw new Error(`ジョブ連鎖でユニット名が衝突します: ${collision.join(', ')}`)}
  ctx.chainUnitNames.push(names);
  try{await this.execUnits(job.units,ctx,results)}catch(e){if(e instanceof EndSignal)judgement=e.judgement;else throw e}finally{ctx.chainUnitNames.pop();ctx.job=previousJob}
  if(judgement==='OK'){if(!job.finalJudgementExpression?.trim())judgement='NG';else try{judgement=ctx.eval(job.finalJudgementExpression)?'OK':'NG'}catch{judgement='NG'}}
  return{runId:uid('run'),jobId:job.id,jobName:job.name,judgement,startedAt,finishedAt:formatLocalIso(new Date()),units:results,variables:Object.fromEntries(ctx.variables),frames:ctx.frames.map(f=>({...f,raster:undefined})),simulation}}
 private async execUnits(units:FlowUnit[],ctx:RunContext,results:UnitResult[]){for(const unit of units){if(ctx.cancelled)throw new EndSignal('NG');await this.execUnit(unit,ctx,results)}}
 private async execUnit(unit:FlowUnit,ctx:RunContext,results:UnitResult[]){this.hooks.onUnitStart?.(unit);const startedAt=formatLocalIso(new Date());let judgement:Judgement='OK';let outputs:Record<string,Value>={};let error:string|undefined;
  try{
   if(unit.kind==='capture'){const frame=await this.hooks.capture(unit.captureUnitId??'',unit);ctx.currentFrame=frame;ctx.frameByBlock.set(unit.name,frame);ctx.frames.push(frame);outputs={frameId:frame.id,sourceId:frame.sourceId,width:frame.width,height:frame.height,uri:frame.uri??''}}
   else if(unit.kind==='preprocess'){if(!unit.captureBlockName)throw new Error('入力画像ブロックが未設定です');const src=ctx.frameByBlock.get(unit.captureBlockName);if(!src)throw new Error(`入力画像ブロック「${unit.captureBlockName}」の画像がありません`);ctx.frameByBlock.set(unit.name,src);if(!unit.preprocessRefName&&!unit.preprocess?.length)throw new Error('システム前処理が未選択です');const refSteps=unit.preprocessRefName?(()=>{const def=(ctx.system.preprocessDefs??[]).find(d=>d.name===unit.preprocessRefName);if(!def)throw new Error(`システム前処理「${unit.preprocessRefName}」がありません`);return def.steps})():[];const rois=this.resolveBlockRois(unit,ctx,src);ctx.preprocessByBlock.set(unit.name,[...(ctx.preprocessByBlock.get(unit.captureBlockName)??[]),{steps:[...refSteps,...(unit.preprocess??[])],rois:rois.length?rois:undefined}]);outputs={width:src.width,height:src.height,roiCount:rois.length,roiNames:rois.map(r=>r.name)}}
   else if(unit.kind==='position-correction'){outputs=await this.positionCorrection(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(outputs.positionCorrectionError&&unit.params?.allowFailure!==true)judgement='NG';if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='logic'){const targets=unit.targetBlockNames??[];if(!targets.length)throw new Error('AND/OR判定の対象ブロックが未設定です');let ok=0,ng=0;for(const name of targets){const out=ctx.outputs.get(name);if(!out)throw new Error(`対象ブロック「${name}」の判定がありません（先に実行してください）`);if(out.判定==='OK')ok++;else ng++}const op=String(unit.params?.operation??'and');let result=op==='or'?ok>0:op==='nand'?ng>0:op==='nor'?ok===0:op==='majority'?ok>ng:ng===0;if(unit.params?.invert===true)result=!result;outputs={okCount:ok,ngCount:ng,total:targets.length};judgement=result?'OK':'NG'}
   else if(unit.kind==='inspection'){outputs=await this.inspect(unit,ctx);const j=this.judge(unit,outputs,ctx);judgement=j.judgement;if(j.reasons.length)outputs.judgementReasons=j.reasons as unknown as Value}
   else if(unit.kind==='arithmetic'){const lines=String(unit.params?.expression??'').split('\n').filter(Boolean);for(const line of lines){const m=line.match(/^\s*([\w\u3040-\u30ff\u3400-\u9fff.]+)\s*=\s*(.+)$/);if(!m)throw new Error(`代入式が不正です: ${line}`);const v=ctx.eval(m[2]);ctx.variables.set(m[1],v);outputs[m[1]]=v}}
   else if(unit.kind==='switch'){const cases=unit.cases??[];let chosen=cases.find(c=>c.condition&&Boolean(ctx.eval(c.condition)))??cases.find(c=>!c.condition);outputs={case:chosen?.label??''};if(chosen)await this.execUnits(chosen.units,ctx,results)}
   else if(unit.kind==='repeat'){const max=Number(unit.params?.maxCount??100);const count=Number(unit.params?.count??max);const timeout=Number(unit.params?.timeoutSeconds??0)*1000;const start=Date.now();for(let i=0;i<Math.min(count,max);i++){if(timeout&&Date.now()-start>timeout){judgement='NG';outputs.timeout=true;break}try{await this.execUnits(unit.body??[],ctx,results)}catch(e){if(e instanceof BreakSignal)break;if(e instanceof ContinueSignal)continue;throw e}if(unit.params?.until&&Boolean(ctx.eval(String(unit.params.until))))break}}
   else if(unit.kind==='break')throw new BreakSignal();
   else if(unit.kind==='continue')throw new ContinueSignal();
   else if(unit.kind==='wait'){const action=this.hooks.wait?await this.hooks.wait(unit,ctx):'pressed';outputs={action,reason:String(unit.params?.message??'')};if(action==='cancelled')throw new EndSignal('NG');if(action==='timeout'){judgement='NG';if(unit.params?.timeoutAction==='abort')throw new EndSignal('NG')}}
   else if(unit.kind==='job-call'){try{const target=this.jobs.find(j=>j.name===unit.params?.jobName||j.id===unit.params?.jobId);if(!target)throw new Error('呼び出し先ジョブがありません');if(ctx.depth>=Number(unit.params?.maxDepth??10))throw new Error('ジョブ連鎖の深さ上限');ctx.depth++;try{const r=await this.runJob(target,ctx.simulation,ctx);outputs={judgement:r.judgement};judgement=r.judgement==='OK'?'OK':'NG'}finally{ctx.depth--}}catch(e){outputs={error:String(e)};judgement='NG'}}
   else if(unit.kind==='job-end')throw new EndSignal((unit.params?.judgement as Judgement)??'OK');
   else if(unit.kind==='communication'||unit.kind==='plc'){outputs=ctx.simulation?{simulated:true}:await (this.hooks.communicate?.(unit,ctx)??Promise.resolve({sent:true}))}
  }catch(e){if(e instanceof BreakSignal||e instanceof ContinueSignal||e instanceof EndSignal)throw e;judgement='NG';error=e instanceof Error?e.message:String(e);outputs.error=error}
  outputs.判定=judgement;const result:UnitResult={unitId:unit.id,unitName:unit.name,judgement,outputs,error,startedAt,finishedAt:formatLocalIso(new Date())};results.push(result);ctx.outputs.set(unit.name,outputs);this.hooks.onUnit?.(result,unit)}
 private judge(unit:FlowUnit,o:Record<string,Value>,ctx:RunContext):{judgement:Judgement;reasons:string[]}{const p=unit.params??{};const reasons:string[]=[];
  if(o.positionCorrectionError&&p.allowPositionCorrectionFailure!==true)reasons.push('位置補正失敗');
  for(const cond of unit.judgement??[]){const reason=judgeCondition(o,cond);if(reason)reasons.push(reason)}
  if(unit.judgementExpression){try{const ok=new ExpressionEvaluator((name)=>{if(name in o)return o[name];return ctx.resolve(name)}).evaluate(unit.judgementExpression);if(!ok)reasons.push(`判定式が成立しません: ${unit.judgementExpression}`)}catch(e){reasons.push(`判定式エラー: ${e instanceof Error?e.message:String(e)}`)}}
  // Legacy judgement params (pre-judgement-list jobs)
  if(typeof o.mean==='number'&&(o.mean<Number(p.minMean??0)||o.mean>Number(p.maxMean??255)))reasons.push('meanが旧判定範囲外です');
  if(typeof o.count==='number'&&p.minCount!==undefined&&o.count<Number(p.minCount))reasons.push('countが旧判定下限未満です');
  if(typeof o.score==='number'&&p.minScore!==undefined&&o.score<Number(p.minScore))reasons.push('scoreが旧判定下限未満です');
  return{judgement:reasons.length?'NG':'OK',reasons}}
 /** Resolve a block's ROI setting (roiRefs names + roiBlockName produced
  * ROIs) to concrete ROIs: anchor resolved against the frame, and the
  * position-correction transform applied when the input block is a
  * position-correction block. Empty array = no ROI setting. */
 private resolveBlockRois(unit:FlowUnit,ctx:RunContext,frame:FrameRef):Roi[]{
  if(unit.rois?.length)throw new Error('ブロック内ROI（rois）は廃止されました。システムROIとして定義し、roiRefsで参照してください');
  const refs=(unit.roiRefs??[]).map(n=>{const r=this.system.rois.find(x=>x.name===n);if(!r)throw new Error(`システムROI「${n}」がありません`);return r});
  if(unit.roiBlockName){const produced=ctx.outputs.get(unit.roiBlockName)?.rois;if(!Array.isArray(produced))throw new Error(`ROI出力ブロック「${unit.roiBlockName}」のROIがありません（先に実行してください）`);for(const r of produced as unknown as Roi[])refs.push(r)}
  const names=refs.map(r=>r.name);
  if(new Set(names).size!==names.length)throw new Error('ROI名がブロック内で重複しています');
  const W=frame.width||0,H=frame.height||0;
  const resolveAnchor=(r:Roi):Roi=>{if(!r.anchor||r.anchor==='arbitrary'||!W||!H)return r;const w=Math.min(r.width,W),h=Math.min(r.height,H);const pos={'full':{x:0,y:0,width:W,height:H},'center':{x:(W-w)/2,y:(H-h)/2,width:w,height:h},'top-left':{x:0,y:0,width:w,height:h},'top-right':{x:W-w,y:0,width:w,height:h},'bottom-right':{x:W-w,y:H-h,width:w,height:h},'bottom-left':{x:0,y:H-h,width:w,height:h}}[r.anchor];return{...r,...pos}};
  let effective=refs.map(resolveAnchor);
  const correction=unit.captureBlockName?ctx.correctionByBlock.get(unit.captureBlockName):undefined;
  if(correction){effective=effective.map(r=>transformRoi(r,correction));const outside=effective.find(r=>roiOutsideImage(r,frame.width,frame.height));if(outside)throw new Error(`位置補正後のROI「${outside.name}」が画像外です（ROI画像外）`)}
  return effective;
 }
 private async positionCorrection(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{
  if(!unit.captureBlockName)throw new Error('入力画像ブロックが未設定です');
  const frame=ctx.frameByBlock.get(unit.captureBlockName);
  if(!frame)throw new Error(`入力画像ブロック「${unit.captureBlockName}」の画像がありません`);
  const master=(this.system.masterImages??[]).find(m=>m.name===unit.masterImageName||m.id===unit.masterImageId);
  const templateUri=String(unit.params?.templateUri??'')||master?.uri||'';
  if(!templateUri)throw new Error('位置補正のマスター画像が未設定です（入力値無効）');
  const reference={x:Number(unit.params?.referenceX??(master?master.width/2:frame.width/2)),y:Number(unit.params?.referenceY??(master?master.height/2:frame.height/2))};
  const method=String(unit.params?.method??'orb');
  const searchRois=this.resolveBlockRois(unit,ctx,frame);
  if(searchRois.length&&method!=='ncc')throw new Error(`位置補正のROI（探索範囲）はNCC方式のみ対応です（現在: ${method}）。ROIを外すか方式をnccにしてください`);
  const groups=ctx.preprocessByBlock.get(unit.captureBlockName)??[];
  const probeBase:FlowUnit={...unit,kind:'inspection',inspectionType:method==='ncc'?'matching-ncc':method==='shape'?'shape-matching':'feature-matching',params:{...unit.params,templateUri},preprocess:groups.flatMap(g=>g.steps),preprocessGroups:groups};
  // Multiple search ROIs: probe each, keep the best score (推測・判断待ち).
  let native:Record<string,Value>|null=null;
  for(const roi of searchRois.length?searchRois:[undefined]){
    const found=await this.hooks.inspectNative?.({...probeBase,rois:roi?[roi]:[]},frame);
    if(found&&(!native||Number(found.score??0)>Number(native.score??0)))native=found;
  }
  if(!native)throw new Error('位置補正のネイティブ経路が使えません（実機・テンプレートを確認してください）');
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
  const effective=this.resolveBlockRois(rawUnit,ctx,frame);
  if(!effective.length)throw new Error('ROIが未設定です');const list=effective;
  const out:Record<string,Value>={};
  if(ctx.correctionByBlock.has(rawUnit.captureBlockName!)&&!correction)out.positionCorrectionError='位置補正に失敗したため補正なしで実行しました';
  for(const roi of list){
    const groups:PreprocessGroup[]=[...(ctx.preprocessByBlock.get(rawUnit.captureBlockName!)??[]),...(rawUnit.preprocess?.length?[{steps:rawUnit.preprocess}]:[])];const unit:FlowUnit={...rawUnit,rois:roi?[roi]:[],preprocess:groups.flatMap(g=>g.steps),preprocessGroups:groups};
    const native=await this.hooks.inspectNative?.(unit,frame);
    const one=native??await this.inspectOne(unit,frame,roi);
    for(const [k,v] of Object.entries(one)){
      if(roi)out[`${roi.name}.${k}`]=v;
      if(list.length===1)out[k]=v;
    }
  }
  return out;
 }
 private async inspectOne(unit:FlowUnit,frame:FrameRef,roiIn?:Roi):Promise<Record<string,Value>>{let roi=roiIn;let source=frame.raster;let offsetX=0,offsetY=0;
  if(!source&&this.hooks.loadRaster){const region=await this.hooks.loadRaster(frame,roi);if(region){source=region.raster;offsetX=region.offsetX;offsetY=region.offsetY;if(roi&&(offsetX||offsetY))roi={...roi,x:roi.x-offsetX,y:roi.y-offsetY,points:roi.points?.map(pt=>({x:pt.x-offsetX,y:pt.y-offsetY}))}}}
  const shift=(r:Roi):Roi=>(offsetX||offsetY)?{...r,x:r.x-offsetX,y:r.y-offsetY,points:r.points?.map(pt=>({x:pt.x-offsetX,y:pt.y-offsetY}))}:r;
  const groups=(unit.preprocessGroups??(unit.preprocess?.length?[{steps:unit.preprocess}]:[])).map(g=>({steps:g.steps,rois:g.rois?.map(shift)}));
  const raster=applyPreprocessGroups(source??demoRaster(Math.min(frame.width||320,640),Math.min(frame.height||240,480)),groups);const type=unit.inspectionType??'gray';
  if(type==='gray'||type==='area-color')return measureBasic(raster,roi) as unknown as Record<string,Value>;
  if(type==='blob'){const list=blobs(raster,Number(unit.params?.threshold??128),roi);return{count:list.length,area:list[0]?.area??0,centroidX:list[0]?.centroidX??0,centroidY:list[0]?.centroidY??0,blobs:list as unknown as Value}}
  if(type==='geometry')return geometrySim(unit,raster,roi);
  if(type==='profile'){const p=profile(raster,roi,unit.params?.direction==='y'?'y':'x');return{edgePosition:p.edgePosition,edgeWidth:p.edgeWidth,peak:p.peak?.value??0,valley:p.valley?.value??0,mean:p.mean,min:p.min,max:p.max,profile:p.points as unknown as Value}}
  if(type.startsWith('onnx'))throw new Error('ONNX推論はネイティブ経路でのみ実行できます（モデル・実画像・ONNX Runtimeが必要です）');
  if(type==='matching-ncc'||type==='shape-matching'||type==='analog-meter')return{count:0,note:'ネイティブ経路でのみ実行可能（テンプレート未指定・ライブラリ未選定・実画像なし）'};
  return{method:unit.method??type,note:'ネイティブアダプタ未接続または対象なし',count:0}}
}
