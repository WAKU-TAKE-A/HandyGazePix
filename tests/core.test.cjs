const test=require('node:test'); const assert=require('node:assert/strict');
const {ExpressionEvaluator}=require('../.test-build/expression.js');
const {demoRaster,applyPreprocess,blobs,profile,measureBasic,triangleThreshold,roiBounds}=require('../.test-build/image.js');
const {ExecutionEngine}=require('../.test-build/engine.js');
const {defaultSystem,defaultJob}=require('../.test-build/defaults.js');
const {runsToCsv}=require('../.test-build/log.js');
const {buildMcRead,parseMcResponse}=require('../.test-build/plc.js');
test('expression',()=>{const e=new ExpressionEvaluator(n=>({'job.NG数':2,'検査.判定':'OK'})[n]);assert.equal(e.evaluate('job.NG数 + 3 * 4'),14);assert.equal(e.evaluate('検査.判定 = OK'),true)});
test('image measurements',()=>{const im=applyPreprocess(demoRaster(),[{id:'a',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}]);assert.ok(blobs(demoRaster(),120).length>=1);assert.ok(profile(im).points.length>0)});
test('engine and csv',async()=>{const system=defaultSystem();const job=defaultJob();job.units=job.units.filter(u=>u.kind!=='wait');const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});const r=await engine.run(job.id,true);assert.equal(r.judgement,'OK');assert.match(runsToCsv([r]),/濃淡検査001\.判定/)});
test('mc protocol',()=>{assert.equal(buildMcRead('Q','D',100,1)[0],0x50);assert.deepEqual(parseMcResponse(new Uint8Array([0xd0,0,0,255,255,3,0,4,0,0,0,34,0])).values,[34])});
const {FolderCursor}=require('../.test-build/folder.js');
test('folder cursor session reset',()=>{const c=new FolderCursor();const files=[{path:'b.jpg',size:1,modified:2},{path:'a.jpg',size:1,modified:1}];c.beginSession(files);assert.equal(c.next(files).path,'a.jpg');assert.equal(c.next(files).path,'b.jpg');assert.equal(c.next(files),null);c.beginSession(files);assert.equal(c.next(files).path,'a.jpg')});
const {DEBUG_LOG_MAX_FILE_BYTES,DEBUG_LOG_GENERATIONS,debugLogFileName,shouldRotateDebugLog,formatDebugRecord,normalizeDebugLogConfig}=require('../.test-build/debugLog.js');
test('debug log rotation policy',()=>{
  assert.equal(DEBUG_LOG_MAX_FILE_BYTES,200*1024);
  assert.equal(DEBUG_LOG_GENERATIONS,50);
  assert.equal(debugLogFileName(0),'app.log');
  assert.equal(debugLogFileName(9),'app.9.log');
  assert.equal(shouldRotateDebugLog(0,10),false);
  assert.equal(shouldRotateDebugLog(DEBUG_LOG_MAX_FILE_BYTES-5,5),false);
  assert.equal(shouldRotateDebugLog(DEBUG_LOG_MAX_FILE_BYTES-5,6),true);
});
test('debug log record format and redaction',()=>{
  const line=formatDebugRecord({ts:'2026-12-17T00:00:00.000Z',session:'s1',level:'info',category:'native',message:'load_start:opencv',data:{password:'x',nested:{token:'y'},ok:1}});
  const rec=JSON.parse(line);
  assert.equal(rec.category,'native');
  assert.equal(rec.data.password,'[redacted]');
  assert.equal(rec.data.nested.token,'[redacted]');
  assert.equal(rec.data.ok,1);
  const big=formatDebugRecord({ts:'t',session:'s',level:'error',category:'job',message:'m'.repeat(20000),data:{blob:'x'.repeat(20000)}});
  assert.ok(Buffer.byteLength(big)<=8192+1);
  JSON.parse(big);
});

test('debug log config normalization',()=>{
  assert.deepEqual(normalizeDebugLogConfig(null),{maxFileBytes:200*1024,generations:50});
  assert.deepEqual(normalizeDebugLogConfig({maxFileBytes:1024,generations:0}),{maxFileBytes:64*1024,generations:1});
  assert.deepEqual(normalizeDebugLogConfig({maxFileBytes:999*1024*1024,generations:999}),{maxFileBytes:16*1024*1024,generations:50});
  assert.deepEqual(normalizeDebugLogConfig({maxFileBytes:512*1024,generations:3}),{maxFileBytes:512*1024,generations:3});
});
const {validateJob,validatePackage,isValidName}=require('../.test-build/validate.js');
const {makePackage,exportPackage,importPackage,reassignIds,uniqueJobName}=require('../.test-build/package.js');
const {defaultSystem:defSys,defaultJob:defJob}=require('../.test-build/defaults.js');
test('default job and system validate clean',()=>{
  const r=validateJob(defJob(),{system:defSys(),jobs:[defJob()]});
  assert.deepEqual(r.errors,[]);
});
test('validation: unknown key warns, range and duplicate name error',()=>{
  const job=defJob();
  job.units.find(u=>u.inspectionType==='blob').params={threshold:300,unknownKey:1};
  job.units.push({...job.units[1]});
  const r=validateJob(job,{system:defSys(),jobs:[job]});
  assert.ok(r.warnings.some(w=>w.code==='unknown-key'));
  assert.ok(r.errors.some(e=>/しきい値/.test(e.message)));
  assert.ok(r.errors.some(e=>e.code==='duplicate-name'));
});
test('name rules',()=>{
  assert.equal(isValidName('濃淡検査_1'),true);
  assert.equal(isValidName('USB Web'),false);
  assert.equal(isValidName('ＵＳＢ'),false);
  assert.equal(isValidName('ｶﾀｶﾅ'),false);
  assert.equal(isValidName('a-b'),false);
});
test('judgement list and expression',async()=>{
  const system=defSys();const job=defJob();job.units=job.units.filter(u=>u.kind!=='wait');
  job.units.find(u=>u.inspectionType==='blob').judgement=[{output:'count',min:99}];
  const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job.id,true);
  assert.equal(r.judgement,'NG');
  assert.ok(JSON.stringify(r.units.find(u=>u.unitName.includes('ブロブ')).outputs.judgementReasons).includes('count'));
});
test('package roundtrip and id reassignment rewrites references',()=>{
  const pkg=makePackage('job',defJob());
  const back=importPackage(exportPackage(pkg));
  assert.equal(back.format,'handygazepix');
  assert.equal(back.schemaVersion,2);
  const copy=reassignIds(defJob());
  assert.notEqual(copy.id,defJob().id);
  assert.equal(uniqueJobName('外観検査',['外観検査','外観検査_2']),'外観検査_3');
  const vr=validatePackage(pkg,{system:defSys(),jobs:[]});
  assert.deepEqual(vr.errors,[]);
});
test('job-call chain collision is an error',async()=>{
  const system=defSys();
  const inner={id:'job-inner',name:'内側ジョブ',version:1,imageSave:'none',finalJudgementExpression:'true',variables:[],units:[{id:'u1',name:'濃淡検査',kind:'inspection',inspectionType:'gray',params:{},judgement:[]}]};
  const outer=defJob();outer.units=[{id:'u-call',name:'呼出',kind:'job-call',params:{jobName:'内側ジョブ'}},{id:'u-gray2',name:'濃淡検査',kind:'inspection',inspectionType:'gray',params:{},judgement:[]}];
  outer.finalJudgementExpression='true';
  const vr=validateJob(outer,{system,jobs:[outer,inner]});
  assert.ok(vr.errors.some(e=>e.code==='chain-collision'));
});
const {pointInRoi,roiPixels}=require('../.test-build/image.js');
test('roi shapes: rotated rect, freehand polygon, line',()=>{
  const rr={id:'r',name:'R',shape:'rotated-rect',x:40,y:90,width:100,height:20,angle:90,maskMode:'inside'};
  assert.equal(pointInRoi(90,50,rr),true);   // rotated: long axis vertical
  assert.equal(pointInRoi(140,100,rr),false);
  const free={id:'f',name:'F',shape:'free',x:0,y:0,width:100,height:100,points:[{x:10,y:10},{x:90,y:10},{x:90,y:90},{x:10,y:90}],maskMode:'inside'};
  assert.equal(pointInRoi(50,50,free),true);
  assert.equal(pointInRoi(5,5,free),false);
  const line={id:'l',name:'L',shape:'line',x:0,y:0,width:100,height:100,points:[{x:10,y:50},{x:90,y:50}],lineWidth:6,maskMode:'inside'};
  assert.equal(pointInRoi(50,52,line),true);
  assert.equal(pointInRoi(50,60,line),false);
  const im={width:200,height:200,data:new Uint8ClampedArray(200*200*4)};
  assert.ok(roiPixels(im,rr).length>1000);
});

const {formatLocalIso}=require('../.test-build/debugLog.js');
test('log timestamp is local time with offset',()=>{
  const s=formatLocalIso(new Date(2026,11,17,11,26,20,123));
  assert.match(s,/^2026-12-17T11:26:20\.123[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(s),new Date(2026,11,17,11,26,20,123).getTime());
});
const {downscaleRaster}=require('../.test-build/image.js');
test('downscaleRaster caps huge rasters',()=>{
  const big={width:4032,height:3024,data:new Uint8ClampedArray(4032*3024*4)};
  const small=downscaleRaster(big);
  assert.equal(Math.max(small.width,small.height),1280);
  const tiny={width:320,height:240,data:new Uint8ClampedArray(320*240*4)};
  assert.equal(downscaleRaster(tiny),tiny);
});

test('captureBlockName must reference an earlier capture/preprocess block',()=>{
  const job=defJob();
  // reference to a non-image block
  job.units[1].captureBlockName=job.units[2].name;
  let r=validateJob(job,{system:defSys(),jobs:[job]});
  assert.ok(r.errors.some(e=>/撮像／前処理／位置補正ブロックではありません/.test(e.message)));
  // forward reference: move capture after the inspection
  const job2=defJob();
  const cap=job2.units.shift(); job2.units.push(cap);
  r=validateJob(job2,{system:defSys(),jobs:[job2]});
  assert.ok(r.errors.some(e=>/より後にあります/.test(e.message)));
  // indirect preprocess cycle
  const job3=defJob();
  job3.units.splice(1,0,
    {id:'p1',name:'前処理001',kind:'preprocess',captureBlockName:'前処理002',preprocess:[]},
    {id:'p2',name:'前処理002',kind:'preprocess',captureBlockName:'前処理001',preprocess:[]});
  r=validateJob(job3,{system:defSys(),jobs:[job3]});
  assert.ok(r.errors.some(e=>/循環/.test(e.message)));
});

const {classifyCorrection,transformRoi,applySimilarity}=require('../.test-build/positionCorrection.js');
test('position correction transform and failure classification',()=>{
  const t={dx:10,dy:20,angleDeg:90,scale:2,referenceX:100,referenceY:100,centerX:110,centerY:120,score:0.9};
  assert.deepEqual(applySimilarity(t,110,100),{x:110,y:140});
  const roi=transformRoi({id:'r',name:'R',shape:'rect',x:90,y:90,width:20,height:10,maskMode:'inside'},t);
  assert.equal(roi.width,40); assert.equal(roi.angle,90);
  assert.equal(classifyCorrection({score:0.1,centerX:0,centerY:0},{x:0,y:0}).failure,'基準未検出');
  assert.equal(classifyCorrection({score:0.9,centerX:0,centerY:0,matches:2},{x:0,y:0}).failure,'座標不足');
  assert.equal(classifyCorrection({score:0.9,centerX:0,centerY:0,angleDeg:80},{x:0,y:0}).failure,'変換異常');
  assert.equal(classifyCorrection({score:0.9,centerX:5,centerY:6},{x:0,y:0}).ok,true);
});
test('logic block AND/OR synthesis',async()=>{
  const system=defSys();const job=defJob();job.units=job.units.filter(u=>u.kind!=='wait');
  job.units.push({id:'u-logic',name:'AND判定001',kind:'logic',targetBlockNames:['濃淡検査001','ブロブ検査001'],params:{operation:'and'}});
  job.finalJudgementExpression='AND判定001.判定 = OK';
  const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job.id,true);
  assert.equal(r.judgement,'OK');
  const logic=r.units.find(u=>u.unitName==='AND判定001');
  assert.equal(logic.outputs.okCount,2);
  const vr=validateJob(job,{system,jobs:[job]});
  assert.deepEqual(vr.errors,[]);
});
test('validate: logic reference and plaintext password rejected',()=>{
  const job=defJob();
  job.units.push({id:'u-logic',name:'AND判定001',kind:'logic',targetBlockNames:['存在しない'],params:{operation:'and'}});
  const r=validateJob(job,{system:defSys(),jobs:[job]});
  assert.ok(r.errors.some(e=>/対象ブロック/.test(e.message)));
  const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');
  const sys=defSys();sys.sources.push({id:'s1',name:'カメラ001',kind:'axis-vapix',uri:'http://192.168.0.10',password:'secret',capabilities:[]});
  const sr=validateSystem(sys);
  assert.ok(sr.errors.some(e=>/平文/.test(e.message)));
});

const {resolveOnnxParams,buildInputTensor,decodeDetection,decodeClassification,decodeSegmentation}=require('../.test-build/onnx.js');
const sigmoid=x=>1/(1+Math.exp(-x));
const approx=(actual,expected)=>actual.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-4,`${v} != ${expected[i]}`));
test('onnx rf-detr detection: synthetic tensor truth recovery + NMS',()=>{
  const params=resolveOnnxParams('onnx-detection',{modelUri:'file:///m.onnx',labels:'cat,dog'});
  assert.equal(params.contract,'rf-detr');
  const outputs={
    pred_logits:{dims:[1,4,2],data:new Float32Array([
      2,-2,   // q0 cat, sigmoid(2)=0.8808
      1.5,-2, // q1 cat duplicate box, NMS-suppressed
      -2,3,   // q2 dog, sigmoid(3)=0.9526
      -3,-3,  // q3 below threshold
    ])},
    pred_boxes:{dims:[1,4,4],data:new Float32Array([
      0.5,0.5,0.2,0.4,
      0.51,0.5,0.2,0.4,
      0.1,0.1,0.1,0.1,
      0.9,0.9,0.1,0.1,
    ])},
  };
  const geo={sourceWidth:1000,sourceHeight:500,offsetX:100,offsetY:50,inputWidth:640,inputHeight:640};
  const r=decodeDetection(outputs,params,geo);
  assert.equal(r.count,2);
  assert.equal(r.bestLabel,'dog');
  assert.ok(Math.abs(r.bestScore-sigmoid(3))<1e-6);
  const dog=r.detections[0],cat=r.detections[1];
  approx([dog.x,dog.y,dog.width,dog.height],[150,75,100,50]);
  approx([cat.x,cat.y,cat.width,cat.height],[500,200,200,200]);
  assert.ok(Math.abs(cat.score-sigmoid(2))<1e-6);
  // No labels -> class number display.
  const noLabels=resolveOnnxParams('onnx-detection',{modelUri:'file:///m.onnx'});
  assert.equal(decodeDetection(outputs,noLabels,geo).bestLabel,'1');
});
test('onnx yolox detection: objectness*class and input-pixel scaling',()=>{
  const params=resolveOnnxParams('onnx-detection',{modelUri:'file:///m.onnx',contract:'yolox',labels:'a,b',meanR:0,meanG:0,meanB:0,stdR:1,stdG:1,stdB:1});
  const outputs={output:{dims:[1,2,7],data:new Float32Array([
    320,320,128,64,0.9,0.8,0.1, // score 0.72 class a
    100,100,50,50,0.4,0.9,0.9,  // score 0.36 below threshold
  ])}};
  const geo={sourceWidth:1280,sourceHeight:720,offsetX:0,offsetY:0,inputWidth:640,inputHeight:640};
  const r=decodeDetection(outputs,params,geo);
  assert.equal(r.count,1);
  assert.equal(r.bestLabel,'a');
  assert.ok(Math.abs(r.bestScore-0.72)<1e-6);
  approx([r.detections[0].x,r.detections[0].y,r.detections[0].width,r.detections[0].height],[512,324,256,72]);
});
test('onnx classification: softmax top1/topK',()=>{
  const params=resolveOnnxParams('onnx-classification',{modelUri:'file:///m.onnx',labels:'x,y,z',topK:2});
  assert.equal(params.inputWidth,224);
  const r=decodeClassification({logits:{dims:[1,3],data:new Float32Array([1,2,3])}},params);
  const expected=Math.exp(3)/(Math.exp(1)+Math.exp(2)+Math.exp(3));
  assert.equal(r.label,'z'); assert.equal(r.index,2);
  assert.ok(Math.abs(r.score-expected)<1e-6);
  assert.equal(r.topK.length,2); assert.equal(r.topK[1].label,'y');
  // [C] shape is also accepted.
  const r2=decodeClassification({out:{dims:[3],data:new Float32Array([3,2,1])}},params);
  assert.equal(r2.label,'x');
});
test('onnx segmentation: rf-detr-seg mask area/centroid and generic argmax',()=>{
  const geo={sourceWidth:200,sourceHeight:100,offsetX:10,offsetY:20,inputWidth:640,inputHeight:640};
  const params=resolveOnnxParams('onnx-segmentation',{modelUri:'file:///m.onnx',labels:'defect'});
  const r=decodeSegmentation({
    pred_logits:{dims:[1,1,1],data:new Float32Array([2])},
    pred_boxes:{dims:[1,1,4],data:new Float32Array([0.5,0.5,0.5,0.5])},
    pred_masks:{dims:[1,1,2,2],data:new Float32Array([2,-2,-2,2])},
  },params,geo);
  assert.equal(r.count,1);
  assert.equal(r.bestLabel,'defect');
  assert.equal(r.maskAreaRatio,0.5);
  assert.deepEqual([r.centroidX,r.centroidY],[110,70]); // mask centre of the crop
  const generic=resolveOnnxParams('onnx-segmentation',{modelUri:'file:///m.onnx',contract:'generic',labels:'bg,fg'});
  const g=decodeSegmentation({
    output:{dims:[1,2,2,2],data:new Float32Array([5,5,5,-5, -5,-5,-5,5])},
  },generic,geo);
  assert.equal(g.count,2);
  assert.equal(g.bestLabel,'bg');
  assert.equal(g.maskAreaRatio,0.75);
  assert.equal(g.bestScore,0.75); // generic: bestScore is the largest area ratio
  assert.equal(g.segments[1].label,'fg');
  assert.equal(g.segments[1].maskAreaRatio,0.25);
});
test('onnx shape mismatch is a reasoned error with expected/actual shapes',()=>{
  const geo={sourceWidth:100,sourceHeight:100,offsetX:0,offsetY:0,inputWidth:640,inputHeight:640};
  const det=resolveOnnxParams('onnx-detection',{modelUri:'file:///m.onnx'});
  assert.throws(
    ()=>decodeDetection({pred_logits:{dims:[1,3,2],data:new Float32Array(6)},pred_boxes:{dims:[1,3,5],data:new Float32Array(15)}},det,geo),
    /期待 pred_logits \[1,Q,C\] \+ pred_boxes \[1,Q,4\]、実際 pred_logits=\[1, 3, 2\], pred_boxes=\[1, 3, 5\]/);
  const yolox=resolveOnnxParams('onnx-detection',{modelUri:'file:///m.onnx',contract:'yolox'});
  assert.throws(
    ()=>decodeDetection({output:{dims:[1,10,4],data:new Float32Array(40)}},yolox,geo),
    /期待 \[1,N,5\+C\]/);
  const cls=resolveOnnxParams('onnx-classification',{modelUri:'file:///m.onnx'});
  assert.throws(
    ()=>decodeClassification({logits:{dims:[2,3],data:new Float32Array(6)}},cls),
    /期待 \[1,C\] または \[C\]、実際 logits=\[2, 3\]/);
  const seg=resolveOnnxParams('onnx-segmentation',{modelUri:'file:///m.onnx'});
  assert.throws(
    ()=>decodeSegmentation({pred_logits:{dims:[1,1,1],data:new Float32Array([0])}},seg,geo),
    /pred_masks \[1,Q,H,W\]/);
});
test('onnx params: defaults match catalog, invalid values error',()=>{
  const {INSPECTION_TYPES}=require('../.test-build/unitCatalog.js');
  for(const type of ['onnx-detection','onnx-classification','onnx-segmentation']){
    const def=INSPECTION_TYPES.find(t=>t.inspectionType===type);
    assert.equal(def.implemented,'native');
    const params=resolveOnnxParams(type,{modelUri:'file:///m.onnx'});
    for(const pd of def.params){
      if(pd.default===undefined||pd.key==='modelUri')continue;
      const resolved={contract:params.contract,inputWidth:params.inputWidth,inputHeight:params.inputHeight,
        meanR:params.mean[0],meanG:params.mean[1],meanB:params.mean[2],
        stdR:params.std[0],stdG:params.std[1],stdB:params.std[2],labels:params.labels.join(','),
        scoreThreshold:params.scoreThreshold,nmsThreshold:params.nmsThreshold,
        maxDetections:params.maxDetections,maskThreshold:params.maskThreshold,topK:params.topK}[pd.key];
      assert.equal(resolved,pd.default,`${type}.${pd.key} default drift`);
    }
  }
  assert.throws(()=>resolveOnnxParams('onnx-detection',{}),/ONNXモデルが未指定/);
  assert.throws(()=>resolveOnnxParams('onnx-detection',{modelUri:'x',contract:'generic'}),/使えません/);
  assert.throws(()=>resolveOnnxParams('onnx-detection',{modelUri:'x',stdR:0}),/stdR は正の数/);
  assert.throws(()=>resolveOnnxParams('onnx-detection',{modelUri:'x',scoreThreshold:2}),/0〜1/);
});
test('onnx input tensor: NCHW normalization on model-size data',()=>{
  // 2x1 RGBA: red pixel, green pixel.
  const rgba=new Uint8ClampedArray([255,0,0,255, 0,255,0,255]);
  const t=buildInputTensor(rgba,2,1,[0,0,0],[1,1,1]);
  assert.deepEqual([...t],[1,0, 0,1, 0,0]); // R plane, G plane, B plane
  const t2=buildInputTensor(rgba,2,1,[0.5,0.5,0.5],[0.5,0.5,0.5]);
  assert.deepEqual([...t2],[1,-1, -1,1, -1,-1]);
  assert.throws(()=>buildInputTensor(new Uint8ClampedArray(4),2,1,[0,0,0],[1,1,1]),/不足/);
});
const {boundingRect,minAreaRect,minEnclosingCircle,inscribedRect,inscribedRotatedRect}=require('../.test-build/geometry.js');
const {geometrySim}=require('../.test-build/image.js');
test('regionTransform applies translation, rotation, and scale',()=>{
  const {regionStats:rStats,regionTransform:rTransform,roiToRegion:rToReg}=require('../.test-build/region.js');
  const r=rToReg({id:'r1',name:'R1',shape:'rect',x:10,y:20,width:30,height:10,maskMode:'inside'},200,200);
  assert.equal(rStats(r).area,300);
  const moved=rTransform(r,{dx:15,dy:35,angleDeg:0,scale:1,centerX:0,centerY:0,score:1},200,200);
  const st=rStats(moved);
  assert.equal(st.area,300);
  assert.equal(st.x,25);
  assert.equal(st.y,55);
  const rot=rTransform(r,{dx:0,dy:0,angleDeg:90,scale:2,referenceX:25,referenceY:25,centerX:100,centerY:100},200,200);
  assert.ok(rStats(rot).area>=1100&&rStats(rot).area<=1250,`expected ~1200, got ${rStats(rot).area}`);
});
test('mask-op explicit maskInput1/maskInput2 including order-sensitive difference',async()=>{
  const sys={
    version:2,sources:[],captureUnits:[{id:'c1',name:'cap1',sourceId:'s1',focusMode:'center'}],
    rois:[
      {id:'ra',name:'A',shape:'rect',x:0,y:0,width:10,height:10,maskMode:'inside'},
      {id:'rb',name:'B',shape:'rect',x:5,y:0,width:15,height:10,maskMode:'inside'},
    ],variables:[],
  };
  const job={
    id:'jm',name:'maskJob',version:1,imageSave:'none',variables:[],
    finalJudgementExpression:'u.判定 = OK and i.判定 = OK and dab.判定 = OK and dba.判定 = OK and c.判定 = OK and s.判定 = OK',
    units:[
      {id:'uc',name:'cap',kind:'capture',captureUnitId:'c1',captureUnitName:'cap1'},
      {id:'uu',name:'u',kind:'mask-op',captureBlockName:'cap',maskInput1:'A',maskInput2:'B',params:{operation:'union'},judgement:[{output:'area',min:200,max:200}]},
      {id:'ui',name:'i',kind:'mask-op',captureBlockName:'cap',maskInput1:'A',maskInput2:'B',params:{operation:'intersection'},judgement:[{output:'area',min:50,max:50}]},
      {id:'ud1',name:'dab',kind:'mask-op',captureBlockName:'cap',maskInput1:'A',maskInput2:'B',params:{operation:'difference'},judgement:[{output:'area',min:50,max:50}]},
      {id:'ud2',name:'dba',kind:'mask-op',captureBlockName:'cap',maskInput1:'B',maskInput2:'A',params:{operation:'difference'},judgement:[{output:'area',min:100,max:100}]},
      {id:'ucp',name:'c',kind:'mask-op',captureBlockName:'cap',maskInput1:'A',params:{operation:'complement'},judgement:[{output:'area',min:900,max:900}]},
      {id:'us',name:'s',kind:'mask-op',captureBlockName:'cap',maskInput1:'u',params:{operation:'connection',connectivity:'8'},judgement:[{output:'count',min:1,max:1}]},
    ],
  };
  const eng=new ExecutionEngine(sys,[job],{capture:async()=>({id:'f1',sourceId:'s1',width:100,height:10,timestamp:'',orientation:0,mirrored:false})});
  const res=await eng.run('jm',true);
  assert.equal(res.judgement,'OK');
  assert.equal(res.units.find(x=>x.unitName==='dab').outputs.area,50);
  assert.equal(res.units.find(x=>x.unitName==='dba').outputs.area,100);
});
test('mask-op morphology and fill-holes operations',async()=>{
  const {regionStats:rStats,regionFromMask:rFromMask,regionFillHoles:rFill,regionDilation:rDil,regionErosion:rEro,regionOpening:rOpen,regionClosing:rClose}=require('../.test-build/region.js');
  // 20x20 mask: 10x10 solid square [5..15, 5..15) with a 2x2 hole at [9..11, 9..11) + 1px noise at (2,2)
  const w=20,h=20,buf=new Uint8Array(w*h);
  for(let y=5;y<15;y++)for(let x=5;x<15;x++)buf[y*w+x]=255;
  for(let y=9;y<11;y++)for(let x=9;x<11;x++)buf[y*w+x]=0;
  buf[2*w+2]=255;
  const reg=rFromMask(buf,w,h,0,0,w,h);
  assert.equal(rStats(reg).area,97);
  assert.equal(rStats(rFill(reg)).area,101);
  assert.equal(rStats(rClose(reg,1)).area,101);
  const opened=rOpen(reg,1);
  assert.equal(rStats(opened).area,96);
  const dil=rDil(rFill(reg),1);
  assert.ok(rStats(dil).area>101);
  const ero=rEro(rFill(reg),1);
  assert.ok(rStats(ero).area<100);
});
test('expression array slices and aggregates',()=>{
  const e=new ExpressionEvaluator(n=>({'検査.widths':[10,20,30,40],'検査.rois':[{width:5},{width:15}]})[n]);
  assert.equal(e.evaluate('検査.widths[0] = 10'),true);
  assert.equal(e.evaluate('検査.widths[*] >= 10'),true);
  assert.equal(e.evaluate('検査.widths[1:3] <= 30'),true);
  assert.equal(e.evaluate('count(検査.widths[:2]) = 2'),true);
  assert.equal(e.evaluate('mean(検査.widths[2:]) = 35'),true);
  assert.equal(e.evaluate('max(検査.rois[*].width) = 15'),true);
  assert.throws(()=>e.evaluate('検査.widths[9] = 1'));
});
test('geometry shapes',()=>{
  const square=[{x:0,y:0},{x:10,y:0},{x:10,y:10},{x:0,y:10}];
  assert.equal(boundingRect(square).width,11);
  assert.ok(Math.abs(minEnclosingCircle(square).radius-Math.hypot(5,5))<0.01);
  assert.ok(inscribedRect(square).area>=99);
  assert.ok(inscribedRotatedRect(square).area>=99);
  const tri=[{x:0,y:0},{x:20,y:0},{x:0,y:20}];
  assert.ok(inscribedRect(tri).area>90&&inscribedRect(tri).area<=110);
  assert.ok(minAreaRect(square).area<=130);
});
test('geometry simulation produces rois',()=>{
  const r=geometrySim({name:'幾何001',params:{shape:'bounding-rect',target:'all',thresholdMode:'auto',foreground:'dark',minArea:10}},demoRaster());
  assert.ok(r.count>=1);assert.ok(Array.isArray(r.rois));assert.ok(r.rois[0].width>0);
  const c=geometrySim({name:'幾何001',params:{shape:'inscribed-circle',target:'largest',thresholdMode:'fixed',threshold:120,foreground:'dark',minArea:10}},demoRaster());
  assert.ok(c.radius>0);
});

test('simulation preprocess: grayscale methods, auto-threshold, simple-mean measure',()=>{
  // 2x1: pure red, pure green
  const im={width:2,height:1,data:new Uint8ClampedArray([255,0,0,255, 0,255,0,255])};
  const px=(img,i)=>img.data[i*4];
  // mean = simple average (85), not weighted
  assert.equal(px(applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'mean'}}]),0),85);
  assert.equal(px(applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'weighted'}}]),0),76); // 0.299*255
  assert.equal(px(applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'R'}}]),1),0);
  assert.equal(px(applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'V'}}]),1),255);
  // channel difference with configurable offset: R-G+100 -> red 255 (clamped), green 0
  const diff=applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'R-G',offset:100}}]);
  assert.equal(px(diff,0),255); assert.equal(px(diff,1),0);
  const diff0=applyPreprocess(im,[{id:'g',type:'grayscale',params:{method:'R-G',offset:0}}]);
  assert.equal(px(diff0,1),0); // -255 clamped
  // measureBasic mean is simple average, matching the OpenCV path rule
  assert.equal(measureBasic(im).mean,85);
  // auto-threshold OTSU on a bimodal image separates the two levels,
  // honoring type and maxval (not a fixed thresh=125)
  const bim={width:4,height:1,data:new Uint8ClampedArray([
    10,10,10,255, 10,10,10,255, 200,200,200,255, 200,200,200,255])};
  const otsu=applyPreprocess(bim,[{id:'a',type:'auto-threshold',params:{method:'OTSU',type:'THRESH_BINARY',maxval:180}}]);
  assert.deepEqual([0,1,2,3].map(i=>px(otsu,i)),[0,0,180,180]);
  const otsuInv=applyPreprocess(bim,[{id:'a',type:'auto-threshold',params:{method:'OTSU',type:'THRESH_BINARY_INV',maxval:180}}]);
  assert.deepEqual([0,1,2,3].map(i=>px(otsuInv,i)),[180,180,0,0]);
  // TRIANGLE assumes a dominant peak with a tail, not equal bimodal peaks
  const peakTail={width:10,height:1,data:new Uint8ClampedArray([
    ...Array(9).fill([10,10,10,255]).flat(),200,200,200,255])};
  const tri=applyPreprocess(peakTail,[{id:'a',type:'auto-threshold',params:{method:'TRIANGLE',type:'THRESH_BINARY',maxval:255}}]);
  assert.deepEqual([...Array(10).keys()].map(i=>px(tri,i)),[...Array(9).fill(0),255]);
  // triangle threshold lands between a dominant peak and a distant tail
  const tail=[...Array(900).fill(30),...Array(50).fill(90),...Array(50).fill(220)];
  const tt=triangleThreshold(tail);
  assert.ok(tt>30&&tt<220,`triangle threshold ${tt}`);
  // plain threshold honors type/maxval too
  const trunc=applyPreprocess(bim,[{id:'t',type:'threshold',params:{thresh:100,maxval:255,type:'THRESH_TRUNC'}}]);
  assert.deepEqual([0,1,2,3].map(i=>px(trunc,i)),[10,10,100,100]);
  // blur honors ksize_y separately from ksize_x (simulation box approximation)
  const col={width:1,height:3,data:new Uint8ClampedArray([0,0,0,255, 90,90,90,255, 0,0,0,255])};
  assert.equal(px(applyPreprocess(col,[{id:'m',type:'blur',params:{ksize_x:1,ksize_y:3}}]),1),30);
  assert.equal(px(applyPreprocess(col,[{id:'m',type:'blur',params:{ksize_x:1,ksize_y:1}}]),1),90);
  const tozeroInv=applyPreprocess(bim,[{id:'t',type:'threshold',params:{thresh:100,maxval:255,type:'THRESH_TOZERO_INV'}}]);
  assert.deepEqual([0,1,2,3].map(i=>px(tozeroInv,i)),[10,10,0,0]);
});
test('system preprocess definition reference',async()=>{
  const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');
  const system=defaultSystem();
  assert.equal(validateSystem(system).errors.length,0);
  const job=defaultJob();
  job.units[1].preprocessRefName='前処理定義001';
  assert.equal(validateJob(job,{system,jobs:[job]}).errors.length,0);
  job.units[1].preprocessRefName='前処理定義999';
  assert.ok(validateJob(job,{system,jobs:[job]}).needsReassign.length>=1);
  // engine resolves referenced steps (invert via system def changes gray mean)
  const sys2=defaultSystem();
  sys2.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:[{id:'s',type:'invert',params:{}}]}];
  const job2=defaultJob();
  job2.units=job2.units.filter(u=>u.kind!=='wait');
  job2.units[1].preprocess=[];
  job2.units[1].preprocessRefName='前処理定義001';
  const engine=new ExecutionEngine(sys2,[job2],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job2.id,true);
  const gray=r.units.find(u=>u.unitName==='濃淡検査001');
  assert.ok(gray.outputs.mean<110,'inverted mean should be high: '+gray.outputs.mean);
});

test('preprocess step enabled:false is skipped (simulation + referenced def)',async()=>{
  const im={width:1,height:1,data:new Uint8ClampedArray([10,10,10,255])};
  assert.equal(applyPreprocess(im,[{id:'s',type:'invert',enabled:false,params:{}}]).data[0],10);
  assert.equal(applyPreprocess(im,[{id:'s',type:'invert',enabled:true,params:{}}]).data[0],245);
  // referenced system def with the only step disabled: engine must not invert
  const sys=defaultSystem();
  sys.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:[{id:'s',type:'invert',enabled:false,params:{}}]}];
  const job=defaultJob(); job.units=job.units.filter(u=>u.kind!=='wait');
  job.units[1].preprocess=[]; job.units[1].preprocessRefName='前処理定義001';
  const engine=new ExecutionEngine(sys,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job.id,true);
  const gray=r.units.find(u=>u.unitName==='濃淡検査001');
  assert.ok(gray.outputs.mean>110,'disabled invert must be skipped, mean='+gray.outputs.mean);
});

