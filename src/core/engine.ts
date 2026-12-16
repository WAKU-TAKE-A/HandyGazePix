import { uid } from './defaults';
import { ExpressionEvaluator } from './expression';
import { applyPreprocess, blobs, demoRaster, measureBasic, ncc, profile } from './image';
import type { FlowUnit, FrameRef, Job, Judgement, RunResult, SystemDef, UnitResult, Value } from './types';
export interface EngineHooks{
 capture:(captureUnitId:string)=>Promise<FrameRef>;
 wait?:(unit:FlowUnit,signal:{cancelled:boolean})=>Promise<'pressed'|'timeout'|'cancelled'>;
 communicate?:(unit:FlowUnit,ctx:RunContext)=>Promise<Record<string,Value>>;
 inspectNative?:(unit:FlowUnit,frame:FrameRef)=>Promise<Record<string,Value>|null>;
 onUnit?:(result:UnitResult,unit:FlowUnit)=>void;
}
export class RunContext{
 variables=new Map<string,Value>(); outputs=new Map<string,Record<string,Value>>(); frames:FrameRef[]=[]; currentFrame?:FrameRef; cancelled=false; depth=0;
 constructor(public system:SystemDef,public job:Job,public simulation=false){for(const v of [...system.variables,...job.variables])this.variables.set(`${v.scope}.${v.name}`,v.initial.length===1?v.initial[0]:[...v.initial])}
 resolve=(name:string):Value=>{if(this.variables.has(name))return this.variables.get(name)!;const dot=name.lastIndexOf('.');if(dot>0){const unit=name.slice(0,dot),key=name.slice(dot+1);const out=this.outputs.get(unit);if(out&&key in out)return out[key];if(key==='判定'&&out)return out.判定}throw new Error(`参照できません: ${name}`)};
 eval=(expr:string)=>new ExpressionEvaluator(this.resolve).evaluate(expr);
}
class BreakSignal{} class ContinueSignal{} class EndSignal{constructor(public judgement:Judgement){}}
export class ExecutionEngine{
 private busy=false;
 constructor(private system:SystemDef,private jobs:Job[],private hooks:EngineHooks){}
 get isBusy(){return this.busy}
 async run(jobId:string,simulation=false):Promise<RunResult>{if(this.busy)return{runId:uid('run'),jobId,jobName:jobId,judgement:'BUSY',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),units:[],variables:{},frames:[],simulation};const job=this.jobs.find(j=>j.id===jobId);if(!job)throw new Error('ジョブがありません');this.busy=true;try{return await this.runJob(job,simulation)}finally{this.busy=false}}
 async runMany(jobIds:string[],simulation=false){const out:RunResult[]=[];for(const id of jobIds)out.push(await this.run(id,simulation));return out}
 private async runJob(job:Job,simulation:boolean,parent?:RunContext):Promise<RunResult>{const startedAt=new Date().toISOString();const ctx=parent??new RunContext(this.system,job,simulation);ctx.job=job;const results:UnitResult[]=[];let judgement:Judgement='OK';
  if(!job.finalJudgementExpression)throw new Error('ジョブ全体の終了判定が未設定です');
  try{await this.execUnits(job.units,ctx,results)}catch(e){if(e instanceof EndSignal)judgement=e.judgement;else throw e}
  if(judgement==='OK'){try{judgement=ctx.eval(job.finalJudgementExpression)?'OK':'NG'}catch{judgement='NG'}}
  return{runId:uid('run'),jobId:job.id,jobName:job.name,judgement,startedAt,finishedAt:new Date().toISOString(),units:results,variables:Object.fromEntries(ctx.variables),frames:ctx.frames.map(f=>({...f,raster:undefined})),simulation}}
 private async execUnits(units:FlowUnit[],ctx:RunContext,results:UnitResult[]){for(const unit of units){if(ctx.cancelled)throw new EndSignal('NG');await this.execUnit(unit,ctx,results)}}
 private async execUnit(unit:FlowUnit,ctx:RunContext,results:UnitResult[]){const startedAt=new Date().toISOString();let judgement:Judgement='OK';let outputs:Record<string,Value>={};let error:string|undefined;
  try{
   if(unit.kind==='capture'){const frame=await this.hooks.capture(unit.captureUnitId??'');ctx.currentFrame=frame;ctx.frames.push(frame);outputs={frameId:frame.id,sourceId:frame.sourceId,width:frame.width,height:frame.height,uri:frame.uri??''}}
   else if(unit.kind==='inspection'){outputs=await this.inspect(unit,ctx);judgement=this.judge(unit,outputs)}
   else if(unit.kind==='arithmetic'){const lines=String(unit.params?.expression??'').split('\n').filter(Boolean);for(const line of lines){const m=line.match(/^\s*([\w\u3040-\u30ff\u3400-\u9fff.]+)\s*=\s*(.+)$/);if(!m)throw new Error(`代入式が不正です: ${line}`);const v=ctx.eval(m[2]);ctx.variables.set(m[1],v);outputs[m[1]]=v}}
   else if(unit.kind==='switch'){const cases=unit.cases??[];let chosen=cases.find(c=>c.condition&&Boolean(ctx.eval(c.condition)))??cases.find(c=>!c.condition);outputs={case:chosen?.label??''};if(chosen)await this.execUnits(chosen.units,ctx,results)}
   else if(unit.kind==='repeat'){const max=Number(unit.params?.maxCount??100);const count=Number(unit.params?.count??max);const timeout=Number(unit.params?.timeoutSeconds??0)*1000;const start=Date.now();for(let i=0;i<Math.min(count,max);i++){if(timeout&&Date.now()-start>timeout){judgement='NG';outputs.timeout=true;break}try{await this.execUnits(unit.body??[],ctx,results)}catch(e){if(e instanceof BreakSignal)break;if(e instanceof ContinueSignal)continue;throw e}if(unit.params?.until&&Boolean(ctx.eval(String(unit.params.until))))break}}
   else if(unit.kind==='break')throw new BreakSignal();
   else if(unit.kind==='continue')throw new ContinueSignal();
   else if(unit.kind==='wait'){const action=this.hooks.wait?await this.hooks.wait(unit,ctx):'pressed';outputs={action,reason:String(unit.params?.message??'')};if(action==='cancelled')throw new EndSignal('NG');if(action==='timeout'){judgement='NG';if(unit.params?.timeoutAction==='abort')throw new EndSignal('NG')}}
   else if(unit.kind==='job-call'){try{const target=this.jobs.find(j=>j.id===unit.params?.jobId);if(!target)throw new Error('呼び出し先ジョブがありません');if(ctx.depth>=Number(unit.params?.maxDepth??10))throw new Error('ジョブ連鎖の深さ上限');ctx.depth++;try{const r=await this.runJob(target,ctx.simulation,ctx);outputs={judgement:r.judgement};judgement=r.judgement==='OK'?'OK':'NG'}finally{ctx.depth--}}catch(e){outputs={error:String(e)};judgement='NG'}}
   else if(unit.kind==='job-end')throw new EndSignal((unit.params?.judgement as Judgement)??'OK');
   else if(unit.kind==='communication'||unit.kind==='plc'){outputs=ctx.simulation?{simulated:true}:await (this.hooks.communicate?.(unit,ctx)??Promise.resolve({sent:true}))}
  }catch(e){if(e instanceof BreakSignal||e instanceof ContinueSignal||e instanceof EndSignal)throw e;judgement='NG';error=e instanceof Error?e.message:String(e);outputs.error=error}
  outputs.判定=judgement;const result:UnitResult={unitId:unit.id,unitName:unit.name,judgement,outputs,error,startedAt,finishedAt:new Date().toISOString()};results.push(result);ctx.outputs.set(unit.name,outputs);this.hooks.onUnit?.(result,unit)}
 private judge(unit:FlowUnit,o:Record<string,Value>):Judgement{const p=unit.params??{};if(o.positionCorrectionError&&p.allowPositionCorrectionFailure!==true)return'NG';if(typeof o.mean==='number'&&(o.mean<Number(p.minMean??0)||o.mean>Number(p.maxMean??255)))return'NG';if(typeof o.count==='number'&&o.count<Number(p.minCount??0))return'NG';if(typeof o.score==='number'&&o.score<Number(p.minScore??0))return'NG';return'OK'}
 private async inspect(unit:FlowUnit,ctx:RunContext):Promise<Record<string,Value>>{const frame=ctx.currentFrame;if(!frame)throw new Error('撮像画像がありません');const native=await this.hooks.inspectNative?.(unit,frame);if(native)return native;const raster=applyPreprocess(frame.raster??demoRaster(frame.width||320,frame.height||240),unit.preprocess);const roi=unit.rois?.[0];const type=unit.inspectionType??'gray';
  if(type==='gray'||type==='area-color')return measureBasic(raster,roi) as unknown as Record<string,Value>;
  if(type==='blob'){const list=blobs(raster,Number(unit.params?.threshold??128),roi);return{count:list.length,area:list[0]?.area??0,centroidX:list[0]?.centroidX??0,centroidY:list[0]?.centroidY??0,blobs:list as unknown as Value}}
  if(type==='profile'){const p=profile(raster,roi,unit.params?.direction==='y'?'y':'x');return{edgePosition:p.edgePosition,edgeWidth:p.edgeWidth,peak:p.peak?.value??0,valley:p.valley?.value??0,mean:p.mean,min:p.min,max:p.max,profile:p.points as unknown as Value}}
  if(type==='matching-ncc'){const m=ncc(raster,demoRaster(80,80));return{score:m.score,x:m.x,y:m.y}}
  return{method:unit.method??type,note:'ネイティブアダプタ未接続または対象なし',count:0}}
}
