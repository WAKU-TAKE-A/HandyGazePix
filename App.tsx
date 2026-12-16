import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Camera, useCameraDevice, useCameraPermission } from 'react-native-vision-camera';
import * as DocumentPicker from 'expo-document-picker';
import { defaultJob, defaultSystem, uid } from './src/core/defaults';
import { ExecutionEngine } from './src/core/engine';
import { demoRaster } from './src/core/image';
import { runsToCsv } from './src/core/log';
import { exportPackage } from './src/core/package';
import type { FlowUnit, FrameRef, Job, RunResult, SourceKind, SystemDef } from './src/core/types';
import { communicate } from './src/platform/external';
import { inspectNative, nativeCapabilities } from './src/platform/nativeAdapters';
import { loadDefinitions, loadRuns, saveDefinitions, saveRun, writeTextFile } from './src/platform/storage';

const unitTemplates: {label:string; make:()=>FlowUnit}[] = [
  {label:'撮像',make:()=>({id:uid('unit'),name:'撮像',kind:'capture',captureUnitId:'cap-back'})},
  {label:'濃淡検査',make:()=>({id:uid('unit'),name:'濃淡検査',kind:'inspection',inspectionType:'gray',params:{minMean:20,maxMean:240}})},
  {label:'エリア＋色',make:()=>({id:uid('unit'),name:'エリア色検査',kind:'inspection',inspectionType:'area-color',params:{}})},
  {label:'ブロブ',make:()=>({id:uid('unit'),name:'ブロブ検査',kind:'inspection',inspectionType:'blob',params:{threshold:128,minCount:1}})},
  {label:'プロファイル',make:()=>({id:uid('unit'),name:'プロファイル検査',kind:'inspection',inspectionType:'profile',params:{direction:'x'}})},
  {label:'文字認識',make:()=>({id:uid('unit'),name:'文字認識',kind:'inspection',inspectionType:'ocr',method:'mlkit',params:{}})},
  {label:'コード',make:()=>({id:uid('unit'),name:'コード読取',kind:'inspection',inspectionType:'barcode',method:'mlkit',params:{minCount:1}})},
  {label:'アナログメーター',make:()=>({id:uid('unit'),name:'アナログメーター',kind:'inspection',inspectionType:'analog-meter',params:{centerX:160,centerY:120,startAngle:-120,endAngle:120,minValue:0,maxValue:100}})},
  {label:'セグメンテーション',make:()=>({id:uid('unit'),name:'セグメンテーション',kind:'inspection',inspectionType:'onnx-segmentation',method:'rf-detr',params:{modelUri:'',minArea:0}})},
  {label:'姿勢検出',make:()=>({id:uid('unit'),name:'姿勢検出',kind:'inspection',inspectionType:'pose-mlkit',method:'mlkit',params:{minCount:1}})},
  {label:'顔検出',make:()=>({id:uid('unit'),name:'顔検出',kind:'inspection',inspectionType:'face',method:'mlkit',params:{minCount:1}})},
  {label:'ONNX',make:()=>({id:uid('unit'),name:'ONNX検査',kind:'inspection',inspectionType:'onnx-detection',method:'rf-detr',params:{modelUri:''}})},
  {label:'switch',make:()=>({id:uid('unit'),name:'分岐',kind:'switch',cases:[{id:uid('case'),label:'OK',condition:'true',units:[]},{id:uid('case'),label:'default',units:[]}]})},
  {label:'繰り返し',make:()=>({id:uid('unit'),name:'繰り返し',kind:'repeat',params:{count:3,maxCount:100,timeoutSeconds:60},body:[]})},
  {label:'手動待機',make:()=>({id:uid('unit'),name:'手動待機',kind:'wait',params:{message:'ステップ2',timeoutSeconds:0,timeoutAction:'ng-next'}})},
  {label:'四則演算',make:()=>({id:uid('unit'),name:'四則演算',kind:'arithmetic',params:{expression:'job.NG数 = job.NG数 + 1'}})},
  {label:'通信',make:()=>({id:uid('unit'),name:'通信',kind:'communication',params:{protocol:'http',url:'http://127.0.0.1/',payload:'{}'}})},
  {label:'PLC',make:()=>({id:uid('unit'),name:'PLC',kind:'plc',params:{series:'Q',frame:'3E-binary',host:'192.168.0.10',port:5000,device:'D',address:100,operation:'read',pollIntervalMs:100,edge:'rising',handshake:false}})},
  {label:'ジョブ呼出',make:()=>({id:uid('unit'),name:'ジョブ呼出',kind:'job-call',params:{jobId:'',maxDepth:10}})},
  {label:'break',make:()=>({id:uid('unit'),name:'break',kind:'break'})},
  {label:'continue',make:()=>({id:uid('unit'),name:'continue',kind:'continue'})},
  {label:'ジョブ終了',make:()=>({id:uid('unit'),name:'ジョブ終了',kind:'job-end',params:{judgement:'OK'}})},
];
const sourceKinds:SourceKind[]=['phone-back','phone-front','usb-uvc','axis-vapix','onvif','image-file','folder'];