test('preprocess tab integrity: unselected/inline are errors, nested migration',()=>{
  const {migrateInlinePreprocess}=require('../.test-build/defaults.js');
  const system=defaultSystem(); const job=defaultJob();
  job.units[1].preprocessRefName=undefined;
  assert.ok(validateJob(job,{system,jobs:[job]}).errors.some(e=>e.message.includes('未選択')));
  job.units[1].preprocessRefName='前処理定義001';
  job.units[1].preprocess=[{id:'s',type:'invert',params:{}}];
  assert.ok(validateJob(job,{system,jobs:[job]}).errors.some(e=>e.message.includes('廃止')));
  // nested inline steps (switch case + repeat body) migrate to system defs
  const nested=defaultJob();
  nested.units.push({id:'sw',name:'分岐001',kind:'switch',cases:[{id:'c1',label:'A',units:[{id:'np',name:'前処理002',kind:'preprocess',captureBlockName:'撮像001',preprocess:[{id:'s1',type:'invert',params:{}}]}]}]});
  nested.units.push({id:'rp',name:'繰り返し001',kind:'repeat',body:[{id:'ni',name:'濃淡検査002',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',preprocess:[{id:'s2',type:'invert',params:{}}],params:{},judgement:[]}]});
  const m=migrateInlinePreprocess(defaultSystem(),[nested]);
  const sw=m.jobs[0].units.find(u=>u.id==='sw'); const rp=m.jobs[0].units.find(u=>u.id==='rp');
  assert.equal(sw.cases[0].units[0].preprocess,undefined);
  assert.ok(sw.cases[0].units[0].preprocessRefName);
  assert.equal(rp.body.length,2);
  assert.equal(rp.body[1].preprocess,undefined);
  assert.equal(rp.body[1].captureBlockName,rp.body[0].name);
  assert.ok(m.system.preprocessDefs.length>=3);
});

test('ROI system-only: gROI rename, inline migration (nested), validator',()=>{
  const {migrateInlineRois}=require('../.test-build/defaults.js');
  const system=defaultSystem();
  system.rois=[
    {id:'r1',name:'gROI001',shape:'rect',x:0,y:0,width:10,height:10,maskMode:'inside'},
    {id:'r2',name:'メインROI',shape:'rect',x:0,y:0,width:10,height:10,maskMode:'inside'},
    {id:'r3',name:'ROI002',shape:'rect',x:0,y:0,width:10,height:10,maskMode:'inside'},
  ];
  const job=defaultJob();
  job.finalJudgementExpression='濃淡検査001.gROI001.mean > 0 && 濃淡検査001.ok';
  job.units[2].roiRefs=['gROI001'];
  job.units[2].judgement=[{roi:'gROI001',output:'mean',min:0}];
  job.units[2].judgementExpression='gROI001.mean > 0';
  job.units[3].roiRefs=undefined;
  job.units[3].rois=[{id:'inline1',name:'gROI001',shape:'rect',x:1,y:2,width:30,height:40,maskMode:'inside'}];
  job.units[3].judgement=[{roi:'gROI001',output:'count',min:0}];
  job.units.push({id:'sw',name:'分岐001',kind:'switch',cases:[{id:'c1',label:'A',units:[
    {id:'ni',name:'濃淡検査002',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',
     rois:[{id:'inline2',name:'検査領域',shape:'circle',x:5,y:5,width:20,height:20,maskMode:'inside'}],params:{},judgement:[]}]}]});
  job.units.push({id:'rp',name:'繰り返し001',kind:'repeat',body:[
    {id:'ni2',name:'濃淡検査003',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',
     rois:[{id:'inline3',name:'メインROI',shape:'rect',x:3,y:3,width:9,height:9,maskMode:'inside'}],params:{},judgement:[{roi:'メインROI',output:'mean',min:0}]}]});
  const before=JSON.stringify({system,job});
  const m=migrateInlineRois(system,[job]);
  assert.equal(JSON.stringify({system,job}),before,'inputs must not be mutated (import cancel)');
  const names=m.system.rois.map(r=>r.name);
  assert.ok(names.includes('ROI001'),'gROI001 -> ROI001: '+names);
  assert.ok(names.includes('メインROI'),'user name kept');
  assert.ok(!names.some(n=>/^gROI\d{3}$/.test(n)),'no gROI left: '+names);
  const mj=m.jobs[0];
  assert.deepEqual(mj.units[2].roiRefs,['ROI001']);
  assert.equal(mj.units[2].judgementExpression,'ROI001.mean > 0');
  assert.equal(mj.finalJudgementExpression,'濃淡検査001.ROI001.mean > 0 && 濃淡検査001.ok');
  // inline gROI001 collided with system ROI001 -> serial alternative
  assert.equal(mj.units[3].rois,undefined);
  assert.equal(mj.units[3].roiRefs.length,1);
  assert.match(mj.units[3].roiRefs[0],/^ROI\d{3}$/);
  assert.notEqual(mj.units[3].roiRefs[0],'ROI001');
  const inline=m.system.rois.find(r=>r.name===mj.units[3].roiRefs[0]);
  assert.equal(inline.width,30); assert.equal(inline.x,1);
  // nested inline ROIs migrated, custom name kept / collision serialised
  const sw=mj.units.find(u=>u.id==='sw'); const rp=mj.units.find(u=>u.id==='rp');
  assert.equal(sw.cases[0].units[0].rois,undefined);
  assert.deepEqual(sw.cases[0].units[0].roiRefs,['検査領域']);
  assert.equal(rp.body[0].rois,undefined);
  assert.deepEqual(rp.body[0].roiRefs,['メインROI_2']);
  // every roiRef resolves in system; migration is idempotent
  const allRefs=JSON.stringify(mj).match(/"roiRefs":\[([^\]]*)\]/g)??[];
  assert.ok(allRefs.length>=4);
  const m2=migrateInlineRois(m.system,m.jobs);
  assert.deepEqual(m2.system.rois.map(r=>r.name),names);
  assert.deepEqual(m2.jobs[0].units[3].roiRefs,mj.units[3].roiRefs);
  // validator: unit.rois remaining is a reasoned error
  const bad=defaultJob();
  bad.units[2].rois=[{id:'x',name:'ROI001',shape:'rect',x:0,y:0,width:1,height:1,maskMode:'inside'}];
  assert.ok(validateJob(bad,{system:defaultSystem(),jobs:[bad]}).errors.some(e=>e.message.includes('ブロック内ROI')));
  // defaults: ROI001 form, reference only
  assert.deepEqual(defaultSystem().rois.map(r=>r.name),['ROI001','ROI002']);
  assert.ok(defaultJob().units.every(u=>u.rois===undefined));
});

test('preprocess ROI: applies only inside ROI (simulation + engine)',async()=>{
  const {applyPreprocessGroups}=require('../.test-build/image.js');
  const im={width:4,height:1,data:new Uint8ClampedArray([10,10,10,255, 20,20,20,255, 30,30,30,255, 40,40,40,255])};
  const roi={id:'r',name:'ROI001',shape:'rect',x:1,y:0,width:2,height:1,maskMode:'inside'};
  const out=applyPreprocessGroups(im,[{steps:[{id:'s',type:'invert',params:{}}],rois:[roi]}]);
  assert.deepEqual([out.data[0],out.data[4],out.data[8],out.data[12]],[10,235,225,40]);
  // domain semantics: ROI = domain restriction, outside is invalid
  const {regionStats:domainStats}=require('../.test-build/region.js');
  assert.equal(domainStats(out.domain).area,2);
  assert.equal(out.channels,3); // invert keeps color
  assert.equal(measureBasic(out).count,2);
  assert.equal(measureBasic(out).mean,(235+225)/2);
  const full=applyPreprocessGroups(im,[{steps:[{id:'s',type:'invert',params:{}}]}]);
  assert.deepEqual([full.data[0],full.data[12]],[245,215]);
  // engine: preprocess block with roiRefs inverts only inside ROI001;
  // inspection over ROI002 (full) sees a mix, roiCount output is set
  const system=defaultSystem();
  system.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:[{id:'s',type:'invert',params:{}}]}];
  system.rois=[
    {id:'r1',name:'ROI001',shape:'rect',x:0,y:0,width:160,height:240,maskMode:'inside'},
    {id:'r2',name:'ROI002',shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside',anchor:'full'},
  ];
  const job=defaultJob(); job.units=job.units.filter(u=>u.kind!=='wait'&&u.inspectionType!=='blob');
  job.units[1].roiRefs=['ROI001'];
  job.units[2].roiRefs=['ROI002'];
  job.finalJudgementExpression='濃淡検査001.ok';
  const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job.id,true);
  const pre=r.units.find(u=>u.unitName==='前処理001');
  assert.equal(pre.outputs.roiCount,1);
  assert.deepEqual(pre.outputs.roiNames,['ROI001']);
  const gray=r.units.find(u=>u.unitName==='濃淡検査001');
  // Domain semantics (2026-12-23): the preprocess ROI restricts the
  // domain, so the full-frame measurement ROI sees only the inverted
  // left half; the unprocessed right half is invalid and is not
  // averaged in (previously this asserted the mixed mean).
  const leftMean=measureBasic(demoRaster(),{id:'l',name:'L',shape:'rect',x:0,y:0,width:160,height:240,maskMode:'inside'}).mean;
  assert.equal(gray.outputs.count,160*240);
  assert.ok(Math.abs(gray.outputs.mean-(255-leftMean))<1e-9,'domain invert mean='+gray.outputs.mean+' expected='+(255-leftMean));
  assert.equal(pre.outputs.domainArea,160*240);
  assert.equal(pre.outputs.channels,3);
  // validator: roiRefs on capture / non-image blocks is an error; inspection ROI required
  const bad=defaultJob(); bad.units[0].roiRefs=['ROI001'];
  assert.ok(validateJob(bad,{system:defaultSystem(),jobs:[bad]}).errors.some(e=>e.message.includes('ROI設定')));
  const bad2=defaultJob(); bad2.units[2].roiRefs=undefined;
  assert.ok(validateJob(bad2,{system:defaultSystem(),jobs:[bad2]}).errors.some(e=>e.message.includes('システムROI（roiRefs）が必要です')));
  const okPre=defaultJob(); okPre.units[1].roiRefs=['ROI001'];
  assert.equal(validateJob(okPre,{system:defaultSystem(),jobs:[okPre]}).errors.length,0);
});

test('position-correction ROI: search region passed to NCC probe, orb errors',async()=>{
  const system=defaultSystem();
  const job={id:'j',name:'位置補正ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'位置補正001.ok',variables:[],units:[
    {id:'c',name:'撮像001',kind:'capture',captureUnitName:'撮像条件001'},
    {id:'p',name:'位置補正001',kind:'position-correction',captureBlockName:'撮像001',roiRefs:['ROI001'],
     params:{method:'ncc',templateUri:'file:///template.jpg',referenceX:10,referenceY:10},judgement:[]},
  ]};
  let seenRois=null;
  const engine=new ExecutionEngine(system,[job],{
    capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()}),
    inspectNative:async(unit)=>{seenRois=unit.rois;return{score:0.9,x:12,y:14,angle:0,scale:1}},
  });
  const r=await engine.run(job.id,true);
  assert.equal(seenRois[0].name,'ROI001');
  assert.equal(r.units[1].outputs.roiCount,1);
  // orb + ROI: reasoned error instead of silently ignoring the ROI
  job.units[1].params.method='orb';
  const r2=await engine.run(job.id,true);
  assert.equal(r2.units[1].judgement,'NG');
  assert.match(r2.units[1].error,/NCC方式のみ/);
});

test('mean filter removed: steps migrate to blur, validator errors',()=>{
  const {migrateMeanFilterSteps}=require('../.test-build/defaults.js');
  const {PREPROCESS_TYPES}=require('../.test-build/unitCatalog.js');
  const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');
  assert.ok(!PREPROCESS_TYPES.some(t=>t.type==='mean'),'mean must not be offered');
  const system=defaultSystem();
  system.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:[
    {id:'s1',type:'mean',params:{ksize_x:5,ksize_y:3,borderType:'BORDER_REPLICATE'}},
    {id:'s2',type:'mean',enabled:false,params:{}},
    {id:'s3',type:'invert',params:{}},
  ]}];
  const job=defaultJob();
  job.units.push({id:'rp',name:'繰り返し001',kind:'repeat',body:[
    {id:'ni',name:'濃淡検査002',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',
     roiRefs:['ROI001'],preprocess:[{id:'s4',type:'mean',params:{ksize_x:7}}],params:{},judgement:[]}]});
  const before=JSON.stringify({system,job});
  const m=migrateMeanFilterSteps(system,[job]);
  assert.equal(JSON.stringify({system,job}),before,'inputs must not be mutated (import cancel)');
  assert.deepEqual(m.system.preprocessDefs[0].steps[0],
    {id:'s1',type:'blur',params:{ksize_x:5,ksize_y:3,sigma_x:0,sigma_y:0,borderType:'BORDER_REPLICATE'}});
  assert.deepEqual(m.system.preprocessDefs[0].steps[1],
    {id:'s2',type:'blur',enabled:false,params:{ksize_x:3,ksize_y:3,sigma_x:0,sigma_y:0,borderType:'BORDER_REFLECT'}});
  assert.equal(m.system.preprocessDefs[0].steps[2].type,'invert');
  const nested=m.jobs[0].units.find(u=>u.id==='rp').body[0];
  assert.equal(nested.preprocess[0].type,'blur');
  assert.equal(nested.preprocess[0].params.ksize_x,7);
  // idempotent; migrated system validates clean, unmigrated mean errors with reason
  const m2=migrateMeanFilterSteps(m.system,m.jobs);
  assert.deepEqual(m2.system.preprocessDefs,m.system.preprocessDefs);
  assert.equal(validateSystem(m.system).errors.length,0);
  assert.ok(validateSystem(system).errors.some(e=>e.message.includes('平均化フィルター（mean）は廃止')));
});

const {makeRegion,regionFromMask,regionToMask,regionUnion,regionUnionAll,regionIntersection,regionDifference,regionComplement,regionConnection,labelRegionRuns,regionStats,regionMoments,regionPerimeter,regionHoles,regionContains,serializeRegion,deserializeRegion,regionDescriptor}=require('../.test-build/region.js');
const {extractRegions,extractAreaRegion}=require('../.test-build/image.js');
test('region run-length ops',()=>{
  // two separated rects + overlap checks
  const a=makeRegion(10,6,[1,1,4, 2,1,4, 4,6,9]);
  const b=makeRegion(10,6,[1,3,6, 2,3,6]);
  assert.equal(regionStats(a).area,9);
  assert.equal(regionStats(regionUnion(a,b)).area,13);
  assert.equal(regionStats(regionIntersection(a,b)).area,2);
  assert.equal(regionStats(regionDifference(a,b)).area,7);
  assert.equal(regionStats(regionComplement(a)).area,60-9);
  assert.equal(regionContains(a,3,1),true);
  assert.equal(regionContains(a,4,1),false);
  assert.equal(regionPerimeter(makeRegion(10,10,[2,2,5, 3,2,5, 4,2,5])),12);
  // mask round trip
  const mask=regionToMask(a);
  assert.deepEqual([...regionFromMask(mask,10,6).runs],[...a.runs]);
  // serialize round trip
  const back=deserializeRegion(serializeRegion(a));
  assert.deepEqual([...back.runs],[...a.runs]);
  assert.equal(back.width,10);
  assert.throws(()=>deserializeRegion(new Uint8Array([1,2,3])),/HGR1/);
  const d=regionDescriptor(a,0,'file:///x.hgr');
  assert.equal(d.name,'RetRoi[0]');
  assert.equal(d.file,'file:///x.hgr');
  assert.equal(d.area,9);
});
test('region connection and holes',()=>{
  // ring (hole) + separate blob; diagonal touch connects only at 8
  const ring=makeRegion(12,12,[2,2,7, 3,2,3, 3,6,7, 4,2,3, 4,6,7, 5,2,3, 5,6,7, 6,2,7, 9,9,10, 10,10,11]);
  const comps8=regionConnection(ring,8);
  assert.equal(comps8.length,2); // diagonal pixels connect at 8
  const comps4=regionConnection(ring,4);
  assert.equal(comps4.length,3);
  assert.equal(regionHoles(comps8[0]),1);
});
test('run-length labeling: connectivity param and neighbor chain closure',()=>{
  // diagonal touch: separate at 4-connectivity, one component at 8
  const diag=makeRegion(4,4,[0,0,1, 1,1,2]);
  assert.equal(regionConnection(diag,4).length,2);
  assert.equal(regionConnection(diag,8).length,1);
  assert.equal(regionConnection(diag).length,1); // default 8
  // extraction path honours connectivity (simulation)
  const data=new Uint8ClampedArray(4*4*4).fill(255);
  for(const [x,y] of [[0,0],[1,1]]){const i=(y*4+x)*4;data[i]=data[i+1]=data[i+2]=0}
  const im={width:4,height:4,data};
  assert.equal(extractRegions(im,{threshold:128,invert:true,minArea:1,connectivity:4}).length,2);
  assert.equal(extractRegions(im,{threshold:128,invert:true,minArea:1,connectivity:8}).length,1);
  assert.equal(extractRegions(im,{threshold:128,invert:true,minArea:1}).length,1);
  // Neighbor-chain regression: this pattern merges components through a
  // chain of Neighbor pairs; a single-pass relabel (original single-pass
  // ReLabeling) counts 18, the transitive closure counts 17 (BFS-checked).
  const rows=[
    '.#.#...#..#.....','.###.#.......#..','......##...#.#..','..#...........#.',
    '.#..#...........','...#...##..#....','. #.....#....####'.replace(' ',''),
    '...#...#.#.##...','..#.....#.###...','.............##.',
    '....#.....#.#...','.........#.#..#.','.......#..##.#..','...#......#####.',
    '.#.#....##......','#....#....##...#'];
  const triples=[];
  rows.forEach((row,y)=>{let x0=-1;for(let x=0;x<=16;x++){const fg=x<16&&row[x]==='#';if(fg&&x0<0)x0=x;else if(!fg&&x0>=0){triples.push(y,x0,x);x0=-1}}});
  const whole=makeRegion(16,16,triples);
  assert.equal(labelRegionRuns(whole,8).count,17);
  assert.equal(regionConnection(whole,8).length,17);
  // one-pass stats/moments equal per-region computation
  const labeled=labelRegionRuns(whole,8);
  const order=labeled.stats.map((_,i)=>i).sort((a,b)=>labeled.stats[b].area-labeled.stats[a].area);
  const comps=regionConnection(whole,8);
  comps.forEach((comp,i)=>{
    const k=order[i];
    assert.deepEqual(labeled.stats[k],regionStats(comp));
    const m=regionMoments(comp);
    assert.ok(Math.abs(labeled.moments[k].mu20-m.mu20)<1e-9);
    assert.ok(Math.abs(labeled.moments[k].mu02-m.mu02)<1e-9);
    assert.ok(Math.abs(labeled.moments[k].mu11-m.mu11)<1e-9);
  });
});
test('area and blob extraction produce regions (simulation)',()=>{
  const im=demoRaster(); // dark circle + bright bar on mid gray
  const blobsFound=extractRegions(im,{threshold:120,invert:true,minArea:10});
  assert.ok(blobsFound.length>=1);
  assert.ok(blobsFound[0].area>1000);
  assert.ok(blobsFound[0].region.runs.length>0);
  const {region,components}=extractAreaRegion(im,{threshold:120,invert:true,minArea:10});
  assert.equal(regionStats(region).area,components.reduce((a,c)=>a+c.area,0));
});
test('engine: blob RetRoi feeds downstream inspection ROI',async()=>{
  const system=defSys(); const job=defJob();
  const saved=[];
  job.units=[
    {id:'u-cap',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
    {id:'u-blob',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:[system.rois[0].name],params:{threshold:120,minArea:10},judgement:[{output:'count',min:1}],judgementExpression:'RetRoi[0].area >= 100'},
    {id:'u-gray',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiBlockName:'ブロブ検査001',judgement:[{output:'mean',max:120}]},
    {id:'u-area',name:'エリア抽出001',kind:'inspection',inspectionType:'area',captureBlockName:'撮像001',roiRefs:[system.rois[0].name],params:{threshold:120,minArea:10},judgement:[{output:'area',min:100}]},
  ];
  job.finalJudgementExpression='ブロブ検査001.ok && 濃淡検査001.ok && エリア抽出001.RetRoi[0].area > 100';
  const engine=new ExecutionEngine(system,[job],{
    capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()}),
    saveRegion:async(info)=>{saved.push(info);return `file:///regions/${info.blockName}-RetRoi${info.index}.hgr`},
  });
  const r=await engine.run(job.id,false); // real run: regions are saved
  assert.equal(r.judgement,'OK',JSON.stringify(r.units.map(u=>[u.unitName,u.judgement,u.error,u.outputs.judgementReasons])));
  const blobOut=r.units.find(u=>u.unitName==='ブロブ検査001').outputs;
  assert.equal(blobOut.RetRoi[0].name,'RetRoi[0]');
  assert.match(blobOut.RetRoi[0].file,/RetRoi0\.hgr$/);
  assert.ok(saved.length>=2); // blob regions + area region
  // outputs stay JSON-serializable (no Int32Array runs in the log)
  assert.doesNotThrow(()=>JSON.stringify(r));
  assert.ok(!JSON.stringify(r).includes('__regions'));
});
test('validator: roiBlockName target and region system ROI',()=>{
  const system=defSys(); const job=defJob();
  job.units.push({id:'u-x',name:'濃淡検査002',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiBlockName:'濃淡検査001'});
  const r=validateJob(job,{system,jobs:[job]});
  assert.ok(r.errors.some(e=>/マスクを出力しません/.test(e.message)));
  const sys2=defSys();
  sys2.rois.push({id:'roi-reg',name:'ROI900',shape:'region',x:0,y:0,width:10,height:10,maskMode:'inside'});
  const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');
  const r2=validateSystem(sys2);
  assert.ok(r2.errors.some(e=>/regionFile/.test(e.message)));
});

test('region scale: many components, sparse rows, unionAll equals folded union',()=>{
  // 7856-component class mask on a full frame (past device freeze size),
  // small circles on a grid; results must match the pre-fix semantics.
  const W=4032,H=3024,mask=new Uint8Array(W*H);let n=0;
  outer:for(let gy=0;gy<90;gy++)for(let gx=0;gx<90;gx++){
    if(n>=7856)break outer;
    const cx=20+gx*44,cy=20+gy*33,r=8;
    for(let y=cy-r;y<cy+r;y++)for(let x=cx-r;x<cx+r;x++)if((x-cx)**2+(y-cy)**2<r*r)mask[y*W+x]=255;
    n++;
  }
  const whole=regionFromMask(mask,W,H);
  const comps=regionConnection(whole,8);
  assert.equal(comps.length,7856);
  // sparse row index: occupied rows only, never full height per component
  for(const c of comps)assert.ok(c.rowYs.length<=17&&c.rowStarts.length===c.rowYs.length+1);
  let area=0,per=0,holes=0;
  for(const c of comps){area+=regionStats(c).area;per+=regionPerimeter(c);holes+=regionHoles(c)}
  assert.equal(area,1516208);
  assert.equal(per,471360);
  assert.equal(holes,0);
  const union=regionUnionAll(comps,W,H);
  assert.equal(regionStats(union).area,area);
  assert.deepEqual([...union.runs],[...whole.runs]);
  // unionAll with overlap equals folded pairwise union
  const a=makeRegion(10,6,[1,1,4,2,1,4,4,6,9]);
  const b=makeRegion(10,6,[1,3,6,2,3,6]);
  const c=makeRegion(10,6,[4,0,3,5,0,3]);
  assert.deepEqual([...regionUnionAll([a,b,c],10,6).runs],[...regionUnion(regionUnion(a,b),c).runs]);
  assert.deepEqual([...regionUnionAll([],10,6).runs],[]);
  // sparse-row ops on rows far apart (empty rows between)
  const sparse=makeRegion(20,3000,[0,0,5,2999,10,15]);
  assert.equal(regionContains(sparse,2,0),true);
  assert.equal(regionContains(sparse,2,1500),false);
  assert.equal(regionContains(sparse,12,2999),true);
  assert.equal(regionPerimeter(sparse),2*(5+1)+2*(5+1));
  assert.equal(regionConnection(sparse,8).length,2);
  assert.equal(regionStats(regionDifference(sparse,makeRegion(20,3000,[2999,12,20]))).area,5+2);
  assert.equal(regionStats(regionIntersection(sparse,makeRegion(20,3000,[0,3,9]))).area,2);
});
test('engine: saveRegions batch hook receives all regions once',async()=>{
  const system=defSys(); const job=defJob();
  const batches=[];
  job.units=[
    {id:'u-cap',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
    {id:'u-blob',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:[system.rois[0].name],params:{threshold:120,minArea:10},judgement:[{output:'count',min:1}]},
  ];
  job.finalJudgementExpression='ブロブ検査001.ok';
  const engine=new ExecutionEngine(system,[job],{
    capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()}),
    saveRegions:async(info)=>{batches.push(info);return info.regions.map((_,i)=>`file:///regions/${info.blockName}-RetRoi${i}.hgr`)},
  });
  const r=await engine.run(job.id,false); // real run: regions are saved
  assert.equal(r.judgement,'OK');
  assert.equal(batches.length,1);
  const blobOut=r.units.find(u=>u.unitName==='ブロブ検査001').outputs;
  assert.equal(blobOut.RetRoi.length,batches[0].regions.length);
  assert.match(blobOut.RetRoi[0].file,/RetRoi0\.hgr$/);
});

const {shouldKeepSavedImages}=require('../.test-build/log.js');
test('imageSave mode vs final judgement',()=>{
  assert.equal(shouldKeepSavedImages('all','OK'),true);
  assert.equal(shouldKeepSavedImages('all','NG'),true);
  assert.equal(shouldKeepSavedImages('none','OK'),false);
  assert.equal(shouldKeepSavedImages('OK','OK'),true);
  assert.equal(shouldKeepSavedImages('OK','NG'),false);
  assert.equal(shouldKeepSavedImages('NG','NG'),true);
  assert.equal(shouldKeepSavedImages('NG','OK'),false);
});
test('engine: persistent variable starts from saved value',async()=>{
  const system=defSys(); const job=defJob();
  job.units=[{id:'u-arith',name:'計算001',kind:'arithmetic',
    params:{expression:'system.累計NG数 = system.累計NG数 + 1'}}];
  job.finalJudgementExpression='system.累計NG数 = 42';
  const engine=new ExecutionEngine(system,[job],{capture:async()=>{throw new Error('no capture')}});
  const r=await engine.run(job.id,false,{initialVariables:{'system.累計NG数':41,'job.未知':9}});
  assert.equal(r.judgement,'OK');
  assert.equal(r.variables['system.累計NG数'],42);
  assert.equal(r.variables['job.未知'],undefined);
});
test('engine: expression runtime error is NG and later blocks still run',async()=>{
  const system=defSys(); const job=defJob();
  job.variables=[{id:'v1',name:'結果',scope:'job',type:'number',initial:[0]}];
  job.units=[
    {id:'u1',name:'計算001',kind:'arithmetic',params:{expression:'job.結果 = 1 / 0'}},
    {id:'u2',name:'計算002',kind:'arithmetic',params:{expression:'job.結果 = 7'}},
  ];
  job.finalJudgementExpression='計算001.判定 = NG and job.結果 = 7';
  const engine=new ExecutionEngine(system,[job],{capture:async()=>{throw new Error('no capture')}});
  const r=await engine.run(job.id,false);
  assert.equal(r.judgement,'OK');
  assert.match(r.units[0].error,/ゼロ除算/);
});

// --- 2026-12-22 second-pass audit fixes ---
const {appendUnits}=require('../.test-build/package.js');
const {buildMcWrite}=require('../.test-build/plc.js');
function auditSystem(){
  return {version:2,sources:[],captureUnits:[{id:'c1',name:'撮像条件',sourceId:'s',focusMode:'center'}],
    rois:[{id:'r1',name:'ROI左半分',shape:'rect',x:0,y:0,width:2,height:2,maskMode:'inside'},
          {id:'r2',name:'ROI右半分',shape:'rect',x:2,y:0,width:2,height:2,maskMode:'inside'}],
    preprocessDefs:[{id:'p1',name:'前処理_反転',steps:[{id:'s1',type:'invert',params:{}}]}],
    masterImages:[],models:[{id:'md1',name:'NCCモデル',kind:'ncc-template',file:'file:///t.png',params:{}}],variables:[]};
}
function auditFrame(){
  const raster={width:4,height:2,data:new Uint8ClampedArray(4*2*4)};
  for(let y=0;y<2;y++)for(let x=0;x<4;x++){const i=(y*4+x)*4;const v=x<2?0:255;raster.data.set([v,v,v,255],i)}
  return {id:'f',sourceId:'s',width:4,height:2,timestamp:'',orientation:0,mirrored:false,raster};
}
function auditJob(units,final){
  return {id:'j1',name:'テスト',version:1,imageSave:'none',finalJudgementExpression:final,
    variables:[{id:'v1',name:'結果',scope:'job',type:'number',initial:[0]}],units};
}
const auditCap={id:'u-cap',name:'撮像001',kind:'capture',captureUnitName:'撮像条件'};
async function auditRun(units,final,sim=false,hooks={}){
  const e=new ExecutionEngine(auditSystem(),[auditJob(units,final)],{capture:async()=>auditFrame(),...hooks});
  return e.run('j1',sim);
}
test('job-end judgement is the whole-job judgement (final expr not applied)',async()=>{
  for(const f of ['','false','true']){
    const r=await auditRun([{id:'u1',name:'終了001',kind:'job-end',params:{judgement:'OK'}}],f);
    assert.equal(r.judgement,'OK',`final=${JSON.stringify(f)}`);
  }
  const r=await auditRun([{id:'u1',name:'終了001',kind:'job-end',params:{judgement:'NG'}}],'true');
  assert.equal(r.judgement,'NG');
  // without job-end, blank final is still always NG
  const r2=await auditRun([{id:'u1',name:'計算001',kind:'arithmetic',params:{expression:'job.結果 = 1'}}],'');
  assert.equal(r2.judgement,'NG');
});
test('switch: no match without default is NG, multiple defaults NG',async()=>{
  const sw=(cases)=>({id:'u1',name:'分岐001',kind:'switch',cases});
  let r=await auditRun([sw([{id:'c',label:'A',condition:'job.結果 = 1',units:[]}])],'分岐001.判定 = OK');
  assert.equal(r.units[0].judgement,'NG'); assert.match(r.units[0].error,/default/);
  r=await auditRun([sw([{id:'c1',label:'既定1',units:[]},{id:'c2',label:'既定2',units:[]}])],'true');
  assert.equal(r.units[0].judgement,'NG');
  const v=validateJob(auditJob([sw([{id:'c1',label:'既定1',units:[]},{id:'c2',label:'既定2',units:[]}])],'true'),{system:auditSystem()});
  assert.ok(v.errors.some(e=>/default/.test(e.message)));
});
test('expression references: decimals and string dots are not unit refs',()=>{
  const gray={id:'u2',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',
    roiRefs:['ROI左半分','ROI右半分'],params:{},judgement:[{output:'ROI左半分.mean',max:1}]};
  const v=validateJob(auditJob([auditCap,gray],'濃淡検査001.ROI左半分.mean < 127.5 and "a.b" = "a.b" and 1e3 > 0'),{system:auditSystem()});
  assert.deepEqual(v.errors,[]);
});
test('multi-ROI outputs resolve from the final expression',async()=>{
  const gray={id:'u2',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',
    roiRefs:['ROI左半分','ROI右半分'],params:{},judgement:[{output:'ROI左半分.mean',max:1},{output:'ROI右半分.mean',min:254}]};
  const r=await auditRun([auditCap,gray],'濃淡検査001.ROI左半分.mean < 1 and 濃淡検査001.ROI右半分.mean > 254');
  assert.equal(r.judgement,'OK',JSON.stringify(r.units.map(u=>u.outputs)));
});
test('position correction propagates through a preprocess block',async()=>{
  const hooks={inspectNative:async(u)=>u.inspectionType==='feature-matching'?{score:0.9,x:3,y:1,angle:0,scale:1}:null};
  const pos={id:'u3',name:'位置補正001',kind:'position-correction',captureBlockName:'撮像001',
    params:{method:'orb',templateUri:'file:///x.png',referenceX:2,referenceY:1}};
  const pre={id:'u4',name:'前処理001',kind:'preprocess',captureBlockName:'位置補正001',preprocessRefName:'前処理_反転'};
  const insp={id:'u5',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'前処理001',roiRefs:['ROI左半分'],params:{}};
  const r=await auditRun([auditCap,pos,pre,insp],'true',false,hooks);
  // dx=+1 shifts the left-half ROI to x=1..3 (mean 127.5), then invert keeps 127.5.
  // Without propagation the uncorrected left half inverts to 255.
  assert.equal(r.units[3].outputs.mean,127.5);
});
test('simulation: no wait modal, no region save, comm sent parity, native absent is NG',async()=>{
  let waitCalled=false,saveCalled=false;
  const units=[auditCap,
    {id:'u2',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{}},
    {id:'u3',name:'確認待ち001',kind:'wait',params:{message:'x'}},
    {id:'u4',name:'通信001',kind:'communication',params:{protocol:'http',url:'http://127.0.0.1:9/'}},
    {id:'u5',name:'PLC001',kind:'plc',params:{host:'192.0.2.1'}}];
  const r=await auditRun(units,'通信001.sent = true and PLC001.endCode = 0 and 確認待ち001.action = "simulated"',true,{
    wait:async()=>{waitCalled=true;return 'pressed'},
    saveRegions:async()=>{saveCalled=true;return ['f']}});
  assert.equal(waitCalled,false); assert.equal(saveCalled,false);
  assert.equal(r.judgement,'OK',JSON.stringify(r.units.map(u=>u.outputs)));
  assert.equal(r.units[1].outputs.RetRoi[0].file,'');
  const r2=await auditRun([auditCap,{id:'u2',name:'探索001',kind:'inspection',inspectionType:'matching-ncc',
    captureBlockName:'撮像001',roiRefs:['ROI左半分'],modelName:'NCCモデル',params:{}}],'探索001.判定 = OK',true,{inspectNative:async()=>null});
  assert.equal(r2.units[1].judgement,'NG'); assert.match(r2.units[1].error,/ネイティブ/);
});
test('communication/plc judgement: http ok=false and plc endCode!=0 are NG',async()=>{
  const comm={id:'u1',name:'通信001',kind:'communication',params:{protocol:'http',url:'http://x/'}};
  let r=await auditRun([comm],'通信001.判定 = OK',false,{communicate:async()=>({sent:true,status:500,ok:false})});
  assert.equal(r.units[0].judgement,'NG'); assert.equal(r.judgement,'NG');
  const plc={id:'u1',name:'PLC001',kind:'plc',params:{host:'h'}};
  r=await auditRun([plc],'PLC001.判定 = OK',false,{communicate:async()=>({sent:true,endCode:0xc059,values:[]})});
  assert.equal(r.units[0].judgement,'NG');
});
test('validator: unknown top/unit keys warn; expression refs checked at every site',()=>{
  const job=auditJob([auditCap,{id:'u9',name:'計算001',kind:'arithmetic',params:{expression:'job.結果 = 存在しない.値 +'},typoKey:1},
    {id:'u10',name:'繰り返し001',kind:'repeat',params:{count:1,until:'存在しない.値 > 0'},body:[]},
    {id:'u11',name:'分岐001',kind:'switch',cases:[{id:'c',label:'A',condition:'存在しない.値 > 0',units:[]}]}],'true');
  job.unknownTop=1;
  const v=validateJob(job,{system:auditSystem()});
  assert.ok(v.warnings.some(w=>w.path==='job.unknownTop'&&w.code==='unknown-key'));
  assert.ok(v.warnings.some(w=>w.path==='job.units[1].typoKey'&&w.code==='unknown-key'));
  assert.ok(v.errors.some(e=>e.path.startsWith('job.units[1].params.expression')));
  assert.ok(v.errors.some(e=>e.path==='job.units[2].params.until'));
  assert.ok(v.errors.some(e=>e.path==='job.units[3].cases[0].condition'));
  // undeclared assignment target is an error (typo must not create a variable)
  const v2=validateJob(auditJob([{id:'u1',name:'計算001',kind:'arithmetic',params:{expression:'job.未宣言 = 1'}}],'true'),{system:auditSystem()});
  assert.ok(v2.errors.some(e=>/宣言された変数ではありません/.test(e.message)));
  // reserved unit name
  const v3=validateJob(auditJob([{id:'u1',name:'true',kind:'arithmetic',params:{expression:'job.結果 = 1'}}],'true'),{system:auditSystem()});
  assert.ok(v3.errors.some(e=>/予約語/.test(e.message)));
});
test('validator: system import revalidates existing jobs',()=>{
  const gray={id:'u2',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{}};
  const sys2={...auditSystem(),rois:[]};
  const v=validatePackage({format:'handygazepix',schemaVersion:2,kind:'system',payload:sys2},
    {jobs:[auditJob([auditCap,gray],'true')]});
  assert.ok(v.needsReassign.some(e=>/既存ジョブ/.test(e.message)),JSON.stringify(v));
});
test('appendUnits renames collisions and rewrites references',()=>{
  const job=auditJob([auditCap,{id:'u2',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{}}],'true');
  const appended=[
    {id:'x1',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{}},
    {id:'x2',name:'計算001',kind:'arithmetic',params:{expression:'job.結果 = 濃淡検査001.mean'}}];
  const {job:merged,units}=appendUnits(job,appended);
  assert.equal(units[0].name,'濃淡検査001_2');
  assert.equal(units[1].params.expression,'job.結果 = 濃淡検査001_2.mean');
  const names=merged.units.map(u=>u.name);
  assert.equal(new Set(names).size,names.length);
});
test('expression boundaries: short-circuit, exponent, negative index, slice, empty array',()=>{
  const e=new ExpressionEvaluator(n=>({'a.areas':[3,1,2],'a.empty':[]}[n]));
  assert.equal(e.evaluate('false and (1 / 0 > 0)'),false);
  assert.equal(e.evaluate('true or (1 / 0 > 0)'),true);
  assert.equal(e.evaluate('false and 存在しない.値 > 0 or 1 = 1'),true);
  assert.equal(e.evaluate('1e3 + 1.5e-3'),1000.0015);
  assert.equal(e.evaluate('a.areas[-1]'),2);
  assert.deepEqual(e.evaluate('a.areas[1:]'),[1,2]);
  assert.deepEqual(e.evaluate('a.areas[:-1]'),[3,1]);
  assert.equal(e.evaluate('a.empty > 0'),false);
  assert.equal(e.evaluate('len(a.empty) = 0 and any(a.empty) = false'),true);
});
test('plc write frame carries every value; unknown device throws',()=>{
  const frame=buildMcWrite('Q','D',100,[111,222,333]);
  assert.equal(frame.length,19+6);
  assert.equal(frame[17]|(frame[18]<<8),3);
  assert.throws(()=>buildMcWrite('Q','Z',100,[1]),/未対応のPLCデバイス/);
});
test('migrateInlineRois preserves duplicate roiRefs so validatePackage rejects INV19',()=>{
  const {migrateInlineRois}=require('../.test-build/defaults.js');
  const system=auditSystem();
  const job=auditJob([
    auditCap,
    {id:'u2',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:['ROI左半分','ROI左半分'],params:{},judgement:[{output:'count',min:1}]},
  ],'ブロブ検査001.判定 = OK');
  const m=migrateInlineRois(system,[job]);
  assert.deepEqual(m.jobs[0].units[1].roiRefs,['ROI左半分','ROI左半分']);
  const v=validatePackage({format:'handygazepix',schemaVersion:2,kind:'job',payload:m.jobs[0]},{system:m.system,jobs:m.jobs});
  assert.ok(v.errors.some(e=>/重複/.test(e.message)),JSON.stringify(v.errors));
});
test('createRunnableJob from empty system validates and runs OK',async()=>{
  const {createRunnableJob}=require('../.test-build/defaults.js');
  const empty={version:2,sources:[],captureUnits:[],rois:[],preprocessDefs:[],masterImages:[],variables:[]};
  const {system,job}=createRunnableJob(empty,[]);
  assert.equal(system.sources.length,1);
  assert.equal(system.sources[0].kind,'phone-back');
  assert.equal(system.captureUnits.length,1);
  assert.equal(system.captureUnits[0].sourceId,system.sources[0].id);
  assert.deepEqual(system.rois.map(r=>r.name),['roi_all']);
  assert.equal(system.rois[0].anchor,'full');
  assert.equal(job.name,'ジョブ001');
  assert.deepEqual(job.units.map(u=>u.name),['撮像ブロック001','濃淡ブロック001']);
  assert.equal(job.units[0].captureUnitName,system.captureUnits[0].name);
  assert.equal(job.units[1].captureBlockName,'撮像ブロック001');
  assert.deepEqual(job.units[1].roiRefs,['roi_all']);
  const v=validateJob(job,{system,jobs:[job]});
  assert.deepEqual(v.errors,[],JSON.stringify(v.errors));
  assert.deepEqual(v.needsReassign,[],JSON.stringify(v.needsReassign));
  const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:system.sources[0].id,width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});
  const r=await engine.run(job.id,true);
  assert.equal(r.judgement,'OK',JSON.stringify(r.units));
});
test('createRunnableJob reuses existing definitions and free job number',()=>{
  const {createRunnableJob}=require('../.test-build/defaults.js');
  const system=defSys();
  system.rois.push({id:'roi-all',name:'roi_all',shape:'circle',x:10,y:10,width:50,height:50,maskMode:'inside'});
  const jobs=[{...defJob(),id:'j1',name:'ジョブ001'},{...defJob(),id:'j2',name:'ジョブ003'}];
  const out=createRunnableJob(system,jobs);
  assert.equal(out.system.sources.length,system.sources.length);
  assert.equal(out.system.captureUnits.length,system.captureUnits.length);
  assert.equal(out.system.rois.length,system.rois.length);
  assert.equal(out.system.rois.find(r=>r.name==='roi_all').shape,'circle');
  assert.equal(out.job.name,'ジョブ002');
  assert.equal(out.job.units[0].captureUnitName,'撮像条件001');
  const v=validateJob(out.job,{system:out.system,jobs:[...jobs,out.job]});
  assert.deepEqual(v.errors,[],JSON.stringify(v.errors));
  assert.deepEqual(v.needsReassign,[],JSON.stringify(v.needsReassign));
});

