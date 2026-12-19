const test=require('node:test'); const assert=require('node:assert/strict');
const {ExpressionEvaluator}=require('../.test-build/expression.js');
const {demoRaster,applyPreprocess,blobs,profile}=require('../.test-build/image.js');
const {ExecutionEngine}=require('../.test-build/engine.js');
const {defaultSystem,defaultJob}=require('../.test-build/defaults.js');
const {runsToCsv}=require('../.test-build/log.js');
const {buildMcRead,parseMcResponse}=require('../.test-build/plc.js');
test('expression',()=>{const e=new ExpressionEvaluator(n=>({'job.NG数':2,'検査.判定':'OK'})[n]);assert.equal(e.evaluate('job.NG数 + 3 * 4'),14);assert.equal(e.evaluate('検査.判定 = OK'),true)});
test('image measurements',()=>{const im=applyPreprocess(demoRaster(),[{id:'a',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}]);assert.ok(blobs(demoRaster(),100).length>=1);assert.ok(profile(im).points.length>0)});
test('engine and csv',async()=>{const system=defaultSystem();const job=defaultJob();job.units=job.units.filter(u=>u.kind!=='wait');const engine=new ExecutionEngine(system,[job],{capture:async()=>({id:'f',sourceId:'src-back',width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()})});const r=await engine.run(job.id,true);assert.equal(r.judgement,'OK');assert.match(runsToCsv([r]),/濃淡検査001\.判定/)});
test('mc protocol',()=>{assert.equal(buildMcRead('Q','D',100,1)[0],0x50);assert.deepEqual(parseMcResponse(new Uint8Array([0xd0,0,0,255,255,3,0,4,0,0,0,34,0])).values,[34])});
const {FolderCursor}=require('../.test-build/folder.js');
test('folder cursor session reset',()=>{const c=new FolderCursor();const files=[{path:'b.jpg',size:1,modified:2},{path:'a.jpg',size:1,modified:1}];c.beginSession(files);assert.equal(c.next(files).path,'a.jpg');assert.equal(c.next(files).path,'b.jpg');assert.equal(c.next(files),null);c.beginSession(files);assert.equal(c.next(files).path,'a.jpg')});
const {DEBUG_LOG_MAX_FILE_BYTES,DEBUG_LOG_GENERATIONS,debugLogFileName,shouldRotateDebugLog,formatDebugRecord,normalizeDebugLogConfig}=require('../.test-build/debugLog.js');
test('debug log rotation policy',()=>{
  assert.equal(DEBUG_LOG_MAX_FILE_BYTES,1024*1024);
  assert.equal(DEBUG_LOG_GENERATIONS,10);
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
  assert.deepEqual(normalizeDebugLogConfig(null),{maxFileBytes:1024*1024,generations:10});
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
  const sys=defSys();sys.sources.push({id:'s1',name:'カメラ001',kind:'axis-vapix',uri:'http://192.168.0.10',password:'secret',capabilities:[]});
  const sr=validateSystem(sys);
  assert.ok(sr.errors.some(e=>/平文/.test(e.message)));
});