export default function App(){
  const [tab,setTab]=useState<'jobs'|'sources'|'run'|'logs'|'settings'>('jobs');
  const [system,setSystem]=useState<SystemDef>(defaultSystem);
  const [jobs,setJobs]=useState<Job[]>([defaultJob()]);
  const [jobId,setJobId]=useState('job-demo');
  const [runs,setRuns]=useState<RunResult[]>([]);
  const [status,setStatus]=useState('準備完了');
  const [cameraPosition,setCameraPosition]=useState<'back'|'front'>('back');
  const [waitState,setWaitState]=useState<{message:string;resolve:(v:'pressed'|'timeout'|'cancelled')=>void}|null>(null);
  const [insertAt,setInsertAt]=useState<number|null>(null);
  const [selectedUnit,setSelectedUnit]=useState<string|null>(null);
  const cameraRef=useRef<Camera>(null);
  const device=useCameraDevice(cameraPosition);
  const {hasPermission,requestPermission}=useCameraPermission();
  const job=jobs.find(j=>j.id===jobId)??jobs[0];
  const caps=useMemo(()=>nativeCapabilities(),[]);

  useEffect(()=>{(async()=>{const saved=await loadDefinitions();if(saved){setSystem(saved.system);setJobs(saved.jobs);setJobId(saved.jobs[0]?.id??'')}setRuns(await loadRuns())})()},[]);
  useEffect(()=>{saveDefinitions(system,jobs).catch(()=>{})},[system,jobs]);

  const updateJob=(next:Job)=>setJobs(prev=>prev.map(j=>j.id===next.id?next:j));
  const updateUnits=(units:FlowUnit[])=>updateJob({...job,units});
  const capture=async(captureUnitId:string):Promise<FrameRef>=>{
    const cap=system.captureUnits.find(c=>c.id===captureUnitId)??system.captureUnits[0];
    const source=system.sources.find(s=>s.id===cap.sourceId)??system.sources[0];
    if(source.kind==='phone-back'||source.kind==='phone-front'||source.kind==='usb-uvc'){
      const pos=source.kind==='phone-front'?'front':'back';setCameraPosition(pos);
      if(!hasPermission)await requestPermission();
      if(cap.focusMode==='center'&&cameraRef.current)await cameraRef.current.focus({x:200,y:200}).catch(()=>{});
      const photo=await cameraRef.current?.takePhoto({flash:'off'});
      if(photo)return{id:uid('frame'),sourceId:source.id,uri:`file://${photo.path}`,width:photo.width,height:photo.height,timestamp:new Date().toISOString(),orientation:0,mirrored:pos==='front'};
    }
    return{id:uid('frame'),sourceId:source.id,uri:source.uri,width:320,height:240,timestamp:new Date().toISOString(),orientation:0,mirrored:false,raster:demoRaster()};
  };
  const engine=useMemo(()=>new ExecutionEngine(system,jobs,{
    capture,
    wait:(unit)=>new Promise(resolve=>{const timeout=Number(unit.params?.timeoutSeconds??0);setWaitState({message:String(unit.params?.message??'確認してください'),resolve});if(timeout>0)setTimeout(()=>{setWaitState(null);resolve('timeout')},timeout*1000)}),
    communicate:(unit)=>communicate(unit),
    inspectNative,
    onUnit:(r)=>setStatus(`${r.unitName}: ${r.judgement}`),
  }),[system,jobs,hasPermission]);

  const run=async(simulation=false,count=1)=>{
    try{setStatus('実行中');for(let i=0;i<count;i++){const r=await engine.run(job.id,simulation);await saveRun(r);setRuns(prev=>[r,...prev]);setStatus(`${r.jobName}: ${r.judgement}`);if(r.judgement==='BUSY')break}}
    catch(e){Alert.alert('実行エラー',e instanceof Error?e.message:String(e));setStatus('エラー')}
  };
  const addSource=()=>setSystem({...system,sources:[...system.sources,{id:uid('src'),name:'新規画像ソース',kind:'axis-vapix',uri:'http://',capabilities:['snapshot']}]});
  const exportCsv=async()=>{const uri=await writeTextFile(`inspection-log-${Date.now()}.csv`,runsToCsv(runs));Alert.alert('CSV出力',uri)};
  const exportJob=async()=>{const bytes=exportPackage({kind:'job',version:1,payload:job});const uri=await writeTextFile(`${job.name}.json`,new TextDecoder().decode(bytes));Alert.alert('エクスポート',uri)};
  const pickFile=async()=>{const r=await DocumentPicker.getDocumentAsync({copyToCacheDirectory:true});if(!r.canceled)Alert.alert('ファイル選択',r.assets[0].name)};

  return <View style={styles.root}>
    <View style={styles.header}><Text style={styles.title}>Vision Inspection</Text><Text>{status}</Text></View>
    <View style={styles.tabs}>{(['jobs','sources','run','logs','settings'] as const).map(t=><Pressable key={t} onPress={()=>setTab(t)} style={[styles.tab,tab===t&&styles.tabActive]}><Text>{({jobs:'ジョブ',sources:'画像ソース',run:'実行',logs:'ログ',settings:'設定'} as any)[t]}</Text></Pressable>)}</View>
    <ScrollView contentContainerStyle={styles.body}>
      {tab==='jobs'&&<>
        <ScrollView horizontal>{jobs.map(j=><Pressable key={j.id} onPress={()=>setJobId(j.id)} style={[styles.chip,j.id===job.id&&styles.chipActive]}><Text>{j.name}</Text></Pressable>)}
        <Button title="ジョブ追加" onPress={()=>{const j={...defaultJob(),id:uid('job'),name:`ジョブ${jobs.length+1}`};setJobs([...jobs,j]);setJobId(j.id)}}/></ScrollView>
        <Text style={styles.label}>ジョブ名</Text><TextInput style={styles.input} value={job.name} onChangeText={name=>updateJob({...job,name})}/>
        <Text style={styles.label}>終了判定式</Text><TextInput style={styles.input} value={job.finalJudgementExpression} onChangeText={finalJudgementExpression=>updateJob({...job,finalJudgementExpression})}/>
        <Pressable style={styles.plus} onPress={()=>setInsertAt(0)}><Text>＋ ユニット挿入</Text></Pressable>
        {job.units.map((unit,index)=><View key={unit.id}>
          <Pressable style={[styles.card,selectedUnit===unit.id&&styles.cardActive]} onPress={()=>setSelectedUnit(selectedUnit===unit.id?null:unit.id)} onLongPress={()=>Alert.alert(unit.name,'操作を選択',[
            {text:'上へ',onPress:()=>{if(index===0)return;const u=[...job.units];[u[index-1],u[index]]=[u[index],u[index-1]];updateUnits(u)}},
            {text:'下へ',onPress:()=>{if(index>=job.units.length-1)return;const u=[...job.units];[u[index+1],u[index]]=[u[index],u[index+1]];updateUnits(u)}},
            {text:'コピー',onPress:()=>{const u=[...job.units];u.splice(index+1,0,{...JSON.parse(JSON.stringify(unit)),id:uid('unit'),name:`${unit.name} コピー`});updateUnits(u)}},
            {text:'削除',style:'destructive',onPress:()=>updateUnits(job.units.filter((_,i)=>i!==index))},
            {text:'キャンセル',style:'cancel'}])}>
            <Text style={styles.cardTitle}>{index+1}. {unit.name}</Text><Text>{unit.kind}{unit.inspectionType?` / ${unit.inspectionType}`:''}</Text>
            {unit.kind==='switch'&&<Text>{unit.cases?.map(c=>c.label).join(' | ')}</Text>}
          </Pressable>
          {selectedUnit===unit.id&&<View style={styles.detail}>
            <Text style={styles.label}>ユニット名</Text><TextInput style={styles.input} value={unit.name} onChangeText={name=>updateUnits(job.units.map(u=>u.id===unit.id?{...u,name}:u))}/>
            <Text style={styles.label}>パラメータJSON</Text><TextInput style={[styles.input,styles.multiline]} multiline value={JSON.stringify(unit.params??{},null,2)} onChangeText={text=>{try{updateUnits(job.units.map(u=>u.id===unit.id?{...u,params:JSON.parse(text)}:u))}catch{}}}/>
            {unit.kind==='capture'&&<ScrollView horizontal>{system.captureUnits.map(c=><Pressable key={c.id} style={styles.chip} onPress={()=>updateUnits(job.units.map(u=>u.id===unit.id?{...u,captureUnitId:c.id}:u))}><Text>{c.name}</Text></Pressable>)}</ScrollView>}
          </View>}
          <Pressable style={styles.plus} onPress={()=>setInsertAt(index+1)}><Text>＋</Text></Pressable>
        </View>)}
        <Button title="ジョブをエクスポート" onPress={exportJob}/>
      </>}
      {tab==='sources'&&<>
        <Button title="画像ソース追加" onPress={addSource}/>
        {system.sources.map(source=><View key={source.id} style={styles.card}>
          <TextInput style={styles.input} value={source.name} onChangeText={name=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,name}:s)})}/>
          <ScrollView horizontal>{sourceKinds.map(kind=><Pressable key={kind} style={[styles.chip,source.kind===kind&&styles.chipActive]} onPress={()=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,kind}:s)})}><Text>{kind}</Text></Pressable>)}</ScrollView>
          {source.kind==='folder'&&<Button title="消費済みをリセット" onPress={()=>Alert.alert('フォルダ','消費済み記録をリセットしました')}/>}<TextInput style={styles.input} placeholder="URI / パス" value={source.uri??''} onChangeText={uri=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,uri}:s)})}/>
        </View>)}
        <Text style={styles.section}>撮像ユニット</Text>
        {system.captureUnits.map(cap=><View key={cap.id} style={styles.card}><Text style={styles.cardTitle}>{cap.name}</Text><Text>フォーカス: {cap.focusMode}</Text>
          <ScrollView horizontal>{(['tap','center','continuous','manual-distance'] as const).map(mode=><Pressable key={mode} style={[styles.chip,cap.focusMode===mode&&styles.chipActive]} onPress={()=>setSystem({...system,captureUnits:system.captureUnits.map(c=>c.id===cap.id?{...c,focusMode:mode}:c)})}><Text>{mode}</Text></Pressable>)}</ScrollView>
        </View>)}
      </>}
      {tab==='run'&&<>
        <View style={styles.cameraBox}>{device&&hasPermission?<Camera ref={cameraRef} style={StyleSheet.absoluteFill} device={device} isActive photo/>:<View style={styles.center}><Text>カメラ権限またはデバイスがありません</Text><Button title="権限を許可" onPress={requestPermission}/></View>}</View>
        <View style={styles.row}><Button title="背面" onPress={()=>setCameraPosition('back')}/><Button title="前面" onPress={()=>setCameraPosition('front')}/><Button title="中央AF" onPress={()=>cameraRef.current?.focus({x:200,y:200})}/></View>
        <Text style={styles.section}>{job.name}</Text>
        <Button title="1回実行" onPress={()=>run(false,1)}/>
        <Button title="規定回数実行（5回）" onPress={()=>run(false,5)}/>
        <Button title="シミュレーション実行" onPress={()=>run(true,1)}/>
        <Button title="途中終了" onPress={()=>setStatus('途中終了要求')}/>
      </>}
      {tab==='logs'&&<>
        <Button title="CSV出力" onPress={exportCsv}/>
        {runs.map(r=><View key={r.runId} style={styles.card}><Text style={styles.cardTitle}>{r.jobName}: {r.judgement}</Text><Text>{r.startedAt}</Text>{r.units.map(u=><Text key={u.unitId}>{u.unitName}: {u.judgement} {JSON.stringify(u.outputs)}</Text>)}</View>)}
      </>}
      {tab==='settings'&&<>
        <View style={styles.row}><Text>バックグラウンドでも実行する</Text><Switch value={system.backgroundExecution} onValueChange={backgroundExecution=>setSystem({...system,backgroundExecution})}/></View>
        <Text style={styles.section}>ネイティブ機能</Text><Text>{JSON.stringify(caps,null,2)}</Text>
        <Button title="ファイル／モデルを選択" onPress={pickFile}/>
        <Text>preview APK＋OTA運用。JS/TS変更はOTA、ネイティブ変更時はAPK再ビルド。</Text>
      </>}
    </ScrollView>
    <Modal visible={insertAt!==null} transparent animationType="slide"><View style={styles.modal}><ScrollView>{unitTemplates.map(t=><Button key={t.label} title={t.label} onPress={()=>{const u=[...job.units];u.splice(insertAt??u.length,0,t.make());updateUnits(u);setInsertAt(null)}}/>)}</ScrollView><Button title="閉じる" onPress={()=>setInsertAt(null)}/></View></Modal>
    <Modal visible={Boolean(waitState)} transparent><View style={styles.modal}><Text style={styles.section}>{waitState?.message}</Text><Button title="次へ" onPress={()=>{waitState?.resolve('pressed');setWaitState(null)}}/><Button title="途中終了" onPress={()=>{waitState?.resolve('cancelled');setWaitState(null)}}/></View></Modal>
  </View>;
}
const styles=StyleSheet.create({
 root:{flex:1,backgroundColor:'#f4f6f8'},header:{padding:16,paddingTop:48,backgroundColor:'#123c5a'},title:{color:'white',fontSize:24,fontWeight:'700'},
 tabs:{flexDirection:'row',backgroundColor:'white'},tab:{flex:1,padding:12,alignItems:'center'},tabActive:{borderBottomWidth:3,borderBottomColor:'#1976d2'},
 body:{padding:16,gap:12},label:{fontWeight:'600',marginTop:8},input:{backgroundColor:'white',borderWidth:1,borderColor:'#bbb',borderRadius:8,padding:10},multiline:{minHeight:110,textAlignVertical:'top'},
 card:{backgroundColor:'white',borderRadius:12,padding:14,gap:8,elevation:2},cardActive:{borderWidth:2,borderColor:'#1976d2'},cardTitle:{fontSize:17,fontWeight:'700'},
 plus:{alignItems:'center',padding:8},chip:{backgroundColor:'#e3edf7',borderRadius:16,paddingHorizontal:12,paddingVertical:8,marginRight:8},chipActive:{backgroundColor:'#90caf9'},
 detail:{backgroundColor:'#eef4fa',padding:12,borderRadius:12},section:{fontSize:20,fontWeight:'700',marginTop:12},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
 cameraBox:{height:360,backgroundColor:'#111',borderRadius:16,overflow:'hidden'},center:{flex:1,alignItems:'center',justifyContent:'center',gap:12},
 modal:{margin:24,marginTop:100,backgroundColor:'white',borderRadius:16,padding:20,maxHeight:'75%'}
});