// ---------------------------------------------------------------------
// Domain-carrying images (2026-12-23): preprocess ROI = domain
// restriction, outside is invalid; measurement over domain ∩ ROI only;
// grayscale stays 1-channel and color never comes back.
const {domainFromGroups,channelsFromSteps,channelsFromGroups,effectiveRegion,assertColorInput}=require('../.test-build/domain.js');
const {applyPreprocessGroups:applyGroups,extractRegions:extractR,extractAreaRegion:extractA,geometrySim:geoSim,profile:profileFn}=require('../.test-build/image.js');
const grayRaster=(rows)=>{ // rows of gray values -> replicated RGB raster
  const h=rows.length,w=rows[0].length,data=new Uint8ClampedArray(w*h*4);
  rows.forEach((row,y)=>row.forEach((v,x)=>{const i=(y*w+x)*4;data[i]=data[i+1]=data[i+2]=v;data[i+3]=255}));
  return{width:w,height:h,data};
};
const rectRoi=(name,x,y,width,height)=>({id:name,name,shape:'rect',x,y,width,height,maskMode:'inside'});
const step=(type,params={})=>({id:'s-'+type,type,params});

test('domain: pure functions (narrowing, disabled steps, channels)',()=>{
  const roiL=rectRoi('L',0,0,2,1),roiR=rectRoi('R',2,0,2,1);
  // no ROI group / disabled-only group: unrestricted (undefined)
  assert.equal(domainFromGroups([{steps:[step('invert')]}],4,1),undefined);
  assert.equal(domainFromGroups([{steps:[{...step('invert'),enabled:false}],rois:[roiL]}],4,1),undefined);
  // intersection narrows monotonically; later wider ROI never revives
  const d=domainFromGroups([
    {steps:[step('invert')],rois:[rectRoi('A',1,0,3,1)]},
    {steps:[step('invert')],rois:[rectRoi('B',2,0,2,1)]},
  ],4,1);
  assert.equal(regionStats(d).area,2); // x=2,3
  const empty=domainFromGroups([
    {steps:[step('invert')],rois:[roiL]},
    {steps:[step('invert')],rois:[roiR]},
  ],4,1);
  assert.equal(regionStats(empty).area,0);
  // effective region: roi ∩ domain; no roi = domain; neither = full
  assert.equal(regionStats(effectiveRegion(rectRoi('M',1,0,3,1),d,4,1)).area,2);
  assert.equal(regionStats(effectiveRegion(undefined,d,4,1)).area,2);
  assert.equal(regionStats(effectiveRegion(undefined,undefined,4,1)).area,4);
  // channels: gray-making steps -> 1, never back
  assert.equal(channelsFromSteps([step('blur'),step('invert')]),3);
  assert.equal(channelsFromSteps([step('grayscale')]),1);
  assert.equal(channelsFromSteps([step('threshold')]),1);
  assert.equal(channelsFromSteps([{...step('grayscale'),enabled:false}]),3);
  assert.equal(channelsFromGroups([{steps:[step('edge')]},{steps:[step('blur')]}]),1);
  assert.equal(channelsFromSteps([step('blur')],1),1);
  assert.throws(()=>assertColorInput(1,'色抽出'),/色抽出にはカラー画像が必要です（グレースケール入力）/);
  assert.doesNotThrow(()=>assertColorInput(3,'色抽出'));
});

test('domain: rect ROI grayscale, larger measurement ROI not pulled by outside',()=>{
  // x0 black, x3 white outside; inside colored pixels mean 30 and 20
  const im={width:4,height:1,data:new Uint8ClampedArray([
    0,0,0,255, 90,0,0,255, 0,60,0,255, 255,255,255,255])};
  const out=applyGroups(im,[{steps:[step('grayscale',{method:'mean'})],rois:[rectRoi('P',1,0,2,1)]}]);
  assert.equal(out.channels,1);
  assert.equal(regionStats(out.domain).area,2);
  const m=measureBasic(out); // full-frame measurement
  assert.equal(m.count,2);
  assert.equal(m.mean,25);
  assert.equal(m.min,20); // not the black outside
  assert.equal(m.max,30); // not the white outside
  assert.equal(m.meanR,25); // 1ch: meanR/meanG/meanB = mean, not (90+0)/2
  assert.equal(m.meanG,25);
  assert.equal(m.meanB,25);
  // measurement ROI larger than domain, offset to include outside white
  const m2=measureBasic(out,rectRoi('M',1,0,3,1));
  assert.equal(m2.count,2);
  assert.equal(m2.mean,25);
});

test('domain: partial overlap measures the intersection only',()=>{
  const im=grayRaster([[10,20,30,40,50,60]]);
  const out=applyGroups(im,[{steps:[step('invert')],rois:[rectRoi('P',1,0,3,1)]}]);
  // domain x=1..3, values 235,225,215; measurement x=3..5 -> only x=3
  const m=measureBasic(out,rectRoi('M',3,0,3,1));
  assert.equal(m.count,1);
  assert.equal(m.mean,215);
  assert.equal(m.min,215);
  assert.equal(m.max,215);
});

test('domain: non-rect (circle) ROI',()=>{
  const rows=Array.from({length:5},()=>Array(5).fill(255));
  rows[2][2]=rows[2][3]=rows[3][2]=rows[3][3]=80;
  const im=grayRaster(rows);
  const circle={id:'c',name:'円',shape:'circle',x:1,y:1,width:3,height:3,maskMode:'inside'};
  const out=applyGroups(im,[{steps:[step('grayscale',{method:'mean'})],rois:[circle]}]);
  // circle (centre 2.5,2.5, r 1.5) covers exactly the 2x2 block of 80s
  assert.equal(regionStats(out.domain).area,4);
  const m=measureBasic(out);
  assert.equal(m.count,4);
  assert.equal(m.mean,80);
  assert.equal(m.min,80);
  assert.equal(m.max,80); // white bbox corners / outside never counted
});

test('roiBounds: even circle/annulus boundary pixels are included',()=>{
  // Mask inclusion is d<=1 on integer pixel coordinates; roiBounds is
  // exclusive on right/bottom. Diameter-20 circle at (10,10): centre
  // (20,20), radius 10, mask is exactly 317 pixels including the
  // rightmost (30,20) and bottom (20,30) pixels.
  const im=grayRaster(Array.from({length:41},()=>Array(41).fill(100)));
  const circle={id:'c',name:'円',shape:'circle',x:10,y:10,width:20,height:20,maskMode:'inside'};
  assert.deepEqual(roiBounds(im,circle),{x0:10,y0:10,x1:31,y1:31});
  assert.equal(roiPixels(im,circle).length,317);
  assert.equal(measureBasic(im,circle).count,317);
  const annulus={...circle,shape:'annulus',innerRadius:0.5};
  assert.deepEqual(roiBounds(im,annulus),{x0:10,y0:10,x1:31,y1:31});
  assert.equal(measureBasic(im,annulus).count,248);
  // Smallest even circle: diameter 2 is a plus of 5 pixels.
  const small={id:'s',name:'小円',shape:'circle',x:0,y:0,width:2,height:2,maskMode:'inside'};
  assert.equal(measureBasic(im,small).count,5);
});

test('domain: multiple groups narrow by intersection, no revival',()=>{
  const im=grayRaster([[10,20,30,40,50,60]]);
  const out=applyGroups(im,[
    {steps:[step('invert')],rois:[rectRoi('P1',1,0,4,1)]}, // domain x=1..4
    {steps:[step('invert')],rois:[rectRoi('P2',3,0,3,1)]}, // wider right, domain x=3..4
  ]);
  assert.equal(regionStats(out.domain).area,2);
  const m=measureBasic(out);
  assert.equal(m.count,2); // x=5 (60) stays invalid despite P2 covering it
  assert.equal(m.mean,45); // x=3,4 inverted twice: 40,50
  assert.equal(m.min,40);
  assert.equal(m.max,50);
});

test('domain: auto-threshold histogram sees domain pixels only',()=>{
  // domain x=4,5 values 90,110; outside extremes would pull Otsu to 0
  const im=grayRaster([[0,0,0,0,90,110,255,255,255,255]]);
  const out=applyGroups(im,[
    {steps:[step('invert'),step('invert')],rois:[rectRoi('P',4,0,2,1)]}, // identity, sets domain
    {steps:[step('auto-threshold',{method:'OTSU',type:'THRESH_BINARY',maxval:255})]},
  ]);
  assert.equal(out.channels,1);
  assert.equal(out.data[4*4],0);   // 90 <= otsu([90,110])=90
  assert.equal(out.data[5*4],255); // 110 > 90
  const m=measureBasic(out);
  assert.equal(m.count,2);
  assert.equal(m.mean,127.5);
});

test('domain: blob/area/profile/geometry ignore outside foreground',()=>{
  const im=grayRaster([[0,0,0,0,0,0],[0,0,0,0,0,0],[0,0,0,0,0,0]]); // all dark
  const out=applyGroups(im,[{steps:[step('grayscale',{method:'mean'})],rois:[rectRoi('P',0,0,2,3)]}]);
  const blobsFound=extractR(out,{threshold:128,invert:true,minArea:1});
  assert.equal(blobsFound.length,1);
  assert.equal(blobsFound[0].area,6); // 2x3 domain only, not 18
  assert.equal(blobsFound[0].x,0);
  assert.equal(blobsFound[0].width,2);
  const {region}=extractA(out,{threshold:128,invert:true,minArea:1});
  assert.equal(regionStats(region).area,6);
  const prof=profileFn(out,undefined,'x');
  assert.deepEqual(prof.points.map(p=>p.pos),[0,1]); // no points outside domain
  const geo=geoSim({name:'幾何001',params:{shape:'bounding-rect',target:'all',thresholdMode:'fixed',threshold:128,foreground:'dark',minArea:1}},out);
  assert.equal(geo.count,1);
  assert.equal(geo.width,2);
  assert.equal(geo.height,3);
});

test('domain: 1ch input rejects color-dependent steps with reason',()=>{
  const im={width:2,height:1,data:new Uint8ClampedArray([200,30,30,255, 30,30,200,255])};
  const gray=[step('grayscale',{method:'mean'})];
  assert.throws(()=>applyPreprocess(im,[...gray,step('color-extract',{hue:0})]),/色抽出（color-extract）にはカラー画像が必要です/);
  assert.throws(()=>applyPreprocess(im,[...gray,step('channel-extract',{channel:'R'})]),/チャンネル抽出（channel-extract: R）にはカラー画像が必要です/);
  assert.throws(()=>applyPreprocess(im,[...gray,step('grayscale',{method:'R'})]),/グレースケール化（grayscale method=R）にはカラー画像が必要です/);
  assert.throws(()=>applyPreprocess(im,[...gray,step('grayscale',{method:'H'})]),/カラー画像が必要です/);
  assert.throws(()=>applyPreprocess(im,[...gray,step('grayscale',{method:'R-G'})]),/カラー画像が必要です/);
  // grayscale mean on 1ch stays allowed; R extraction on color works
  assert.equal(applyPreprocess(im,[...gray,step('grayscale',{method:'mean'})]).channels,1);
  assert.equal(applyPreprocess(im,[step('grayscale',{method:'R'})]).data[0],200);
  // same through groups (ROI group after a full-frame grayscale group)
  assert.throws(()=>applyGroups(im,[{steps:gray},{steps:[step('color-extract',{hue:0})],rois:[rectRoi('P',0,0,1,1)]}]),/カラー画像が必要です/);
});

