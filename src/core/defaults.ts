import type { FlowUnit, Job, SystemDef } from './types';
import { migrateModelUris } from './models';
import { resolveImageSource } from './captureRefs';
import { renameBlockInJob, renameCaptureUnit } from './renames';
export { migrateModelUris } from './models';
export const uid=(p='id')=>`${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
export const defaultSystem=():SystemDef=>({version:2,masterImages:[],models:[],preprocessDefs:[{id:'pre-def-001',name:'前処理定義001',steps:[{id:'pre-def-diff',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}]}],debugLog:{maxFileKiB:1024,generations:10},runLog:{overlayMaxMasks:20,overlayMaxRunsPerMask:3000,overlayMaxBlobs:500},sources:[{id:'src-back',name:'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']}],
 captureUnits:[{id:'cap-back',name:'撮像条件001',sourceId:'src-back',focusMode:'center'}],
 rois:[{id:'roi-001',name:'ROI001',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'},{id:'roi-002',name:'ROI002',shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside',anchor:'full'}],
 variables:[{id:'var-total-ng',name:'累計NG数',scope:'system',type:'number',initial:[0],persist:true}]});
export const defaultJob=():Job=>({id:'job-demo',name:'デモ検査ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'濃淡検査001.判定 = OK and ブロブ検査001.判定 = OK',variables:[{id:'var-ng',name:'NG数',scope:'job',type:'number',initial:[0]}],units:[
 {id:'u-capture',name:'撮像001',kind:'capture',captureUnitId:'cap-back',captureUnitName:'撮像条件001'},
 {id:'u-pre',name:'前処理001',kind:'preprocess',captureBlockName:'撮像001',preprocessRefName:'前処理定義001'},
 {id:'u-gray',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'前処理001',roiRefs:['ROI001'],params:{},judgement:[{output:'mean',min:20,max:240}]},
 {id:'u-blob',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:['ROI002'],params:{threshold:120},judgement:[{output:'count',min:1}]},
 {id:'u-wait',name:'確認待ち001',kind:'wait',params:{message:'ステップ2: 対象を確認してください',timeoutSeconds:0,timeoutAction:'ng-next'}}
]});

/** New job that runs as-is: back camera capture + full-frame gray
 * inspection. Missing system definitions are added (phone-back source,
 * a capture condition for it, full-frame ROI "roi_all"); existing ones
 * are reused and never overwritten. The gray judgement spans the whole
 * 0..255 mean range, so the job judgement is OK for any captured image.
 * Inputs are not mutated. */
export function createRunnableJob(system:SystemDef,jobs:Job[]):{system:SystemDef;job:Job}{
  const freeName=(base:string,taken:Set<string>)=>{let n=1;while(taken.has(`${base}${String(n).padStart(3,'0')}`))n++;return `${base}${String(n).padStart(3,'0')}`};
  const sources=[...(system.sources??[])];
  const captureUnits=[...(system.captureUnits??[])];
  const rois=[...(system.rois??[])];
  let back=sources.find(s=>s.kind==='phone-back');
  if(!back){
    const taken=new Set(sources.map(s=>s.name));
    back={id:uid('src'),name:taken.has('スマホ背面カメラ')?freeName('画像ソース',taken):'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']};
    sources.push(back);
  }
  // Reuse only a condition that actually resolves (name-first) to the
  // back camera; a stale sourceId next to another sourceName would
  // capture from that other source at runtime.
  let cap=captureUnits.find(c=>{const r=resolveImageSource(sources,c);return r.ok&&r.value.id===back!.id});
  if(!cap){
    cap={id:uid('cap'),name:freeName('撮像条件',new Set(captureUnits.map(c=>c.name))),sourceId:back.id,sourceName:back.name,focusMode:'center'};
    captureUnits.push(cap);
  }
  if(!rois.some(r=>r.name==='roi_all')){
    rois.push({id:uid('roi'),name:'roi_all',shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside',anchor:'full'});
  }
  const job:Job={
    id:uid('job'),
    name:freeName('ジョブ',new Set(jobs.map(j=>j.name))),
    version:1,
    imageSave:'NG',
    finalJudgementExpression:'濃淡ブロック001.判定 = OK',
    variables:[],
    units:[
      {id:uid('u'),name:'撮像ブロック001',kind:'capture',captureUnitId:cap.id,captureUnitName:cap.name},
      {id:uid('u'),name:'濃淡ブロック001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像ブロック001',roiRefs:['roi_all'],params:{},judgement:[{output:'mean',min:0,max:255}]},
    ],
  };
  return{system:{...system,sources,captureUnits,rois},job};
}

/** Add missing system definitions an imported job references, so a
 * sample job runs as-is (semi-automatic import): state-machine state
 * variables (string, persisted), capture conditions (back camera),
 * and full-frame ROIs. Existing definitions are never overwritten.
 * Returns the names that were added, for the import notice. */
export function ensureJobPrerequisites(system:SystemDef,job:Job):{system:SystemDef;added:string[]}{
  const added:string[]=[];
  const sources=[...(system.sources??[])];
  const captureUnits=[...(system.captureUnits??[])];
  const rois=[...(system.rois??[])];
  const variables=[...(system.variables??[])];
  const units:any[]=[];
  const walk=(list:any[])=>{for(const u of list){units.push(u);if(u.body)walk(u.body);for(const c of u.cases??[])walk(c.units??[])}};
  walk(job.units as any[]);
  for(const u of units){
    if(u.kind==='state-machine'){
      const sv=String(u.params?.stateVariable??'').trim();
      const m=sv.match(/^system\.(.+)$/);
      if(m&&!variables.some(v=>v.scope==='system'&&v.name===m[1])){
        variables.push({id:uid('var'),name:m[1],scope:'system',type:'string',initial:[''],persist:true});
        added.push(`システム変数 ${sv}`);
      }
    }
    if(u.kind==='capture'&&u.captureUnitName&&!captureUnits.some(c=>c.name===u.captureUnitName)){
      let back=sources.find(s=>s.kind==='phone-back');
      if(!back){back={id:uid('src'),name:'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']};sources.push(back);added.push('画像ソース スマホ背面カメラ')}
      captureUnits.push({id:uid('cap'),name:u.captureUnitName,sourceId:back.id,sourceName:back.name,focusMode:'center'});
      added.push(`撮像条件 ${u.captureUnitName}`);
    }
    for(const ref of u.roiRefs??[]){
      if(!rois.some(r=>r.name===ref)){
        rois.push({id:uid('roi'),name:ref,shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside',anchor:'full'});
        added.push(`ROI ${ref}（全画面）`);
      }
    }
  }
  return{system:{...system,sources,captureUnits,rois,variables},added};
}

/** Inline job preprocess steps -> system preprocess definition (reference).
 * Recursive: switch cases and repeat bodies included, so no step stays
 * hidden inside a block (editing lives only in the preprocess tab). */
export function migrateInlinePreprocess(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[]}{
  system={...system,preprocessDefs:[...(system.preprocessDefs??[])]};
  const defName=()=>{let n=1;while(system.preprocessDefs!.some(d=>d.name===`前処理定義${String(n).padStart(3,'0')}`))n++;return `前処理定義${String(n).padStart(3,'0')}`};
  const walk=(units:any[]):any[]=>{
    const out:any[]=[];
    for(const u0 of units){
      let u={...u0};
      if(u.body)u.body=walk(u.body);
      if(u.cases)u.cases=u.cases.map((c:any)=>({...c,units:walk(c.units??[])}));
      if(u.kind==='inspection'&&u.preprocess?.length){
        const name=defName();
        system.preprocessDefs!.push({id:`predef-${u.id}`,name,steps:u.preprocess});
        const blockName=`前処理_${u.name}`;
        out.push({id:`pre-${u.id}`,name:blockName,kind:'preprocess',captureBlockName:u.captureBlockName,preprocessRefName:name});
        const{preprocess,...rest}=u;u={...rest,captureBlockName:blockName};
      }else if(u.kind==='preprocess'&&u.preprocess?.length){
        const name=defName();
        const steps=[...((system.preprocessDefs??[]).find(d=>d.name===u.preprocessRefName)?.steps??[]),...u.preprocess];
        system.preprocessDefs!.push({id:`predef-${u.id}`,name,steps});
        const{preprocess,...rest}=u;u={...rest,preprocessRefName:name};
      }
      out.push(u);
    }
    return out;
  };
  jobs=jobs.map(job=>({...job,units:walk(job.units as any[])}));
  return{system,jobs};
}

/** Mean filter steps -> blur steps. The mean (box) filter was removed
 * 2026-12-20 as equivalent to blur (Gaussian); existing steps in system
 * preprocess definitions and legacy inline unit steps migrate on
 * load/import, parameters rewritten to the blur form
 * (ksize_x / ksize_y / sigma_x / sigma_y / borderType).
 * Inputs are not mutated, so import can prepare a candidate and cancel. */
export function migrateMeanFilterSteps(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[]}{
  const convert=(steps:any[]|undefined)=>steps?.map(step=>step?.type!=='mean'?step:{
    ...step,type:'blur',
    params:{
      ksize_x:step.params?.ksize_x??3,
      ksize_y:step.params?.ksize_y??3,
      sigma_x:step.params?.sigma_x??0,
      sigma_y:step.params?.sigma_y??0,
      borderType:step.params?.borderType??'BORDER_REFLECT',
    },
  });
  const walk=(units:any[]):any[]=>units.map(u0=>{
    const u:any={...u0};
    if(u.preprocess)u.preprocess=convert(u.preprocess);
    if(u.body)u.body=walk(u.body);
    if(u.cases)u.cases=u.cases.map((c:any)=>({...c,units:walk(c.units??[])}));
    return u;
  });
  return{
    system:{...system,preprocessDefs:(system.preprocessDefs??[]).map(d=>({...d,steps:convert(d.steps)??[]}))},
    jobs:jobs.map(job=>({...job,units:walk(job.units as any[])})),
  };
}

/** Area+color inspection (area-color) -> gray inspection. The two
 * returned identical measurements (mean/min/max/count/meanR/meanG/
 * meanB); area-color was removed 2026-12-24 and gray unified, accepting
 * both 3-channel input (meanR/G/B are colour means) and 1-channel
 * input (meanR/G/B equal mean). Existing jobs migrate on load/import;
 * converted blocks are reported so the change is visible, never silent.
 * Recursive: switch cases and repeat bodies included. Inputs are not
 * mutated, so import can prepare a candidate and cancel. */
export function migrateAreaColorToGray(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[];converted:{jobName:string;unitName:string}[]}{
  const converted:{jobName:string;unitName:string}[]=[];
  const walk=(units:any[],jobName:string):any[]=>units.map(u0=>{
    const u:any={...u0};
    if(u.body)u.body=walk(u.body,jobName);
    if(u.cases)u.cases=u.cases.map((c:any)=>({...c,units:walk(c.units??[],jobName)}));
    if(u.kind==='inspection'&&u.inspectionType==='area-color'){
      u.inspectionType='gray';
      converted.push({jobName,unitName:u.name});
    }
    return u;
  });
  return{system,jobs:jobs.map(job=>({...job,units:walk(job.units as any[],job.name)})),converted};
}

/** Inline job ROIs (unit.rois) -> system ROIs referenced by roiRefs, and
 * legacy auto names gROI001 -> ROI001. Recursive: switch cases and repeat
 * bodies included, so no ROI stays hidden inside a block (editing lives
 * only in the ROI tab; job blocks only select a system ROI by name).
 * User-chosen names are kept; only gROI+3digits auto names are renamed.
 * Name collisions get a serial alternative name. References follow:
 * roiRefs, judgement roi, judgement/final expressions (block.ROI.output).
 * Inputs are not mutated, so import can prepare a candidate and cancel. */
export function migrateInlineRois(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[]}{
  const auto=/^gROI(\d{3})$/;
  const rois=(system.rois??[]).map(r=>({...r}));
  const taken=new Set(rois.filter(r=>!auto.test(r.name)).map(r=>r.name));
  const renames=new Map<string,string>();
  const nextRoiName=()=>{let n=1;while(taken.has(`ROI${String(n).padStart(3,'0')}`))n++;const name=`ROI${String(n).padStart(3,'0')}`;taken.add(name);return name};
  const allocate=(desired:string):string=>{
    if(desired&&!taken.has(desired)){taken.add(desired);return desired}
    if(!desired||/^(?:gROI|ROI)\d{3}$/.test(desired))return nextRoiName();
    let n=2;while(taken.has(`${desired}_${n}`))n++;const name=`${desired}_${n}`;taken.add(name);return name;
  };
  for(const r of rois){
    const m=auto.exec(r.name);
    if(!m)continue;
    const candidate=`ROI${m[1]}`;
    r.name=taken.has(candidate)?nextRoiName():(taken.add(candidate),candidate);
    if(!renames.has(`gROI${m[1]}`))renames.set(`gROI${m[1]}`,r.name);
  }
  const roiIds=new Set(rois.map(r=>r.id));
  const localMaps=new WeakMap<object,Map<string,string>>();
  const transform=(units:any[]):any[]=>units.map(u0=>{
    const u:any={...u0};
    if(u.body)u.body=transform(u.body);
    if(u.cases)u.cases=u.cases.map((c:any)=>({...c,units:transform(c.units??[])}));
    if(Array.isArray(u.rois)){
      const local=new Map<string,string>();
      const refs:string[]=[...(u.roiRefs??[])];
      for(const roi0 of u.rois){
        const roi={...roi0};
        const oldName=typeof roi.name==='string'?roi.name:'';
        const m=auto.exec(oldName);
        roi.name=allocate(m?`ROI${m[1]}`:oldName);
        if(!roi.id||roiIds.has(roi.id)){let id=uid('roi');while(roiIds.has(id))id=uid('roi');roi.id=id}
        roiIds.add(roi.id);
        rois.push(roi);
        if(oldName&&!local.has(oldName))local.set(oldName,roi.name);
        if(m&&!renames.has(oldName))renames.set(oldName,roi.name);
        if(!refs.includes(roi.name))refs.push(roi.name);
      }
      if(refs.length)u.roiRefs=refs;else delete u.roiRefs;
      delete u.rois;
      localMaps.set(u,local);
    }
    return u;
  });
  const outJobs=jobs.map(job=>({...job,units:transform(job.units as any[])}));
  const mapRef=(name:string,local?:Map<string,string>):string=>{
    if(local?.has(name))return local.get(name)!;
    if(renames.has(name))return renames.get(name)!;
    const m=auto.exec(name);return m?`ROI${m[1]}`:name;
  };
  // block.gROI001.output -> block.ROI001.output (middle segment only, so a
  // unit named gROI001 in gROI001.ok is not touched).
  const fixMiddle=(expr:string,local?:Map<string,string>):string=>
    expr.replace(/\.gROI(\d{3})(?=\.)/g,(whole,digits)=>`.${mapRef(`gROI${digits}`,local)}`);
  const fixRefs=(units:any[])=>{
    for(const u of units){
      const local=localMaps.get(u);
      if(u.roiRefs)u.roiRefs=u.roiRefs.map((n:string)=>mapRef(n));
      if(typeof u.judgementExpression==='string'){
        let expr=fixMiddle(u.judgementExpression,local);
        // Direct output reference inside the block: gROI001.mean >= 10
        expr=expr.replace(/(^|[^A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー.])gROI(\d{3})(?=\.)/g,
          (_w,prefix,digits)=>`${prefix}${mapRef(`gROI${digits}`,local)}`);
        u.judgementExpression=expr;
      }
      if(u.params&&typeof u.params.expression==='string')u.params={...u.params,expression:fixMiddle(u.params.expression,local)};
      for(const c of u.cases??[]){if(typeof c.condition==='string')c.condition=fixMiddle(c.condition,local);for(const t of c.transitions??[])if(typeof t.condition==='string')t.condition=fixMiddle(t.condition,local);fixRefs(c.units??[])}
      if(u.body)fixRefs(u.body);
    }
  };
  for(const job of outJobs){
    fixRefs(job.units as any[]);
    if(job.finalJudgementExpression)job.finalJudgementExpression=fixMiddle(job.finalJudgementExpression);
  }
  return{system:{...system,rois},jobs:outJobs};
}

/** Load/import migration. Runs on every startup, so it must be
 * idempotent and must never rename a name the user chose: capture
 * conditions and blocks keep any valid, unique name exactly as-is
 * (the old form forced 撮像条件NNN / trailing-3-digits on every
 * launch, rewinding GUI renames and breaking references it did not
 * follow). Only names that cannot work as references are repaired:
 * empty, invalid characters, or duplicates. A repaired unique name
 * rewrites every reference (core/renames); a duplicate beyond the
 * first is renamed without touching references, which resolve to
 * the first definition by name. Inputs are not mutated. */
export function migrateLegacyNames(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[]}{
  const validName=/^[A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]+$/;
  const reserved=new Set(['true','false','OK','NG','and','or']);
  system={...system,captureUnits:(system.captureUnits??[]).map((c:any)=>{const{preprocess,...rest}=c;return rest}),
    masterImages:(system.masterImages??[]).map(m=>({...m}))};
  delete (system as any).backgroundExecution;
  ({system,jobs}=migrateInlinePreprocess(system,jobs));
  ({system,jobs}=migrateInlineRois(system,jobs));
  ({system,jobs}=migrateMeanFilterSteps(system,jobs));
  ({system,jobs}=migrateAreaColorToGray(system,jobs));
  ({system,jobs}=migrateModelUris(system,jobs));
  const numbered=(base:string,taken:Set<string>)=>{let n=1;while(taken.has(`${base}${String(n).padStart(3,'0')}`))n++;const name=`${base}${String(n).padStart(3,'0')}`;taken.add(name);return name};
  // Capture conditions: repair empty / invalid / duplicate only.
  {
    const seen=new Set<string>();
    const taken=new Set(system.captureUnits.map(c=>c.name).filter(n=>validName.test(n)));
    for(const cap of [...system.captureUnits]){
      const duplicate=seen.has(cap.name);
      if(validName.test(cap.name)&&!duplicate){seen.add(cap.name);continue}
      const to=numbered('撮像条件',taken);
      if(duplicate){
        // References by this name resolve to the first definition;
        // renaming this one must not steal them. Blocks carrying
        // this condition's id are healed to the new name.
        system={...system,captureUnits:system.captureUnits.map(c=>c.id===cap.id?{...c,name:to}:c)};
        jobs=jobs.map(job=>({...job,units:(()=>{const walk=(units:FlowUnit[]):FlowUnit[]=>units.map(u=>({...u,
          captureUnitName:u.captureUnitId===cap.id?to:u.captureUnitName,
          body:u.body?walk(u.body):u.body,cases:u.cases?.map(c=>({...c,units:walk(c.units)}))}));return walk(job.units)})()}));
      }else{
        ({system,jobs}=renameCaptureUnit(system,jobs,cap.id,to));
      }
      seen.add(to);
    }
  }
  // Blocks, per job: repair empty / invalid / reserved / duplicate.
  jobs=jobs.map(job=>{
    let current=job;
    const collect=(units:FlowUnit[]):FlowUnit[]=>units.flatMap(u=>[u,...collect(u.body??[]),...(u.cases??[]).flatMap(c=>collect(c.units??[]))]);
    const seen=new Set<string>();
    const taken=new Set(collect(current.units).map(u=>u.name).filter(n=>validName.test(n)&&!reserved.has(n)));
    for(const unit of collect(current.units)){
      const duplicate=seen.has(unit.name);
      if(validName.test(unit.name)&&!reserved.has(unit.name)&&!duplicate){seen.add(unit.name);continue}
      const base=(unit.name.replace(/[^A-Za-z0-9_ぁ-んァ-ヶ一-龯々ー]/g,'').replace(/\d+$/,'')||'ブロック');
      const to=numbered(base,taken);
      if(duplicate){
        const walk=(units:FlowUnit[]):FlowUnit[]=>units.map(u=>u.id===unit.id?{...u,name:to}:{...u,body:u.body?walk(u.body):u.body,cases:u.cases?.map(c=>({...c,units:walk(c.units)}))});
        current={...current,units:walk(current.units)};
      }else{
        current=renameBlockInJob(current,unit.id,to);
      }
      seen.add(to);
    }
    return current;
  });
  return{system,jobs};
}
