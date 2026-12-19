import type { FlowUnit, Job, SystemDef } from './types';
export const uid=(p='id')=>`${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
export const defaultSystem=():SystemDef=>({version:2,masterImages:[],preprocessDefs:[{id:'pre-def-001',name:'前処理定義001',steps:[{id:'pre-def-diff',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}]}],debugLog:{maxFileKiB:1024,generations:10},sources:[{id:'src-back',name:'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']}],
 captureUnits:[{id:'cap-back',name:'撮像条件001',sourceId:'src-back',focusMode:'center'}],
 rois:[{id:'roi-main',name:'メインROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],
 variables:[{id:'var-total-ng',name:'累計NG数',scope:'system',type:'number',initial:[0],persist:true}]});
export const defaultJob=():Job=>({id:'job-demo',name:'デモ検査ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'濃淡検査001.判定 = OK and ブロブ検査001.判定 = OK',variables:[{id:'var-ng',name:'NG数',scope:'job',type:'number',initial:[0]}],units:[
 {id:'u-capture',name:'撮像001',kind:'capture',captureUnitId:'cap-back',captureUnitName:'撮像条件001'},
 {id:'u-pre',name:'前処理001',kind:'preprocess',captureBlockName:'撮像001',preprocessRefName:'前処理定義001'},
 {id:'u-gray',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'前処理001',rois:[{id:'roi-gray',name:'ROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],params:{},judgement:[{output:'mean',min:20,max:240}]},
 {id:'u-blob',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',rois:[{id:'roi-blob',name:'gROI001',shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside',anchor:'full'}],params:{threshold:120},judgement:[{output:'count',min:1}]},
 {id:'u-wait',name:'確認待ち001',kind:'wait',params:{message:'ステップ2: 対象を確認してください',timeoutSeconds:0,timeoutAction:'ng-next'}}
]});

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

/** One-time rename of legacy names to 001 numbering, updating references. */
export function migrateLegacyNames(system:SystemDef,jobs:Job[]):{system:SystemDef;jobs:Job[]}{
  system={...system,captureUnits:system.captureUnits.map((c:any)=>{const{preprocess,...rest}=c;return rest})};
  delete (system as any).backgroundExecution;
  ({system,jobs}=migrateInlinePreprocess(system,jobs));
  const renames=new Map<string,string>();
  const num=(base:string,taken:Set<string>)=>{let n=1;while(taken.has(`${base}${String(n).padStart(3,'0')}`))n++;const name=`${base}${String(n).padStart(3,'0')}`;taken.add(name);return name};
  const condTaken=new Set(system.captureUnits.filter(c=>/^撮像条件\d{3}$/.test(c.name)).map(c=>c.name));
  system.captureUnits.forEach(c=>{if(!/^撮像条件\d{3}$/.test(c.name)){const to=num('撮像条件',condTaken);renames.set(c.name,to);c.name=to}});
  const roiTaken=new Set(system.rois.filter(r=>/^gROI\d{3}$/.test(r.name)).map(r=>r.name));
  system.rois.forEach(r=>{if(!/^gROI\d{3}$/.test(r.name)){const to=num('gROI',roiTaken);renames.set(r.name,to);r.name=to}});
  const fixStr=(v?:string)=>v&&renames.has(v)?renames.get(v):v;
  (system.masterImages??[]).forEach(m=>{m.captureConditionName=fixStr(m.captureConditionName)});
  system.rois.forEach(r=>{r.captureConditionName=fixStr(r.captureConditionName)});
  const fixUnits=(units:FlowUnit[])=>units.forEach(u=>{
    if(!/\d{3}$/.test(u.name)){const base=u.name.replace(/\d+$/,'');const taken=new Set(units.map(x=>x.name));const to=num(base,taken);renames.set(u.name,to);u.name=to}
    u.captureUnitName=fixStr(u.captureUnitName);u.captureBlockName=fixStr(u.captureBlockName);
    u.roiRefs=(u.roiRefs??[]).map(n=>renames.get(n)??n);
    (u.judgement??[]).forEach(c=>{if(c.roi)c.roi=renames.get(c.roi)??c.roi});
    fixUnits(u.body??[]);(u.cases??[]).forEach(c=>fixUnits(c.units));
  });
  jobs.forEach(j=>{fixUnits(j.units);renames.forEach((to,from)=>{j.finalJudgementExpression=j.finalJudgementExpression.split(`${from}.`).join(`${to}.`)})});
  return{system,jobs};
}