test('domain: engine empty intersection is reasoned NG; gray accepts 3ch and 1ch',async()=>{
  const mkEngine=(inspectionType,preSteps,preRoi,measRoi)=>{
    const system=defSys();
    system.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:preSteps}];
    system.rois=[preRoi,measRoi];
    const job={id:'j',name:'ドメインジョブ',version:1,imageSave:'NG',finalJudgementExpression:'検査001.ok',variables:[],units:[
      {id:'c',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
      {id:'p',name:'前処理001',kind:'preprocess',captureBlockName:'撮像001',preprocessRefName:'前処理定義001',roiRefs:[preRoi.name],judgement:[]},
      {id:'i',name:'検査001',kind:'inspection',inspectionType,captureBlockName:'前処理001',roiRefs:[measRoi.name],params:{},judgement:[]},
    ]};
    return{system,job,engine:new ExecutionEngine(system,[job],{
      capture:async()=>({id:'f',sourceId:'src',width:4,height:1,timestamp:new Date().toISOString(),orientation:0,mirrored:false,
        raster:grayRaster([[0,100,200,255]])}),
    })};
  };
  // measurement ROI entirely outside the domain: reasoned NG
  {
    const {job,engine}=mkEngine('gray',[step('grayscale',{method:'mean'})],rectRoi('左',0,0,2,1),rectRoi('右',2,0,2,1));
    const r=await engine.run(job.id,true);
    const pre=r.units.find(u=>u.unitName==='前処理001');
    assert.equal(pre.outputs.domainArea,2);
    assert.equal(pre.outputs.channels,1);
    const ins=r.units.find(u=>u.unitName==='検査001');
    assert.equal(ins.judgement,'NG');
    assert.match(ins.error,/計測ROI「右」とドメイン（前処理ROI）の交差が空です/);
    assert.equal(r.judgement,'NG');
  }
  // overlapping measurement: only the intersection is measured
  {
    const {job,engine}=mkEngine('gray',[step('grayscale',{method:'mean'})],rectRoi('左',0,0,2,1),rectRoi('全体',0,0,4,1));
    const r=await engine.run(job.id,true);
    const ins=r.units.find(u=>u.unitName==='検査001');
    assert.equal(ins.judgement,'OK',ins.error);
    assert.equal(ins.outputs.count,2);
    assert.equal(ins.outputs.mean,50); // (0+100)/2, white 255 outside ignored
    assert.equal(ins.outputs.max,100);
    assert.equal(ins.outputs.meanR,50);
  }
  // gray after grayscale (1ch input): measured as-is, meanR/G/B = mean
  {
    const {job,engine}=mkEngine('gray',[step('grayscale',{method:'mean'})],rectRoi('全体',0,0,4,1),rectRoi('全体2',0,0,4,1));
    const r=await engine.run(job.id,true);
    const ins=r.units.find(u=>u.unitName==='検査001');
    assert.equal(ins.judgement,'OK',ins.error);
    assert.equal(ins.outputs.count,4);
    assert.equal(ins.outputs.mean,138.75); // (0+100+200+255)/4
    assert.equal(ins.outputs.meanR,ins.outputs.mean);
    assert.equal(ins.outputs.meanG,ins.outputs.mean);
    assert.equal(ins.outputs.meanB,ins.outputs.mean);
  }
  // gray on 3ch color input: meanR/G/B are the colour means
  {
    const system=defSys();
    system.rois=[rectRoi('全体',0,0,2,1)];
    const job={id:'j',name:'カラージョブ',version:1,imageSave:'NG',finalJudgementExpression:'検査001.ok',variables:[],units:[
      {id:'c',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
      {id:'i',name:'検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['全体'],params:{},judgement:[{output:'meanR',min:100}]},
    ]};
    const raster={width:2,height:1,data:new Uint8ClampedArray([255,0,0,255, 0,0,255,255])};
    const engine=new ExecutionEngine(system,[job],{
      capture:async()=>({id:'f',sourceId:'src',width:2,height:1,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster}),
    });
    const r=await engine.run(job.id,true);
    const ins=r.units.find(u=>u.unitName==='検査001');
    assert.equal(ins.judgement,'OK',ins.error);
    assert.equal(ins.outputs.meanR,127.5);
    assert.equal(ins.outputs.meanG,0);
    assert.equal(ins.outputs.meanB,127.5);
    assert.equal(ins.outputs.mean,85); // per-pixel channel mean: (85+85)/2
  }
});

test('area-color removed: legacy jobs migrate to gray with a visible record',()=>{
  const {migrateAreaColorToGray,migrateLegacyNames}=require('../.test-build/defaults.js');
  const {INSPECTION_TYPES}=require('../.test-build/unitCatalog.js');
  assert.ok(!INSPECTION_TYPES.some(t=>t.inspectionType==='area-color'));
  const system=defSys();
  const job={id:'j',name:'旧ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'色検査001.ok',variables:[],units:[
    {id:'c',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
    {id:'i',name:'色検査001',kind:'inspection',inspectionType:'area-color',captureBlockName:'撮像001',roiRefs:['ROI002'],params:{},judgement:[{output:'meanR',min:200}]},
    {id:'sw',name:'分岐001',kind:'switch',params:{},cases:[{condition:'色検査001.ok',units:[
      {id:'i2',name:'色検査002',kind:'inspection',inspectionType:'area-color',captureBlockName:'撮像001',roiRefs:['ROI002'],params:{},judgement:[]},
    ]}]},
  ]};
  // validator: warning, not error; judgement outputs checked against gray
  const vr=validateJob(job,{system,jobs:[job]});
  assert.deepEqual(vr.errors,[]);
  assert.ok(vr.warnings.some(w=>w.code==='legacy-inspection-type'&&/gray/.test(w.message)));
  const vp=validatePackage(makePackage('job',job),{system,jobs:[]});
  assert.deepEqual(vp.errors,[]);
  assert.ok(vp.warnings.some(w=>w.code==='legacy-inspection-type'));
  // migration converts (nested included), reports, does not mutate input
  const m=migrateAreaColorToGray(system,[job]);
  assert.deepEqual(m.converted,[{jobName:'旧ジョブ',unitName:'色検査001'},{jobName:'旧ジョブ',unitName:'色検査002'}]);
  assert.equal(m.jobs[0].units[1].inspectionType,'gray');
  assert.equal(m.jobs[0].units[2].cases[0].units[0].inspectionType,'gray');
  assert.equal(job.units[1].inspectionType,'area-color');
  // idempotent; load-path migration converts too; export writes gray
  assert.deepEqual(migrateAreaColorToGray(m.system,m.jobs).converted,[]);
  const loaded=migrateLegacyNames(system,[job]);
  assert.ok(!JSON.stringify(loaded.jobs).includes('area-color'));
  const exported=JSON.parse(new TextDecoder().decode(exportPackage(makePackage('job',m.jobs[0]))));
  assert.equal(exported.payload.units[1].inspectionType,'gray');
  assert.ok(!JSON.stringify(exported).includes('area-color'));
});

test('domain: median ksize>5 grayscales in both paths; overlapping ROIs use group-input snapshot',()=>{
  const {applyPreprocess:ap,applyPreprocessGroups:apg,measureBasic:mb}=require('../.test-build/image.js');
  const {channelsFromSteps}=require('../.test-build/domain.js');
  const mk=(w,h,fn)=>{const data=new Uint8ClampedArray(w*h*4);for(let y=0;y<h;y++)for(let x=0;x<w;x++){const i=(y*w+x)*4;const[r,g,b]=fn(x,y);data[i]=r;data[i+1]=g;data[i+2]=b;data[i+3]=255}return{width:w,height:h,data}};
  // median k=7 (>5): 1-channel, channels tracked; k=3 stays color
  const im=mk(9,9,(x,y)=>x===4&&y===4?[255,0,0]:[90,90,90]);
  const big=ap(im,[{id:'m',type:'median',params:{ksize:7}}]);
  assert.equal(big.channels,1);
  assert.equal(channelsFromSteps([{id:'m',type:'median',params:{ksize:7}}]),1);
  assert.equal(channelsFromSteps([{id:'m',type:'median',params:{ksize:3}}]),3);
  const small=ap(im,[{id:'m',type:'median',params:{ksize:3}}]);
  assert.equal(small.channels,3);
  // overlapping ROIs, grayscale step: second ROI must see original color
  // (snapshot), not the first ROI's gray. ROI A x=0..3, ROI B x=2..5 on a
  // red field: grayscale mean = 85 everywhere in union; count = 5*2.
  const red=mk(6,2,()=>[255,0,0]);
  const roiA={id:'a',name:'A',shape:'rect',x:0,y:0,width:3,height:2,maskMode:'inside'};
  const roiB={id:'b',name:'B',shape:'rect',x:2,y:0,width:3,height:2,maskMode:'inside'};
  const out=apg(red,[{steps:[{id:'g',type:'grayscale',params:{method:'R'}}],rois:[roiA,roiB]}]);
  const m=mb(out);
  assert.equal(m.count,10);
  assert.equal(m.mean,255); // R extraction from original red in both ROIs
  assert.equal(out.channels,1);
});

// --- Overlay + ML Kit outputs (JS 2026-12-23.4) ---
const {buildOverlay,coalesceRuns,formatOutputsSummary,withScalarSummaries}=require('../.test-build/overlay.js');
test('overlay: object detection mock gives rect+label, labels/detections outputs, expression refs',async()=>{
  const det={id:'u2',name:'物体検出001',kind:'inspection',inspectionType:'object-mlkit',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{},judgement:[{output:'count',min:1}]};
  const hooks={inspectNative:async(u)=>u.inspectionType==='object-mlkit'
    ?{count:2,labels:['Food',''],detections:[
      {label:'Food',score:0.92,x:0,y:0,width:2,height:1},
      {label:'',score:0,x:2,y:1,width:1,height:1}]}
    :null};
  const r=await auditRun([auditCap,det],
    '物体検出001.detections[0].label = "Food" and len(物体検出001.detections) = 2 and 物体検出001.labels[0] = "Food"',false,hooks);
  assert.equal(r.judgement,'OK',JSON.stringify(r.units.map(u=>u.outputs)));
  const u=r.units[1];
  assert.equal(u.outputs.labelsText,'Food');
  assert.equal(u.outputs.detectionsText,'Food:0.92;(無名):0');
  const rects=u.overlay.filter(i=>i.kind==='rect');
  // ROI frame + 2 detection rects
  assert.equal(rects.length,3);
  assert.ok(rects.some(i=>i.label==='Food 0.92'&&i.x===0&&i.width===2));
  assert.ok(rects.some(i=>i.label==='物体 0'));
  assert.equal(u.overlayFrame.width,4);
  // log round-trip: overlay is plain JSON data
  const revived=JSON.parse(JSON.stringify(r));
  assert.deepEqual(revived.units[1].overlay,u.overlay);
  // CSV carries scalar summaries, not the detections array
  const csv=runsToCsv([r]);
  assert.match(csv,/物体検出001\.labelsText/);
  assert.match(csv,/Food:0\.92/);
});
test('overlay: blob region and gray ROI frame from simulation path',async()=>{
  const blob={id:'u2',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{threshold:128}};
  const gray={id:'u3',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['ROI右半分'],params:{}};
  const r=await auditRun([auditCap,blob,gray],'true',true);
  const region=r.units[1].overlay.find(i=>i.kind==='region');
  assert.ok(region,'blob overlay has region item');
  assert.equal(region.area,4);
  assert.ok(Array.isArray(region.runs)&&region.runs.length>=3);
  assert.match(region.label,/面積 4/);
  const frame=r.units[2].overlay.find(i=>i.kind==='rect');
  assert.ok(frame&&/mean=255/.test(frame.label),JSON.stringify(r.units[2].overlay));
});
test('overlay: face/barcode/pose/ocr drawings from native outputs',()=>{
  const base={outputs:{},judgement:'OK',rois:[],frameWidth:100,frameHeight:100};
  const mk=(inspectionType,outputs)=>buildOverlay({...base,unit:{id:'u',name:'x',kind:'inspection',inspectionType},outputs}).items;
  assert.ok(mk('face',{count:1,faces:[{x:1,y:2,width:10,height:10}]}).some(i=>i.kind==='rect'&&i.label==='顔'));
  assert.ok(mk('barcode',{count:1,values:['490'],codes:[{value:'490',format:32,x:1,y:2,width:30,height:10}]})
    .some(i=>i.kind==='rect'&&i.label==='490'));
  const pose=mk('pose-mlkit',{count:2,landmarks:[
    {type:11,name:'leftShoulder',x:10,y:10,z:0,likelihood:1},
    {type:12,name:'rightShoulder',x:30,y:10,z:0,likelihood:1}]});
  assert.equal(pose.filter(i=>i.kind==='point').length,2);
  assert.equal(pose.filter(i=>i.kind==='line').length,1);
  assert.ok(mk('ocr',{text:'123',count:1,blocks:[{text:'123',x:0,y:0,width:20,height:8}]})
    .some(i=>i.kind==='rect'&&i.label==='123'));
  const onnx=mk('onnx-detection',{count:1,detections:[{label:'OK',score:0.5,x:5,y:5,width:10,height:10}]});
  assert.ok(onnx.some(i=>i.kind==='rect'&&i.label==='OK 0.5'));
});
test('overlay: caps keep 1000 detections / thousands of blobs bounded',async()=>{
  const many=Array.from({length:1000},(_,i)=>({label:'Food',score:0.5,x:i,y:i,width:5,height:5}));
  const det={id:'u2',name:'物体検出001',kind:'inspection',inspectionType:'object-mlkit',captureBlockName:'撮像001',roiRefs:['ROI左半分'],params:{}};
  const hooks={inspectNative:async()=>({count:1000,labels:many.map(d=>d.label),detections:many})};
  const r=await auditRun([auditCap,det],'物体検出001.count = 1000',false,hooks);
  const u=r.units[1];
  assert.equal(u.outputs.detections.length,1000);
  assert.ok(u.overlay.length<=500,`overlay items ${u.overlay.length}`);
  assert.ok(u.overlayTruncated>0);
  const lines=formatOutputsSummary(u.outputs);
  assert.ok(lines.length<=13);
  assert.ok(lines.some(l=>/detections: 1000件/.test(l)));
});
test('overlay: coalesceRuns merges rows and respects budget; old log without overlay is safe',()=>{
  const runs=[0,2,5, 1,2,5, 2,2,5, 3,0,1];
  assert.deepEqual(coalesceRuns(runs,100),[
    {x:2,y:0,width:3,height:3},{x:0,y:3,width:1,height:1}]);
  assert.equal(coalesceRuns(runs,1).length,1);
  assert.deepEqual(coalesceRuns(undefined,10),[]);
  // pre-overlay log shape: no overlay fields anywhere
  const old={runId:'r',jobId:'j',jobName:'旧',judgement:'OK',startedAt:'2026-12-22T00:00:00',finishedAt:'2026-12-22T00:00:01',
    simulation:false,frames:[],variables:{},
    units:[{unitId:'u',unitName:'物体検出001',judgement:'OK',outputs:{count:1,判定:'OK'},startedAt:'',finishedAt:''}]};
  assert.match(runsToCsv([old]),/物体検出001\.count/);
  assert.deepEqual(formatOutputsSummary(old.units[0].outputs),['count: 1']);
  assert.deepEqual(withScalarSummaries({labels:['A',''],values:['x']}),
    {labels:['A',''],values:['x'],labelsText:'A',valuesText:'x'});
});

// ---------------------------------------------------------------------
// Profile ROI shapes (2026-12-24): rect / rotated-rect / line /
// polyline only. Direction choice exists for rect only; rotated-rect
// always projects along its width axis (angle direction); line and
// polyline sample along the line. Other shapes are reasoned errors.
const {roiToRegion:roiToRegionFn,regionStats:regionStatsFn}=require('../.test-build/region.js');
const stepImage=(w,h,fn)=>{const rows=[];for(let y=0;y<h;y++){const row=[];for(let x=0;x<w;x++)row.push(fn(x,y)?255:0);rows.push(row)}return grayRaster(rows)};

test('profile: rotated-rect projects along width axis, local coordinates',()=>{
  // Edge perpendicular to the 45-degree width axis through the centre.
  const im=stepImage(100,100,(x,y)=>x+y>=100);
  const roi={id:'r',name:'回転矩形',shape:'rotated-rect',x:20,y:40,width:60,height:20,angle:45,maskMode:'inside'};
  const p=profileFn(im,roi,'x');
  assert.ok(Math.abs(p.edgePosition-30)<=2,`edgePosition=${p.edgePosition}`);
  assert.equal(p.points[0].pos,0);
  assert.ok(p.points[p.points.length-1].pos<=59);
  assert.equal(p.peak.value,255); assert.equal(p.valley.value,0);
  // direction is ignored for rotated-rect: 'y' gives the same profile.
  const py=profileFn(im,roi,'y');
  assert.equal(py.edgePosition,p.edgePosition);
  assert.deepEqual(py.points,p.points);
});

test('profile: rect direction y uses local coordinates',()=>{
  const im=stepImage(100,100,(x,y)=>y>=40);
  const roi=rectRoi('矩形',10,20,30,40);
  const p=profileFn(im,roi,'y');
  assert.ok(Math.abs(p.edgePosition-20)<=1,`edgePosition=${p.edgePosition}`);
  assert.equal(p.points[0].pos,0);
});

test('profile: circle / free / outside-mask ROI are reasoned errors',()=>{
  const im=stepImage(20,20,()=>true);
  const circle={id:'c',name:'円ROI',shape:'circle',x:0,y:0,width:20,height:20,maskMode:'inside'};
  assert.throws(()=>profileFn(im,circle,'x'),/投影軸が定義できません/);
  const free={id:'f',name:'フリーハンド',shape:'free',x:0,y:0,width:20,height:20,points:[{x:2,y:2},{x:18,y:2},{x:18,y:18}],maskMode:'inside'};
  assert.throws(()=>profileFn(im,free,'x'),/フリーハンド/);
  const outside={...rectRoi('外側',0,0,10,10),maskMode:'outside'};
  assert.throws(()=>profileFn(im,outside,'x'),/マスク外側/);
});

test('polyline ROI: open line band pixel test and region conversion',()=>{
  const roi={id:'pl',name:'フリーライン',shape:'polyline',x:10,y:10,width:40,height:40,
    points:[{x:10,y:10},{x:50,y:10},{x:50,y:50}],lineWidth:6,maskMode:'inside'};
  assert.equal(pointInRoi(30,12,roi),true);   // within 3px of first segment
  assert.equal(pointInRoi(30,20,roi),false);  // inside the L, but off the line
  assert.equal(pointInRoi(52,30,roi),true);   // second segment
  assert.equal(pointInRoi(10,50,roi),false);  // open: no closing segment
  assert.equal(pointInRoi(30,30,roi),false);
  const region=roiToRegionFn(roi,100,100);
  assert.ok(regionStatsFn(region).area>300,`area=${regionStatsFn(region).area}`);
  // Ordinary inspection over the band: white only near the line.
  const im=stepImage(100,100,(x,y)=>Math.abs(y-10)<=3&&x>=10&&x<=50);
  const m=measureBasic(im,roi);
  assert.ok(m.count>300&&m.mean>100,`count=${m.count} mean=${m.mean}`);
});

test('profile: polyline samples along cumulative distance',()=>{
  // White below y=50; the L line crosses it 40px into the second
  // segment, i.e. at cumulative distance 80+40=120.
  const im=stepImage(100,100,(x,y)=>y>=50);
  const roi={id:'pl',name:'フリーライン',shape:'polyline',x:10,y:10,width:80,height:80,
    points:[{x:10,y:10},{x:90,y:10},{x:90,y:90}],lineWidth:4,maskMode:'inside'};
  const p=profileFn(im,roi,'x');
  assert.ok(Math.abs(p.edgePosition-120)<=3,`edgePosition=${p.edgePosition}`);
  assert.equal(p.points[0].pos,0);
  assert.ok(p.points[p.points.length-1].pos>=155);
  // Straight line ROI behaves the same way.
  const line={id:'ln',name:'直線',shape:'line',x:10,y:50,width:80,height:0,
    points:[{x:10,y:50},{x:90,y:50}],lineWidth:4,maskMode:'inside'};
  const im2=stepImage(100,100,(x)=>x>=50);
  const p2=profileFn(im2,line,'y');
  assert.ok(Math.abs(p2.edgePosition-40)<=2,`edgePosition=${p2.edgePosition}`);
});

test('validation: profile ROI shape checked at import; polyline system ROI valid',()=>{
  const system=defSys();
  system.rois.push({id:'roi-circle',name:'円ROI',shape:'circle',x:0,y:0,width:100,height:100,maskMode:'inside'});
  system.rois.push({id:'roi-poly',name:'フリーラインROI',shape:'polyline',x:10,y:10,width:80,height:0,
    points:[{x:10,y:10},{x:90,y:10}],lineWidth:6,maskMode:'inside'});
  const mkJob=(roiRef)=>{const job=defJob();job.units=[
    {id:'u1',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
    {id:'u2',name:'プロファイル001',kind:'inspection',inspectionType:'profile',captureBlockName:'撮像001',roiRefs:[roiRef],params:{direction:'x'}}];
    job.finalJudgementExpression='プロファイル001.判定 = OK';return job};
  const bad=validateJob(mkJob('円ROI'),{system,jobs:[]});
  assert.ok(bad.errors.some(e=>e.code==='profile-roi-shape'),JSON.stringify(bad.errors));
  const good=validateJob(mkJob('フリーラインROI'),{system,jobs:[]});
  assert.deepEqual(good.errors,[],JSON.stringify(good.errors));
  const sysResult=validatePackage({format:'handygazepix',schemaVersion:2,kind:'system',payload:system});
  assert.deepEqual(sysResult.errors,[],JSON.stringify(sysResult.errors));
});

test('overlay: profile edge line converted from local coordinates',()=>{
  const roi={id:'r',name:'回転矩形',shape:'rotated-rect',x:20,y:40,width:60,height:20,angle:45,maskMode:'inside'};
  const items=buildOverlay({unit:{id:'u',name:'プロファイル001',kind:'inspection',inspectionType:'profile',params:{direction:'y'}},
    outputs:{edgePosition:30},judgement:'OK',rois:[roi],frameWidth:100,frameHeight:100}).items;
  const edge=items.find(i=>i.kind==='line'&&/edge=30/.test(i.label??''));
  assert.ok(edge,JSON.stringify(items));
  // Edge at local u=30 is the rectangle centre line: midpoint = centre.
  assert.ok(Math.abs((edge.x1+edge.x2)/2-50)<0.01&&Math.abs((edge.y1+edge.y2)/2-50)<0.01,JSON.stringify(edge));
  const poly={id:'pl',name:'フリーライン',shape:'polyline',x:10,y:10,width:80,height:80,
    points:[{x:10,y:10},{x:90,y:10},{x:90,y:90}],lineWidth:4,maskMode:'inside'};
  const items2=buildOverlay({unit:{id:'u',name:'プロファイル001',kind:'inspection',inspectionType:'profile',params:{}},
    outputs:{edgePosition:120},judgement:'OK',rois:[poly],frameWidth:100,frameHeight:100}).items;
  const edge2=items2.find(i=>i.kind==='line'&&/edge=120/.test(i.label??''));
  assert.ok(edge2,JSON.stringify(items2));
  assert.ok(Math.abs((edge2.x1+edge2.x2)/2-90)<0.01&&Math.abs((edge2.y1+edge2.y2)/2-50)<0.01,JSON.stringify(edge2));
  // ROI frame draws every polyline segment.
  assert.ok(items2.filter(i=>i.kind==='line').length>=3);
});

test('profile graph: decimation keeps peaks, edge marker fraction',()=>{
  const {decimateProfile,profileGraphsFromOutputs}=require('../.test-build/profile.js');
  const points=Array.from({length:5000},(_,i)=>({pos:i,value:i===2500?255:i===4000?0:128}));
  const dec=decimateProfile(points,240);
  assert.ok(dec.length<=242,`decimated=${dec.length}`);
  assert.ok(dec.some(p=>p.value===255&&p.pos===2500),'peak survives decimation');
  assert.ok(dec.some(p=>p.value===0&&p.pos===4000),'valley survives decimation');
  assert.equal(dec[0].pos,0); assert.equal(dec[dec.length-1].pos,4999);
  const graphs=profileGraphsFromOutputs({profile:points,edgePosition:2500,peak:255,valley:0});
  assert.equal(graphs.length,1);
  assert.equal(graphs[0].pointCount,5000);
  assert.ok(Math.abs(graphs[0].edgeFraction-2500/4999)<1e-9);
  assert.equal(graphs[0].peak.pos,2500);
  assert.equal(graphs[0].valley.pos,4000);
  // multi-ROI prefixed outputs, identical plain copy drawn once
  const multi=profileGraphsFromOutputs({
    profile:points.slice(0,10),edgePosition:5,
    'ROI左.profile':points.slice(0,10),'ROI左.edgePosition':5,
    'ROI右.profile':points.slice(100,120),'ROI右.edgePosition':110,
  });
  assert.equal(multi.length,2);
  assert.equal(multi[1].label,'ROI右');
  assert.ok(Math.abs(multi[1].edgeFraction-10/19)<1e-9);
  // non-profile outputs and old logs: no graph, no crash
  assert.deepEqual(profileGraphsFromOutputs({count:3,mean:10}),[]);
  assert.deepEqual(profileGraphsFromOutputs({profile:'x'}),[]);
});

test('mlkit mask: plan bounds, restriction, preprocess detection',()=>{
  const {planMlkitInput}=require('../.test-build/mlkitMask.js');
  const frame={id:'f',sourceId:'s',uri:'file:///x.jpg',width:640,height:480,timestamp:'',orientation:0,mirrored:false};
  const roi=(name,x,y,width,height,shape='rect')=>({id:name,name,shape,x,y,width,height,maskMode:'inside'});
  // full-frame ROI, no preprocess: raw file goes to ML Kit unchanged
  const full=planMlkitInput({rois:[roi('全画面',0,0,9999,9999)]},frame);
  assert.equal(full.restricted,false); assert.equal(full.needsProcessing,false);
  assert.deepEqual(full.bounds,{x0:0,y0:0,x1:640,y1:480});
  // half ROI: crop bounds are the mask bounding rectangle
  const left=planMlkitInput({rois:[roi('左',0,0,320,480)]},frame);
  assert.equal(left.restricted,true); assert.equal(left.needsProcessing,true);
  assert.deepEqual(left.bounds,{x0:0,y0:0,x1:320,y1:480});
  // circle ROI: bounds are the circle bbox, mask is the disc
  const circle=planMlkitInput({rois:[roi('円',220,140,200,200,'circle')]},frame);
  assert.deepEqual(circle.bounds,{x0:220,y0:140,x1:421,y1:341}); // boundary pixels included
  assert.equal(circle.restricted,true);
  // preprocess steps alone (full ROI) still need processing
  const pre=planMlkitInput({rois:[roi('全画面',0,0,9999,9999)],
    preprocessGroups:[{steps:[{id:'s',type:'invert',params:{}}]}]},frame);
  assert.equal(pre.restricted,false); assert.equal(pre.hasPreprocess,true);
  assert.equal(pre.needsProcessing,true);
  // preprocess ROI restricts the domain even with a full measurement ROI
  const dom=planMlkitInput({rois:[roi('全画面',0,0,9999,9999)],
    preprocessGroups:[{steps:[{id:'s',type:'invert',params:{}}],rois:[roi('P',100,50,200,100)]}]},frame);
  assert.equal(dom.restricted,true);
  assert.deepEqual(dom.bounds,{x0:100,y0:50,x1:300,y1:150});
  // empty intersection is a reasoned error, never full-frame
  assert.throws(()=>planMlkitInput({rois:[roi('外',1000,1000,10,10)]},frame),/交差が空/);
});

test('mlkit mask: coordinates translated back, outside-mask results dropped',()=>{
  const {planMlkitInput,localizeMlkitResult}=require('../.test-build/mlkitMask.js');
  const frame={id:'f',sourceId:'s',uri:'file:///x.jpg',width:640,height:480,timestamp:'',orientation:0,mirrored:false};
  const roi={id:'下',name:'下半分',shape:'rect',x:0,y:240,width:640,height:240,maskMode:'inside'};
  const plan=planMlkitInput({rois:[roi]},frame);
  // OCR on the crop (offset y=240): one block inside, one whose center
  // lands above the ROI after translation (darkened area) -> dropped,
  // text rebuilt without it.
  const ocr=localizeMlkitResult('ocr',{
    text:'XYZ 2026\nABC-987',count:2,
    blocks:[{text:'XYZ 2026',x:70,y:20,width:300,height:80},
            {text:'ABC-987',x:70,y:-220,width:300,height:80}],
  },plan,plan.bounds.x0,plan.bounds.y0);
  assert.equal(ocr.count,1);
  assert.equal(ocr.text,'XYZ 2026');
  assert.deepEqual(ocr.blocks,[{text:'XYZ 2026',x:70,y:260,width:300,height:80}]);
  // barcode: unlocated code (0x0) is kept unshifted, located code shifts
  const bar=localizeMlkitResult('barcode',{
    count:2,values:['A','B'],
    codes:[{value:'A',format:1,x:10,y:10,width:100,height:50},
           {value:'B',format:1,x:0,y:0,width:0,height:0}],
  },plan,0,240);
  assert.equal(bar.count,2);
  assert.equal(bar.codes[0].y,250);
  assert.deepEqual([bar.codes[1].x,bar.codes[1].y],[0,0]);
  // object/face centers outside the mask are dropped, labels rebuilt
  const obj=localizeMlkitResult('object-mlkit',{
    count:2,labels:['cup','chair'],
    detections:[{label:'cup',score:0.9,x:100,y:100,width:50,height:50},
                {label:'chair',score:0.8,x:100,y:-300,width:50,height:50}],
  },plan,0,240);
  assert.equal(obj.count,1); assert.deepEqual(obj.labels,['cup']);
  assert.equal(obj.detections[0].y,340);
  const face=localizeMlkitResult('face',{count:1,faces:[{x:10,y:10,width:40,height:40}]},plan,0,240);
  assert.equal(face.faces[0].y,250);
  // pose landmarks: translated only, never dropped
  const pose=localizeMlkitResult('pose-mlkit',{
    count:2,landmarks:[{type:0,name:'nose',x:320,y:10,z:0,likelihood:1},
                       {type:27,name:'leftAnkle',x:300,y:-100,z:0,likelihood:1}],
  },plan,0,240);
  assert.equal(pose.landmarks.length,2);
  assert.equal(pose.landmarks[0].y,250);
  assert.equal(pose.landmarks[1].y,140);
  // unrestricted plan: nothing dropped, ML Kit text preserved as-is
  const fullPlan=planMlkitInput({rois:[{id:'全',name:'全画面',shape:'rect',x:0,y:0,width:9999,height:9999,maskMode:'inside'}]},frame);
  const ocrFull=localizeMlkitResult('ocr',{
    text:'ABC-987\nXYZ 2026',count:2,
    blocks:[{text:'ABC-987',x:70,y:60,width:300,height:80},
            {text:'XYZ 2026',x:70,y:260,width:300,height:80}],
  },fullPlan,0,0);
  assert.equal(ocrFull.count,2);
  assert.equal(ocrFull.text,'ABC-987\nXYZ 2026');
});

// ---------------------------------------------------------------------
// Mask audit (2026-12-24): every block sees measurement ROI ∩ domain.
// Outside-mask pixels must not influence results; native-only blocks
// are covered through their pure plan/filter functions here and on
// device through HandyGazePix_Test mask cases.

test('mask audit: preprocess neighbourhood steps never read outside-domain pixels',()=>{
  // Blur inside a left-half domain: changing the outside (right) raw
  // values must not change any valid pixel. Before the fix the blur
  // kernel read raw invalid pixels across the domain boundary.
  const mk=(outside)=>grayRaster([[100,100,100,100,outside,outside,outside,outside]]);
  const groups=[{steps:[step('invert'),step('invert')],rois:[rectRoi('P',0,0,4,1)]},
                {steps:[step('blur',{ksize_x:5,ksize_y:1})]}];
  const a=applyGroups(mk(0),groups);
  const b=applyGroups(mk(255),groups);
  for(let x=0;x<4;x++)assert.equal(a.data[x*4],b.data[x*4],`x=${x}`);
  // Same for a non-rect ROI group: circle bbox corners are outside
  // the mask; their raw values must not enter the blur inside.
  const circle={id:'c',name:'円',shape:'circle',x:1,y:1,width:3,height:3,maskMode:'inside'};
  const mkC=(corner)=>{
    const rows=Array.from({length:5},()=>Array(5).fill(corner));
    rows[2][2]=rows[2][3]=rows[3][2]=rows[3][3]=80;
    return grayRaster(rows);
  };
  const g2=[{steps:[step('blur',{ksize_x:3,ksize_y:3})],rois:[circle]}];
  const ca=applyGroups(mkC(0),g2), cb=applyGroups(mkC(255),g2);
  for(const[x,y]of[[2,2],[3,2],[2,3],[3,3]])
    assert.equal(ca.data[(y*5+x)*4],cb.data[(y*5+x)*4],`${x},${y}`);
  // Median / morphology / edge steps likewise (value-independence).
  for(const st of [step('median',{ksize:3}),
                   step('morphology',{operation:'MORPH_ERODE',ksize_x:3,ksize_y:3,iterations:1}),
                   step('min-filter',{ksize_x:3,ksize_y:3}),
                   step('edge',{threshold1:0,threshold2:0})]){
    const ga=[{steps:[step('invert'),step('invert')],rois:[rectRoi('P',0,0,2,3)]},{steps:[st]}];
    const imA=grayRaster([[50,50,0,0],[50,50,0,0],[50,50,0,0]]);
    const imB=grayRaster([[50,50,255,255],[50,50,255,255],[50,50,255,255]]);
    const oa=applyGroups(imA,ga), ob=applyGroups(imB,ga);
    for(let y=0;y<3;y++)for(let x=0;x<2;x++)
      assert.equal(oa.data[(y*4+x)*4],ob.data[(y*4+x)*4],`${st.type} ${x},${y}`);
  }
});

test('mask audit: geometry laplacian ignores outside-mask neighbours',()=>{
  // Valid left half is flat 100; outside right half differs wildly.
  // Laplacian inside must not see the boundary step from raw outside
  // pixels (blank 0 is value-independent: same result either way).
  const unit={name:'幾何001',params:{shape:'bounding-rect',target:'all',thresholdMode:'fixed',threshold:10,foreground:'light',edgeMode:'laplacian',minArea:1}};
  const mk=(outside)=>applyGroups(
    grayRaster(Array.from({length:5},()=>[100,100,100,outside,outside,outside])),
    [{steps:[step('invert'),step('invert')],rois:[rectRoi('P',0,0,3,5)]}]);
  const a=geoSim(unit,mk(0));
  const b=geoSim(unit,mk(255));
  assert.deepEqual(
    {count:a.count,x:a.x,y:a.y,width:a.width,height:a.height},
    {count:b.count,x:b.x,y:b.y,width:b.width,height:b.height});
});

test('mask audit: mask-op is restricted by the input image domain',async()=>{
  const defSys2=()=>{const s=defaultSystem();return s};
  const run=async(op,extra={})=>{
    const system=defSys2();
    system.preprocessDefs=[{id:'pd',name:'前処理定義001',steps:[step('invert')]}];
    system.rois=[rectRoi('左',0,0,2,2),rectRoi('全体',0,0,4,2)];
    const job={id:'j',name:'マスクジョブ',version:1,imageSave:'NG',
      finalJudgementExpression:'マスク001.ok',variables:[],units:[
      {id:'c',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
      {id:'p',name:'前処理001',kind:'preprocess',captureBlockName:'撮像001',preprocessRefName:'前処理定義001',roiRefs:['左'],judgement:[]},
      {id:'m',name:'マスク001',kind:'mask-op',captureBlockName:'前処理001',
       params:{operation:op,...extra},roiRefs:['全体'],judgement:[]},
    ]};
    const engine=new ExecutionEngine(system,[job],{
      capture:async()=>({id:'f',sourceId:'src',width:4,height:2,timestamp:new Date().toISOString(),orientation:0,mirrored:false,
        raster:grayRaster([[0,0,0,0],[0,0,0,0]])}),
    });
    const r=await engine.run(job.id,true);
    return r.units.find(u=>u.unitName==='マスク001');
  };
  // union of the full-frame ROI, restricted to the left-half domain
  const uni=await run('union');
  assert.equal(uni.judgement,'OK',uni.error);
  assert.equal(uni.outputs.area,4); // 2x2 domain, not 4x2
  // complement: domain \ full = empty; never the outside-domain area
  const comp=await run('complement');
  assert.equal(comp.outputs.area,0);
  // dilation cannot grow the mask outside the domain
  const dil=await run('dilation',{radius:3});
  assert.equal(dil.outputs.area,4);
  // connection splits at the domain boundary: full ROI restricted to
  // the left half stays one component of area 4
  const con=await run('connection');
  assert.equal(con.outputs.count,1);
  assert.equal(con.outputs.area,4);
});

test('mask audit: mask-op with a missing input block is a reasoned NG',async()=>{
  const system=defaultSystem();
  system.rois=[rectRoi('全体',0,0,4,2)];
  const job={id:'j',name:'マスクジョブ',version:1,imageSave:'NG',
    finalJudgementExpression:'マスク001.ok',variables:[],units:[
    {id:'c',name:'撮像001',kind:'capture',captureUnitName:system.captureUnits[0].name},
    {id:'m',name:'マスク001',kind:'mask-op',captureBlockName:'無いブロック',
     params:{operation:'union'},roiRefs:['全体'],judgement:[]},
  ]};
  const engine=new ExecutionEngine(system,[job],{
    capture:async()=>({id:'f',sourceId:'src',width:4,height:2,timestamp:new Date().toISOString(),orientation:0,mirrored:false,
      raster:grayRaster([[0,0,0,0],[0,0,0,0]])}),
  });
  const r=await engine.run(job.id,true);
  const m=r.units.find(u=>u.unitName==='マスク001');
  assert.equal(m.judgement,'NG');
  assert.match(m.error,/入力画像ブロック「無いブロック」の画像がありません/);
});

test('mask audit: ONNX plan/filter drop outside-mask results, rescale ratios',()=>{
  const {planMaskInput,filterOnnxResult,pointInPlanMask}=require('../.test-build/mlkitMask.js');
  const frame={id:'f',sourceId:'s',uri:'file:///x.jpg',width:640,height:480,timestamp:'',orientation:0,mirrored:false};
  const circle={id:'円',name:'円',shape:'circle',x:220,y:140,width:200,height:200,maskMode:'inside'};
  const plan=planMaskInput({rois:[circle]},frame);
  assert.equal(plan.restricted,true);
  assert.ok(plan.area<201*201); // disc, not its bounding box
  assert.equal(pointInPlanMask(plan,320,240),true);  // centre
  assert.equal(pointInPlanMask(plan,225,145),false); // bbox corner
  // detection: centre in the bbox corner (outside mask) is dropped
  const det=filterOnnxResult('onnx-detection',{
    count:2,bestScore:0.9,bestLabel:'corner',
    detections:[{label:'corner',score:0.9,x:220,y:140,width:20,height:20},
                {label:'centre',score:0.8,x:300,y:220,width:40,height:40}],
  },plan);
  assert.equal(det.count,1);
  assert.equal(det.bestLabel,'centre');
  assert.equal(det.bestScore,0.8);
  // segmentation: centroid outside dropped; ratio rescaled to mask area
  const seg=filterOnnxResult('onnx-segmentation',{
    count:2,bestLabel:'corner',bestScore:0.5,maskAreaRatio:0.5,centroidX:230,centroidY:150,
    segments:[{label:'corner',score:0.5,maskAreaRatio:0.5,centroidX:230,centroidY:150},
              {label:'centre',score:0.25,maskAreaRatio:0.25,centroidX:320,centroidY:240}],
  },plan);
  assert.equal(seg.count,1);
  assert.equal(seg.bestLabel,'centre');
  const cropArea=(plan.bounds.x1-plan.bounds.x0)*(plan.bounds.y1-plan.bounds.y0);
  assert.ok(Math.abs(seg.maskAreaRatio-Math.min(1,0.25*cropArea/plan.area))<1e-9);
  assert.equal(seg.centroidX,320);
  // classification: no location, unchanged
  const cls=filterOnnxResult('onnx-classification',{label:'a',score:0.9,index:0,topK:[]},plan);
  assert.equal(cls.label,'a');
  // unrestricted plan: nothing filtered
  const full=planMaskInput({rois:[rectRoi('全',0,0,9999,9999)]},frame);
  const detFull=filterOnnxResult('onnx-detection',{
    count:1,bestScore:0.9,bestLabel:'corner',
    detections:[{label:'corner',score:0.9,x:0,y:0,width:20,height:20}],
  },full);
  assert.equal(detFull.count,1);
});

test('mask audit: matching centre outside mask is not found (plan level)',()=>{
  const {planMaskInput,pointInPlanMask}=require('../.test-build/mlkitMask.js');
  const frame={id:'f',sourceId:'s',uri:'file:///x.jpg',width:640,height:480,timestamp:'',orientation:0,mirrored:false};
  // domain (preprocess ROI left half) cuts a full-frame measurement ROI
  const plan=planMaskInput({
    rois:[rectRoi('全',0,0,9999,9999)],
    preprocessGroups:[{steps:[step('invert')],rois:[rectRoi('左',0,0,320,480)]}],
  },frame);
  assert.deepEqual(plan.bounds,{x0:0,y0:0,x1:320,y1:480});
  assert.equal(pointInPlanMask(plan,100,240),true);
  assert.equal(pointInPlanMask(plan,500,240),false);
});

test('mask audit: catalog notes no longer claim mask is not applied',()=>{
  const {INSPECTION_TYPES,UNIT_KINDS}=require('../.test-build/unitCatalog.js');
  for(const t of [...INSPECTION_TYPES,...UNIT_KINDS]){
    assert.ok(!(t.note??'').includes('マスクは適用しない'),t.inspectionType??t.kind);
    assert.ok(!(t.note??'').includes('マスクは適用されません'),t.inspectionType??t.kind);
  }
  // every inspection type documents its mask behaviour or inherits
  // the common masked-measurement rule in the specification
  const byType=Object.fromEntries(INSPECTION_TYPES.map(t=>[t.inspectionType,t]));
  for(const type of ['matching-ncc','shape-matching','feature-matching','analog-meter',
                     'onnx-detection','onnx-segmentation','onnx-classification',
                     'ocr','barcode','object-mlkit','pose-mlkit','face'])
    assert.match(byType[type].note,/マスク/,type);
});

test('mask audit: simulation morphology/bilateral actually apply; unknown step errors',()=>{
  const im=grayRaster([[0,0,0],[0,255,0],[0,0,0]]);
  const ero=applyPreprocess(im,[step('morphology',{operation:'MORPH_ERODE',shape:'MORPH_RECT',ksize_x:3,ksize_y:3,iterations:1})]);
  assert.equal(ero.data[(1*3+1)*4],0); // isolated white eroded away
  const dil=applyPreprocess(im,[step('morphology',{operation:'MORPH_DILATE',shape:'MORPH_RECT',ksize_x:3,ksize_y:3,iterations:1})]);
  assert.equal(dil.data[0],255); // corner reached by dilation
  const bil=applyPreprocess(grayRaster([[100,100,100]]),
    [step('bilateral',{diameter:3,sigmaColor:15,sigmaSpace:8})]);
  assert.equal(bil.data[4],100); // uniform stays uniform
  assert.throws(()=>applyPreprocess(im,[step('no-such-step')]),/未対応の前処理です/);
});

test('models: legacy templateUri/modelUri migrate to system model definitions',()=>{
  const {migrateModelUris,modelCacheKey,requiredModelKind}=require('../.test-build/models.js');
  const {migrateLegacyNames}=require('../.test-build/defaults.js');
  const {validateJob,validateSystem}=require('../.test-build/validate.js');
  const system={version:2,sources:[],captureUnits:[],rois:[],preprocessDefs:[],masterImages:[],variables:[]};
  const job={id:'j1',name:'旧ジョブ',units:[
    {id:'c',name:'撮像001',kind:'capture'},
    {id:'s',name:'形状001',kind:'inspection',inspectionType:'shape-matching',captureBlockName:'撮像001',params:{templateUri:'file:///tpl.png',gradientThreshold:40,maxFeatures:200,angleStepDeg:2}},
    {id:'s2',name:'形状002',kind:'inspection',inspectionType:'shape-matching',captureBlockName:'撮像001',params:{templateUri:'file:///tpl.png',gradientThreshold:40,maxFeatures:200}},
    {id:'o',name:'検出001',kind:'inspection',inspectionType:'onnx-detection',captureBlockName:'撮像001',params:{modelUri:'file:///m.onnx',contract:'yolox',inputWidth:416,inputHeight:416,labels:'a,b',scoreThreshold:0.4}},
    {id:'p',name:'位置補正001',kind:'position-correction',captureBlockName:'撮像001',params:{method:'ncc',templateUri:'file:///master.png'}},
    {id:'e',name:'空001',kind:'inspection',inspectionType:'matching-ncc',captureBlockName:'撮像001',params:{templateUri:''}},
  ]};
  const m=migrateModelUris(system,[job]);
  // identical kind+file+params dedupe into one definition
  assert.equal(m.system.models.length,3);
  const shape=m.system.models.find(x=>x.kind==='shape-template');
  assert.deepEqual(shape.params,{gradientThreshold:40,maxFeatures:200});
  assert.equal(m.jobs[0].units[1].modelName,shape.name);
  assert.equal(m.jobs[0].units[2].modelName,shape.name);
  assert.equal(m.jobs[0].units[1].params.templateUri,undefined);
  assert.equal(m.jobs[0].units[1].params.gradientThreshold,undefined);
  assert.equal(m.jobs[0].units[1].params.angleStepDeg,2); // search param stays on block
  const onnx=m.system.models.find(x=>x.kind==='onnx');
  assert.equal(onnx.params.contract,'yolox'); assert.equal(onnx.params.labels,'a,b');
  assert.equal(m.jobs[0].units[3].params.scoreThreshold,0.4);
  assert.equal(m.jobs[0].units[3].params.modelUri,undefined);
  assert.equal(m.system.models.find(x=>x.kind==='ncc-template').file,'file:///master.png');
  assert.equal(m.jobs[0].units[5].modelName,undefined); // empty URI dropped, not converted
  assert.equal(m.converted.length,4);
  // input not mutated; second run converts nothing (idempotent)
  assert.equal(job.units[1].params.templateUri,'file:///tpl.png');
  assert.deepEqual(migrateModelUris(m.system,m.jobs).converted,[]);
  // load path migrates too
  const loaded=migrateLegacyNames(JSON.parse(JSON.stringify(system)),[JSON.parse(JSON.stringify(job))]);
  assert.equal(loaded.system.models.length,3);
  assert.ok(!JSON.stringify(loaded.jobs).includes('templateUri'));
  // validator: migrated form clean of model errors; missing/kind-mismatch detected
  const v=validateJob(m.jobs[0],{system:m.system,jobs:m.jobs});
  assert.ok(!v.errors.some(e=>/モデル/.test(e.message)&&!e.path.includes('units[5]')),JSON.stringify(v.errors)); // units[5] is the empty-URI block: model-unset error expected
  assert.deepEqual(validateSystem(m.system).errors,[]);
  const broken=JSON.parse(JSON.stringify(m.jobs[0]));broken.units[1].modelName='無いモデル';
  assert.ok(validateJob(broken,{system:m.system}).needsReassign.some(e=>/無いモデル/.test(e.message)));
  const mismatch=JSON.parse(JSON.stringify(m.jobs[0]));mismatch.units[1].modelName=onnx.name;
  assert.ok(validateJob(mismatch,{system:m.system}).errors.some(e=>e.code==='model-kind-mismatch'));
  assert.ok(validateJob(JSON.parse(JSON.stringify(job)),{system}).warnings.some(w=>w.code==='legacy-model-uri'));
  assert.equal(requiredModelKind({kind:'inspection',inspectionType:'gray'}),null);
  assert.equal(requiredModelKind({kind:'position-correction',params:{method:'shape'}}),'shape-template');
});

test('models: cache key changes with file/params, stable across rename',()=>{
  const {modelCacheKey}=require('../.test-build/models.js');
  const a={name:'モデルA',kind:'shape-template',file:'file:///t.png',params:{gradientThreshold:30,maxFeatures:300}};
  assert.equal(modelCacheKey(a),modelCacheKey({...a,name:'別名'}));
  assert.equal(modelCacheKey(a),modelCacheKey({kind:'shape-template',file:'file:///t.png',params:{maxFeatures:300,gradientThreshold:30}}));
  assert.notEqual(modelCacheKey(a),modelCacheKey({...a,file:'file:///other.png'}));
  assert.notEqual(modelCacheKey(a),modelCacheKey({...a,params:{gradientThreshold:31,maxFeatures:300}}));
  assert.notEqual(modelCacheKey(a),modelCacheKey({...a,kind:'orb-template'}));
});

test('references: referenced definitions are not deletable, unreferenced are',()=>{
  const {collectReferences,isReferenced}=require('../.test-build/references.js');
  const system={version:2,
    sources:[{id:'src1',name:'背面',kind:'phone-back'},{id:'src2',name:'未使用ソース',kind:'file',uri:'x'}],
    captureUnits:[{id:'cap1',name:'撮像条件001',sourceId:'src1',sourceName:'背面'},{id:'cap2',name:'未使用条件',sourceId:'src1'}],
    rois:[{id:'r1',name:'ROI001',shape:'rect',x:0,y:0,width:10,height:10,masterImageName:'マスター001'},
          {id:'r2',name:'ROI002',shape:'rect',x:0,y:0,width:10,height:10},
          {id:'r3',name:'ROI003',shape:'rect',x:0,y:0,width:10,height:10}],
    preprocessDefs:[{id:'p1',name:'前処理001',steps:[]},{id:'p2',name:'前処理002',steps:[]}],
    masterImages:[{id:'m1',name:'マスター001',uri:'u',width:10,height:10,origin:'file',captureConditionName:'撮像条件001'},
                  {id:'m2',name:'マスター002',uri:'u',width:10,height:10,origin:'file'}],
    models:[{id:'md1',name:'形状モデル',kind:'shape-template',file:'f',params:{}},
            {id:'md2',name:'未使用モデル',kind:'onnx',file:'f',params:{}}],
    variables:[]};
  const job={id:'j1',name:'ジョブ001',finalJudgementExpression:'形状001.ROI003.score > 0.5',units:[
    {id:'c',name:'撮像001',kind:'capture',captureUnitName:'撮像条件001'},
    {id:'pp',name:'前処理ブロック001',kind:'preprocess',captureBlockName:'撮像001',preprocessRefName:'前処理001'},
    {id:'s',name:'形状001',kind:'inspection',inspectionType:'shape-matching',captureBlockName:'撮像001',roiRefs:['ROI001'],modelName:'形状モデル',judgement:[{output:'ROI002.score',min:0.5}]},
    {id:'call',name:'呼出001',kind:'job-call',params:{jobName:'ジョブ002'}},
  ]};
  const job2={id:'j2',name:'ジョブ002',units:[{id:'c2',name:'撮像001',kind:'capture'}]};
  const job3={id:'j3',name:'ジョブ003',units:[{id:'c3',name:'撮像001',kind:'capture'}]};
  const refs=collectReferences(system,[job,job2,job3]);
  assert.ok(isReferenced(refs,'source','src1')); assert.ok(isReferenced(refs,'source','背面'));
  assert.ok(!isReferenced(refs,'source','src2'));
  assert.ok(isReferenced(refs,'captureUnit','撮像条件001'));
  assert.ok(!isReferenced(refs,'captureUnit','未使用条件'));
  assert.ok(isReferenced(refs,'roi','ROI001'));       // roiRefs
  assert.ok(isReferenced(refs,'roi','ROI002'));       // judgement output head
  assert.ok(isReferenced(refs,'roi','ROI003'));       // final judgement expression
  assert.ok(isReferenced(refs,'preprocess','前処理001'));
  assert.ok(!isReferenced(refs,'preprocess','前処理002'));
  assert.ok(isReferenced(refs,'master','マスター001')); // from ROI
  assert.ok(!isReferenced(refs,'master','マスター002'));
  assert.ok(isReferenced(refs,'model','形状モデル'));
  assert.ok(!isReferenced(refs,'model','未使用モデル'));
  assert.ok(isReferenced(refs,'job','ジョブ002'));     // job-call from another job
  assert.ok(!isReferenced(refs,'job','ジョブ003'));
});

test('template creation: rect normalization, crop record, re-edit round trip',()=>{
  const {normalizeTemplateRect,templateRectFromRoi,roiFromTemplateRect,withTemplateCrop,withDirectModelFile,templateSourceErrors,isTemplateKind}=require('../.test-build/models.js');
  // drawn float range -> integer crop covering every touched pixel
  assert.deepEqual(normalizeTemplateRect({x:10.6,y:20.2,width:100.5,height:50.9},640,480),{x:10,y:20,width:102,height:52});
  // clamped into the image; reversed drag normalized
  assert.deepEqual(normalizeTemplateRect({x:700,y:-5,width:-100,height:60},640,480),{x:600,y:0,width:40,height:55});
  assert.deepEqual(normalizeTemplateRect({x:-20,y:470,width:60,height:60},640,480),{x:0,y:470,width:40,height:10});
  // too small / empty / non-numeric: explicit error, never silent
  assert.throws(()=>normalizeTemplateRect({x:0,y:0,width:3,height:50},640,480),/小さすぎます/);
  assert.throws(()=>normalizeTemplateRect({x:640,y:0,width:50,height:50},640,480),/小さすぎます/);
  assert.throws(()=>normalizeTemplateRect({x:NaN,y:0,width:50,height:50},640,480),/数値でない/);
  assert.throws(()=>normalizeTemplateRect({x:0,y:0,width:50,height:50},0,480),/元画像サイズ/);
  // editor Roi -> rect: rect only, other shapes rejected with reason
  const roi=roiFromTemplateRect({x:120,y:80,width:200,height:150},'テンプレート範囲');
  assert.equal(roi.shape,'rect');
  assert.deepEqual(templateRectFromRoi(roi,640,480),{x:120,y:80,width:200,height:150});
  assert.throws(()=>templateRectFromRoi({...roi,shape:'rotated-rect',angle:15},640,480),/矩形のみ/);
  assert.throws(()=>templateRectFromRoi({...roi,shape:'circle'},640,480),/矩形のみ/);
  // confirmed crop lands on the model definition, source+rect kept
  const model={id:'m1',name:'NCCテンプレート001',kind:'ncc-template',file:'',params:{}};
  const made=withTemplateCrop(model,'file:///models/m1-template.png',{file:'file:///models/m1-source.jpg',width:640,height:480,origin:'capture',captureConditionName:'撮像条件001',sourceName:'背面カメラ',rect:{x:120.4,y:80.6,width:200,height:150}});
  assert.equal(made.file,'file:///models/m1-template.png');
  assert.deepEqual(made.templateSource.rect,{x:120,y:80,width:201,height:151});
  assert.equal(made.templateSource.origin,'capture');
  assert.equal(model.file,''); // input not mutated
  assert.deepEqual(templateSourceErrors(made),[]);
  // re-edit: stored rect -> editor Roi -> same rect back
  assert.deepEqual(templateRectFromRoi(roiFromTemplateRect(made.templateSource.rect,'テンプレート範囲'),640,480),made.templateSource.rect);
  // ONNX has no range; direct file selection drops the stale record
  assert.equal(isTemplateKind('onnx'),false);
  assert.throws(()=>withTemplateCrop({id:'o',name:'ONNX001',kind:'onnx',file:'',params:{}},'x.png',{file:'s.jpg',width:10,height:10,origin:'file',rect:{x:0,y:0,width:8,height:8}}),/範囲設定の対象ではありません/);
  const direct=withDirectModelFile(made,'file:///picked.png');
  assert.equal(direct.file,'file:///picked.png');
  assert.equal(direct.templateSource,undefined);
  assert.deepEqual(templateSourceErrors(direct),[]); // legacy/direct form stays valid
  // structural errors
  assert.ok(templateSourceErrors({kind:'onnx',templateSource:made.templateSource}).some(e=>/テンプレート系/.test(e)));
  assert.ok(templateSourceErrors({kind:'ncc-template',templateSource:{...made.templateSource,rect:{x:600,y:0,width:100,height:50}}}).some(e=>/はみ出して/.test(e)));
  assert.ok(templateSourceErrors({kind:'ncc-template',templateSource:{...made.templateSource,rect:{x:0.5,y:0,width:50,height:50}}}).some(e=>/整数/.test(e)));
  assert.ok(templateSourceErrors({kind:'ncc-template',templateSource:{...made.templateSource,file:''}}).some(e=>/元画像/.test(e)));
  assert.ok(templateSourceErrors({kind:'ncc-template',templateSource:{...made.templateSource,origin:'master'}}).some(e=>/origin/.test(e)));
});

test('template creation: validator accepts templateSource, rejects broken forms',()=>{
  const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');
  const base={version:2,sources:[],captureUnits:[],rois:[],preprocessDefs:[],masterImages:[],variables:[]};
  const good={...base,models:[
    {id:'m1',name:'形状テンプレート001',kind:'shape-template',file:'file:///models/m1-template.png',params:{gradientThreshold:30},
     templateSource:{file:'file:///models/m1-source.jpg',width:640,height:480,origin:'file',rect:{x:10,y:20,width:100,height:80}}},
    {id:'m2',name:'NCCテンプレート001',kind:'ncc-template',file:'file:///legacy.png',params:{}}, // no templateSource: legacy form
    {id:'m3',name:'ONNXモデル001',kind:'onnx',file:'file:///m.onnx',params:{}},
  ]};
  assert.deepEqual(validateSystem(good).errors,[]);
  const out={...base,models:[{id:'m1',name:'形状テンプレート001',kind:'shape-template',file:'t.png',params:{},
    templateSource:{file:'s.jpg',width:640,height:480,origin:'capture',captureConditionName:'消えた撮像条件',rect:{x:600,y:0,width:100,height:80}}}]};
  // rect outside source image is an error; provenance name is not a reference
  const v=validateSystem(out);
  assert.ok(v.errors.some(e=>/はみ出して/.test(e.message)),JSON.stringify(v.errors));
  assert.ok(!v.errors.some(e=>/消えた撮像条件/.test(e.message)));
  const onnx={...base,models:[{id:'m3',name:'ONNXモデル001',kind:'onnx',file:'m.onnx',params:{},
    templateSource:{file:'s.jpg',width:640,height:480,origin:'file',rect:{x:0,y:0,width:100,height:80}}}]};
  assert.ok(validateSystem(onnx).errors.some(e=>/テンプレート系/.test(e.message)));
  const unknown={...base,models:[{id:'m1',name:'形状テンプレート001',kind:'shape-template',file:'t.png',params:{},
    templateSource:{file:'s.jpg',width:640,height:480,origin:'file',masterImageName:'マスター001',rect:{x:0,y:0,width:100,height:80}}}]};
  assert.ok(validateSystem(unknown).warnings.some(w=>/masterImageName/.test(w.path)));
});

const {StageTimer}=require('../.test-build/timing.js');
test('stage timer splits elapsed time by mark',()=>{
  let t=1000; const timer=new StageTimer(()=>t);
  t+=30; assert.equal(timer.mark('permission'),30);
  t+=1500; timer.mark('focus');
  t+=880; timer.mark('take_photo');
  t+=20; timer.mark('focus'); // repeated names accumulate
  assert.deepEqual(timer.summary(),{totalMs:2430,stages:{permission:30,focus:1520,take_photo:880}});
  assert.equal(timer.elapsedMs(),2430);
});

const {parseImageHeader,imageHeaderFromBase64}=require('../.test-build/imageHeader.js');
test('image header parse avoids full-frame toJSValue',()=>{
  // Minimal JPEG: SOI, APP0, SOF0 4032x3024 3 components
  const jpeg=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,1,1,0,0,1,0,1,0,0,
    0xff,0xc0,0x00,0x11,0x08,0x0b,0xd0,0x0f,0xc0,0x03,1,0x22,0,2,0x11,1,3,0x11,1]);
  assert.deepEqual(parseImageHeader(new Uint8Array(jpeg)),{width:4032,height:3024,channels:3});
  assert.deepEqual(imageHeaderFromBase64(jpeg.toString('base64')),{width:4032,height:3024,channels:3});
  const gray=Buffer.from(jpeg); gray[29]=1;
  assert.equal(parseImageHeader(new Uint8Array(gray)).channels,1);
  // PNG IHDR 640x480 gray
  const png=Buffer.alloc(26); png.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a],0);
  png.writeUInt32BE(13,8); png.write('IHDR',12,'ascii'); png.writeUInt32BE(640,16); png.writeUInt32BE(480,20);
  png[24]=8; png[25]=0;
  assert.deepEqual(parseImageHeader(new Uint8Array(png)),{width:640,height:480,channels:1});
  assert.equal(parseImageHeader(new Uint8Array([1,2,3])),null);
  assert.equal(parseImageHeader(new Uint8Array(jpeg.subarray(0,10))),null);
});

const {resolveOnnxInputSize}=require('../.test-build/onnx.js');
test('onnx input size: static model shape wins over defined 640 (RF-DETR Nano 384)',()=>{
  const r=resolveOnnxInputSize([1,3,384,384],640,640);
  assert.equal(r.width,384); assert.equal(r.height,384);
  assert.equal(r.source,'model'); assert.equal(r.mismatch,true);
  assert.equal(r.dynamic,false); assert.equal(r.shapeReadable,true);
  assert.equal(r.modelWidth,384); assert.equal(r.modelHeight,384);
  // agreeing defined values: no mismatch
  const agree=resolveOnnxInputSize([1,3,384,384],384,384);
  assert.equal(agree.mismatch,false); assert.equal(agree.source,'model');
  // NCHW order: shape[2]=height, shape[3]=width
  const rect=resolveOnnxInputSize([1,3,240,320],640,640);
  assert.equal(rect.width,320); assert.equal(rect.height,240);
});
test('onnx input size: dynamic dimensions take the defined values',()=>{
  for(const shape of [[1,3,'height','width'],[1,3,0,-1],['batch',3,'h','w'],[1,3,undefined,undefined]]){
    const r=resolveOnnxInputSize(shape,640,480);
    assert.equal(r.width,640,JSON.stringify(shape)); assert.equal(r.height,480);
    assert.equal(r.source,'defined'); assert.equal(r.dynamic,true);
    assert.equal(r.mismatch,false); assert.equal(r.shapeReadable,true);
  }
  // mixed: static height from the model, dynamic width from the definition
  const mixed=resolveOnnxInputSize([1,3,384,'width'],640,640);
  assert.equal(mixed.height,384); assert.equal(mixed.width,640);
  assert.equal(mixed.source,'mixed'); assert.equal(mixed.dynamic,true);
  assert.equal(mixed.mismatch,true); assert.equal(mixed.modelWidth,undefined);
});
test('onnx input size: unreadable shape falls back to defined with the flag set',()=>{
  for(const shape of [null,undefined,[],[384,384],[1,3,384],[1,3,384,384,1],'384x384',[1,3,384.5,384],[1,3,null,384]]){
    const r=resolveOnnxInputSize(shape,640,480);
    assert.equal(r.width,640,JSON.stringify(shape)); assert.equal(r.height,480);
    assert.equal(r.source,'defined'); assert.equal(r.shapeReadable,false);
    assert.equal(r.mismatch,false);
  }
  assert.throws(()=>resolveOnnxInputSize([1,3,384,384],0,640),/inputWidth/);
  assert.throws(()=>resolveOnnxInputSize([1,3,384,384],640,1.5),/inputHeight/);
});

const {resolveCaptureUnit,resolveImageSource,planRunPreview}=require('../.test-build/captureRefs.js');
const capRefsSystem=()=>({
  version:2,
  sources:[
    {id:'src-back',name:'スマホ背面カメラ',kind:'phone-back',capabilities:[]},
    {id:'src-file',name:'画像ファイル001',kind:'image-file',uri:'file:///tmp/a.jpg',capabilities:[]},
    {id:'src-folder',name:'フォルダ001',kind:'folder',uri:'file:///tmp/in',capabilities:[]},
    {id:'src-axis',name:'Axis001',kind:'axis-vapix',uri:'http://192.168.0.10',capabilities:[]},
    {id:'src-uvc',name:'USBカメラ001',kind:'usb-uvc',capabilities:[]},
  ],
  // Back camera first in the list: the old OR search found it by the
  // stale id before reaching the file condition named by the block.
  captureUnits:[
    {id:'cap-back',name:'撮像条件001',sourceId:'src-back',sourceName:'スマホ背面カメラ',focusMode:'center'},
    {id:'cap-file',name:'撮像条件002',sourceId:'src-file',sourceName:'画像ファイル001',focusMode:'center'},
    {id:'cap-folder',name:'撮像条件003',sourceId:'src-folder',sourceName:'フォルダ001',focusMode:'center'},
    {id:'cap-axis',name:'撮像条件004',sourceId:'src-axis',sourceName:'Axis001',focusMode:'center'},
    {id:'cap-uvc',name:'撮像条件005',sourceId:'src-uvc',sourceName:'USBカメラ001',focusMode:'center'},
  ],
  rois:[],variables:[],
});
test('capture reference: name wins over a stale id (file condition, not back camera)',()=>{
  const system=capRefsSystem();
  const r=resolveCaptureUnit(system.captureUnits,{captureUnitName:'撮像条件002',captureUnitId:'cap-back'});
  assert.equal(r.ok,true); assert.equal(r.value.id,'cap-file'); assert.equal(r.via,'name');
  const src=resolveImageSource(system.sources,r.value);
  assert.equal(src.ok,true); assert.equal(src.value.kind,'image-file');
  // source resolution is name-first too, stale sourceId ignored
  const stale=resolveImageSource(system.sources,{sourceName:'画像ファイル001',sourceId:'src-back'});
  assert.equal(stale.ok,true); assert.equal(stale.value.id,'src-file');
  // id only (legacy, no name) still resolves by id
  const byId=resolveCaptureUnit(system.captureUnits,{captureUnitId:'cap-file'});
  assert.equal(byId.ok,true); assert.equal(byId.via,'id');
  const byIdEmptyName=resolveCaptureUnit(system.captureUnits,{captureUnitName:'',captureUnitId:'cap-file'});
  assert.equal(byIdEmptyName.ok,true); assert.equal(byIdEmptyName.value.id,'cap-file');
});
test('capture reference: unknown name errors with a reason, never falls back to the id',()=>{
  const system=capRefsSystem();
  const r=resolveCaptureUnit(system.captureUnits,{captureUnitName:'撮像条件999',captureUnitId:'cap-back'});
  assert.equal(r.ok,false); assert.match(r.reason,/撮像条件999/); assert.match(r.reason,/cap-back/);
  const src=resolveImageSource(system.sources,{sourceName:'消えたソース',sourceId:'src-back'});
  assert.equal(src.ok,false); assert.match(src.reason,/消えたソース/);
  assert.equal(resolveCaptureUnit(system.captureUnits,{}).ok,false);
  assert.equal(resolveCaptureUnit(system.captureUnits,{captureUnitId:'cap-gone'}).ok,false);
});
const capBlock=(name,condName,condId)=>({id:`u-${name}`,name,kind:'capture',captureUnitName:condName,captureUnitId:condId});
const capJob=(name,units)=>({id:`job-${name}`,name,version:1,units,variables:[],finalJudgementExpression:'',imageSave:'none'});
test('run preview plan: file/folder/network only needs no camera',()=>{
  const system=capRefsSystem();
  const fileOnly=planRunPreview(capJob('ファイルジョブ',[capBlock('撮像001','撮像条件002','cap-back')]),system);
  assert.equal(fileOnly.needsCameraPreview,false);
  assert.equal(fileOnly.hasUnresolved,false);
  assert.equal(fileOnly.entries.length,1);
  assert.equal(fileOnly.entries[0].source.kind,'image-file');
  const mixedNonCamera=planRunPreview(capJob('混在非カメラ',[
    capBlock('撮像001','撮像条件002'),capBlock('撮像002','撮像条件003'),capBlock('撮像003','撮像条件004'),
  ]),system);
  assert.equal(mixedNonCamera.needsCameraPreview,false);
  assert.deepEqual(mixedNonCamera.entries.map(e=>e.source.kind),['image-file','folder','axis-vapix']);
  const noCapture=planRunPreview(capJob('撮像なし',[{id:'u1',name:'待機001',kind:'wait',params:{}}]),system);
  assert.equal(noCapture.needsCameraPreview,false); assert.equal(noCapture.entries.length,0);
});
test('run preview plan: camera anywhere (mixed / branch / repeat / job-call) needs preview',()=>{
  const system=capRefsSystem();
  const mixed=planRunPreview(capJob('混在',[
    capBlock('撮像001','撮像条件002'),capBlock('撮像002','撮像条件001'),
  ]),system);
  assert.equal(mixed.needsCameraPreview,true);
  const branch=planRunPreview(capJob('分岐',[
    capBlock('撮像001','撮像条件002'),
    {id:'u-sw',name:'分岐001',kind:'switch',cases:[
      {id:'c1',label:'OK',condition:'true',units:[capBlock('撮像002','撮像条件005')]},
      {id:'c2',label:'default',units:[]},
    ]},
  ]),system);
  assert.equal(branch.needsCameraPreview,true);
  assert.equal(branch.entries.length,2);
  const repeat=planRunPreview(capJob('繰り返し',[
    {id:'u-rep',name:'繰り返し001',kind:'repeat',params:{count:3},body:[capBlock('撮像001','撮像条件001')]},
  ]),system);
  assert.equal(repeat.needsCameraPreview,true);
  const callee=capJob('呼出先',[capBlock('撮像001','撮像条件001')]);
  const caller=capJob('呼出元',[
    capBlock('撮像001','撮像条件002'),
    {id:'u-call',name:'ジョブ呼出001',kind:'job-call',params:{jobName:'呼出先'}},
  ]);
  const viaCall=planRunPreview(caller,system,[caller,callee]);
  assert.equal(viaCall.needsCameraPreview,true);
  assert.equal(viaCall.entries.length,2);
  // self-recursive job-call terminates
  const selfCall=capJob('自己呼出',[{id:'u-self',name:'ジョブ呼出001',kind:'job-call',params:{jobName:'自己呼出'}}]);
  assert.equal(planRunPreview(selfCall,system,[selfCall]).entries.length,0);
});
test('run preview plan: unresolved references are reported, not treated as camera',()=>{
  const system=capRefsSystem();
  const plan=planRunPreview(capJob('参照切れ',[
    capBlock('撮像001','撮像条件999','cap-back'),
    capBlock('撮像002','撮像条件002'),
  ]),system);
  assert.equal(plan.needsCameraPreview,false);
  assert.equal(plan.hasUnresolved,true);
  assert.match(plan.entries[0].unresolvedReason,/撮像条件999/);
  assert.equal(plan.entries[1].source.kind,'image-file');
  // capture condition resolves but its source does not
  const broken={...system,captureUnits:[...system.captureUnits,
    {id:'cap-broken',name:'撮像条件009',sourceId:'src-back',sourceName:'消えたソース',focusMode:'center'}]};
  const plan2=planRunPreview(capJob('ソース切れ',[capBlock('撮像001','撮像条件009')]),broken);
  assert.equal(plan2.needsCameraPreview,false);
  assert.equal(plan2.hasUnresolved,true);
  assert.match(plan2.entries[0].unresolvedReason,/消えたソース/);
});

const {photoOrientationToDisplayRotation,displayDimensions,exifOrientationToTransform}=require('../.test-build/orientation.js');
test('photo orientation to display rotation (VisionCamera Android device orientation)',()=>{
  // Stored pixels are sensor-landscape (e.g. 4032x3024) in every case;
  // the value is the clockwise rotation turning them to display
  // orientation. landscape-left (device rotated clockwise, EXIF 1) is
  // the only case where stored and display coordinates already agree.
  assert.equal(photoOrientationToDisplayRotation('landscape-left'),0);
  assert.equal(photoOrientationToDisplayRotation('portrait'),90);
  assert.equal(photoOrientationToDisplayRotation('landscape-right'),180);
  assert.equal(photoOrientationToDisplayRotation('portrait-upside-down'),270);
  // Unknown/missing must not be silently invented as 0 (a real case).
  assert.equal(photoOrientationToDisplayRotation(undefined),null);
  assert.equal(photoOrientationToDisplayRotation(null),null);
  assert.equal(photoOrientationToDisplayRotation(''),null);
  assert.equal(photoOrientationToDisplayRotation('sideways'),null);
});
test('display dimensions swap only on quarter turns',()=>{
  assert.deepEqual(displayDimensions(4032,3024,0),{width:4032,height:3024});
  assert.deepEqual(displayDimensions(4032,3024,90),{width:3024,height:4032});
  assert.deepEqual(displayDimensions(4032,3024,180),{width:4032,height:3024});
  assert.deepEqual(displayDimensions(4032,3024,270),{width:3024,height:4032});
  assert.deepEqual(displayDimensions(4032,3024,-90),{width:3024,height:4032});
});

test('EXIF orientation to pixel transform (rotate CW, then flip H)',()=>{
  assert.deepEqual(exifOrientationToTransform(1),{rotationDeg:0,flipHorizontal:false});
  assert.deepEqual(exifOrientationToTransform(2),{rotationDeg:0,flipHorizontal:true});
  assert.deepEqual(exifOrientationToTransform(3),{rotationDeg:180,flipHorizontal:false});
  assert.deepEqual(exifOrientationToTransform(4),{rotationDeg:180,flipHorizontal:true});
  assert.deepEqual(exifOrientationToTransform(5),{rotationDeg:90,flipHorizontal:true});
  assert.deepEqual(exifOrientationToTransform(6),{rotationDeg:90,flipHorizontal:false});
  assert.deepEqual(exifOrientationToTransform(7),{rotationDeg:270,flipHorizontal:true});
  assert.deepEqual(exifOrientationToTransform(8),{rotationDeg:270,flipHorizontal:false});
  assert.equal(exifOrientationToTransform(0),null);
  assert.equal(exifOrientationToTransform(undefined),null);
  // Quarter turns (EXIF 5-8) swap dimensions; camera portrait shot
  // (EXIF 6, stored 4032x3024) normalizes to 3024x4032.
  for(const exif of [5,6,7,8])assert.deepEqual(displayDimensions(4032,3024,exifOrientationToTransform(exif).rotationDeg),{width:3024,height:4032});
  for(const exif of [1,2,3,4])assert.deepEqual(displayDimensions(4032,3024,exifOrientationToTransform(exif).rotationDeg),{width:4032,height:3024});
  // EXIF 6 agrees with the VisionCamera portrait mapping.
  assert.equal(exifOrientationToTransform(6).rotationDeg,photoOrientationToDisplayRotation('portrait'));
  assert.equal(exifOrientationToTransform(1).rotationDeg,photoOrientationToDisplayRotation('landscape-left'));
  assert.equal(exifOrientationToTransform(3).rotationDeg,photoOrientationToDisplayRotation('landscape-right'));
  assert.equal(exifOrientationToTransform(8).rotationDeg,photoOrientationToDisplayRotation('portrait-upside-down'));
});

const {SOURCE_KIND_LABELS,sourceKindLabel,focusModeLabel,enumOptionLabel,unitKindLabel}=require('../.test-build/labels.js');
test('display labels are Japanese, JSON values unchanged',()=>{
  assert.equal(SOURCE_KIND_LABELS['phone-back'],'スマホ背面カメラ');
  assert.equal(sourceKindLabel('usb-uvc'),'USBカメラ');
  assert.equal(sourceKindLabel('axis-vapix'),'Axisカメラ');
  assert.equal(sourceKindLabel('onvif'),'ONVIFカメラ');
  assert.equal(sourceKindLabel('image-file'),'画像ファイル');
  assert.equal(sourceKindLabel('folder'),'フォルダ');
  assert.equal(focusModeLabel('center'),'中央AF');
  assert.equal(enumOptionLabel('auto'),'自動');
  assert.equal(enumOptionLabel('union'),'結合');
  // Technical proper names stay raw.
  assert.equal(enumOptionLabel('TM_CCOEFF_NORMED'),'TM_CCOEFF_NORMED');
  assert.equal(unitKindLabel('capture'),'撮像');
  assert.equal(unitKindLabel('break'),'繰り返しを抜ける');
});

// ---- 2026-12-27 invariants audit fixes (JS .18) ----
const {migrateLegacyNames}=require('../.test-build/defaults.js');
const {renameInExpression,renameBlockInJob,renameJob,renameMasterImage,renameRoi}=require('../.test-build/renames.js');
const {parseDefinitions,shouldSaveDefinitions}=require('../.test-build/definitions.js');
const {applyBlockJson}=require('../.test-build/blockJson.js');
const {assertOrientationBaked,frameOrientation}=require('../.test-build/orientation.js');
const {shapeMatchOptions}=require('../.test-build/models.js');
const {validateSystem}=require('../.test-build/validate.js');
const {collectReferences:collectRefsAudit,isReferenced:isRefAudit}=require('../.test-build/references.js');

test('audit1: migrateLegacyNames keeps user names, repairs only empty/invalid/duplicate',()=>{
  const system=defSys();
  system.captureUnits=[{id:'cap-a',name:'正面カメラ条件',sourceId:'src-back',sourceName:'スマホ背面カメラ',focusMode:'center'},
    {id:'cap-b',name:'正面カメラ条件',sourceId:'src-back',focusMode:'center'},
    {id:'cap-c',name:'',sourceId:'src-back',focusMode:'center'}];
  system.masterImages=[{id:'m1',name:'マスター001',uri:'u',width:10,height:10,origin:'file',captureConditionName:'正面カメラ条件',createdAt:''}];
  const job={id:'j1',name:'ジョブ',version:1,imageSave:'none',variables:[],finalJudgementExpression:'検査.判定 = OK and 別検査.判定 = OK',units:[
    {id:'u1',name:'撮像',kind:'capture',captureUnitName:'正面カメラ条件',captureUnitId:'cap-a'},
    {id:'u2',name:'撮像',kind:'capture',captureUnitName:'正面カメラ条件',captureUnitId:'cap-b'},
    {id:'u3',name:'検査',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像',roiRefs:['ROI001'],judgement:[{output:'mean',min:0}]},
    {id:'u4',name:'別検査',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像',roiRefs:['ROI001'],judgement:[{output:'mean',min:0}]},
    {id:'u5',name:'呼出 先',kind:'job-call',params:{jobName:'ジョブ'}},
  ]};
  const before=JSON.stringify({system,job});
  const m=migrateLegacyNames(system,[job]);
  // User-chosen valid names survive untouched (no 撮像条件NNN / 末尾3桁 forcing).
  assert.equal(m.system.captureUnits[0].name,'正面カメラ条件');
  assert.equal(m.jobs[0].units[0].name,'撮像');
  assert.equal(m.jobs[0].units[2].name,'検査');
  assert.equal(m.jobs[0].finalJudgementExpression,'検査.判定 = OK and 別検査.判定 = OK');
  // Duplicate capture condition renamed without stealing name references;
  // the block carrying its id is healed.
  assert.notEqual(m.system.captureUnits[1].name,'正面カメラ条件');
  assert.equal(m.jobs[0].units[1].captureUnitName,m.system.captureUnits[1].name);
  assert.equal(m.jobs[0].units[0].captureUnitName,'正面カメラ条件');
  assert.equal(m.system.masterImages[0].captureConditionName,'正面カメラ条件');
  // Empty capture condition gets a usable name.
  assert.ok(m.system.captureUnits[2].name.length>0);
  // Duplicate block renamed; references keep resolving to the first.
  assert.notEqual(m.jobs[0].units[1].name,'撮像');
  assert.equal(m.jobs[0].units[2].captureBlockName,'撮像');
  // Invalid block name repaired and references follow.
  assert.ok(!m.jobs[0].units[4].name.includes(' '));
  // Idempotent: a second launch changes nothing.
  const m2=migrateLegacyNames(m.system,m.jobs);
  assert.deepEqual(JSON.parse(JSON.stringify(m2)),JSON.parse(JSON.stringify(m)));
  // Inputs not mutated.
  assert.equal(JSON.stringify({system,job}),before);
});

test('audit2: corrupt definitions are not defaults; saving waits for load',()=>{
  assert.equal(parseDefinitions('{broken').status,'corrupt');
  assert.equal(parseDefinitions('{"system":{}}').status,'corrupt');
  assert.equal(parseDefinitions(JSON.stringify({system:defSys(),jobs:[defJob()]})).status,'ok');
  assert.equal(shouldSaveDefinitions(false,null),false);
  assert.equal(shouldSaveDefinitions(true,'壊れています'),false);
  assert.equal(shouldSaveDefinitions(true,null),true);
});

test('audit3: job-call and master resolution are name-first in engine and validator',async()=>{
  const system=defSys();
  system.masterImages=[{id:'m-old',name:'旧マスター',uri:'old.jpg',width:10,height:10,origin:'file',createdAt:''},
    {id:'m-new',name:'新マスター',uri:'new.jpg',width:20,height:20,origin:'file',createdAt:''}];
  const inner={id:'job-inner',name:'内側',version:1,imageSave:'none',variables:[],finalJudgementExpression:'true',units:[]};
  const outer={id:'job-outer',name:'外側',version:1,imageSave:'none',variables:[],finalJudgementExpression:'呼出001.判定 = OK',units:[
    {id:'u-call',name:'呼出001',kind:'job-call',params:{jobName:'無いジョブ',jobId:'job-inner'}}]};
  const engine=new ExecutionEngine(system,[outer,inner],{capture:async()=>{throw new Error('no capture')}});
  const r=await engine.run(outer.id,true);
  assert.equal(r.judgement,'NG');
  assert.match(r.units[0].error,/無いジョブ/);
  assert.ok(JSON.stringify(r.units[0].outputs.judgementReasons).includes('無いジョブ'));
  const v=validateJob(outer,{system,jobs:[outer,inner]});
  assert.ok(v.needsReassign.some(e=>/無いジョブ/.test(e.message)));
  // Master: stale id next to a valid name resolves to the name; a
  // broken name does not fall back to the id.
  const pcJob={id:'j-pc',name:'位置補正ジョブ',version:1,imageSave:'none',variables:[],finalJudgementExpression:'位置補正001.ok',units:[
    {id:'u-cap',name:'撮像001',kind:'capture',captureUnitName:'撮像条件001',captureUnitId:'cap-back'},
    {id:'u-pc',name:'位置補正001',kind:'position-correction',captureBlockName:'撮像001',masterImageName:'新マスター',masterImageId:'m-old',params:{method:'orb'}}]};
  assert.equal(validateJob(pcJob,{system,jobs:[pcJob]}).needsReassign.length,0);
  const broken=JSON.parse(JSON.stringify(pcJob));broken.units[1].masterImageName='無いマスター';
  assert.ok(validateJob(broken,{system,jobs:[broken]}).needsReassign.some(e=>/無いマスター/.test(e.message)));
});

test('audit4: renames follow every reference, identifier-unit in expressions',()=>{
  assert.equal(renameInExpression('検査001.判定 = OK and 別検査001.判定 = OK and "検査001.判定" = "x"','検査001','外観001','block'),
    '外観001.判定 = OK and 別検査001.判定 = OK and "検査001.判定" = "x"');
  assert.equal(renameInExpression('mean > 0 and ROI001.mean < 10 and 検査001.ROI001.mean < 10 and 検査001.ROI0011.mean < 10','ROI001','左ROI','roi'),
    'mean > 0 and 左ROI.mean < 10 and 検査001.左ROI.mean < 10 and 検査001.ROI0011.mean < 10');
  const job={id:'j1',name:'ジョブ001',version:1,imageSave:'none',variables:[],finalJudgementExpression:'検査001.判定 = OK',units:[
    {id:'u1',name:'検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:['ROI001'],judgement:[{output:'ROI001.mean',min:0}],judgementExpression:'ROI001.mean > 0 and 検査001.ROI001.mean > 0'},
    {id:'u2',name:'判定001',kind:'logic',targetBlockNames:['検査001'],params:{operation:'and'}},
    {id:'u3',name:'繰返001',kind:'repeat',params:{count:3,until:'検査001.判定 = OK and ROI001.mean > 0'},body:[]},
    {id:'u4',name:'マスク001',kind:'mask-op',maskInput1:'ROI001',params:{operation:'union'}},
  ]};
  const renamed=renameBlockInJob(job,'u1','外観001');
  assert.equal(renamed.units[1].targetBlockNames[0],'外観001');
  assert.equal(renamed.units[2].params.until,'外観001.判定 = OK and ROI001.mean > 0');
  assert.equal(renamed.finalJudgementExpression,'外観001.判定 = OK');
  const system=defSys();
  const roiRenamed=renameRoi(system,[job],'roi-001','左ROI');
  assert.equal(roiRenamed.jobs[0].units[0].roiRefs[0],'左ROI');
  assert.equal(roiRenamed.jobs[0].units[0].judgement[0].output,'左ROI.mean');
  assert.equal(roiRenamed.jobs[0].units[0].judgementExpression,'左ROI.mean > 0 and 検査001.左ROI.mean > 0');
  assert.equal(roiRenamed.jobs[0].units[2].params.until,'検査001.判定 = OK and 左ROI.mean > 0');
  assert.equal(roiRenamed.jobs[0].units[3].maskInput1,'左ROI');
  // Job rename follows job-call params.jobName (and heals jobId).
  const caller={id:'j2',name:'呼出元',version:1,imageSave:'none',variables:[],finalJudgementExpression:'true',units:[
    {id:'c1',name:'呼出001',kind:'job-call',params:{jobName:'ジョブ001',jobId:'stale'}}]};
  const jobs=renameJob([job,caller],'j1','改名ジョブ');
  assert.equal(jobs[1].units[0].params.jobName,'改名ジョブ');
  assert.equal(jobs[1].units[0].params.jobId,'j1');
  // Master rename follows blocks and ROIs.
  system.masterImages=[{id:'m1',name:'マスター001',uri:'u',width:10,height:10,origin:'file',createdAt:''}];
  system.rois[0].masterImageName='マスター001';system.rois[0].masterImageId='m1';
  const pc={...job,units:[{id:'p1',name:'位置補正001',kind:'position-correction',captureBlockName:'撮像001',masterImageName:'マスター001',masterImageId:'m1',params:{method:'orb'}}]};
  const masterRenamed=renameMasterImage(system,[pc],'m1','基準画像');
  assert.equal(masterRenamed.system.rois[0].masterImageName,'基準画像');
  assert.equal(masterRenamed.jobs[0].units[0].masterImageName,'基準画像');
});

test('audit5: references collect bare ROI in expressions (and ROI001.mean)',()=>{
  const system=defSys();
  const job={id:'j1',name:'ジョブ',version:1,imageSave:'none',variables:[],finalJudgementExpression:'検査001.判定 = OK and ROI002.mean > 0',units:[
    {id:'u1',name:'検査001',kind:'inspection',inspectionType:'gray',captureBlockName:'撮像001',roiRefs:[],judgementExpression:'mean > 0 and ROI001.mean < 10'}]};
  const refs=collectRefsAudit(system,[job]);
  assert.ok(isRefAudit(refs,'roi','ROI001'));
  assert.ok(isRefAudit(refs,'roi','ROI002'));
});

test('audit6: unnormalized image is a reasoned error, never orientation 0',()=>{
  assert.throws(()=>assertOrientationBaked(false,'マスター画像'),/向き正規化/);
  assert.doesNotThrow(()=>assertOrientationBaked(true,'マスター画像'));
  assert.equal(frameOrientation(true,null,'カメラ'),0);
  assert.equal(frameOrientation(false,90,'カメラ'),90);
  assert.throws(()=>frameOrientation(false,null,'カメラ'),/向きも不明/);
});

test('audit7: unknown block kind is reasoned NG; final expression error keeps its reason',async()=>{
  const system=defSys();
  const job={id:'j1',name:'ジョブ',version:1,imageSave:'none',variables:[],finalJudgementExpression:'存在しない.判定 = OK',units:[
    {id:'u1',name:'謎001',kind:'mystery-kind'}]};
  const engine=new ExecutionEngine(system,[job],{capture:async()=>{throw new Error('no capture')}});
  const r=await engine.run(job.id,true);
  assert.equal(r.judgement,'NG');
  assert.match(r.units[0].error,/未知のブロック種別/);
  assert.ok(r.judgementReasons.some(x=>/終了判定式エラー/.test(x)));
  const blank={...job,units:[],finalJudgementExpression:''};
  const r2=await new ExecutionEngine(system,[blank],{capture:async()=>{throw new Error('x')}}).run(blank.id,true);
  assert.equal(r2.judgement,'NG');
  assert.ok(r2.judgementReasons.some(x=>/未設定/.test(x)));
});

test('audit8: block JSON apply migrates abolished forms, rejects unknown/range/broken',()=>{
  const system=defSys();const job=defJob();job.units=job.units.filter(u=>u.kind!=='wait');
  const gray=job.units.find(u=>u.inspectionType==='gray');
  const ok=applyBlockJson(system,[job],job.id,gray.id,{...gray,inspectionType:'area-color',params:{}});
  assert.equal(ok.ok,true);
  assert.equal(ok.jobs[0].units.find(u=>u.id===gray.id).inspectionType,'gray');
  const unknown=applyBlockJson(system,[job],job.id,gray.id,{...gray,params:{noSuchKey:1}});
  assert.equal(unknown.ok,false);assert.match(unknown.error,/未知のキー/);
  const blob=job.units.find(u=>u.inspectionType==='blob');
  const range=applyBlockJson(system,[job],job.id,blob.id,{...blob,params:{threshold:300}});
  assert.equal(range.ok,false);assert.match(range.error,/しきい値/);
  const broken=applyBlockJson(system,[job],job.id,gray.id,{...gray,roiRefs:['無いROI']});
  assert.equal(broken.ok,false);assert.match(broken.error,/無いROI/);
});

test('audit9: shape matching has no hidden native score threshold',()=>{
  assert.equal(shapeMatchOptions({}).scoreThreshold,0);
  assert.equal(shapeMatchOptions({scoreThreshold:0.9}).scoreThreshold,0);
});

test('audit10: validator holes (imageSave, variables, ROI x/y, master uri, unknown keys, typed refs)',()=>{
  const job=defJob();job.imageSave='sometimes';
  assert.ok(validateJob(job,{system:defSys(),jobs:[job]}).errors.some(e=>e.path==='job.imageSave'));
  const job2=defJob();job2.variables=[{id:'v1',name:'数',scope:'global',type:'date',initial:0,extra:1}];
  const v2=validateJob(job2,{system:defSys(),jobs:[job2]});
  assert.ok(v2.errors.some(e=>e.path==='job.variables[0].scope'));
  assert.ok(v2.errors.some(e=>e.path==='job.variables[0].type'));
  assert.ok(v2.errors.some(e=>e.path==='job.variables[0].initial'));
  assert.ok(v2.warnings.some(w=>w.path==='job.variables[0].extra'&&w.code==='unknown-key'));
  const system=defSys();
  system.rois[0].x='40';system.rois[0].bogus=1;
  system.sources[0].bogus=1;system.captureUnits[0].bogus=1;
  system.masterImages=[{id:'m1',name:'マスター001',width:10,height:10,origin:'file',createdAt:'',bogus:1}];
  system.preprocessDefs[0].bogus=1;system.preprocessDefs[0].steps[0].bogus=1;
  const vs=validateSystem(system);
  assert.ok(vs.errors.some(e=>e.path==='system.rois[0].x'));
  assert.ok(vs.errors.some(e=>e.path==='system.masterImages[0].uri'));
  for(const path of ['system.rois[0].bogus','system.sources[0].bogus','system.captureUnits[0].bogus','system.masterImages[0].bogus','system.preprocessDefs[0].bogus','system.preprocessDefs[0].steps[0].bogus']){
    assert.ok(vs.warnings.some(w=>w.path===path&&w.code==='unknown-key'),path);
  }
  const job3=defJob();job3.units[0].captureUnitName={name:'撮像条件001'};
  job3.units[2].judgement[0].bogus=1;
  const v3=validateJob(job3,{system:defSys(),jobs:[job3]});
  assert.ok(v3.errors.some(e=>/captureUnitNameは文字列/.test(e.message)&&/オブジェクト/.test(e.message)));
  assert.ok(!v3.errors.some(e=>e.message.includes('[object Object]')));
  assert.ok(v3.warnings.some(w=>/judgement\[0\]\.bogus/.test(w.path)&&w.code==='unknown-key'));
});

const {decideCenterFocus,shouldPrefocus,PREFOCUS_VALID_MS}=require('../.test-build/focusPlan.js');
test('center prefocus: capture does not wait when preview prefocus is in effect',()=>{
  // Prefocus completed 1s ago during preview: shoot immediately.
  assert.deepEqual(decideCenterFocus({now:10000,lastCenterFocusAt:9000,centerFocusInFlight:false}),{action:'prefocused',ageMs:1000});
  // Prefocus started before the press still running: wait only for it.
  assert.deepEqual(decideCenterFocus({now:10000,lastCenterFocusAt:9000,centerFocusInFlight:true}),{action:'await-inflight',ageMs:1000});
  // Stale (metering auto-cancelled) or never focused: fresh AF, never skipped.
  assert.equal(decideCenterFocus({now:10000,lastCenterFocusAt:10000-PREFOCUS_VALID_MS,centerFocusInFlight:false}).action,'fresh');
  assert.deepEqual(decideCenterFocus({now:10000,lastCenterFocusAt:null,centerFocusInFlight:false}),{action:'fresh',ageMs:null});
  // Preview loop: focus when ready and stale, never while in flight or not ready.
  assert.equal(shouldPrefocus({now:10000,lastCenterFocusAt:null,centerFocusInFlight:false,ready:true}),true);
  assert.equal(shouldPrefocus({now:10000,lastCenterFocusAt:9000,centerFocusInFlight:false,ready:true}),false);
  assert.equal(shouldPrefocus({now:14000,lastCenterFocusAt:10000,centerFocusInFlight:false,ready:true}),true);
  assert.equal(shouldPrefocus({now:14000,lastCenterFocusAt:10000,centerFocusInFlight:true,ready:true}),false);
  assert.equal(shouldPrefocus({now:14000,lastCenterFocusAt:null,centerFocusInFlight:false,ready:false}),false);
});

const {applicableSettingKeys,validateCaptureSettings,pruneCaptureSettings,axisSnapshotParams,axisParamUpdates}=require('../.test-build/captureSettings.js');
test('capture settings: backward compatible, applicability, locks, contradictions, prune, Axis params',()=>{
  const {validateSystem:validateSysSettings}=require('../.test-build/validate.js');
  const systemWith=(kind,settings)=>{
    const system=defSys();
    system.sources=[{id:'src-x',name:'ソース001',kind,uri:'http://192.168.0.10',capabilities:[]}];
    system.captureUnits=[{id:'cap-x',name:'撮像条件001',sourceId:'src-x',sourceName:'ソース001',focusMode:'center',...(settings===undefined?{}:{settings})}];
    return system;
  };
  const settingErrors=(kind,settings)=>validateSysSettings(systemWith(kind,settings)).errors.filter(e=>e.path.includes('.settings'));
  // Backward compatible: no settings at all validates clean on every kind.
  for(const kind of ['phone-back','phone-front','usb-uvc','axis-vapix','onvif','image-file','folder']){
    assert.deepEqual(settingErrors(kind,undefined),[],kind);
    assert.deepEqual(validateCaptureSettings(kind,undefined),[],kind);
  }
  // Phone settings OK; AE lock / ISO / shutter are unsupported errors, not ignored.
  assert.deepEqual(settingErrors('phone-back',{exposureBias:-0.5,zoom:2,flash:'auto',torch:true,photoQualityBalance:'quality'}),[]);
  assert.ok(settingErrors('phone-back',{aeLock:true}).some(e=>e.path.endsWith('.settings.aeLock')&&/未対応/.test(e.message)));
  assert.ok(settingErrors('usb-uvc',{awbLock:true}).some(e=>/未対応/.test(e.message)));
  assert.ok(settingErrors('phone-front',{iso:400}).some(e=>/未対応/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{shutterSpeedUs:10000}).some(e=>/未対応/.test(e.message)));
  // Axis lock OK and converts to param.cgi hold/auto; explicit modes and numerics too.
  assert.deepEqual(settingErrors('axis-vapix',{aeLock:true,awbLock:false,axisBrightness:50,axisMaxExposureTimeUs:33333,axisResolution:'1920x1080',axisCompression:30,axisCamera:1}),[]);
  assert.deepEqual(axisParamUpdates({aeLock:true,awbLock:false}),{
    'root.ImageSource.I0.Sensor.Exposure':'hold',
    'root.ImageSource.I0.Sensor.WhiteBalance':'auto',
  });
  assert.deepEqual(axisParamUpdates({axisExposureMode:'flickerfree50',axisWhiteBalanceMode:'fixed_fluor1',axisExposureValue:50,axisBrightness:60,axisContrast:40,axisColorLevel:70,axisSharpness:20,axisMaxGain:80,axisMaxExposureTimeUs:33333,axisRedBalance:55,axisBlueBalance:45}),{
    'root.ImageSource.I0.Sensor.Exposure':'flickerfree50',
    'root.ImageSource.I0.Sensor.WhiteBalance':'fixed_fluor1',
    'root.ImageSource.I0.Sensor.ExposureValue':'50',
    'root.ImageSource.I0.Sensor.Brightness':'60',
    'root.ImageSource.I0.Sensor.Contrast':'40',
    'root.ImageSource.I0.Sensor.ColorLevel':'70',
    'root.ImageSource.I0.Sensor.Sharpness':'20',
    'root.ImageSource.I0.Sensor.MaxGain':'80',
    'root.ImageSource.I0.Sensor.MaxExposureTime':'33333',
    'root.ImageSource.I0.Sensor.RedBalance':'55',
    'root.ImageSource.I0.Sensor.BlueBalance':'45',
  });
  assert.deepEqual(axisSnapshotParams({axisResolution:'1280x720',axisCompression:25,axisCamera:2}),{resolution:'1280x720',compression:'25',camera:'2'});
  assert.deepEqual(axisParamUpdates(undefined),{});
  assert.deepEqual(axisSnapshotParams(undefined),{});
  // Keys for another kind / unknown keys / type and range violations error.
  assert.ok(settingErrors('phone-back',{axisBrightness:50}).some(e=>/適用できません/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{flash:'on'}).some(e=>/適用できません/.test(e.message)));
  assert.ok(settingErrors('image-file',{zoom:2}).some(e=>/適用できません/.test(e.message)));
  assert.ok(settingErrors('onvif',{aeLock:true}).some(e=>/未対応/.test(e.message)));
  assert.ok(settingErrors('phone-back',{noSuchSetting:1}).some(e=>/未知の撮像設定キー/.test(e.message)));
  assert.ok(settingErrors('phone-back',{zoom:0}).some(e=>/zoomは正の数/.test(e.message)));
  assert.ok(settingErrors('phone-back',{flash:'sometimes'}).some(e=>/flashは/.test(e.message)));
  assert.ok(settingErrors('phone-back',{torch:'yes'}).some(e=>/真偽値/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{axisBrightness:101}).some(e=>/0〜100の整数/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{axisBrightness:50.5}).some(e=>/0〜100の整数/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{axisResolution:'1920*1080'}).some(e=>/axisResolution/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{axisCamera:0}).some(e=>/axisCameraは1以上/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{axisCompression:-1}).some(e=>/axisCompression/.test(e.message)));
  // Contradictions: lock shorthand + explicit mode.
  assert.ok(settingErrors('axis-vapix',{aeLock:true,axisExposureMode:'hold'}).some(e=>/同時指定できません/.test(e.message)));
  assert.ok(settingErrors('axis-vapix',{awbLock:false,axisWhiteBalanceMode:'auto'}).some(e=>/同時指定できません/.test(e.message)));
  // Unresolved source: type-only check (applicability/range not judged).
  const broken=systemWith('phone-back',{aeLock:'yes',zoom:0});
  broken.captureUnits[0].sourceId='missing';broken.captureUnits[0].sourceName='無いソース';
  const brokenErrors=validateSysSettings(broken).errors.filter(e=>e.path.includes('.settings'));
  assert.ok(brokenErrors.some(e=>e.path.endsWith('.settings.aeLock')&&/真偽値/.test(e.message)));
  assert.ok(!brokenErrors.some(e=>e.path.endsWith('.settings.zoom')));
  // Prune for GUI source switching.
  assert.deepEqual(applicableSettingKeys('phone-back'),['captureMode','exposureBias','zoom','flash','torch','photoQualityBalance']);
  assert.deepEqual(applicableSettingKeys('folder'),[]);
  assert.deepEqual(pruneCaptureSettings('axis-vapix',{zoom:2,flash:'on',aeLock:true,axisBrightness:50,iso:400}),{aeLock:true,axisBrightness:50});
  assert.deepEqual(pruneCaptureSettings('phone-back',{zoom:2,axisBrightness:50,aeLock:true}),{zoom:2});
  assert.equal(pruneCaptureSettings('image-file',{zoom:2}),undefined);
  assert.equal(pruneCaptureSettings('phone-back',undefined),undefined);
  // Explicit Axis mode wins over the lock shorthand when pruning.
  assert.deepEqual(pruneCaptureSettings('axis-vapix',{aeLock:true,axisExposureMode:'flickerfree60',awbLock:true,axisWhiteBalanceMode:'manual'}),{axisExposureMode:'flickerfree60',axisWhiteBalanceMode:'manual'});
});

test('preprocess resize: validation (unset errors, ROI forbidden), computeResizeSize, and engine simulation', async () => {
  const { computeResizeSize, validateResizeParams } = require('../.test-build/domain.js');
  const { applyPreprocessGroups } = require('../.test-build/image.js');
  const { ExecutionEngine } = require('../.test-build/engine.js');
  const { validatePackage } = require('../.test-build/validate.js');

  // Validation: unset errors in both modes.
  assert.match(validateResizeParams({ mode: 'pixel' }) || '', /未設定/);
  assert.match(validateResizeParams({ mode: 'percent' }) || '', /未設定/);
  assert.equal(validateResizeParams({ mode: 'pixel', width: 320 }), null);
  assert.equal(validateResizeParams({ mode: 'pixel', height: 240 }), null);
  assert.equal(validateResizeParams({ mode: 'percent', widthPercent: 50 }), null);
  assert.equal(validateResizeParams({ mode: 'percent', heightPercent: 25 }), null);
  assert.equal(validateResizeParams({ mode: 'percent', widthPercent: 33.3 }), null);

  // Dimension calculations.
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'pixel', width: 320 }), { width: 320, height: 240 });
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'pixel', height: 120 }), { width: 160, height: 120 });
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'pixel', width: 200, height: 100 }), { width: 200, height: 100 });
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'percent', widthPercent: 50 }), { width: 320, height: 240 });
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'percent', heightPercent: 25 }), { width: 160, height: 120 });
  assert.deepEqual(computeResizeSize(640, 480, { mode: 'percent', widthPercent: 50, heightPercent: 25 }), { width: 320, height: 120 });

  // Package validation catches unset resize and resize + preprocess ROI.
  const baseSys = {
    version: 2,
    sources: [{ id: 'src-file', name: '画像', kind: 'image-file', uri: 'file:///a.png', capabilities: [] }],
    captureUnits: [{ id: 'cap-1', name: '撮像条件001', sourceId: 'src-file', sourceName: '画像', focusMode: 'center' }],
    rois: [{ id: 'roi-all', name: 'ROI全画面', shape: 'rect', anchor: 'full', x: 0, y: 0, width: 640, height: 480, maskMode: 'inside' }],
    preprocessDefs: [
      { id: 'pre-unset-px', name: '未設定px', steps: [{ type: 'resize', params: { mode: 'pixel' } }] },
      { id: 'pre-unset-pct', name: '未設定pct', steps: [{ type: 'resize', params: { mode: 'percent' } }] },
      { id: 'pre-half', name: '縮小50', steps: [{ type: 'resize', params: { mode: 'percent', widthPercent: 50 } }] },
    ],
    masterImages: [],
    models: [],
    variables: [],
  };
  const sv = validatePackage({ format: 'handygazepix', schemaVersion: 2, kind: 'system', payload: baseSys }, {});
  assert.ok(sv.errors.some((e) => e.path.includes('preprocessDefs[0]') && /未設定/.test(e.message)), JSON.stringify(sv.errors));
  assert.ok(sv.errors.some((e) => e.path.includes('preprocessDefs[1]') && /未設定/.test(e.message)), JSON.stringify(sv.errors));
  assert.ok(!sv.errors.some((e) => e.path.includes('preprocessDefs[2]')), JSON.stringify(sv.errors));

  const roiResizeJob = {
    id: 'j-rr', name: 'ROIリサイズ', version: 1, imageSave: 'none', finalJudgementExpression: 'true', variables: [],
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: '撮像条件001' },
      { id: 'u2', name: '前処理001', kind: 'preprocess', captureBlockName: '撮像001', preprocessRefName: '縮小50', roiRefs: ['ROI全画面'] },
    ],
  };
  const jv = validatePackage({ format: 'handygazepix', schemaVersion: 2, kind: 'job', payload: roiResizeJob }, { system: baseSys });
  assert.ok(jv.errors.some((e) => /リサイズ/.test(e.message)), JSON.stringify(jv.errors));

  // JS simulation raster resize.
  const srcRaster = { width: 640, height: 480, data: new Uint8ClampedArray(640 * 480 * 4) };
  for (let i = 0; i < srcRaster.data.length; i += 4) {
    srcRaster.data[i] = srcRaster.data[i + 1] = srcRaster.data[i + 2] = 128;
    srcRaster.data[i + 3] = 255;
  }
  const resized = applyPreprocessGroups(srcRaster, [{ steps: [{ type: 'resize', params: { mode: 'percent', widthPercent: 50 } }] }]);
  assert.equal(resized.width, 320);
  assert.equal(resized.height, 240);

  // Engine simulation propagates resized dimensions to downstream gray inspection.
  const sysOk = { ...baseSys, preprocessDefs: [{ id: 'pre-half', name: '縮小50', steps: [{ type: 'resize', params: { mode: 'percent', widthPercent: 50 } }] }] };
  const jobOk = {
    id: 'j-ok', name: 'リサイズ検査', version: 1, imageSave: 'none', finalJudgementExpression: '濃淡検査001.判定 = OK', variables: [],
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: '撮像条件001' },
      { id: 'u2', name: '前処理001', kind: 'preprocess', captureBlockName: '撮像001', preprocessRefName: '縮小50' },
      { id: 'u3', name: '濃淡検査001', kind: 'inspection', inspectionType: 'gray', captureBlockName: '前処理001', roiRefs: ['ROI全画面'], params: {}, judgement: [{ output: 'count', min: 76800, max: 76800 }] },
    ],
  };
  const eng = new ExecutionEngine(sysOk, [jobOk], {
    capture: async () => ({ id: 'f1', sourceId: 'src-file', width: 640, height: 480, timestamp: '', orientation: 0, mirrored: false, raster: srcRaster }),
  });
  const res = await eng.run(jobOk.id, true);
  assert.equal(res.judgement, 'OK', JSON.stringify(res.units));
  assert.equal(res.units[1].outputs.width, 320);
  assert.equal(res.units[1].outputs.height, 240);
  assert.equal(res.units[2].outputs.count, 76800);
});

test('POS07: position-correction allowFailure judges OK when correction fails', async () => {
  const { ExecutionEngine } = require('../.test-build/engine.js');
  const sys = {
    version: 2,
    sources: [{ id: 's1', name: '画像', kind: 'image-file', uri: 'file:///a.png', capabilities: [] }],
    captureUnits: [{ id: 'c1', name: '撮像条件001', sourceId: 's1', sourceName: '画像', focusMode: 'center' }],
    rois: [{ id: 'r1', name: 'ROI全画面', shape: 'rect', anchor: 'full', x: 0, y: 0, width: 100, height: 100, maskMode: 'inside' }],
    preprocessDefs: [],
    masterImages: [],
    models: [{ id: 'm1', name: 'モデル', kind: 'orb-template', file: 'file:///t.png' }],
    variables: [],
  };
  const makeJob = (allowFailure) => ({
    id: 'j1', name: 'pos', version: 1, imageSave: 'none', finalJudgementExpression: '位置補正001.判定 = OK', variables: [],
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: '撮像条件001' },
      { id: 'u2', name: '位置補正001', kind: 'position-correction', captureBlockName: '撮像001', modelName: 'モデル', params: { method: 'orb', allowFailure } },
    ],
  });
  const hooks = {
    capture: async () => ({ id: 'f1', sourceId: 's1', width: 100, height: 100, uri: 'file:///a.png', timestamp: '', orientation: 0, mirrored: false }),
    inspectNative: async () => null,
  };
  const okRes = await new ExecutionEngine(sys, [makeJob(true)], hooks).run('j1', false);
  assert.equal(okRes.units[1].judgement, 'OK');
  assert.equal(okRes.judgement, 'OK');
  const ngRes = await new ExecutionEngine(sys, [makeJob(false)], hooks).run('j1', false);
  assert.equal(ngRes.units[1].judgement, 'NG');
  assert.equal(ngRes.judgement, 'NG');
});

test('analytic scanline roiToRegion matches brute-force pointInRoi bit-exact', () => {
  const { roiToRegion, regionContains } = require('../.test-build/region.js');
  const { pointInRoi } = require('../.test-build/image.js');
  const W = 80, H = 60;
  const shapes = [
    { id: 'c1', name: 'c1', shape: 'circle', x: 10, y: 8, width: 41, height: 33, maskMode: 'inside' },
    { id: 'c2', name: 'c2', shape: 'circle', x: -5, y: 5, width: 50, height: 40, maskMode: 'outside' },
    { id: 'a1', name: 'a1', shape: 'annulus', x: 12, y: 6, width: 44, height: 44, innerRadius: 0.45, maskMode: 'inside' },
    { id: 'a2', name: 'a2', shape: 'annulus', x: 12, y: 6, width: 44, height: 44, innerRadius: 0.45, maskMode: 'outside' },
    { id: 'r1', name: 'r1', shape: 'rotated-rect', x: 15, y: 12, width: 38, height: 22, angle: 31, maskMode: 'inside' },
    { id: 'r2', name: 'r2', shape: 'rotated-rect', x: 15, y: 12, width: 38, height: 22, angle: -17, maskMode: 'outside' },
    { id: 'p1', name: 'p1', shape: 'polygon', x: 0, y: 0, width: W, height: H, points: [{ x: 10, y: 10 }, { x: 65, y: 14 }, { x: 50, y: 52 }, { x: 25, y: 30 }, { x: 8, y: 45 }], maskMode: 'inside' },
    { id: 'p2', name: 'p2', shape: 'free', x: 0, y: 0, width: W, height: H, points: [{ x: 5, y: 5 }, { x: 70, y: 12 }, { x: 40, y: 55 }], maskMode: 'outside' },
  ];
  for (const roi of shapes) {
    const reg = roiToRegion(roi, W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        assert.equal(regionContains(reg, x, y), pointInRoi(x, y, roi), `${roi.name} mismatch at (${x},${y})`);
      }
    }
  }
});

test('buildInputTensorFromRgb matches buildInputTensor (RGBA) identically', () => {
  const { buildInputTensor, buildInputTensorFromRgb } = require('../.test-build/onnx.js');
  const w = 4, h = 3;
  const rgba = new Uint8Array(w * h * 4);
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const r = (i * 19) % 256, g = (i * 43 + 7) % 256, b = (i * 71 + 13) % 256;
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255;
    rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b;
  }
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  assert.deepEqual(buildInputTensorFromRgb(rgb, w, h, mean, std), buildInputTensor(rgba, w, h, mean, std));
});

test('roiToRegion circle/annulus boundary known values (mask single source)', () => {
  // The mask definition every path shares (buildMask included, via
  // roiToRegion -> maskFromRegion): integer pixel coordinates go into
  // d = ((x-cx)/rx)^2 + ((y-cy)/ry)^2 as-is; circle inside iff d <= 1,
  // annulus inside iff d <= 1 and d >= innerRadius^2. Expected values
  // below were computed independently from that equation (brute force),
  // not from the scanline implementation, so a boundary change of even
  // 1px (e.g. reintroducing rounded OpenCV ellipse drawing) fails here.
  const { roiToRegion, regionStats, regionContains } = require('../.test-build/region.js');
  const runsOf = (reg, y) => {
    const out = [];
    for (let i = 0; i < reg.runs.length; i += 3) {
      if (reg.runs[i] === y) out.push([reg.runs[i], reg.runs[i + 1], reg.runs[i + 2]]);
    }
    return out;
  };

  // Circle centre (5,5) r=5: d=1 boundary pixels are inside, including
  // the rightmost/bottommost (10,5)/(5,10) and (2,1)/(1,2) (9+16=25).
  const circle = { id: 'c', name: 'c', shape: 'circle', x: 0, y: 0, width: 10, height: 10, maskMode: 'inside' };
  const rc = roiToRegion(circle, 20, 20);
  assert.equal(regionStats(rc).area, 81);
  assert.deepEqual(
    (({ x, y, width, height }) => [x, y, width, height])(regionStats(rc)),
    [0, 0, 11, 11],
  );
  for (const [x, y] of [[0, 5], [10, 5], [5, 0], [5, 10], [2, 1], [1, 2], [5, 5]]) {
    assert.equal(regionContains(rc, x, y), true, `circle inside (${x},${y})`);
  }
  for (const [x, y] of [[11, 5], [5, 11], [1, 1], [0, 0], [10, 10]]) {
    assert.equal(regionContains(rc, x, y), false, `circle outside (${x},${y})`);
  }
  assert.deepEqual(runsOf(rc, 5), [[5, 0, 11]]);

  // Annulus centre (5,5) r=5, innerRadius 0.6: inner boundary d=0.36
  // (dist^2=9, e.g. (8,5)) is inside; dist^2=8 ((7,7)) is in the hole.
  const annulus = { id: 'a', name: 'a', shape: 'annulus', x: 0, y: 0, width: 10, height: 10, innerRadius: 0.6, maskMode: 'inside' };
  const ra = roiToRegion(annulus, 20, 20);
  assert.equal(regionStats(ra).area, 56);
  for (const [x, y] of [[8, 5], [2, 5], [5, 8], [5, 2], [8, 6], [0, 5], [10, 5]]) {
    assert.equal(regionContains(ra, x, y), true, `annulus inside (${x},${y})`);
  }
  for (const [x, y] of [[7, 7], [7, 6], [5, 5], [11, 5], [1, 1]]) {
    assert.equal(regionContains(ra, x, y), false, `annulus outside (${x},${y})`);
  }
  assert.deepEqual(runsOf(ra, 5), [[5, 0, 3], [5, 8, 11]]);

  // Non-square ellipse, fractional centre/radii (41x33 at (10,8)):
  // centre (30.5,24.5), rx=20.5, ry=16.5. No rounding anywhere.
  const ellipse = { id: 'e', name: 'e', shape: 'circle', x: 10, y: 8, width: 41, height: 33, maskMode: 'inside' };
  const re = roiToRegion(ellipse, 80, 60);
  assert.equal(regionStats(re).area, 1056);
  assert.deepEqual(
    (({ x, y, width, height }) => [x, y, width, height])(regionStats(re)),
    [11, 9, 40, 32],
  );
  assert.deepEqual(runsOf(re, 9), [[9, 24, 38]]);
  assert.deepEqual(runsOf(re, 24), [[24, 11, 51]]);
  assert.deepEqual(runsOf(re, 40), [[40, 24, 38]]);
  assert.deepEqual(runsOf(re, 8), []);
  assert.deepEqual(runsOf(re, 41), []);

  // Annulus 44x44 at (12,6), innerRadius 0.45: centre (34,28), r=22.
  const ring = { id: 'r', name: 'r', shape: 'annulus', x: 12, y: 6, width: 44, height: 44, innerRadius: 0.45, maskMode: 'inside' };
  const rr = roiToRegion(ring, 80, 60);
  assert.equal(regionStats(rr).area, 1212);
  assert.deepEqual(runsOf(rr, 6), [[6, 34, 35]]);
  assert.deepEqual(runsOf(rr, 28), [[28, 12, 25], [28, 44, 57]]);
  assert.deepEqual(runsOf(rr, 50), [[50, 34, 35]]);
});

test('repeat jobName with stopOn ok/ng and switch case jobName', async () => {
  const { collectReferences, isReferenced } = require('../.test-build/references.js');
  const { renameJob } = require('../.test-build/renames.js');
  const { validateJob } = require('../.test-build/validate.js');

  const sys = defaultSystem();
  const subRetry = {
    id: 'sub-retry', name: 'リトライ子', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'job.tries >= 2',
    units: [
      { id: 'sr-1', name: '回数加算', kind: 'arithmetic', params: { expression: 'job.tries = job.tries + 1' } },
    ],
  };
  const subNg = {
    id: 'sub-ng', name: '即NG子', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'false',
    units: [
      { id: 'sn-1', name: '失敗カウント', kind: 'arithmetic', params: { expression: 'job.tries = job.tries + 1' } },
    ],
  };
  const subSwitch = {
    id: 'sub-sw', name: '分岐子', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'true',
    units: [
      { id: 'ss-1', name: '印セット', kind: 'arithmetic', params: { expression: 'job.tag = "from-sub"' } },
    ],
  };
  const parent = {
    id: 'parent-job', name: '親ジョブ', version: 1, imageSave: 'none',
    variables: [
      { id: 'v-t', name: 'tries', scope: 'job', type: 'number', initial: [0] },
      { id: 'v-tag', name: 'tag', scope: 'job', type: 'string', initial: [''] },
    ],
    finalJudgementExpression: 'リトライ001.iterations = 2 and 分岐001.case = "A" and job.tag = "from-sub"',
    units: [
      { id: 'p-rep', name: 'リトライ001', kind: 'repeat', params: { jobName: 'リトライ子', stopOn: 'ok', count: 5, maxCount: 10, timeoutSeconds: 10 }, body: [] },
      { id: 'p-sw', name: '分岐001', kind: 'switch', cases: [{ id: 'c1', label: 'A', condition: 'true', jobName: '分岐子', units: [] }, { id: 'c2', label: 'default', units: [] }] },
    ],
  };

  // Validate / references / renameJob
  assert.equal(validateJob(parent, { system: sys, jobs: [parent, subRetry, subNg, subSwitch] }).errors.length, 0);
  const refs = collectReferences(sys, [parent, subRetry, subNg, subSwitch]);
  assert.equal(isReferenced(refs, 'job', 'リトライ子'), true);
  assert.equal(isReferenced(refs, 'job', '分岐子'), true);
  const renamed = renameJob([parent, subRetry, subNg, subSwitch], 'sub-sw', '分岐子_改');
  assert.equal(renamed[0].units[1].cases[0].jobName, '分岐子_改');

  // Execute retry (stopOn='ok'): succeeds on attempt 2, switch calls subSwitch
  const engine = new ExecutionEngine(sys, [parent, subRetry, subNg, subSwitch], { capture: async () => ({ id: 'f', sourceId: 's', width: 10, height: 10, timestamp: '' }) });
  const r = await engine.run('parent-job', true);
  assert.equal(r.judgement, 'OK');
  assert.equal(r.variables['job.tries'], 2);
  assert.equal(r.variables['job.tag'], 'from-sub');

  // Execute stopOn='ng': stops on first NG (iterations === 1)
  const ngParent = {
    ...parent, id: 'ng-parent', name: 'NG中断親',
    finalJudgementExpression: 'NG中断001.iterations = 1 and NG中断001.lastJudgement = "NG"',
    units: [{ id: 'np-rep', name: 'NG中断001', kind: 'repeat', params: { jobName: '即NG子', stopOn: 'ng', count: 5, maxCount: 10, timeoutSeconds: 10 }, body: [] }],
  };
  const eng2 = new ExecutionEngine(sys, [ngParent, subNg], { capture: async () => ({ id: 'f', sourceId: 's', width: 10, height: 10, timestamp: '' }) });
  const r2 = await eng2.run('ng-parent', true);
  assert.equal(r2.judgement, 'OK');
  assert.equal(r2.variables['job.tries'], 1);

  // Execute stopOn='ok' exhausted: repeat unit judgement is NG
  const exhaustParent = {
    ...parent, id: 'ex-parent', name: '枯渇親',
    finalJudgementExpression: '枯渇001.iterations = 3 and 枯渇001.判定 = "NG"',
    units: [{ id: 'ex-rep', name: '枯渇001', kind: 'repeat', params: { jobName: '即NG子', stopOn: 'ok', count: 3, maxCount: 10, timeoutSeconds: 10 }, body: [] }],
  };
  const eng3 = new ExecutionEngine(sys, [exhaustParent, subNg], { capture: async () => ({ id: 'f', sourceId: 's', width: 10, height: 10, timestamp: '' }) });
  const r3 = await eng3.run('ex-parent', true);
  assert.equal(r3.judgement, 'OK');
  assert.equal(r3.variables['job.tries'], 3);
});

test('job recursion prohibition (direct & indirect) and ignored-body/ignored-units warnings', async () => {
  const { validateJob } = require('../.test-build/validate.js');
  const sys = defaultSystem();

  // Direct self-recursion: A -> A
  const selfJob = {
    id: 'job-a', name: '再帰A', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'true',
    units: [{ id: 'u1', name: '自己呼出', kind: 'job-call', params: { jobName: '再帰A', maxDepth: 10 } }],
  };
  const vSelf = validateJob(selfJob, { system: sys, jobs: [selfJob] });
  assert.equal(vSelf.errors.some((e) => e.code === 'job-recursion'), true);
  const engSelf = new ExecutionEngine(sys, [selfJob], { capture: async () => ({ id: 'f', sourceId: 's', width: 10, height: 10, timestamp: '' }) });
  const rSelf = await engSelf.run('job-a', true);
  assert.equal(rSelf.units[0].judgement, 'NG');
  assert.match(String(rSelf.units[0].outputs.error ?? ''), /再帰呼び出し/);

  // Indirect recursion: B (repeat) -> C (switch) -> B
  const jobB = {
    id: 'job-b', name: '再帰B', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'true',
    units: [{ id: 'ub', name: '反復B', kind: 'repeat', params: { jobName: '再帰C', stopOn: 'none', count: 2, maxCount: 10, timeoutSeconds: 10 }, body: [{ id: 'ub-dead', name: '未使用B', kind: 'break' }] }],
  };
  const jobC = {
    id: 'job-c', name: '再帰C', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: 'true',
    units: [{ id: 'uc', name: '分岐C', kind: 'switch', cases: [{ id: 'cc', label: 'default', jobName: '再帰B', units: [{ id: 'uc-dead', name: '未使用C', kind: 'break' }] }] }],
  };
  const vInd = validateJob(jobB, { system: sys, jobs: [jobB, jobC] });
  assert.equal(vInd.errors.some((e) => e.code === 'job-recursion'), true);
  assert.equal(vInd.warnings.some((w) => w.code === 'ignored-body'), true);
  const vC = validateJob(jobC, { system: sys, jobs: [jobB, jobC] });
  assert.equal(vC.warnings.some((w) => w.code === 'ignored-units'), true);
  const seen = [];
  const engInd = new ExecutionEngine(sys, [jobB, jobC], {
    capture: async () => ({ id: 'f', sourceId: 's', width: 10, height: 10, timestamp: '' }),
    onUnit: (u) => seen.push(u),
  });
  await engInd.run('job-b', true);
  assert.equal(seen.some((u) => u.unitName === '分岐C' && u.judgement === 'NG' && /再帰呼び出し/.test(String(u.outputs.error ?? ''))), true);
});

test('unitTree helpers: insert, update, delete, reorder, collectPrecedingUnits', () => {
  const { collectPrecedingUnits, deleteUnitById, insertUnitIntoTarget, moveUnitInList, replaceListAt, updateUnitById } = require('../.test-build/unitTree.js');
  const root = [
    { id: 'cap', name: '撮像001', kind: 'capture' },
    { id: 'sw', name: '分岐001', kind: 'switch', cases: [{ id: 'c1', label: 'OK', condition: 'true', units: [] }] },
    { id: 'rep', name: '反復001', kind: 'repeat', body: [] },
  ];
  const withCaseChild = insertUnitIntoTarget(root, { kind: 'switch-case', unitId: 'sw', caseId: 'c1', index: 0 }, { id: 'a1', name: 'A1', kind: 'arithmetic' });
  const withBodyChild = insertUnitIntoTarget(withCaseChild, { kind: 'repeat-body', unitId: 'rep', index: 0 }, { id: 'r1', name: 'R1', kind: 'break' });
  const renamed = updateUnitById(withBodyChild, 'a1', (u) => ({ ...u, name: 'A1_改' }));
  assert.equal(renamed[1].cases[0].units[0].name, 'A1_改');
  const prior = collectPrecedingUnits(renamed, { kind: 'switch-case', unitId: 'sw', caseId: 'c1', index: 1 });
  assert.deepEqual(prior.map((u) => u.id), ['cap', 'sw', 'a1']);
  const withTwo = insertUnitIntoTarget(renamed, { kind: 'repeat-body', unitId: 'rep', index: 1 }, { id: 'r2', name: 'R2', kind: 'continue' });
  const moved = replaceListAt(withTwo, { kind: 'repeat-body', unitId: 'rep' }, (list) => moveUnitInList(list, 0, 1));
  assert.deepEqual(moved[2].body.map((u) => u.id), ['r2', 'r1']);
  const deleted = deleteUnitById(moved, 'a1');
  assert.equal(deleted[1].cases[0].units.length, 0);
  // Original input untouched (immutable)
  assert.equal(root[1].cases[0].units.length, 0);
});

test('renameJob: empty intermediate name keeps references, name-first follow', () => {
  const { renameJob } = require('../.test-build/renames.js');
  const child = { id: 'j-child', name: '子ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true', units: [] };
  const parent = {
    id: 'j-parent', name: '親ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true',
    units: [
      { id: 'u-rep', name: '反復001', kind: 'repeat', params: { jobName: '子ジョブ', count: 2 }, body: [] },
      { id: 'u-sw', name: '分岐001', kind: 'switch', cases: [{ id: 'c1', label: 'A', condition: 'true', jobName: '子ジョブ', units: [] }] },
      { id: 'u-call', name: '呼出001', kind: 'job-call', params: { jobName: '子ジョブ', jobId: 'stale' } },
      // Name present but different, id points at the renamed job:
      // name-first means this reference must NOT be rewritten.
      { id: 'u-stale', name: '呼出002', kind: 'job-call', params: { jobName: '無いジョブ', jobId: 'j-child' } },
      // Legacy id-only job-call follows and is healed to the name.
      { id: 'u-legacy', name: '呼出003', kind: 'job-call', params: { jobId: 'j-child' } },
      // Repeat id-only is never read at runtime; rename must not
      // heal it into a jobName (that would switch it to job mode).
      { id: 'u-rep-id', name: '反復002', kind: 'repeat', params: { jobId: 'j-child', count: 2 }, body: [] },
    ],
  };
  // Clearing the name field is an intermediate state: nothing moves.
  const cleared = renameJob([parent, child], 'j-child', '');
  assert.equal(cleared[1].name, '子ジョブ');
  assert.equal(cleared[0].units[0].params.jobName, '子ジョブ');
  assert.equal(cleared[0].units[1].cases[0].jobName, '子ジョブ');
  assert.equal(renameJob([parent, child], 'j-child', '  ')[0].units[0].params.jobName, '子ジョブ');
  const renamed = renameJob([parent, child], 'j-child', '子ジョブ改');
  assert.equal(renamed[0].units[0].params.jobName, '子ジョブ改');
  assert.equal(renamed[0].units[1].cases[0].jobName, '子ジョブ改');
  assert.equal(renamed[0].units[2].params.jobName, '子ジョブ改');
  assert.equal(renamed[0].units[2].params.jobId, 'j-child');
  assert.equal(renamed[0].units[3].params.jobName, '無いジョブ');
  assert.equal(renamed[0].units[3].params.jobId, 'j-child');
  assert.equal(renamed[0].units[4].params.jobName, '子ジョブ改');
  assert.equal(renamed[0].units[5].params.jobName, undefined);
});

test('decideJobNameEdit: blank edit restores the current name display', () => {
  const { decideJobNameEdit } = require('../.test-build/renames.js');
  assert.deepEqual(decideJobNameEdit('子ジョブ', ''), { kind: 'restore', name: '子ジョブ' });
  assert.deepEqual(decideJobNameEdit('子ジョブ', '   '), { kind: 'restore', name: '子ジョブ' });
  assert.deepEqual(decideJobNameEdit('子ジョブ', '子ジョブ'), { kind: 'unchanged', name: '子ジョブ' });
  assert.deepEqual(decideJobNameEdit('子ジョブ', '子ジョブ改'), { kind: 'rename', name: '子ジョブ改' });
});

test('dead children of job-specified repeat/switch do not count as references', () => {
  const { collectReferences, isReferenced } = require('../.test-build/references.js');
  const { findJobCallCycle, collectJobRefsInUnits } = require('../.test-build/jobRefs.js');
  const sys = defaultSystem();
  const child = { id: 'j-c', name: '子ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true', units: [] };
  const parent = {
    id: 'j-p', name: '親ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true',
    units: [
      {
        id: 'u-rep', name: '反復001', kind: 'repeat', params: { jobName: '子ジョブ', count: 2 },
        body: [
          // Would be a self-cycle and an ROI reference if it ran.
          { id: 'u-dead-call', name: '死呼出', kind: 'job-call', params: { jobName: '親ジョブ' } },
          { id: 'u-dead-gray', name: '死検査', kind: 'inspection', inspectionType: 'gray', captureBlockName: '死撮像', roiRefs: ['ROI001'], params: {}, judgement: [] },
        ],
      },
      {
        id: 'u-sw', name: '分岐001', kind: 'switch',
        cases: [{
          id: 'c1', label: 'A', condition: 'true', jobName: '子ジョブ',
          units: [{ id: 'u-dead-call2', name: '死呼出2', kind: 'job-call', params: { jobName: '無いジョブ' } }],
        }],
      },
    ],
  };
  assert.equal(findJobCallCycle(parent, [parent, child]), null);
  assert.deepEqual(collectJobRefsInUnits(parent.units).map((r) => r.jobName), ['子ジョブ', '子ジョブ']);
  const refs = collectReferences(sys, [parent, child]);
  assert.equal(isReferenced(refs, 'job', '子ジョブ'), true);
  assert.equal(isReferenced(refs, 'job', '親ジョブ'), false);
  assert.equal(isReferenced(refs, 'roi', 'ROI001'), false);
  const v = validateJob(parent, { system: sys, jobs: [parent, child] });
  assert.equal(v.errors.some((e) => e.code === 'job-recursion'), false);
  assert.equal(v.needsReassign.some((e) => /無いジョブ/.test(e.message)), false);
  assert.equal(v.warnings.some((w) => w.code === 'ignored-body'), true);
  assert.equal(v.warnings.some((w) => w.code === 'ignored-units'), true);
  // The same reference in an executed position still counts.
  const live = { ...parent, units: [{ id: 'u-live', name: '生呼出', kind: 'job-call', params: { jobName: '親ジョブ' } }] };
  assert.deepEqual(findJobCallCycle(live, [live, child]), ['親ジョブ', '親ジョブ']);
});

test('block JSON edit finds nested switch-case and repeat-body blocks', () => {
  const { applyBlockJson } = require('../.test-build/blockJson.js');
  const sys = defaultSystem();
  const job = {
    id: 'j-nest', name: 'ネストジョブ', version: 1, imageSave: 'none',
    variables: [{ id: 'v1', name: 'count', scope: 'job', type: 'number', initial: [0] }],
    finalJudgementExpression: '本体計算001.判定 = OK',
    units: [
      {
        id: 'u-sw', name: '分岐001', kind: 'switch',
        cases: [{ id: 'c1', label: 'A', condition: 'true', units: [{ id: 'u-case-wait', name: 'ケース待機001', kind: 'wait', params: { message: '旧', timeoutSeconds: 0 } }] }],
      },
      {
        id: 'u-rep', name: '反復001', kind: 'repeat', params: { count: 2, until: '本体計算001.ok' },
        body: [{ id: 'u-body-calc', name: '本体計算001', kind: 'arithmetic', params: { expression: 'job.count = job.count + 1' } }],
      },
    ],
  };
  const caseWait = job.units[0].cases[0].units[0];
  const okCase = applyBlockJson(sys, [job], job.id, caseWait.id, { ...caseWait, params: { message: '新', timeoutSeconds: 0 } });
  assert.equal(okCase.ok, true, okCase.ok ? '' : okCase.error);
  assert.equal(okCase.jobs[0].units[0].cases[0].units[0].params.message, '新');
  // Rename of a body block follows into until + final expression.
  const bodyCalc = job.units[1].body[0];
  const okBody = applyBlockJson(sys, [job], job.id, bodyCalc.id, { ...bodyCalc, name: '本体計算改' });
  assert.equal(okBody.ok, true, okBody.ok ? '' : okBody.error);
  assert.equal(okBody.jobs[0].units[1].body[0].name, '本体計算改');
  assert.equal(okBody.jobs[0].units[1].params.until, '本体計算改.ok');
  assert.equal(okBody.jobs[0].finalJudgementExpression, '本体計算改.判定 = OK');
  // A broken nested edit is rejected with the nested path.
  const bad = applyBlockJson(sys, [job], job.id, caseWait.id, { ...caseWait, params: { message: '新', noSuchKey: 1 } });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /job\.units\[0\]\.cases\[0\]\.units\[0\]\.params\.noSuchKey/);
  const missing = applyBlockJson(sys, [job], job.id, 'no-such-unit', caseWait);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /対象ブロックがありません/);
});

test('repeat until candidates include body blocks, exclude the repeat itself', () => {
  const { repeatUntilBlocks, collectExecutedUnits } = require('../.test-build/unitTree.js');
  const prior = [{ id: 'u-cap', name: '撮像001', kind: 'capture' }];
  const repeat = {
    id: 'u-rep', name: '反復001', kind: 'repeat', params: { count: 3 },
    body: [
      { id: 'u-gray', name: '本体検査001', kind: 'inspection', inspectionType: 'gray' },
      {
        id: 'u-sw', name: '本体分岐001', kind: 'switch',
        cases: [
          { id: 'c1', label: 'A', condition: 'true', units: [{ id: 'u-case', name: 'ケース検査001', kind: 'inspection', inspectionType: 'gray' }] },
          { id: 'c2', label: 'B', condition: 'false', jobName: '子ジョブ', units: [{ id: 'u-dead', name: '死検査001', kind: 'inspection', inspectionType: 'gray' }] },
        ],
      },
    ],
  };
  assert.deepEqual(
    repeatUntilBlocks(prior, repeat).map((b) => b.name),
    ['撮像001', '本体検査001', '本体分岐001', 'ケース検査001'],
  );
  // Job mode: the body does not run, so its blocks are not candidates.
  const jobRepeat = { ...repeat, params: { count: 3, jobName: '子ジョブ' } };
  assert.deepEqual(repeatUntilBlocks(prior, jobRepeat).map((b) => b.name), ['撮像001']);
  assert.deepEqual(collectExecutedUnits([repeat]).map((u) => u.name),
    ['反復001', '本体検査001', '本体分岐001', 'ケース検査001']);
  // Validation: until may reference a body block, not the repeat itself.
  const sys = defaultSystem();
  const mkJob = (until) => ({
    id: 'j-until', name: '終了条件ジョブ', version: 1, imageSave: 'none',
    variables: [{ id: 'v1', name: 'count', scope: 'job', type: 'number', initial: [0] }],
    finalJudgementExpression: 'true',
    units: [{
      id: 'u-rep', name: '反復001', kind: 'repeat', params: { count: 3, until },
      body: [{ id: 'u-calc', name: '本体計算001', kind: 'arithmetic', params: { expression: 'job.count = job.count + 1' } }],
    }],
  });
  assert.equal(validateJob(mkJob('本体計算001.ok'), { system: sys, jobs: [] }).errors.length, 0);
  const selfRef = validateJob(mkJob('反復001.iterations >= 2'), { system: sys, jobs: [] });
  assert.equal(selfRef.errors.some((e) => /自身/.test(e.message)), true);
});

test('duplicate job name is a validation error', () => {
  const sys = defaultSystem();
  const a = { id: 'j-a', name: '同名ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true', units: [] };
  const b = { id: 'j-b', name: '同名ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true', units: [] };
  const v = validateJob(a, { system: sys, jobs: [a, b] });
  assert.equal(v.errors.some((e) => e.code === 'duplicate-name' && e.path === 'job.name'), true);
  assert.equal(validateJob(a, { system: sys, jobs: [a] }).errors.length, 0);
});

test('expression input: token insertion padding and syntax-check false positives', () => {
  const { insertExpressionToken, checkExpressionSyntax } = require('../.test-build/expressionInput.js');
  // Operator chip then picked output must not glue into one name.
  let step = insertExpressionToken('検査001.ok', '検査001.ok'.length, '検査001.ok'.length, 'and');
  assert.equal(step.value, '検査001.ok and');
  step = insertExpressionToken(step.value, step.caret, step.caret, '検査002.ok');
  assert.equal(step.value, '検査001.ok and 検査002.ok');
  // Output picked right after a symbolic operator / before a keyword.
  assert.equal(insertExpressionToken('検査001.count >', '検査001.count >'.length, '検査001.count >'.length, '検査002.count').value, '検査001.count > 検査002.count');
  assert.equal(insertExpressionToken('and 検査002.ok', 0, 0, '検査001.ok').value, '検査001.ok and 検査002.ok');
  // No padding inside parentheses / subscripts / function calls.
  assert.equal(insertExpressionToken('abs()', 4, 4, '検査001.count').value, 'abs(検査001.count)');
  assert.equal(insertExpressionToken('検査001.ok', '検査001.ok'.length, '検査001.ok'.length, ')').value, '検査001.ok)');
  assert.equal(insertExpressionToken('検査001.count', '検査001.count'.length, '検査001.count'.length, '>=').value, '検査001.count >=');
  // Quote chip (arithmetic): closing quote glues to the identifier
  // before it, opening quote glues to the text after it, and a token
  // inserted inside quotes is not padded away from the string.
  assert.equal(insertExpressionToken('job.label = abc', 'job.label = abc'.length, 'job.label = abc'.length, '"').value, 'job.label = abc"');
  assert.equal(insertExpressionToken('abc', 0, 0, '"').value, '"abc');
  assert.equal(insertExpressionToken('job.label =', 'job.label ='.length, 'job.label ='.length, '"').value, 'job.label = "');
  assert.equal(insertExpressionToken('""', 1, 1, 'abc').value, '"abc"');
  assert.equal(insertExpressionToken('"abc"', 4, 4, 'def').value, '"abcdef"');

  const blocks = [
    { name: '検査001', kind: 'inspection', inspectionType: 'gray', roiRefs: ['ROI001'] },
    { name: 'ブロブ001', kind: 'inspection', inspectionType: 'blob', roiRefs: ['ROI001'] },
  ];
  // Empty final expression is allowed (always NG), not an input error.
  assert.equal(checkExpressionSyntax('', 'final', blocks, undefined, [], true), null);
  assert.equal(checkExpressionSyntax('', 'arithmetic', blocks, undefined, ['job.count'], false).ok, false);
  // Division whose mock denominator evaluates to 0 is not a syntax error.
  assert.equal(checkExpressionSyntax('検査001.count / (検査001.mean - 1) > 0', 'final', blocks, undefined, [], true).ok, true);
  assert.equal(checkExpressionSyntax('検査001.count / 0 > 0', 'final', blocks, undefined, [], true).ok, true);
  // Array subscripts on mock scalars are not syntax errors.
  assert.equal(checkExpressionSyntax('ブロブ001.RetRoi[0].area > 0', 'final', blocks, undefined, [], true).ok, true);
  assert.equal(checkExpressionSyntax('job.values[1] > 0', 'final', blocks, undefined, ['job.values'], true).ok, true);
  assert.equal(checkExpressionSyntax('len(ブロブ001.areas) >= 1 and ブロブ001.areas[*] > 0', 'final', blocks, undefined, [], true).ok, true);
  // Real syntax / reference errors are still reported.
  assert.equal(checkExpressionSyntax('検査001.ok and', 'final', blocks, undefined, [], true).ok, false);
  assert.equal(checkExpressionSyntax('無い検査.ok', 'final', blocks, undefined, [], true).ok, false);
});

test('ineffective settings warn: stopOn without job, id-only job references', () => {
  const sys = defaultSystem();
  const child = { id: 'j-c', name: '子ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true', units: [] };
  const job = {
    id: 'j-warn', name: '警告ジョブ', version: 1, imageSave: 'none', variables: [], finalJudgementExpression: 'true',
    units: [
      { id: 'u-rep', name: '反復001', kind: 'repeat', params: { count: 2, stopOn: 'ok' }, body: [] },
      { id: 'u-rep-id', name: '反復002', kind: 'repeat', params: { count: 2, jobId: 'j-c' }, body: [] },
      {
        id: 'u-sw', name: '分岐001', kind: 'switch',
        cases: [{ id: 'c1', label: 'default', jobId: 'j-c', units: [] }],
      },
      { id: 'u-call-id', name: '呼出001', kind: 'job-call', params: { jobId: 'j-c' } },
      { id: 'u-call-both', name: '呼出002', kind: 'job-call', params: { jobName: '子ジョブ', jobId: 'stale' } },
    ],
  };
  const v = validateJob(job, { system: sys, jobs: [job, child] });
  assert.equal(v.errors.length, 0, JSON.stringify(v.errors));
  const byPath = (path) => v.warnings.filter((w) => w.path === path);
  assert.equal(byPath('job.units[0].params.stopOn').some((w) => w.code === 'ineffective-setting'), true);
  assert.equal(byPath('job.units[1].params.jobId').some((w) => w.code === 'ineffective-setting' && /本体ブロックが実行/.test(w.message)), true);
  assert.equal(byPath('job.units[2].cases[0].jobId').some((w) => w.code === 'ineffective-setting'), true);
  assert.equal(byPath('job.units[3].params.jobId').some((w) => w.code === 'id-only-reference'), true);
  assert.equal(byPath('job.units[4].params.jobId').some((w) => w.code === 'ineffective-setting'), true);
  // No duplicate generic legacy warning for the same jobId keys.
  assert.equal(v.warnings.some((w) => w.code === 'legacy-param'), false);
  // stopOn with an execution job is effective: no warning.
  const okJob = {
    ...job, id: 'j-ok', name: '正常ジョブ',
    units: [{ id: 'u-rep', name: '反復001', kind: 'repeat', params: { count: 2, stopOn: 'ok', jobName: '子ジョブ' }, body: [] }],
  };
  const vOk = validateJob(okJob, { system: sys, jobs: [okJob, child] });
  assert.equal(vOk.warnings.some((w) => w.code === 'ineffective-setting'), false);
});

test('wait variable buttons: parse, legacy compatibility, switch branch, simulation', async () => {
  const { parseWaitButtons, resolveWaitOutcome } = require('../.test-build/waitPrompt.js');
  assert.deepEqual(parseWaitButtons('OK, NG、再撮像\n'), ['OK', 'NG', '再撮像']);
  assert.deepEqual(parseWaitButtons([' はい ', '', 'いいえ']), ['はい', 'いいえ']);
  assert.deepEqual(parseWaitButtons(''), []);
  assert.deepEqual(parseWaitButtons(undefined), []);

  // Legacy string returns keep working.
  assert.deepEqual(resolveWaitOutcome('pressed', { message: '確認' }), {
    action: 'pressed', button: '次へ', buttonIndex: 0, reason: '確認', judgement: 'OK', abort: false,
  });
  assert.deepEqual(resolveWaitOutcome('cancelled', { message: '確認' }), {
    action: 'cancelled', button: '途中終了', buttonIndex: -1, reason: '確認', judgement: 'OK', abort: true,
  });
  assert.deepEqual(resolveWaitOutcome('timeout', { message: '確認', timeoutAction: 'ng-next' }), {
    action: 'timeout', button: '', buttonIndex: -1, reason: '確認', judgement: 'NG', abort: false,
  });

  // Variable buttons feed downstream switch branches via .button / .buttonIndex.
  const sys = defaultSystem();
  const job = {
    id: 'j-wait-btn', name: '可変ボタン待機', version: 1, imageSave: 'none',
    variables: [{ id: 'v1', name: 'picked', scope: 'job', type: 'string', initial: [''] }],
    finalJudgementExpression: '待機001.ok',
    units: [
      { id: 'u-wait', name: '待機001', kind: 'wait', params: { title: '目視確認', message: '結果を確認してください', buttons: 'OK, NG, 再撮像', showCancel: false, timeoutSeconds: 0, timeoutAction: 'ng-next' } },
      {
        id: 'u-sw', name: '分岐001', kind: 'switch',
        cases: [
          { id: 'c1', label: 'NG', condition: '待機001.button = "NG"', units: [{ id: 'u-end-ng', name: 'NG終了', kind: 'job-end', params: { judgement: 'NG' } }] },
          { id: 'c2', label: '再撮像', condition: '待機001.buttonIndex = 2', units: [{ id: 'u-calc', name: '再撮像記録', kind: 'arithmetic', params: { expression: 'job.picked = "retry"' } }] },
          { id: 'c3', label: 'default', units: [] },
        ],
      },
    ],
  };
  assert.deepEqual(validateJob(job, { system: sys, jobs: [job] }).errors, []);

  // NG button triggers job-end NG.
  const engNg = new ExecutionEngine(sys, [job], {
    capture: async () => { throw new Error('no capture'); },
    wait: async () => ({ action: 'pressed', button: 'NG', buttonIndex: 1 }),
  });
  const resNg = await engNg.run(job.id, false);
  assert.equal(resNg.judgement, 'NG');
  assert.equal(resNg.units[0].outputs.button, 'NG');
  assert.equal(resNg.units[0].outputs.buttonIndex, 1);

  // Third button (index 2) hits retry branch.
  const engRetry = new ExecutionEngine(sys, [job], {
    capture: async () => { throw new Error('no capture'); },
    wait: async () => ({ action: 'pressed', button: '再撮像', buttonIndex: 2 }),
  });
  const resRetry = await engRetry.run(job.id, false);
  assert.equal(resRetry.judgement, 'OK');
  assert.equal(resRetry.variables['job.picked'], 'retry');

  // Simulation picks first button without invoking wait hook.
  let called = false;
  const engSim = new ExecutionEngine(sys, [job], {
    capture: async () => { throw new Error('no capture'); },
    wait: async () => { called = true; return 'pressed'; },
  });
  const resSim = await engSim.run(job.id, true);
  assert.equal(called, false);
  assert.equal(resSim.units[0].outputs.action, 'simulated');
  assert.equal(resSim.units[0].outputs.button, 'OK');
  assert.equal(resSim.units[0].outputs.buttonIndex, 0);
});

test('engine.cancel() aborts an in-flight job as NG before later units run', async () => {
  const sys = defaultSystem();
  const job = {
    id: 'j-cancel', name: '中断テスト', version: 1, imageSave: 'none',
    variables: [{ id: 'v1', name: 'after', scope: 'job', type: 'number', initial: [0] }],
    finalJudgementExpression: 'true',
    units: [
      { id: 'u-wait', name: '待機001', kind: 'wait', params: { message: '待機中', buttons: 'OK', showCancel: false } },
      { id: 'u-after', name: '後続演算', kind: 'arithmetic', params: { expression: 'job.after = 1' } },
    ],
  };
  let eng;
  eng = new ExecutionEngine(sys, [job], {
    capture: async () => { throw new Error('no capture'); },
    wait: async () => {
      eng.cancel();
      return { action: 'pressed', button: 'OK', buttonIndex: 0 };
    },
  });
  const res = await eng.run(job.id, false);
  assert.equal(res.judgement, 'NG');
  assert.equal(res.variables['job.after'], 0);
  assert.equal(res.units.length, 1);
  assert.equal(eng.isBusy, false);
});

test('face detection: mask translation shifts landmarks/contours and overlay draws them', () => {
  const { planMaskInput, localizeMlkitResult } = require('../.test-build/mlkitMask.js');
  const { buildOverlay } = require('../.test-build/overlay.js');
  const unit = {
    id: 'u-face', name: '顔検出001', kind: 'inspection', inspectionType: 'face',
    rois: [{ id: 'r1', name: 'ROI001', shape: 'rect', x: 50, y: 40, width: 200, height: 200 }],
    params: {}, judgement: [],
  };
  const frame = { id: 'f1', sourceId: 's1', width: 400, height: 400, timestamp: '2026-12-30T00:00:00+09:00' };
  const plan = planMaskInput(unit, frame);
  const raw = {
    count: 2,
    faces: [
      {
        x: 20, y: 10, width: 100, height: 120,
        smilingProbability: 0.84,
        leftEyeOpenProbability: 0.95,
        rightEyeOpenProbability: 0.92,
        headEulerAngleY: 5,
        landmarks: [{ type: 4, name: 'leftEye', x: 40, y: 50 }],
        contours: [{ type: 6, name: 'leftEye', points: [{ x: 35, y: 50 }, { x: 45, y: 50 }, { x: 40, y: 55 }] }],
      },
      // Outside the mask after shift (x=350,y=350) -> dropped.
      { x: 300, y: 310, width: 40, height: 40, landmarks: [], contours: [] },
    ],
  };
  const loc = localizeMlkitResult('face', raw, plan, 50, 40);
  assert.equal(loc.count, 1);
  assert.equal(loc.faces.length, 1);
  assert.equal(loc.faces[0].x, 70);
  assert.equal(loc.faces[0].y, 50);
  assert.equal(loc.faces[0].landmarks[0].x, 90);
  assert.equal(loc.faces[0].landmarks[0].y, 90);
  assert.equal(loc.faces[0].contours[0].points[0].x, 85);
  assert.equal(loc.faces[0].contours[0].points[0].y, 90);

  const ov = buildOverlay({ unit, outputs: loc, judgement: 'OK', rois: unit.rois });
  assert.equal(ov.items.some((it) => it.kind === 'rect' && it.label === '顔 笑顔84%'), true);
  assert.equal(ov.items.some((it) => it.kind === 'point' && it.x === 90 && it.y === 90), true);
  // Closed leftEye contour with 3 points -> 3 line segments.
  assert.equal(ov.items.filter((it) => it.kind === 'line').length, 3);
});

test('unified RetRoi: detection blocks emit run-length regions and connect downstream', async () => {
  const { isRoiProducerUnit, regionsFromDetectionResult, rectToRunLengthRegion } = require('../.test-build/detectionRegions.js');
  const { regionStats } = require('../.test-build/region.js');
  const system = defaultSystem();
  system.rois = [{ id: 'roi-full', name: '全画面', shape: 'rect', x: 0, y: 0, width: 100, height: 100, maskMode: 'inside', anchor: 'full' }];

  for (const t of ['area', 'blob', 'geometry', 'ocr', 'barcode', 'pose-mlkit', 'face', 'object-mlkit', 'onnx-detection', 'onnx-segmentation']) {
    assert.equal(isRoiProducerUnit({ kind: 'inspection', inspectionType: t }), true, t);
  }
  assert.equal(regionsFromDetectionResult('barcode', { codes: [{ x: 10, y: 10, width: 20, height: 15 }, { x: 0, y: 0, width: 0, height: 0 }] }, 100, 100).length, 1);
  assert.equal(regionsFromDetectionResult('ocr', { blocks: [{ x: 5, y: 8, width: 40, height: 12 }] }, 100, 100).length, 1);
  assert.equal(isRoiProducerUnit({ kind: 'mask-op' }), true);
  assert.equal(isRoiProducerUnit({ kind: 'inspection', inspectionType: 'gray' }), false);

  // Pose padding + likelihood >= 0.3 preference.
  const poseRegs = regionsFromDetectionResult('pose-mlkit', {
    landmarks: [
      { x: 20, y: 20, likelihood: 0.9 },
      { x: 40, y: 60, likelihood: 0.8 },
      { x: 0, y: 0, likelihood: 0.05 }, // ignored because confident landmarks exist
    ],
  }, 100, 100);
  assert.equal(poseRegs.length, 1);
  const ps = regionStats(poseRegs[0]);
  assert.ok(ps.x < 20 && ps.y < 20 && ps.x + ps.width > 40 && ps.y + ps.height > 60);

  // Direct rect conversion clipping.
  const clipped = rectToRunLengthRegion(-5, 10, 20, 15, 100, 100);
  const cs = regionStats(clipped);
  assert.deepEqual({ x: cs.x, y: cs.y, width: cs.width, height: cs.height }, { x: 0, y: 10, width: 15, height: 15 });

  // End-to-end engine: face -> mask-op -> gray.
  const job = {
    id: 'j-det-roi',
    name: '検出ROI連携',
    version: 1,
    imageSave: 'none',
    variables: [],
    finalJudgementExpression: '濃淡検査001.判定 = OK',
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: system.captureUnits[0].name },
      { id: 'u2', name: '顔検出001', kind: 'inspection', inspectionType: 'face', captureBlockName: '撮像001', roiRefs: ['全画面'], params: {}, judgement: [{ output: 'count', min: 1 }] },
      { id: 'u3', name: 'マスク演算001', kind: 'mask-op', captureBlockName: '撮像001', maskInput1: '顔検出001', params: { operation: 'dilation', radius: 1 } },
      { id: 'u4', name: '濃淡検査001', kind: 'inspection', inspectionType: 'gray', captureBlockName: '撮像001', roiBlockName: 'マスク演算001', params: {}, judgement: [{ output: 'mean', min: 0, max: 255 }] },
      { id: 'u5', name: '濃淡直接001', kind: 'inspection', inspectionType: 'gray', captureBlockName: '撮像001', roiBlockName: '顔検出001', params: {}, judgement: [{ output: 'mean', min: 0, max: 255 }] },
    ],
  };
  const v = validateJob(job, { system, jobs: [job] });
  assert.equal(v.errors.length, 0, JSON.stringify(v.errors));

  const saved = [];
  const eng = new ExecutionEngine(system, [job], {
    capture: async () => ({ id: 'f1', sourceId: 'src-back', width: 100, height: 100, timestamp: '2026-12-30T00:00:00+09:00', raster: demoRaster(100, 100) }),
    inspectNative: async (unit) => {
      if (unit.inspectionType === 'face') {
        return {
          count: 1,
          faces: [{ x: 10, y: 20, width: 30, height: 40, landmarks: [], contours: [] }],
        };
      }
      return null;
    },
    saveRegions: async ({ blockName, regions }) => {
      saved.push({ blockName, count: regions.length });
      return regions.map((_, i) => `mem://${blockName}/${i}.hgr`);
    },
  });
  const res = await eng.run(job.id, false);
  assert.equal(res.judgement, 'OK', JSON.stringify(res.judgementReasons));
  const faceUnit = res.units.find((u) => u.unitName === '顔検出001');
  assert.equal(faceUnit.outputs.RetRoi.length, 1);
  assert.equal(faceUnit.outputs.RetRoi[0].area, 30 * 40);
  assert.equal(faceUnit.outputs.RetRoi[0].file, 'mem://顔検出001/0.hgr');
  assert.equal(faceUnit.outputs.rois.length, 1);
  assert.ok(saved.some((s) => s.blockName === '顔検出001' && s.count === 1));
  assert.equal(res.units.find((u) => u.unitName === 'マスク演算001').judgement, 'OK');
  assert.equal(res.units.find((u) => u.unitName === '濃淡直接001').judgement, 'OK');
});

test('unified RetRoi: barcode rectangle connects downstream as roiBlockName', async () => {
  const system = defaultSystem();
  system.rois = [{ id: 'roi-full', name: '全画面', shape: 'rect', x: 0, y: 0, width: 100, height: 100, maskMode: 'inside', anchor: 'full' }];
  const job = {
    id: 'j-barcode-roi',
    name: 'コードROI連携',
    version: 1,
    imageSave: 'none',
    variables: [],
    finalJudgementExpression: '濃淡検査001.判定 = OK',
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: system.captureUnits[0].name },
      { id: 'u2', name: 'コード読取001', kind: 'inspection', inspectionType: 'barcode', method: 'mlkit', captureBlockName: '撮像001', roiRefs: ['全画面'], params: {}, judgement: [{ output: 'count', min: 1 }] },
      { id: 'u3', name: '濃淡検査001', kind: 'inspection', inspectionType: 'gray', captureBlockName: '撮像001', roiBlockName: 'コード読取001', params: {}, judgement: [{ output: 'mean', min: 0, max: 255 }] },
    ],
  };
  const v = validateJob(job, { system, jobs: [job] });
  assert.equal(v.errors.length, 0, JSON.stringify(v.errors));

  const eng = new ExecutionEngine(system, [job], {
    capture: async () => ({ id: 'f1', sourceId: 'src-back', width: 100, height: 100, timestamp: '2026-12-31T00:00:00+09:00', raster: demoRaster(100, 100) }),
    inspectNative: async (unit) => {
      if (unit.inspectionType === 'barcode') {
        return {
          count: 1,
          values: ['ABC123'],
          valuesText: 'ABC123',
          codes: [{ value: 'ABC123', format: 'qr', x: 10, y: 15, width: 20, height: 25 }],
        };
      }
      return null;
    },
  });
  const res = await eng.run(job.id, false);
  assert.equal(res.judgement, 'OK', JSON.stringify(res.judgementReasons));
  const codeUnit = res.units.find((u) => u.unitName === 'コード読取001');
  assert.equal(codeUnit.outputs.RetRoi.length, 1);
  assert.equal(codeUnit.outputs.RetRoi[0].area, 20 * 25);
  assert.equal(res.units.find((u) => u.unitName === '濃淡検査001').judgement, 'OK');
});

test('unified RetRoi: onnx-segmentation (rf-detr-seg & generic) emits run-length pixel masks and filters by plan', () => {
  const { decodeSegmentation, resolveOnnxParams } = require('../.test-build/onnx.js');
  const { planMaskInput, filterOnnxResult } = require('../.test-build/mlkitMask.js');
  const { regionStats } = require('../.test-build/region.js');

  // rf-detr-seg: [1,1,1] logits, [1,1,4] boxes, [1,1,2,2] mask logits (only (1,0) & (1,1) positive)
  const rfParams = resolveOnnxParams('onnx-segmentation', { modelUri: 'm.onnx', contract: 'rf-detr-seg', scoreThreshold: 0.5, maskThreshold: 0.5, labels: 'person' });
  const rfGeo = { sourceWidth: 40, sourceHeight: 40, offsetX: 10, offsetY: 20, inputWidth: 40, inputHeight: 40, frameWidth: 100, frameHeight: 100 };
  const rfOut = decodeSegmentation({
    pred_logits: { dims: [1, 1, 1], data: [4.0] },
    pred_boxes: { dims: [1, 1, 4], data: [0.5, 0.5, 1.0, 1.0] },
    pred_masks: { dims: [1, 1, 2, 2], data: [-5, 5, -5, 5] },
  }, rfParams, rfGeo);
  assert.equal(rfOut.__regions.length, 1);
  const rfs = regionStats(rfOut.__regions[0]);
  // Right half of crop [10..50) x [20..60) -> [30..50) x [20..60)
  assert.deepEqual({ x: rfs.x, y: rfs.y, width: rfs.width, height: rfs.height, area: rfs.area }, { x: 30, y: 20, width: 20, height: 40, area: 800 });

  // Intersect with a smaller mask plan.
  const unit = {
    id: 'u-seg', name: 'セグ001', kind: 'inspection', inspectionType: 'onnx-segmentation',
    rois: [{ id: 'r1', name: 'ROI001', shape: 'rect', x: 10, y: 20, width: 40, height: 20 }],
    params: {}, judgement: [],
  };
  const plan = planMaskInput(unit, { id: 'f1', sourceId: 's1', width: 100, height: 100, timestamp: '2026-12-30T00:00:00+09:00' });
  // Shift centroid into the plan so it survives, then verify __regions is clipped to height=20.
  const filtered = filterOnnxResult('onnx-segmentation', {
    ...rfOut,
    segments: [{ ...rfOut.segments[0], centroidY: 25 }],
  }, plan);
  assert.equal(filtered.__regions.length, 1);
  const fs = regionStats(filtered.__regions[0]);
  assert.equal(fs.height, 20);
  assert.equal(fs.area, 400);

  // generic segmentation: [1,2,2,2] argmax
  const genParams = resolveOnnxParams('onnx-segmentation', { modelUri: 'm.onnx', contract: 'generic', labels: 'bg,person' });
  const genOut = decodeSegmentation({
    output: { dims: [1, 2, 2, 2], data: [1, 1, 0, 1, 0, 0, 5, 0] },
  }, genParams, rfGeo);
  assert.equal(genOut.segments.length, 2);
  assert.equal(genOut.__regions.length, 2);
  const personIdx = genOut.segments.findIndex((s) => s.label === 'person');
  assert.ok(personIdx >= 0);
  const gps = regionStats(genOut.__regions[personIdx]);
  // Cell (x=0, y=1) of 2x2 over [10..50) x [20..60) -> [10..30) x [40..60)
  assert.deepEqual({ x: gps.x, y: gps.y, width: gps.width, height: gps.height, area: gps.area }, { x: 10, y: 40, width: 20, height: 20, area: 400 });
});

test('onnx rf-detr: supports IJToolsUsingOnnxruntime dets/labels/masks names including C=4', () => {
  const { decodeDetection, decodeSegmentation, resolveOnnxParams } = require('../.test-build/onnx.js');
  const { regionStats } = require('../.test-build/region.js');
  const geo = { sourceWidth: 100, sourceHeight: 100, offsetX: 0, offsetY: 0, inputWidth: 100, inputHeight: 100, frameWidth: 100, frameHeight: 100 };

  // Both dets and labels have shape [1, 1, 4] (C=4).
  const detParams = resolveOnnxParams('onnx-detection', { modelUri: 'm.onnx', contract: 'rf-detr', scoreThreshold: 0.5, labels: 'a,b,c,d' });
  const detOut = decodeDetection({
    dets: { dims: [1, 1, 4], data: [0.5, 0.5, 0.4, 0.6] },
    labels: { dims: [1, 1, 4], data: [-5, -5, 4, -5] },
  }, detParams, geo);
  assert.equal(detOut.count, 1);
  assert.equal(detOut.bestLabel, 'c');
  assert.equal(detOut.detections[0].index, 2);

  const segParams = resolveOnnxParams('onnx-segmentation', { modelUri: 'm.onnx', contract: 'rf-detr-seg', scoreThreshold: 0.5, maskThreshold: 0.5, labels: 'a,b,c,d' });
  const segOut = decodeSegmentation({
    dets: { dims: [1, 1, 4], data: [0.5, 0.5, 1.0, 1.0] },
    labels: { dims: [1, 1, 4], data: [-5, 4, -5, -5] },
    masks: { dims: [1, 1, 2, 2], data: [5, -5, 5, -5] },
  }, segParams, geo);
  assert.equal(segOut.count, 1);
  assert.equal(segOut.bestLabel, 'b');
  assert.equal(segOut.__regions.length, 1);
  const st = regionStats(segOut.__regions[0]);
  assert.deepEqual({ x: st.x, y: st.y, width: st.width, height: st.height, area: st.area }, { x: 0, y: 0, width: 50, height: 100, area: 5000 });
});

test('image-save: computeCropRects and sanitizePathSegment', () => {
  const { computeCropRects, sanitizePathSegment, buildSavedImageFileName } = require('../.test-build/imageSave.js');
  assert.equal(sanitizePathSegment('a/b\\c:d*e?f', 'x'), 'a_b_c_d_e_f');
  assert.equal(sanitizePathSegment('..', 'fallback'), 'fallback');
  assert.equal(sanitizePathSegment('   ', 'fallback'), 'fallback');
  const fn = buildSavedImageFileName('person pass', 'b', 0, 2, 'png', new Date(2026, 11, 31, 1, 2, 3));
  assert.equal(fn, '20261231_010203_person_pass_001.png');

  // Full-frame when no ROIs.
  assert.deepEqual(computeCropRects([], 200, 100, { target: 'all', padding: 10, maxCount: 5 }), [
    { x: 0, y: 0, width: 200, height: 100, area: 20000, roiName: '全画面' },
  ]);

  const rois = [
    { id: 'r1', name: 'small', shape: 'rect', x: 10, y: 10, width: 20, height: 20, maskMode: 'inside' },
    { id: 'r2', name: 'big', shape: 'rect', x: 185, y: 80, width: 15, height: 20, maskMode: 'inside' },
    { id: 'r3', name: 'mid', shape: 'rect', x: 50, y: 20, width: 25, height: 15, maskMode: 'inside' },
  ];
  const all = computeCropRects(rois, 200, 100, { target: 'all', padding: 10, maxCount: 2 });
  assert.equal(all.length, 2);
  assert.equal(all[0].x, 0); assert.equal(all[0].y, 0); assert.equal(all[0].width, 40); assert.equal(all[0].height, 40);
  // Clipped at right/bottom frame border.
  assert.equal(all[1].x, 175); assert.equal(all[1].y, 70); assert.equal(all[1].width, 25); assert.equal(all[1].height, 30);

  const first = computeCropRects(rois, 200, 100, { target: 'first', padding: 0, maxCount: 5 });
  assert.equal(first.length, 1); assert.equal(first[0].roiName, 'small');
  const largest = computeCropRects(rois, 200, 100, { target: 'largest', padding: 0, maxCount: 5 });
  assert.equal(largest.length, 1); assert.equal(largest[0].roiName, 'small'); // 400 vs 300 vs 375
});

test('image-save: engine runs full-frame, roiBlockName, simulation, and 0-detection', async () => {
  const system = defaultSystem();
  system.rois = [{ id: 'roi-full', name: '全画面', shape: 'rect', x: 0, y: 0, width: 100, height: 100, maskMode: 'inside', anchor: 'full' }];
  const job = {
    id: 'j-save', name: '画像保存テスト', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: '全体保存.saved = true and 顔保存.count = 1',
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: system.captureUnits[0].name },
      { id: 'u2', name: '全体保存', kind: 'image-save', captureBlockName: '撮像001', params: { target: 'all', format: 'jpg' } },
      { id: 'u3', name: '顔検出001', kind: 'inspection', inspectionType: 'face', captureBlockName: '撮像001', roiRefs: ['全画面'], params: {}, judgement: [] },
      { id: 'u4', name: '顔保存', kind: 'image-save', captureBlockName: '撮像001', roiBlockName: '顔検出001', params: { target: 'first', padding: 5, format: 'png' } },
    ],
  };
  const v = validateJob(job, { system, jobs: [job] });
  assert.equal(v.errors.length, 0, JSON.stringify(v.errors));

  let faceCount = 1;
  const savedCalls = [];
  const eng = new ExecutionEngine(system, [job], {
    capture: async () => ({ id: 'f1', sourceId: 'src-back', uri: 'file:///dummy.jpg', width: 100, height: 100, timestamp: '2026-12-31T00:00:00+09:00', orientation: 0, mirrored: false }),
    inspectNative: async (unit) => {
      if (unit.inspectionType === 'face') {
        return faceCount ? { count: 1, faces: [{ x: 20, y: 30, width: 30, height: 40, landmarks: [], contours: [] }] } : { count: 0, faces: [] };
      }
      return null;
    },
    saveCroppedImages: async ({ blockName, crops, format }) => {
      savedCalls.push({ blockName, crops, format });
      return crops.map((_, i) => `file:///saved/${blockName}_${i}.${format}`);
    },
  });

  // Real run with 1 face.
  const r1 = await eng.run(job.id, false);
  assert.equal(r1.judgement, 'OK', JSON.stringify(r1.judgementReasons));
  assert.equal(savedCalls.length, 2);
  assert.equal(savedCalls[0].blockName, '全体保存');
  assert.equal(savedCalls[1].blockName, '顔保存');
  assert.deepEqual({ x: savedCalls[1].crops[0].x, y: savedCalls[1].crops[0].y, w: savedCalls[1].crops[0].width, h: savedCalls[1].crops[0].height }, { x: 15, y: 25, w: 40, h: 50 });

  // Simulation run does not invoke saveCroppedImages.
  savedCalls.length = 0;
  const rSim = await eng.run(job.id, true);
  assert.equal(rSim.judgement, 'OK');
  assert.equal(savedCalls.length, 0);

  // 0 detections -> clean 0-save result (no crash).
  faceCount = 0;
  const r0 = await eng.run(job.id, false);
  const faceSave = r0.units.find((u) => u.unitName === '顔保存');
  assert.equal(faceSave.outputs.count, 0);
  assert.equal(faceSave.outputs.saved, false);
});

test('sample person-pass-crop-save.json validates cleanly and saves on right-to-left crossing', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const sysPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'samples', 'person-pass-system.json'), 'utf8'));
  const jobPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'samples', 'person-pass-crop-save.json'), 'utf8'));
  const vs = validatePackage(sysPkg);
  assert.equal(vs.errors.length, 0, JSON.stringify(vs.errors));
  assert.equal(vs.warnings.length, 0, JSON.stringify(vs.warnings));
  assert.equal(vs.needsReassign.length, 0, JSON.stringify(vs.needsReassign));

  const vj = validatePackage(jobPkg, { system: sysPkg.payload });
  assert.equal(vj.errors.length, 0, JSON.stringify(vj.errors));
  assert.equal(vj.warnings.length, 0, JSON.stringify(vj.warnings));
  assert.equal(vj.needsReassign.length, 0, JSON.stringify(vj.needsReassign));

  // Run the sample job as-is (4-block loop using `track` with maxMissed=3):
  // Frame 1: x=700 (right of center 500) -> ID #1 entered
  // Frame 2: count=0 (missed detection)   -> ID #1 kept alive by maxMissed=3
  // Frame 3: x=400 (left of center 500)   -> ID #1 crosses right->left, saves once, exits loop!
  const job = JSON.parse(JSON.stringify(jobPkg.payload));
  const frames = [700, null, 400];
  let idx = 0;
  const saves = [];
  const eng = new ExecutionEngine(sysPkg.payload, [job], {
    capture: async () => ({
      id: `f${idx}`, sourceId: 'src-back-person', uri: `file:///frame_${idx}.jpg`,
      width: 1000, height: 1000, timestamp: '2026-12-31T00:00:00+09:00', orientation: 0, mirrored: false,
    }),
    inspectNative: async (unit) => {
      if (unit.inspectionType === 'pose-mlkit') {
        const cx = frames[Math.min(idx++, frames.length - 1)];
        if (cx === null) return { count: 0, landmarks: [] };
        return {
          count: 2,
          landmarks: [
            { type: 11, name: 'leftShoulder', x: cx - 40, y: 200, z: 0, likelihood: 0.95 },
            { type: 12, name: 'rightShoulder', x: cx + 40, y: 400, z: 0, likelihood: 0.95 },
          ],
        };
      }
      return null;
    },
    saveCroppedImages: async ({ blockName, crops, frame }) => {
      saves.push({ blockName, frameId: frame.id, crop: crops[0] });
      return ['file:///saved/person_pass.jpg'];
    },
  });
  const res = await eng.run(job.id, false);
  assert.equal(res.judgement, 'OK', JSON.stringify(res.judgementReasons));
  assert.equal(saves.length, 1);
  assert.equal(saves[0].blockName, '画像保存001');
  assert.equal(saves[0].frameId, 'f2');
  const repeatUnit = res.units.find((u) => u.unitName === '監視ループ001');
  assert.equal(repeatUnit.outputs.iterations, 3);
});

test('EntityTracker: multi-object IDs, maxMissed tolerance, exit, and directional crossing', () => {
  const { EntityTracker } = require('../.test-build/tracker.js');
  const { rectToRunLengthRegion } = require('../.test-build/detectionRegions.js');
  const tracker = new EntityTracker();
  const opts = {
    iouThreshold: 0.2,
    maxDistanceRatio: 0.35,
    maxMissed: 2,
    minHits: 1,
    crossLine: 'vertical-right-to-left',
    linePosition: 0.5,
    outputMode: 'crossed',
  };

  // Frame 1: two objects — A at right (x=600), B at left (x=300)
  const r1 = tracker.update([
    rectToRunLengthRegion(560, 100, 80, 100, 1000, 500),
    rectToRunLengthRegion(260, 100, 80, 100, 1000, 500),
  ], 1000, 500, opts);
  assert.equal(r1.enteredIds.length, 2);
  assert.equal(r1.crossedTracks.length, 0);
  const idA = r1.tracks.find((t) => t.centroidX > 500).id;
  const idB = r1.tracks.find((t) => t.centroidX < 500).id;

  // Frame 2: A missed (missed=1), B moves left->right across 500 (must NOT trigger right-to-left)
  const r2 = tracker.update([
    rectToRunLengthRegion(560, 100, 80, 100, 1000, 500),
  ], 1000, 500, opts);
  assert.equal(r2.crossedTracks.length, 0);
  assert.equal(r2.exitedIds.length, 0);

  // Use a fresh tracker to test missed tolerance + crossing + exit cleanly.
  const t2 = new EntityTracker();
  const f1 = t2.update([rectToRunLengthRegion(560, 100, 80, 100, 1000, 500)], 1000, 500, opts);
  const pid = f1.enteredIds[0];
  t2.update([], 1000, 500, opts); // missed=1
  t2.update([], 1000, 500, opts); // missed=2 (still alive)
  const f4 = t2.update([rectToRunLengthRegion(360, 100, 80, 100, 1000, 500)], 1000, 500, opts);
  assert.equal(f4.crossedTracks.length, 1);
  assert.equal(f4.crossedTracks[0].id, pid);
  assert.equal(f4.outputRegions.length, 1);
  assert.equal(f4.totalCrossed, 1);

  // Stay left -> must NOT double-trigger.
  const f5 = t2.update([rectToRunLengthRegion(200, 100, 80, 100, 1000, 500)], 1000, 500, opts);
  assert.equal(f5.crossedTracks.length, 0);
  assert.equal(f5.totalCrossed, 1);

  // Exceed maxMissed (2) -> exited.
  t2.update([], 1000, 500, opts); // missed=1
  t2.update([], 1000, 500, opts); // missed=2
  const f8 = t2.update([], 1000, 500, opts); // missed=3 -> exit
  assert.deepEqual(f8.exitedIds, [pid]);
  assert.ok(idA !== idB);
});

test('EntityTracker: roi-enter and freehand roi-line crossing + validator + engine', async () => {
  const { EntityTracker } = require('../.test-build/tracker.js');
  const { rectToRunLengthRegion } = require('../.test-build/detectionRegions.js');

  // 1) roi-enter with rect zone: triggers once on entry, no double-trigger while staying inside.
  const zoneRoi = { id: 'z1', name: '進入エリア', shape: 'rect', x: 300, y: 100, width: 200, height: 200, maskMode: 'inside' };
  const tEnter = new EntityTracker();
  const eOpts = { iouThreshold: 0.2, maxDistanceRatio: 0.5, maxMissed: 2, minHits: 1, crossLine: 'roi-enter', linePosition: 0.5, outputMode: 'crossed', triggerRois: [zoneRoi] };
  assert.equal(tEnter.update([rectToRunLengthRegion(100, 150, 60, 60, 1000, 500)], 1000, 500, eOpts).crossedTracks.length, 0);
  assert.equal(tEnter.update([rectToRunLengthRegion(370, 150, 60, 60, 1000, 500)], 1000, 500, eOpts).crossedTracks.length, 1);
  assert.equal(tEnter.update([rectToRunLengthRegion(380, 150, 60, 60, 1000, 500)], 1000, 500, eOpts).totalCrossed, 1);

  // 2) roi-line with freehand polyline (downward vertical zigzag near x=500).
  const polyLine = {
    id: 'l1', name: '通過ライン', shape: 'polyline', x: 480, y: 0, width: 40, height: 500, maskMode: 'inside', lineWidth: 6,
    points: [{ x: 500, y: 0 }, { x: 480, y: 250 }, { x: 520, y: 500 }],
  };
  const tLine = new EntityTracker();
  const lOpts = { iouThreshold: 0.2, maxDistanceRatio: 0.5, maxMissed: 2, minHits: 1, crossLine: 'roi-line', linePosition: 0.5, outputMode: 'crossed', triggerRois: [polyLine] };
  assert.equal(tLine.update([rectToRunLengthRegion(600, 100, 60, 60, 1000, 500)], 1000, 500, lOpts).crossedTracks.length, 0);
  assert.equal(tLine.update([rectToRunLengthRegion(350, 100, 60, 60, 1000, 500)], 1000, 500, lOpts).crossedTracks.length, 1);

  // Facing along downward vector P=(500,0)->Q=(500,500), +x is left (side < 0) and -x is right (side > 0),
  // so x=600 -> x=350 crosses left-to-right relative to the line direction.
  const vLine = {
    id: 'v1', name: '縦フリー線', shape: 'line', x: 500, y: 0, width: 1, height: 500, maskMode: 'inside', lineWidth: 4,
    points: [{ x: 500, y: 0 }, { x: 500, y: 500 }],
  };
  const tDir = new EntityTracker();
  const dirOpts = { iouThreshold: 0.2, maxDistanceRatio: 0.5, maxMissed: 2, minHits: 1, crossLine: 'roi-line-left-to-right', linePosition: 0.5, outputMode: 'crossed', triggerRois: [vLine] };
  tDir.update([rectToRunLengthRegion(600, 100, 60, 60, 1000, 500)], 1000, 500, dirOpts);
  assert.equal(tDir.update([rectToRunLengthRegion(350, 100, 60, 60, 1000, 500)], 1000, 500, dirOpts).crossedTracks.length, 1);

  const tDirRev = new EntityTracker();
  const revOpts = { ...dirOpts, crossLine: 'roi-line-right-to-left' };
  tDirRev.update([rectToRunLengthRegion(600, 100, 60, 60, 1000, 500)], 1000, 500, revOpts);
  assert.equal(tDirRev.update([rectToRunLengthRegion(350, 100, 60, 60, 1000, 500)], 1000, 500, revOpts).crossedTracks.length, 0);

  // 3) Validator requires roiRefs for roi-enter / roi-line*.
  const system = defaultSystem();
  system.rois = [
    { id: 'roi-full', name: '全画面', shape: 'rect', x: 0, y: 0, width: 1000, height: 500, maskMode: 'inside', anchor: 'full' },
    polyLine,
  ];
  const baseJob = {
    id: 'j-track-roi', name: 'ROI線テスト', version: 1, imageSave: 'none', variables: [],
    finalJudgementExpression: '追跡001.totalCrossed >= 1',
    units: [
      { id: 'u1', name: '撮像001', kind: 'capture', captureUnitName: system.captureUnits[0].name },
      { id: 'u2', name: '姿勢001', kind: 'inspection', inspectionType: 'pose-mlkit', captureBlockName: '撮像001', roiRefs: ['全画面'], params: {}, judgement: [] },
      { id: 'u3', name: '追跡001', kind: 'track', captureBlockName: '撮像001', roiBlockName: '姿勢001', params: { crossLine: 'roi-line', outputMode: 'crossed' } },
      { id: 'u4', name: '保存001', kind: 'image-save', captureBlockName: '撮像001', roiBlockName: '追跡001', params: { target: 'first', format: 'jpg' } },
    ],
  };
  assert.ok(validateJob(baseJob, { system, jobs: [baseJob] }).errors.some((e) => /roiRefs/.test(e.message)));

  const okJob = JSON.parse(JSON.stringify(baseJob));
  okJob.units[2].roiRefs = ['通過ライン'];
  okJob.units = [
    {
      id: 'u-rep', name: 'ループ', kind: 'repeat',
      params: { count: 2, maxCount: 2, timeoutSeconds: 10, until: '追跡001.totalCrossed >= 1' },
      body: okJob.units,
    },
  ];
  assert.equal(validateJob(okJob, { system, jobs: [okJob] }).errors.length, 0);

  // 4) Engine end-to-end with polyline crossing.
  const xs = [650, 350];
  let i = 0;
  let saveCount = 0;
  const eng = new ExecutionEngine(system, [okJob], {
    capture: async () => ({ id: `f${i}`, sourceId: 'src-back', uri: 'file:///f.jpg', width: 1000, height: 500, timestamp: '2026-12-31T00:00:00+09:00', orientation: 0, mirrored: false }),
    inspectNative: async (unit) => {
      if (unit.inspectionType === 'pose-mlkit') {
        const cx = xs[Math.min(i++, xs.length - 1)];
        return { count: 2, landmarks: [{ x: cx - 30, y: 120, likelihood: 0.9 }, { x: cx + 30, y: 200, likelihood: 0.9 }] };
      }
      return null;
    },
    saveCroppedImages: async () => { saveCount++; return ['file:///saved/line.jpg']; },
  });
  const res = await eng.run(okJob.id, false);
  assert.equal(res.judgement, 'OK', JSON.stringify(res.judgementReasons));
  assert.equal(saveCount, 1);
});

test('engine.cancel() aborts a repeat loop immediately after current iteration', async () => {
  const system = defaultSystem();
  const job = {
    id: 'j-rep-cancel', name: '繰り返し中断テスト', version: 1, imageSave: 'none',
    variables: [{ id: 'v1', name: 'n', scope: 'job', type: 'number', initial: [0] }],
    finalJudgementExpression: 'job.n >= 1',
    units: [
      {
        id: 'u-rep', name: 'ループ001', kind: 'repeat',
        params: { count: 100, maxCount: 100, timeoutSeconds: 60 },
        body: [
          { id: 'u-inc', name: '加算001', kind: 'arithmetic', params: { expression: 'job.n = job.n + 1' } },
        ],
      },
    ],
  };
  let calls = 0;
  const eng = new ExecutionEngine(system, [job], {
    capture: async () => ({ id: 'f1', sourceId: 'src-back', width: 100, height: 100, timestamp: '2026-12-31T00:00:00+09:00', orientation: 0, mirrored: false }),
    onUnit: () => {
      calls++;
      if (calls === 2) eng.cancel();
    },
  });
  const res = await eng.run(job.id, false);
  assert.equal(res.judgement, 'NG');
  assert.equal(res.variables['job.n'], 2);
  assert.equal(eng.isBusy, false);
});

test('captureMode setting: valid on phone/uvc, rejected on invalid value or non-camera source', () => {
  const { validateCaptureSettings } = require('../.test-build/captureSettings.js');
  for (const kind of ['phone-back', 'phone-front', 'usb-uvc']) {
    assert.deepEqual(validateCaptureSettings(kind, { captureMode: 'photo' }, 's'), []);
    assert.deepEqual(validateCaptureSettings(kind, { captureMode: 'snapshot' }, 's'), []);
    assert.ok(validateCaptureSettings(kind, { captureMode: 'video' }, 's').length > 0);
  }
  for (const kind of ['axis-vapix', 'onvif', 'image-file', 'folder']) {
    assert.ok(validateCaptureSettings(kind, { captureMode: 'snapshot' }, 's').length > 0);
  }
});

const {summarizeRuns}=require('../.test-build/aggregate.js');
function smSystem(){
  const sys=auditSystem();
  sys.variables=[{id:'v-state',name:'状態',scope:'system',type:'string',initial:[''],persist:true}];
  return sys;
}
function smJob(cases,params={},final='状態遷移001.判定 = OK'){
  return {id:'j-sm',name:'作業支援テスト',version:1,imageSave:'none',finalJudgementExpression:final,
    variables:[{id:'v1',name:'回数',scope:'job',type:'number',initial:[0]}],
    units:[{id:'u-sm',name:'状態遷移001',kind:'state-machine',
      params:{stateVariable:'system.状態',initialState:cases[0].label,...params},cases}]};
}
async function smRun(cases,params,hooks={},sim=false,final){
  const job=smJob(cases,params,final);
  const eng=new ExecutionEngine(smSystem(),[job],{capture:async()=>auditFrame(),...hooks});
  return eng.run(job.id,sim);
}
const smOut=(r)=>r.units.find(u=>u.unitName==='状態遷移001').outputs;

test('state-machine: transitions, terminal, event record, variable write-back',async()=>{
  const r=await smRun([
    {id:'c1',label:'工程1',guidance:'部品をセット',transitions:[{next:'工程2'}],units:[{id:'a1',name:'加算001',kind:'arithmetic',params:{expression:'job.回数 = job.回数 + 1'}}]},
    {id:'c2',label:'工程2',transitions:[{condition:'job.回数 >= 1',next:'完了'}],units:[]},
    {id:'c3',label:'完了',terminal:true,units:[]},
  ]);
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.equal(r.variables['system.状態'],'完了');
  const out=smOut(r);
  assert.equal(out.state,'完了');
  assert.equal(out.transitionCount,2);
  assert.deepEqual(out.transitions.map(t=>[t.from,t.to,t.reason]),[['工程1','工程2','condition'],['工程2','完了','condition']]);
  assert.ok(out.transitions.every(t=>typeof t.at==='string'&&t.stayMs>=0));
  assert.ok('工程1' in out.stateDurations&&'完了' in out.stateDurations);
});

test('state-machine: resume from persisted state variable',async()=>{
  const job=smJob([
    {id:'c1',label:'工程1',transitions:[{next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ]);
  const eng=new ExecutionEngine(smSystem(),[job],{capture:async()=>auditFrame()});
  // Default: a leftover terminal state does not end the next run at once.
  const r0=await eng.run(job.id,false,{initialVariables:{'system.状態':'完了'}});
  assert.equal(r0.judgement,'OK');
  assert.equal(smOut(r0).transitionCount,1);
  job.units[0].params.resumeState=true;
  const r=await eng.run(job.id,false,{initialVariables:{'system.状態':'完了'}});
  assert.equal(r.judgement,'OK');
  assert.equal(smOut(r).transitionCount,0);
  const r2=await eng.run(job.id,false,{initialVariables:{'system.状態':'存在しない状態'}});
  assert.equal(smOut(r2).判定,'NG');
  assert.match(smOut(r2).judgementReasons.join(' '),/状態一覧にありません/);
});

test('state-machine: continuous monitoring polls until condition matches',async()=>{
  const r=await smRun([
    {id:'c1',label:'監視',transitions:[{condition:'job.回数 >= 3',next:'完了'}],
     units:[{id:'a1',name:'加算001',kind:'arithmetic',params:{expression:'job.回数 = job.回数 + 1'}}]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ],{continuous:true,pollIntervalMs:1});
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.equal(r.variables['job.回数'],3);
  assert.ok(smOut(r).polls>=2);
});

test('state-machine: no match without continuous is reasoned NG; simulation never calls guidance',async()=>{
  let guidanceCalled=false;
  const cases=[
    {id:'c1',label:'工程1',guidance:'作業してください',transitions:[{condition:'job.回数 >= 99',next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ];
  const r=await smRun(cases,{},{onStateGuidance:async()=>{guidanceCalled=true;return{action:'next'}}},true);
  assert.equal(guidanceCalled,false);
  assert.equal(smOut(r).判定,'NG');
  assert.match(smOut(r).judgementReasons.join(' '),/遷移条件に一致しません/);
});

test('state-machine: state timeout goes to timeoutNext',async()=>{
  const r=await smRun([
    {id:'c1',label:'待機',timeoutSeconds:0.02,timeoutNext:'異常',transitions:[{condition:'job.回数 >= 99',next:'完了'}],units:[]},
    {id:'c2',label:'異常',terminal:true,units:[]},
    {id:'c3',label:'完了',terminal:true,units:[]},
  ],{continuous:true,pollIntervalMs:1});
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.equal(smOut(r).state,'異常');
  assert.equal(smOut(r).transitions[0].reason,'timeout');
});

test('state-machine: overall timeout is NG with reason',async()=>{
  const r=await smRun([
    {id:'c1',label:'待機',transitions:[{condition:'job.回数 >= 99',next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ],{continuous:true,pollIntervalMs:1,timeoutSeconds:0.02});
  assert.equal(smOut(r).判定,'NG');
  assert.match(smOut(r).judgementReasons.join(' '),/全体タイムアウト/);
});

test('state-machine: errorNext on state job failure, NG without it',async()=>{
  const cases=[
    {id:'c1',label:'工程1',jobName:'存在しないジョブ',errorNext:'異常',transitions:[{next:'完了'}],units:[]},
    {id:'c2',label:'異常',terminal:true,units:[]},
    {id:'c3',label:'完了',terminal:true,units:[]},
  ];
  const r=await smRun(cases);
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.equal(smOut(r).state,'異常');
  assert.equal(smOut(r).transitions[0].reason,'error');
  const noErrorNext=cases.map(c=>({...c,errorNext:undefined}));
  const r2=await smRun(noErrorNext);
  assert.equal(smOut(r2).判定,'NG');
  assert.match(smOut(r2).judgementReasons.join(' '),/状態「工程1」でエラー/);
});

test('state-machine: maxTransitions stops a cycle with reason',async()=>{
  const r=await smRun([
    {id:'c1',label:'工程1',transitions:[{next:'工程2'}],units:[]},
    {id:'c2',label:'工程2',transitions:[{next:'工程1'}],units:[]},
    {id:'c3',label:'完了',terminal:true,units:[]},
  ],{maxTransitions:3});
  assert.equal(smOut(r).判定,'NG');
  assert.equal(smOut(r).transitionCount,3);
  assert.match(smOut(r).judgementReasons.join(' '),/最大遷移回数/);
});

test('state-machine: button next/back/goto transitions are recorded',async()=>{
  const actions=[{action:'next'},{action:'back'},{action:'goto',next:'完了'}];
  const seen=[];
  const r=await smRun([
    {id:'c1',label:'工程1',guidance:'工程1です',transitions:[{condition:'job.回数 >= 99',next:'工程2'}],units:[]},
    {id:'c2',label:'工程2',guidance:'工程2です',transitions:[{condition:'job.回数 >= 99',next:'完了'}],units:[]},
    {id:'c3',label:'完了',terminal:true,units:[]},
  ],{continuous:true,pollIntervalMs:1},{
    onStateGuidance:async(info)=>{seen.push([info.blockName,info.state,info.guidance,info.states.join('/')]);return actions.shift()??{action:'end'}},
  });
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.deepEqual(smOut(r).transitions.map(t=>[t.from,t.to,t.reason]),
    [['工程1','工程2','button'],['工程2','工程1','button'],['工程1','完了','button']]);
  assert.deepEqual(seen[0],['状態遷移001','工程1','工程1です','工程1/工程2/完了']);
});

test('state-machine: button end is NG; manual advance without continuous waits for button',async()=>{
  const cases=[
    {id:'c1',label:'工程1',guidance:'作業してください',transitions:[{condition:'job.回数 >= 99',next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ];
  const r=await smRun(cases,{},{onStateGuidance:async()=>({action:'next'})});
  assert.equal(r.judgement,'OK',JSON.stringify(smOut(r)));
  assert.equal(smOut(r).transitions[0].reason,'button');
  const r2=await smRun(cases,{},{onStateGuidance:async()=>({action:'end'})});
  assert.equal(smOut(r2).判定,'NG');
  assert.match(smOut(r2).judgementReasons.join(' '),/終了.*ボタン/);
});

test('state-machine validation: variable, destinations, duplicates, reachability, terminal',()=>{
  const job=smJob([
    {id:'c1',label:'工程1',transitions:[{next:'存在しない'}],units:[]},
    {id:'c2',label:'工程1',units:[]},
    {id:'c3',label:'孤立',units:[]},
  ],{stateVariable:'job.状態'});
  const v=validateJob(job,{system:smSystem(),jobs:[job]});
  assert.ok(v.errors.some(e=>/stateVariable/.test(e.path)),JSON.stringify(v.errors));
  assert.ok(v.errors.some(e=>/遷移先/.test(e.message)));
  assert.ok(v.errors.some(e=>e.code==='duplicate-name'));
  assert.ok(v.warnings.some(w=>w.code==='no-terminal-state'));
  assert.ok(v.warnings.some(w=>w.code==='unreachable-state'));
  const ok=smJob([
    {id:'c1',label:'工程1',guidance:'x',transitions:[{next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ]);
  const v2=validateJob(ok,{system:smSystem(),jobs:[ok]});
  assert.deepEqual(v2.errors,[],JSON.stringify(v2.errors));
  assert.deepEqual(v2.warnings,[],JSON.stringify(v2.warnings));
  // Trap: a reachable cycle that can never reach the terminal, and
  // a dead-end state with no outgoing transition.
  const trap=smJob([
    {id:'c1',label:'工程1',guidance:'x',transitions:[{next:'工程2'}],units:[]},
    {id:'c2',label:'工程2',guidance:'x',transitions:[{next:'工程1'}],units:[]},
    {id:'c3',label:'行き止まり',guidance:'x',units:[]},
    {id:'c4',label:'完了',terminal:true,units:[]},
  ]);
  const v3=validateJob(trap,{system:smSystem(),jobs:[trap]});
  assert.ok(v3.warnings.some(w=>w.code==='no-path-to-terminal'),JSON.stringify(v3.warnings));
  assert.ok(v3.warnings.some(w=>w.code==='dead-end-state'),JSON.stringify(v3.warnings));
});

test('aggregate: per-job OK rate, duration, per-state stay stats',()=>{
  const mkRun=(jobId,jobName,judgement,startedAt,finishedAt,outputs)=>({
    runId:`r-${startedAt}`,jobId,jobName,judgement,startedAt,finishedAt,simulation:false,
    variables:{},frames:[],units:outputs?[{unitId:'u',unitName:'状態遷移001',judgement:'OK',outputs,startedAt,finishedAt}]:[],
  });
  const runs=[
    mkRun('j1','組立','OK','2027-01-01T00:00:00+09:00','2027-01-01T00:00:10+09:00',
      {stateDurations:{'工程1':3000,'完了':1000},transitions:[{from:'工程1',to:'完了',stayMs:3000}]}),
    mkRun('j1','組立','NG','2027-01-01T00:01:00+09:00','2027-01-01T00:01:20+09:00',
      {stateDurations:{'工程1':5000,'工程2':2000},transitions:[{from:'工程1',to:'工程2',stayMs:5000}]}),
    mkRun('j2','検査','OK','2027-01-01T00:02:00+09:00','2027-01-01T00:02:04+09:00',null),
  ];
  const agg=summarizeRuns(runs);
  assert.equal(agg.length,2);
  const asm=agg.find(a=>a.jobId==='j1');
  assert.equal(asm.runCount,2);
  assert.equal(asm.okRate,0.5);
  assert.equal(asm.avgDurationMs,15000);
  assert.equal(asm.maxDurationMs,20000);
  const step1=asm.states.find(s=>s.state==='工程1');
  assert.deepEqual([step1.visits,step1.avgStayMs,step1.maxStayMs,step1.totalStayMs],[2,4000,5000,8000]);
  const done=asm.states.find(s=>s.state==='完了');
  assert.deepEqual([done.visits,done.avgStayMs],[1,1000]);
  assert.deepEqual(summarizeRuns([]),[]);
});

// JSON integrity evaluation: samples must validate clean, a bundle must
// survive export/import unchanged, and names/references must hold.
const fs=require('node:fs'); const path=require('node:path');
const pkgApi=require('../.test-build/package.js');
test('json integrity: all samples validate without errors or warnings',()=>{
  const dir=path.join(__dirname,'..','samples');
  const files=fs.readdirSync(dir).filter(f=>f.endsWith('.json'));
  assert.ok(files.length>=3);
  for(const f of files){
    const pkg=JSON.parse(fs.readFileSync(path.join(dir,f),'utf8'));
    const r=validatePackage(pkg,{system:defaultSystem(),jobs:[]});
    assert.deepEqual(r.errors,[],`${f} errors`);
    assert.deepEqual(r.warnings,[],`${f} warnings`);
  }
});
test('json integrity: bundle export/import round-trip is unchanged',()=>{
  const bundle=JSON.parse(fs.readFileSync(path.join(__dirname,'..','samples','sample-work-support-bundle.json'),'utf8'));
  const back=pkgApi.importPackage(pkgApi.exportPackage(pkgApi.makePackage('bundle',bundle.payload)));
  assert.equal(back.kind,'bundle');
  assert.deepEqual(back.payload,bundle.payload);
  // Merging the same system into itself changes nothing.
  const merged=pkgApi.mergeSystemDefinitions(bundle.payload.system,bundle.payload.system,new Set(pkgApi.findSystemCollisions(bundle.payload.system,bundle.payload.system).map(c=>c.key)));
  assert.deepEqual(merged,bundle.payload.system);
});
test('json integrity: definition and block names are unique, references resolve',()=>{
  const bundle=JSON.parse(fs.readFileSync(path.join(__dirname,'..','samples','sample-work-support-bundle.json'),'utf8'));
  const system=bundle.payload.system;
  for(const key of ['sources','captureUnits','rois','preprocessDefs','models','masterImages','variables']){
    const names=(system[key]??[]).map(d=>d.name);
    assert.equal(new Set(names).size,names.length,`${key} names unique`);
  }
  const unitNames=[];
  const walk=(units)=>{for(const u of units??[]){unitNames.push(u.name);for(const c of u.cases??[])walk(c.units);walk(u.body)}};
  walk(bundle.payload.job.units);
  assert.equal(new Set(unitNames).size,unitNames.length,'block names unique');
  const r=validateJob(bundle.payload.job,system,[bundle.payload.job]);
  assert.deepEqual(r.errors,[]);
  assert.deepEqual(r.warnings,[]);
});
test('state-machine: long monitoring does not grow results without bound',async()=>{
  const r=await smRun([
    {id:'c1',label:'監視',transitions:[{condition:'job.回数 >= 50',next:'完了'}],
     units:[{id:'a1',name:'加算001',kind:'arithmetic',params:{expression:'job.回数 = job.回数 + 1'}}]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ],{continuous:true,pollIntervalMs:1});
  assert.equal(r.judgement,'OK');
  assert.ok(smOut(r).polls>=49);
  assert.ok(r.units.length<=4,`units bounded: ${r.units.length}`);
});

const {stateMachineMermaid}=require('../.test-build/stateDiagram.js');
test('state-machine mermaid export',()=>{
  const unit={id:'u',name:'状態遷移001',kind:'state-machine',params:{initialState:'QR待ち'},cases:[
    {id:'c1',label:'QR待ち',transitions:[{condition:'コード読取001.count >= 1',next:'完了'}],units:[]},
    {id:'c2',label:'完了',terminal:true,units:[]},
  ]};
  const text=stateMachineMermaid(unit);
  assert.match(text,/primaryTextColor/);
  assert.match(text,/stateDiagram-v2/);
  assert.match(text,/state "QR待ち" as s0/);
  assert.match(text,/\[\*\] --> s0/);
  assert.match(text,/s0 --> s1: コード読取001\.count >= 1/);
  assert.match(text,/s1 --> \[\*\]/);
});

test('setup-confirm: simulation outputs, confirmed, cancelled ends NG',async()=>{
  const mk=(hooks)=>{
    const system=defSys();const job=defJob();
    job.units=[{id:'u1',name:'段取り確認001',kind:'setup-confirm',params:{operators:'山田,佐藤',checks:'治具セット済み,初品確認済み',message:'確認'}}];
    job.finalJudgementExpression='段取り確認001.allDone = true';
    return {job,engine:new ExecutionEngine(system,[job],{capture:async()=>{throw new Error('no capture')},...hooks})};
  };
  let called=0;
  const sim=mk({onSetupConfirm:async()=>{called++;return{action:'confirmed',operator:'佐藤',checked:[]}}});
  const r1=await sim.engine.run(sim.job.id,true);
  assert.equal(called,0);
  assert.equal(r1.judgement,'OK',JSON.stringify(r1.units));
  assert.equal(r1.units[0].outputs.operator,'山田');
  assert.equal(r1.units[0].outputs.checksText,'治具セット済み,初品確認済み');
  assert.equal(r1.units[0].outputs.allDone,true);
  assert.equal(r1.units[0].outputs.action,'simulated');
  const real=mk({onSetupConfirm:async()=>({action:'confirmed',operator:'佐藤',checked:['治具セット済み','初品確認済み']})});
  const r2=await real.engine.run(real.job.id,false);
  assert.equal(r2.judgement,'OK',JSON.stringify(r2.units));
  assert.equal(r2.units[0].outputs.operator,'佐藤');
  assert.equal(r2.units[0].outputs.action,'confirmed');
  const cancel=mk({onSetupConfirm:async()=>({action:'cancelled',operator:'',checked:[]})});
  const r3=await cancel.engine.run(cancel.job.id,false);
  assert.equal(r3.judgement,'NG');
  const empty=defJob();
  empty.units=[{id:'u1',name:'段取り確認001',kind:'setup-confirm',params:{operators:'',checks:'',message:'x'}}];
  const v=validateJob(empty,{system:defSys(),jobs:[empty]});
  assert.ok(v.warnings.some(w=>w.code==='empty-checks'),JSON.stringify(v.warnings));
});

test('vibrate: hook called with pattern/repeat, not in simulation',async()=>{
  const system=defSys();const job=defJob();
  job.units=[{id:'u1',name:'振動001',kind:'vibrate',params:{pattern:'error',repeat:2}}];
  job.finalJudgementExpression='振動001.pattern = "error"';
  const calls=[];
  const engine=new ExecutionEngine(system,[job],{capture:async()=>{throw new Error('no capture')},onVibrate:(p,r)=>calls.push([p,r])});
  const r1=await engine.run(job.id,true);
  assert.deepEqual(calls,[]);
  assert.equal(r1.units[0].outputs.pattern,'error');
  assert.equal(r1.units[0].outputs.repeat,2);
  const r2=await engine.run(job.id,false);
  assert.equal(r2.judgement,'OK',JSON.stringify(r2.units));
  assert.deepEqual(calls,[['error',2]]);
});
