import React, { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, FlatList, Image, Modal, Pressable, ScrollView, Share, StyleSheet, Switch, Text, TextInput, useWindowDimensions, Vibration, View } from 'react-native';
import { AppButton as Button } from './src/ui/AppButton';
import { CameraPanel, type CameraPanelHandle } from './src/platform/CameraPanel';
import { breadcrumb, clearDebugLogs, getLoggerInfo, logDebug, readDebugLogText, readDebugLogRange, setDebugLogConfig } from './src/platform/logger';
import { createRunnableJob, defaultJob, defaultSystem, migrateAreaColorToGray, migrateInlinePreprocess, migrateInlineRois, migrateLegacyNames, migrateMeanFilterSteps, migrateModelUris, uid } from './src/core/defaults';
import { isTemplateKind, normalizeTemplateRect, requiredModelKind, roiFromTemplateRect, templateRectFromRoi, withDirectModelFile, withTemplateCrop } from './src/core/models';
import { collectReferences, isReferenced, referrersOf } from './src/core/references';
import { decideJobNameEdit, renameBlockInJob, renameCaptureUnit, renameImageSource, renameJob, renameMasterImage, renameModel, renamePreprocessDef, renameRoi } from './src/core/renames';
import { shouldSaveDefinitions } from './src/core/definitions';
import { applyBlockJson } from './src/core/blockJson';
import { planRunPreview, resolveByNameOrId, resolveCaptureUnit, resolveImageSource } from './src/core/captureRefs';
import { resolveOnnxInputSize } from './src/core/onnx';
import { invalidateOnnxSessions, probeOnnxInput } from './src/platform/onnxInspect';
import { MODEL_KIND_LABELS, MODEL_PARAM_DEFS } from './src/core/unitCatalog';
import { AUTH_MODE_LABELS, SOURCE_KIND_LABELS, enumOptionLabel, sourceKindLabel, stopOnLabel, unitKindLabel } from './src/core/labels';
import { ExecutionEngine, type StateGuidanceInfo, type StateGuidanceResult } from './src/core/engine';
import { collectExecutedUnits, collectPrecedingUnits, deleteUnitById, insertUnitIntoTarget, moveUnitInList, replaceListAt, updateUnitById, type InsertTarget, type UnitParent } from './src/core/unitTree';
import { demoRaster } from './src/core/image';
import { runsToCsv } from './src/core/log';
import { appendUnits, exportPackage, findSystemCollisions, importPackage, makePackage, mergeSystemDefinitions, reassignIds, uniqueJobName } from './src/core/package';
import { collectUnits, validateJob, validatePackage } from './src/core/validate';
import { formatLocalIso } from './src/core/debugLog';
import { StageTimer } from './src/core/timing';
import { assertOrientationBaked, frameOrientation, photoOrientationToDisplayRotation } from './src/core/orientation';
import { MLKIT_TYPES } from './src/core/mlkitMask';
import { isRoiProducerUnit } from './src/core/detectionRegions';
import { beginOpenCVRunScope, endOpenCVRunScope, preprocessPreview } from './src/platform/opencvInspect';
import { UnitSettingsEditor } from './src/ui/UnitSettingsEditor';
import { VariablesEditor } from './src/ui/VariablesEditor';
import { StateMachineEditor } from './src/ui/StateMachineEditor';
import { StateGuidanceSheet } from './src/ui/StateGuidanceSheet';
import { summarizeRuns, type JobRunStats } from './src/core/aggregate';
import { BottomPromptSheet } from './src/ui/BottomPromptSheet';
import { SetupConfirmSheet } from './src/ui/SetupConfirmSheet';
import { parseSetupList, type SetupConfirmOutcome } from './src/core/setupConfirm';
import { effectiveWaitButtons, type WaitPromptOutcome } from './src/core/waitPrompt';
import { ExpressionInput } from './src/ui/ExpressionInput';
import { RoiEditor } from './src/ui/RoiEditor';
import { PreprocessStepsEditor } from './src/ui/PreprocessStepsEditor';
import { TabIcon } from './src/ui/TabIcon';
import { SelectionPicker, type SelectionItem } from './src/ui/SelectionPicker';
import { CaptureConditionEditor } from './src/ui/CaptureConditionEditor';
import { pruneCaptureSettings } from './src/core/captureSettings';
import { ResultView } from './src/ui/ResultView';
import type { CaptureSettings, FlowUnit, FrameRef, Job, ModelDef, ModelKind, Roi, RunResult, SourceKind, SystemDef } from './src/core/types';
import { communicate } from './src/platform/external';
import { NATIVE_MODULE_NAMES, checkNativeModule, inspectNative, loadNativeModule, nativeModuleStates } from './src/platform/nativeAdapters';
import { loadDefinitions, clearRuns, runStats, latestRuns, allRunsForJob, loadRuns, saveDefinitions, saveRun, exportTextFile, writeTextFile, copyToMasterStorage, copyToModelStorage, modelStorageUri, saveRegionFile, saveRegionFiles, loadRegionFile, pickDirectoryUri, loadPersistentVariables, savePersistentVariables } from './src/platform/storage';
import { rasterizePhotoRegion } from './src/platform/rasterize';
import { cropTemplateImage } from './src/platform/templateImage';
import { captureFromSource, resetFolderConsumed } from './src/platform/captureSources';
import { normalizeCapturedImage } from './src/platform/normalizeImage';
import { saveCredential } from './src/platform/credentials';
import { createRunLogSession, finalizeRunLog, saveUnitLog, type RunLogSession } from './src/platform/runLogOutput';
import { deleteCacheFile, pruneTransientCache } from './src/platform/cacheCleanup';
import { saveCroppedImages } from './src/platform/imageSave';
import { addAdbRequestListener, copyFile, deletePath, ensureDir, getExternalFilesDir, isAdbEnabled, resolveAdbResponse, startAdbBridge, stopAdbBridge } from './modules/hgp-vision';

const unitTemplates: {label:string; make:()=>FlowUnit}[] = [
  {label:'撮像',make:()=>({id:uid('unit'),name:'撮像',kind:'capture',captureUnitName:''})},
  {label:'前処理',make:()=>({id:uid('unit'),name:'前処理',kind:'preprocess',preprocessRefName:''})},
  {label:'濃淡検査',make:()=>({id:uid('unit'),name:'濃淡検査',kind:'inspection',inspectionType:'gray',params:{},judgement:[{output:'mean',min:20,max:240}]})},
  {label:'エリア抽出',make:()=>({id:uid('unit'),name:'エリア抽出',kind:'inspection',inspectionType:'area',params:{threshold:128},judgement:[{output:'area',min:1}]})},
  {label:'ブロブ',make:()=>({id:uid('unit'),name:'ブロブ検査',kind:'inspection',inspectionType:'blob',params:{threshold:128},judgement:[{output:'count',min:1}]})},
  {label:'プロファイル',make:()=>({id:uid('unit'),name:'プロファイル検査',kind:'inspection',inspectionType:'profile',params:{direction:'x'}})},
  {label:'文字認識',make:()=>({id:uid('unit'),name:'文字認識',kind:'inspection',inspectionType:'ocr',method:'mlkit',params:{}})},
  {label:'コード',make:()=>({id:uid('unit'),name:'コード読取',kind:'inspection',inspectionType:'barcode',method:'mlkit',params:{},judgement:[{output:'count',min:1}]})},
  {label:'形状マッチング',make:()=>({id:uid('unit'),name:'形状マッチング',kind:'inspection',inspectionType:'shape-matching',params:{},judgement:[{output:'score',min:0.7}]})},
  {label:'特徴点マッチング',make:()=>({id:uid('unit'),name:'特徴点マッチング',kind:'inspection',inspectionType:'feature-matching',params:{},judgement:[{output:'score',min:0.3}]})},
  {label:'NCCマッチング',make:()=>({id:uid('unit'),name:'NCCマッチング',kind:'inspection',inspectionType:'matching-ncc',params:{},judgement:[{output:'score',min:0.8}]})},
  {label:'位置補正',make:()=>({id:uid('unit'),name:'位置補正',kind:'position-correction',params:{method:'orb'}})},
  {label:'マスク演算',make:()=>({id:uid('unit'),name:'マスク演算',kind:'mask-op',params:{operation:'union',connectivity:'8'}})},
  {label:'追跡（エンティティ管理）',make:()=>({id:uid('unit'),name:'追跡',kind:'track',params:{iouThreshold:0.2,maxDistanceRatio:0.35,maxMissed:3,minHits:1,crossLine:'none',linePosition:0.5,outputMode:'active'}})},
  {label:'画像保存',make:()=>({id:uid('unit'),name:'画像保存',kind:'image-save',params:{target:'all',padding:0,maskOutside:'none',format:'jpg',quality:90,prefix:'',subdir:'',maxCount:10}})},
  {label:'AND/OR判定',make:()=>({id:uid('unit'),name:'AND判定',kind:'logic',targetBlockNames:[],params:{operation:'and'}})},
  {label:'最小矩形・円（内接/外接）',make:()=>({id:uid('unit'),name:'最小矩形円',kind:'inspection',inspectionType:'geometry',params:{shape:'bounding-rect',target:'largest',thresholdMode:'auto',foreground:'dark',edgeMode:'none',minArea:10},judgement:[{output:'count',min:1}]})},
  {label:'アナログメーター',make:()=>({id:uid('unit'),name:'アナログメーター',kind:'inspection',inspectionType:'analog-meter',params:{},judgement:[]})},
  {label:'物体検出（ML Kit）',make:()=>({id:uid('unit'),name:'物体検出',kind:'inspection',inspectionType:'object-mlkit',method:'mlkit',params:{},judgement:[{output:'count',min:1}]})},
  {label:'姿勢検出',make:()=>({id:uid('unit'),name:'姿勢検出',kind:'inspection',inspectionType:'pose-mlkit',method:'mlkit',params:{},judgement:[{output:'count',min:1}]})},
  {label:'顔検出',make:()=>({id:uid('unit'),name:'顔検出',kind:'inspection',inspectionType:'face',method:'mlkit',params:{},judgement:[{output:'count',min:1}]})},
  {label:'ONNX物体検出',make:()=>({id:uid('unit'),name:'ONNX物体検出',kind:'inspection',inspectionType:'onnx-detection',method:'rf-detr',params:{}})},
  {label:'ONNX分類',make:()=>({id:uid('unit'),name:'ONNX分類',kind:'inspection',inspectionType:'onnx-classification',params:{}})},
  {label:'ONNXセグメンテーション',make:()=>({id:uid('unit'),name:'ONNXセグメンテーション',kind:'inspection',inspectionType:'onnx-segmentation',method:'rf-detr',params:{}})},
  {label:'分岐（if / switch）',make:()=>({id:uid('unit'),name:'分岐',kind:'switch',cases:[{id:uid('case'),label:'OK',condition:'true',units:[]},{id:uid('case'),label:'default',units:[]}]})},
  {label:'状態遷移（作業支援）',make:()=>({id:uid('unit'),name:'状態遷移',kind:'state-machine',params:{stateVariable:'system.状態',initialState:'工程1',continuous:true,pollIntervalMs:500,maxTransitions:100,timeoutSeconds:0,maxDepth:10},cases:[{id:uid('case'),label:'工程1',guidance:'工程1の作業をしてください',transitions:[{next:'工程2'}],units:[]},{id:uid('case'),label:'工程2',guidance:'工程2の作業をしてください',transitions:[{next:'完了'}],units:[]},{id:uid('case'),label:'完了',guidance:'完了しました',terminal:true,units:[]}]})},
  {label:'繰り返し',make:()=>({id:uid('unit'),name:'繰り返し',kind:'repeat',params:{count:3,maxCount:100,timeoutSeconds:60},body:[]})},
  {label:'手動待機',make:()=>({id:uid('unit'),name:'手動待機',kind:'wait',params:{message:'ステップ2',timeoutSeconds:0,timeoutAction:'ng-next'}})},
  {label:'段取り確認',make:()=>({id:uid('unit'),name:'段取り確認',kind:'setup-confirm',params:{operators:'',checks:'治具セット済み,初品確認済み',message:'段取りを確認してください'}})},
  {label:'振動',make:()=>({id:uid('unit'),name:'振動',kind:'vibrate',params:{pattern:'success',repeat:1}})},
  {label:'四則演算',make:()=>({id:uid('unit'),name:'四則演算',kind:'arithmetic',params:{expression:'job.NG数 = job.NG数 + 1'}})},
  {label:'通信',make:()=>({id:uid('unit'),name:'通信',kind:'communication',params:{protocol:'http',url:'http://127.0.0.1/',payload:'{}'}})},
  {label:'PLC',make:()=>({id:uid('unit'),name:'PLC',kind:'plc',params:{series:'Q',frame:'3E-binary',host:'192.168.0.10',port:5000,device:'D',address:100,operation:'read',pollIntervalMs:100,edge:'rising',handshake:false}})},
  {label:'ジョブ呼出',make:()=>({id:uid('unit'),name:'ジョブ呼出',kind:'job-call',params:{jobName:'',maxDepth:10}})},
  {label:'繰り返しを抜ける',make:()=>({id:uid('unit'),name:'繰り返しを抜ける',kind:'break'})},
  {label:'次の繰り返しへ',make:()=>({id:uid('unit'),name:'次の繰り返しへ',kind:'continue'})},
  {label:'ジョブ終了',make:()=>({id:uid('unit'),name:'ジョブ終了',kind:'job-end',params:{judgement:'OK'}})},
];
const sourceKinds:SourceKind[]=['phone-back','phone-front','usb-uvc','axis-vapix','onvif','image-file','folder'];

class ErrorBoundary extends Component<{children:ReactNode},{error:Error|null}>{
  state={error:null as Error|null};
  static getDerivedStateFromError(error:Error){return{error}}
  componentDidCatch(error:Error){logDebug('error','boot','react_render_error',{error})}
  render(){if(this.state.error)return <View style={styles.root}><View style={styles.body}><Text style={styles.section}>画面エラー</Text><Text selectable>{this.state.error.message}</Text><Text>詳細はログに記録しました。再起動後、ログタブで確認・共有できます。</Text></View></View>;return this.props.children}
}
const JS_BUILD='2026-12-23.69';
function updateInfo(){try{const U=require('expo-updates');return `更新ID: ${U.updateId??'埋め込み'} / チャンネル: ${U.channel??'-'} / 作成: ${U.createdAt?new Date(U.createdAt).toLocaleString():'-'}`}catch{return '更新情報なし'}}
export default function App(){return <ErrorBoundary><AppInner/></ErrorBoundary>}
function AppInner(){
  const [tab,setTab]=useState<'jobs'|'sources'|'roi'|'preprocess'|'models'|'variables'|'run'|'logs'|'settings'>('jobs');
  // Saving stays off until the initial load finishes (the initial
  // default state must never overwrite definitions.json), and stays
  // off for the session when the file is corrupt (defaults must not
  // replace it; the corrupt file was copied aside in storage).
  const [definitionsReady,setDefinitionsReady]=useState(false);
  const [definitionsError,setDefinitionsError]=useState<string|null>(null);
  const [system,setSystem]=useState<SystemDef>(defaultSystem);
  const [jobs,setJobs]=useState<Job[]>([defaultJob()]);
  const [jobId,setJobId]=useState('job-demo');
  const [runCards,setRunCards]=useState<RunResult[]>([]);
  const [stats,setStats]=useState({total:0,ok:0,ng:0,busy:0});
  const [runAggregate,setRunAggregate]=useState<JobRunStats[]>([]);
  const [status,setStatus]=useState('準備完了');
  const [cameraPosition,setCameraPosition]=useState<'back'|'front'|'external'>('back');
  // Portrait/landscape switching (2026-12-26): app.json orientation
  // is 'default' (native setting, needs an APK rebuild to take
  // effect). Portrait layout is unchanged; landscape only compacts
  // the header/tab bar and sizes the camera box / result image from
  // the window height so they fit the short screen. Other tabs are
  // ScrollViews and need no change.
  const {width:windowWidth,height:windowHeight}=useWindowDimensions();
  const landscape=windowWidth>windowHeight;
  const cameraBoxHeight=landscape?Math.round(windowHeight*0.6):360;
  const resultMaxHeight=landscape?Math.round(windowHeight*0.62):undefined;
  const modalPaddingTop=landscape?12:48;
  const prevWindowRef=useRef({width:windowWidth,height:windowHeight});
  useEffect(()=>{
    const prev=prevWindowRef.current;
    if(prev.width===windowWidth&&prev.height===windowHeight)return;
    prevWindowRef.current={width:windowWidth,height:windowHeight};
    // Rotation resizes the preview surface; VisionCamera updates
    // targetRotation itself, but onStopped may drop readiness until
    // onStarted -- capture waits via waitReady before shooting.
    logDebug('info','ui','orientation_change',{width:windowWidth,height:windowHeight,landscape,prevWidth:prev.width,prevHeight:prev.height});
  },[windowWidth,windowHeight,landscape]);
  const [commonRoiMasterId,setCommonRoiMasterId]=useState<string|undefined>(undefined);
  const [masterFlow,setMasterFlow]=useState<null|{step:'source'|'capture'|'confirm';sourceId?:string;photo?:{path:string;width:number;height:number;orientation?:string;isMirrored?:boolean}}>(null);
  // Template creation (2026-12-24): import an image (file / capture),
  // set a rectangular range with the ROI editor's drawing operation,
  // crop natively into the model definition. The range/source live on
  // the model (templateSource); no system ROI / master image is made.
  type TemplateImage={uri:string;width:number;height:number;origin:'file'|'capture';sourceName?:string;captureConditionName?:string};
  const [templateFlow,setTemplateFlow]=useState<null|{modelId:string;step:'method'|'captureCondition'|'capture'|'range';captureConditionName?:string;image?:TemplateImage;rangeRoi?:Roi|null;busy?:boolean}>(null);
  type PromptState={title?:string;subtitle?:string;message:string;buttons:string[];showCancel:boolean;resolve:(v:WaitPromptOutcome)=>void};
  const [promptState,setPromptState]=useState<PromptState|null>(null);
  const promptRef=useRef<PromptState|null>(null);
  const promptTimerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
  const promptResultsRef=useRef<Map<string,{pending:boolean;outcome?:WaitPromptOutcome}>>(new Map());
  const activeEngineRef=useRef<ExecutionEngine|null>(null);
  const [liveSaved,setLiveSaved]=useState<{count:number;lastUri:string;blockName:string}|null>(null);
  const settlePrompt=(outcome:WaitPromptOutcome)=>{
    if(promptTimerRef.current){clearTimeout(promptTimerRef.current);promptTimerRef.current=null}
    const cur=promptRef.current;
    promptRef.current=null;
    setPromptState(null);
    cur?.resolve(outcome);
  };
  const openPrompt=(opts:{title?:string;subtitle?:string;message:string;buttons:string[];showCancel?:boolean;timeoutSeconds?:number}):Promise<WaitPromptOutcome>=>new Promise(resolve=>{
    if(promptRef.current)settlePrompt({action:'cancelled',button:'途中終了',buttonIndex:-1});
    if(guidanceRef.current)settleGuidance({action:'timeout'});
    const next:PromptState={
      title:opts.title,
      subtitle:opts.subtitle,
      message:opts.message,
      buttons:opts.buttons.length>0?opts.buttons:['次へ'],
      showCancel:opts.showCancel!==false,
      resolve,
    };
    promptRef.current=next;
    setPromptState(next);
    const timeout=Number(opts.timeoutSeconds??0);
    if(timeout>0){
      promptTimerRef.current=setTimeout(()=>{
        if(promptRef.current===next)settlePrompt({action:'timeout',button:'',buttonIndex:-1});
      },timeout*1000);
    }
  });
  const openWaitPrompt=(unit:FlowUnit)=>openPrompt({
    title:typeof unit.params?.title==='string'&&unit.params.title.trim()?unit.params.title.trim():unit.name,
    message:String(unit.params?.message??'確認してください'),
    buttons:effectiveWaitButtons(unit.params?.buttons),
    showCancel:unit.params?.showCancel!==false,
    timeoutSeconds:Number(unit.params?.timeoutSeconds??0),
  });
  type SetupState={title:string;message:string;operators:string[];checks:string[];resolve:(v:SetupConfirmOutcome)=>void};
  const [setupState,setSetupState]=useState<SetupState|null>(null);
  const setupRef=useRef<SetupState|null>(null);
  const settleSetup=(outcome:SetupConfirmOutcome)=>{
    const cur=setupRef.current;
    setupRef.current=null;
    setSetupState(null);
    cur?.resolve(outcome);
  };
  const openSetupConfirm=(unit:FlowUnit):Promise<SetupConfirmOutcome>=>new Promise(resolve=>{
    if(setupRef.current)settleSetup({action:'cancelled',operator:'',checked:[]});
    if(guidanceRef.current)settleGuidance({action:'timeout'});
    const next:SetupState={
      title:unit.name,
      message:String(unit.params?.message??'段取りを確認してください'),
      operators:parseSetupList(unit.params?.operators),
      checks:parseSetupList(unit.params?.checks),
      resolve,
    };
    setupRef.current=next;
    setSetupState(next);
  });
  // Vibration patterns (React Native core API, no native module):
  // success/short = one short buzz, error = two long buzzes,
  // long = one long buzz. Pattern arrays are [wait, vibrate, ...] ms.
  const vibratePattern=(pattern:string,repeat:number)=>{
    const base=pattern==='error'?[0,400,150,400]:pattern==='long'?[0,600]:pattern==='short'?[0,80]:[0,150];
    const seq:number[]=[];
    for(let i=0;i<repeat;i++){if(i>0)seq.push(250);seq.push(...base.slice(1))}
    Vibration.vibrate([0,...seq]);
  };
  // State-machine guidance sheet (work support): one pending promise
  // per state entry; a new state replaces the sheet and resolves the
  // old promise as 'timeout' (no button), matching the engine hook
  // contract. Cleared when the run ends so a terminal state's sheet
  // does not linger over the result.
  type GuidanceState={info:StateGuidanceInfo;resolve:(v:StateGuidanceResult)=>void};
  const [guidanceState,setGuidanceState]=useState<GuidanceState|null>(null);
  const guidanceRef=useRef<GuidanceState|null>(null);
  const settleGuidance=(result:StateGuidanceResult)=>{
    const cur=guidanceRef.current;
    guidanceRef.current=null;
    setGuidanceState(null);
    cur?.resolve(result);
  };
  const openStateGuidance=(info:StateGuidanceInfo):Promise<StateGuidanceResult>=>new Promise(resolve=>{
    if(guidanceRef.current)settleGuidance({action:'timeout'});
    const next:GuidanceState={info,resolve};
    guidanceRef.current=next;
    setGuidanceState(next);
    setStatus(`${info.blockName}: ${info.state}`);
  });
  const [insertTarget,setInsertTarget]=useState<InsertTarget|null>(null);
  const [activeSwitchCase,setActiveSwitchCase]=useState<Record<string,string>>({});
  const [collapsedRepeats,setCollapsedRepeats]=useState<Record<string,boolean>>({});
  const [selectedUnit,setSelectedUnit]=useState<string|null>(null);
  const [openIds,setOpenIds]=useState<Set<string>>(new Set());
  const [picker,setPicker]=useState<null|{title:string;items:SelectionItem[];onPick:(name:string)=>void;onDelete?:(name:string)=>void;deleteNoun?:string}>(null);
  const [jobPicker,setJobPicker]=useState(false);
  const [overwritePrompt,setOverwritePrompt]=useState<{items:{key:string;label:string}[];checked:Set<string>;apply:(overwrite:Set<string>)=>void}|null>(null);
  const [jobNameFieldNonce,setJobNameFieldNonce]=useState(0);
  const [roiDrawing,setRoiDrawing]=useState(false);
  // Capture-condition card: which condition's image-source picker is open.
  const [capSourcePickerId,setCapSourcePickerId]=useState<string|null>(null);
  // Camera settings currently applied to CameraPanel. null = follow the
  // run preview plan (first camera condition for the shown position);
  // an object = the condition being captured right now (its settings,
  // possibly undefined for master registration, which has no condition).
  // capture() switches this per capture block, so a job whose blocks use
  // conditions with different settings shoots each with its own.
  const [cameraSettingsOverride,setCameraSettingsOverride]=useState<{settings:CaptureSettings|undefined}|null>(null);
  const [unitMenu,setUnitMenu]=useState<number|null>(null);
  const [running,setRunning]=useState(false);
  const runCancelledRef=useRef(false);
  const [lastRun,setLastRun]=useState<RunResult|null>(null);
  const [showResult,setShowResult]=useState(false);
  const [runFilter,setRunFilter]=useState<'ALL'|'OK'|'NG'>('ALL');
  const [logFrom,setLogFrom]=useState('');
  const [previewUri,setPreviewUri]=useState<string|null>(null);
  const [focusPreprocessId,setFocusPreprocessId]=useState<string|null>(null);
  const [focusRoiId,setFocusRoiId]=useState<string|null>(null);
  const [focusModelId,setFocusModelId]=useState<string|null>(null);
  // ONNX input-shape probe per model (model tab): the fixed input size
  // comes from the model file, not the hand-entered definition values.
  type OnnxProbeState={file:string;status:'loading'|'ok'|'error';shape?:(number|string)[]|null;error?:string};
  const [onnxProbes,setOnnxProbes]=useState<Record<string,OnnxProbeState>>({});
  const [onnxProbeNonce,setOnnxProbeNonce]=useState(0);
  const onnxProbeStartedRef=useRef<Set<string>>(new Set());
  const [logTo,setLogTo]=useState('');
  const toggleOpen=(id:string)=>{if(id===focusPreprocessId&&openIds.has(id))setFocusPreprocessId(null);if(id===focusRoiId&&openIds.has(id))setFocusRoiId(null);setOpenIds(prev=>{const n=new Set(prev);if(n.has(id))n.delete(id);else n.add(id);return n})};
  const openAllIds=(ids:string[])=>setOpenIds(prev=>{const n=new Set(prev);for(const id of ids)n.add(id);return n});
  const closeAllIds=(ids:string[],onClose?:()=>void)=>{onClose?.();setOpenIds(prev=>{const n=new Set(prev);for(const id of ids)n.delete(id);return n})};
  const collapseControls=(ids:string[],onClose?:()=>void)=>ids.length>1?<View style={styles.row}><Button title="すべて開く" onPress={()=>openAllIds(ids)}/><Button title="すべて閉じる" onPress={()=>closeAllIds(ids,onClose)}/></View>:null;
  const confirmDelete=(label:string,name:string,fn:()=>void)=>Alert.alert(`${label}削除`,`「${name}」を削除しますか？`,[{text:'キャンセル',style:'cancel'},{text:'削除',style:'destructive',onPress:fn}]);
  const header=(id:string,title:string,onDelete?:()=>void)=><View style={{flexDirection:'row',alignItems:'center',gap:8}}><Pressable style={{flex:1}} onPress={()=>toggleOpen(id)}><Text style={styles.cardTitle}>{openIds.has(id)?'▼':'▶'} {title}</Text></Pressable>{onDelete?<Button title="✕" onPress={onDelete}/>:null}</View>;
  const cameraRef=useRef<CameraPanelHandle>(null);
  const mainScrollRef=useRef<ScrollView>(null);
  const logListRef=useRef<FlatList<string>>(null);
  const [hasPermission,setHasPermission]=useState(false);
  const [nativeStates,setNativeStates]=useState(nativeModuleStates);
  const [logText,setLogText]=useState('');
  const [loggerInfo,setLoggerInfo]=useState(getLoggerInfo);
  const [lastFrameUri,setLastFrameUri]=useState<string|undefined>(undefined);
  const [lastFrameSize,setLastFrameSize]=useState({width:320,height:240});
  const [lastFrameOrientation,setLastFrameOrientation]=useState(0);
  const activeLogSessionRef=useRef<RunLogSession|null>(null);
  // Log-session creation runs in parallel with the first capture
  // (2026-12-28); unit logs await this promise instead of the
  // shutter waiting for the session.
  const activeLogSessionPromiseRef=useRef<Promise<RunLogSession|null>|null>(null);
  // Persistent variables cached in memory (loaded at startup,
  // refreshed after each run) so pressing run never waits on SQLite
  // before the shutter. null = not loaded yet.
  const persistentCacheRef=useRef<Record<string,unknown>|null>(null);
  const [persistentDisplay,setPersistentDisplay]=useState<Record<string,unknown>>({});
  const stateRef=useRef({system,jobs,jobId});
  stateRef.current={system,jobs,jobId};
  const job=jobs.find(j=>j.id===jobId)??jobs[0];
  const addJob=()=>{const{system:nextSystem,job:j}=createRunnableJob(system,jobs);setSystem(nextSystem);setJobs([...jobs,j]);setJobId(j.id)};
  const jobHealth=useMemo(()=>validateJob(job,{system,jobs}),[job,system,jobs]);
  // Run-tab preview plan: camera only when some capture block (branch /
  // repeat / job-call included) resolves to phone/USB camera. A file /
  // folder / network job must not mount CameraPanel (2026-12-26).
  const runPreview=useMemo(()=>planRunPreview(job,system,jobs),[job,system,jobs]);
  // Preview prefocus: when this job's camera capture for the shown
  // position uses center AF, CameraPanel keeps the center metering
  // point focused during preview so the press shoots immediately
  // instead of waiting for AF (2026-12-28).
  const prefocusCenter=runPreview.entries.some(e=>e.needsCamera&&e.captureUnit?.focusMode==='center'&&((cameraPosition==='back'&&e.source?.kind==='phone-back')||(cameraPosition==='front'&&e.source?.kind==='phone-front')||(cameraPosition==='external'&&e.source?.kind==='usb-uvc')));
  // Preview settings: the first camera condition for the shown position
  // (falling back to the first camera condition), unless a capture has
  // switched the override to its own condition's settings.
  const previewCameraSettings=(runPreview.entries.find(e=>e.needsCamera&&((cameraPosition==='back'&&e.source?.kind==='phone-back')||(cameraPosition==='front'&&e.source?.kind==='phone-front')||(cameraPosition==='external'&&e.source?.kind==='usb-uvc')))??runPreview.entries.find(e=>e.needsCamera))?.captureUnit?.settings;
  const effectiveCameraSettings=cameraSettingsOverride?cameraSettingsOverride.settings:previewCameraSettings;
  const effectiveCameraSettingsRef=useRef<CaptureSettings|undefined>(undefined);
  effectiveCameraSettingsRef.current=effectiveCameraSettings;
  // Apply one condition's settings to CameraPanel before shooting.
  // When they already match what the panel has (the common single-
  // condition job, where the preview already carries them) this is a
  // no-op and the press-to-shutter path stays instant; when they differ
  // (another condition in the same job, template / master capture),
  // wait two frames so the new props reach the native camera before
  // focus / takePhoto. Native-side application latency beyond the prop
  // dispatch is not observable from here (device-unverified).
  const applyCameraSettings=async(settings:CaptureSettings|undefined)=>{
    if(JSON.stringify(settings??null)===JSON.stringify(effectiveCameraSettingsRef.current??null))return;
    setCameraSettingsOverride({settings});
    effectiveCameraSettingsRef.current=settings;
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  };
  // Editing capture conditions (sources tab) drops any capture-time
  // override so the preview follows the edited definitions again; a run
  // never edits definitions, so this cannot clear an in-flight switch.
  useEffect(()=>{setCameraSettingsOverride(null)},[system.captureUnits]);
  // Master / template flows set the override for their own capture;
  // when both flows are closed the run preview takes over again.
  useEffect(()=>{if(!masterFlow&&!templateFlow)setCameraSettingsOverride(null)},[masterFlow,templateFlow]);
  const moveUnitInParent=(parent:UnitParent,index:number,dir:-1|1)=>updateUnits(replaceListAt(job.units,parent,list=>moveUnitInList(list,index,dir)));
  const renderUnitList=(list:FlowUnit[],parent:UnitParent,preceding:FlowUnit[],depth:number):ReactNode=>{
    const allUnits=collectUnits(job.units);
    const allVarNames=[...system.variables,...job.variables].map(v=>`${v.scope}.${v.name}`);
    const targetFor=(idx:number):InsertTarget=>
      parent.kind==='root'
        ?{kind:'root',index:idx}
        :parent.kind==='switch-case'
          ?{kind:'switch-case',unitId:parent.unitId,caseId:parent.caseId,index:idx}
          :{kind:'repeat-body',unitId:parent.unitId,index:idx};
    return <>
      <Pressable style={styles.plus} onPress={()=>setInsertTarget(targetFor(0))}><Text style={styles.plusText}>＋ ユニット挿入</Text></Pressable>
      {list.map((unit,index)=>{
        const prior=[...preceding,...list.slice(0,index)];
        const switchCases=unit.kind==='switch'?(unit.cases??[]):[];
        const activeCase=unit.kind==='switch'?(switchCases.find(c=>c.id===activeSwitchCase[unit.id])??switchCases[0]):undefined;
        const repeatCollapsed=unit.kind==='repeat'&&Boolean(collapsedRepeats[unit.id]);
        const repeatJobName=unit.kind==='repeat'&&typeof unit.params?.jobName==='string'?unit.params.jobName.trim():'';
        return <View key={unit.id}>
          <Pressable style={[styles.card,depth>0&&styles.nestedCard,selectedUnit===unit.id&&styles.cardActive]} onPress={()=>setSelectedUnit(selectedUnit===unit.id?null:unit.id)} onLongPress={parent.kind==='root'?()=>setUnitMenu(index):undefined}>
            <View style={{flexDirection:'row',alignItems:'center',gap:8}}>
              <Text style={[styles.cardTitle,{flex:1}]}>{depth===0?`${index+1}. `:''}{unit.name}</Text>
              <Button title="↑" disabled={index===0} onPress={()=>moveUnitInParent(parent,index,-1)}/>
              <Button title="↓" disabled={index>=list.length-1} onPress={()=>moveUnitInParent(parent,index,1)}/>
              <Button title="✕" onPress={()=>Alert.alert('ブロック削除',`「${unit.name}」を削除しますか？`,[{text:'キャンセル',style:'cancel'},{text:'削除',style:'destructive',onPress:()=>{updateUnits(deleteUnitById(job.units,unit.id));if(selectedUnit===unit.id)setSelectedUnit(null)}}])}/>
            </View>
            <Text style={styles.meta}>{unitKindLabel(unit.kind,unit.inspectionType)}{unit.kind==='switch'&&switchCases.length?`（${switchCases.length}ケース）`:''}{unit.kind==='state-machine'?`（${(unit.cases??[]).length}状態${unit.params?.continuous?'・連続監視':''}）`:''}{unit.kind==='repeat'?(repeatJobName?`（▶ ${repeatJobName} / 最大${String(unit.params?.count??unit.params?.maxCount??'?')}回 / ${stopOnLabel(String(unit.params?.stopOn??'none'))}）`:`（最大${String(unit.params?.count??unit.params?.maxCount??'?')}回 / ${(unit.body??[]).length}ブロック）`):''}</Text>
          </Pressable>
          {selectedUnit===unit.id&&<View style={styles.detail}>
            <UnitSettingsEditor unit={unit} onPreviewPreprocess={previewPreprocessBlock} imageBlockNames={prior.filter(u=>u.kind==='capture'||u.kind==='preprocess'||u.kind==='position-correction').map(u=>u.name)} blockNames={prior.map(u=>u.name)} roiBlockNames={prior.filter(isRoiProducerUnit).map(u=>u.name)} masters={(system.masterImages??[]).map(m=>({name:m.name,id:m.id}))} onApplyJson={next=>applyUnitJson(unit.id,next)} roiNames={system.rois.map(r=>r.name)} roiShapes={Object.fromEntries(system.rois.map(r=>[r.name,r.shape]))} preprocessDefNames={(system.preprocessDefs??[]).map(d=>d.name)} onEditRoi={editRoi} onEditPreprocess={editPreprocess} onAddPreprocess={()=>{let n=1;while((system.preprocessDefs??[]).some(d=>d.name===`前処理定義${String(n).padStart(3,'0')}`))n++;const name=`前処理定義${String(n).padStart(3,'0')}`;const id=uid('predef');setSystem(prev=>({...prev,preprocessDefs:[...(prev.preprocessDefs??[]),{id,name,steps:[]}]}));setFocusPreprocessId(id);setOpenIds(prev=>new Set(prev).add(id));setTab('preprocess');return name}} onAddRoi={()=>{let n=1;while(system.rois.some(r=>r.name===`ROI${String(n).padStart(3,'0')}`))n++;const name=`ROI${String(n).padStart(3,'0')}`;const id=uid('roi');setSystem(prev=>({...prev,rois:[...prev.rois,{id,name,shape:'rect',x:0,y:0,width:200,height:200,maskMode:'inside',anchor:'full'}]}));setFocusRoiId(id);setOpenIds(prev=>new Set(prev).add(id));setTab('roi');return name}} captureConditions={system.captureUnits.map(c=>({name:c.name,id:c.id}))} modelNames={(system.models??[]).filter(m=>m.kind===requiredModelKind(unit)).map(m=>m.name)} onAddModel={(kind)=>addModel(kind)} onEditModel={editModel} jobNames={jobs.filter(j=>j.id!==job.id).map(j=>j.name)} priorBlocks={prior} variableNames={allVarNames} deletableNames={deletableNames} onDeleteDefinition={deleteDefinition} existingNames={allUnits.filter(u=>u.id!==unit.id).map(u=>u.name)} onChange={next=>{
              if(next.name!==unit.name){const staged:Job={...job,units:updateUnitById(job.units,unit.id,()=>({...next,name:unit.name}))};updateJob(renameBlockInJob(staged,unit.id,next.name));
              }else updateUnits(updateUnitById(job.units,unit.id,()=>next));
            }}/>
          </View>}
          {unit.kind==='switch'&&<View style={styles.branchFrame}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.branchTabRow}>
              {switchCases.map(c=>{
                const isActive=activeCase?.id===c.id;
                const displayLabel=c.label?.trim()||(c.condition?.trim()?'条件':'default');
                return <Pressable key={c.id} style={[styles.branchChip,isActive&&styles.branchChipActive]} onPress={()=>setActiveSwitchCase(prev=>({...prev,[unit.id]:c.id}))}>
                  <Text style={[styles.branchChipText,isActive&&styles.branchChipTextActive]}>{displayLabel}{c.jobName?.trim()?` ▶`:` (${(c.units??[]).length})`}</Text>
                </Pressable>;
              })}
              <Pressable style={styles.branchAddChip} onPress={()=>{
                const newId=uid('case');
                let n=1;while(switchCases.some(c=>c.label===`条件${n}`))n++;
                const newCase={id:newId,label:`条件${n}`,condition:'true',units:[] as FlowUnit[]};
                updateUnits(updateUnitById(job.units,unit.id,u=>{
                  const cs=[...(u.cases??[])];
                  const defIdx=cs.findIndex(c=>!c.condition?.trim());
                  if(defIdx>=0)cs.splice(defIdx,0,newCase);else cs.push(newCase);
                  return {...u,cases:cs};
                }));
                setActiveSwitchCase(prev=>({...prev,[unit.id]:newId}));
              }}>
                <Text style={styles.branchAddChipText}>＋ 条件</Text>
              </Pressable>
            </ScrollView>
            {activeCase&&<View style={styles.branchBody}>
              <View style={styles.row}>
                <TextInput style={[styles.input,{flex:1}]} placeholder="ケース名" value={activeCase.label} onChangeText={label=>updateUnits(updateUnitById(job.units,unit.id,u=>({...u,cases:(u.cases??[]).map(c=>c.id===activeCase.id?{...c,label}:c)})))}/>
                {switchCases.length>1&&<Button title="✕" onPress={()=>{
                  const remaining=switchCases.filter(c=>c.id!==activeCase.id);
                  updateUnits(updateUnitById(job.units,unit.id,u=>({...u,cases:(u.cases??[]).filter(c=>c.id!==activeCase.id)})));
                  if(remaining[0])setActiveSwitchCase(prev=>({...prev,[unit.id]:remaining[0].id}));
                }}/>}
              </View>
              <Text style={styles.meta}>条件式（空欄にすると default／それ以外）</Text>
              <ExpressionInput
                mode="condition"
                allowEmpty
                placeholder="例: 濃淡検査001.ok（空欄=default）"
                value={activeCase.condition??''}
                blocks={prior}
                variableNames={allVarNames}
                onChange={text=>updateUnits(updateUnitById(job.units,unit.id,u=>({...u,cases:(u.cases??[]).map(c=>c.id===activeCase.id?{...c,condition:text.trim()?text:undefined}:c)})))}
              />
              <View style={styles.row}>
                <Text style={{flex:1}}>{activeCase.jobName?.trim()?`実行ジョブ: ▶ ${activeCase.jobName}`:'実行ジョブ: 未選択（下のブロックを実行）'}</Text>
                <Button title="ジョブ選択" onPress={()=>{
                  const otherJobs=jobs.filter(j=>j.id!==job.id).map(j=>({label:j.name,value:j.name}));
                  setPicker({
                    title:'ケース実行ジョブを選択',
                    items:[{label:'未選択（下のブロックを実行）',value:''},...otherJobs],
                    onPick:(val)=>updateUnits(updateUnitById(job.units,unit.id,u=>({...u,cases:(u.cases??[]).map(c=>c.id===activeCase.id?{...c,jobName:val||undefined}:c)}))),
                  });
                }}/>
                {activeCase.jobName?.trim()?<Button title="解除" onPress={()=>updateUnits(updateUnitById(job.units,unit.id,u=>({...u,cases:(u.cases??[]).map(c=>c.id===activeCase.id?{...c,jobName:undefined}:c)})))}/>:null}
              </View>
              {activeCase.jobName?.trim()
                ?<View style={styles.nestedCard}><Text style={styles.cardTitle}>▶ {activeCase.jobName}</Text><Text style={styles.meta}>このジョブを実行して合流します</Text></View>
                :renderUnitList(activeCase.units??[],{kind:'switch-case',unitId:unit.id,caseId:activeCase.id},[...preceding,...list.slice(0,index+1)],depth+1)}
            </View>}
            <View style={styles.mergeBar}><Text style={styles.mergeBarText}>── {unit.name} 合流 ──</Text></View>
          </View>}
          {unit.kind==='state-machine'&&<StateMachineEditor unit={unit} onChange={next=>updateUnits(updateUnitById(job.units,unit.id,()=>next))} priorBlocks={prior} variableNames={allVarNames} jobNames={jobs.filter(j=>j.id!==job.id).map(j=>j.name)} renderUnits={(units,caseId)=>renderUnitList(units,{kind:'switch-case',unitId:unit.id,caseId},[...preceding,...list.slice(0,index+1)],depth+1)}/>}
          {unit.kind==='repeat'&&!repeatJobName&&<View style={styles.repeatFrame}>
            <Pressable style={styles.repeatHeader} onPress={()=>setCollapsedRepeats(prev=>({...prev,[unit.id]:!prev[unit.id]}))}>
              <Text style={styles.repeatHeaderText}>繰り返し本体（{(unit.body??[]).length}ブロック）</Text>
              <Text style={styles.meta}>{repeatCollapsed?'▼ 展開':'▲ 折りたたむ'}</Text>
            </Pressable>
            {!repeatCollapsed&&<View style={styles.branchBody}>
              {renderUnitList(unit.body??[],{kind:'repeat-body',unitId:unit.id},[...preceding,...list.slice(0,index+1)],depth+1)}
            </View>}
            <View style={styles.repeatBar}><Text style={styles.repeatBarText}>── {unit.name} 終了（上限・条件で抜ける） ──</Text></View>
          </View>}
          <Pressable style={styles.plus} onPress={()=>setInsertTarget(targetFor(index+1))}><Text style={styles.plusText}>＋</Text></Pressable>
        </View>;
      })}
    </>;
  };
  const editRoi=(name:string)=>{setTab('roi');const id=system.rois.find(r=>r.name===name)?.id;if(id){setFocusRoiId(id);setOpenIds(prev=>new Set(prev).add(id))}};
  const editPreprocess=(name:string)=>{setTab('preprocess');const id=(system.preprocessDefs??[]).find(d=>d.name===name)?.id;if(id){setFocusPreprocessId(id);setOpenIds(prev=>new Set(prev).add(id))}};
  const editModel=(name:string)=>{setTab('models');const id=(system.models??[]).find(m=>m.name===name)?.id;if(id){setFocusModelId(id);setOpenIds(prev=>new Set(prev).add(id))}};
  // Definition deletion from selection screens: referenced definitions
  // get no delete mark (core/references collects every name/id path).
  const references=useMemo(()=>collectReferences(system,jobs),[system,jobs]);
  const deletableNames=useMemo(()=>({
    roi:new Set(system.rois.filter(r=>!isReferenced(references,'roi',r.name)&&!isReferenced(references,'roi',r.id)).map(r=>r.name)),
    preprocess:new Set((system.preprocessDefs??[]).filter(d=>!isReferenced(references,'preprocess',d.name)&&!isReferenced(references,'preprocess',d.id)).map(d=>d.name)),
    master:new Set((system.masterImages??[]).filter(m=>!isReferenced(references,'master',m.name)&&!isReferenced(references,'master',m.id)).map(m=>m.name)),
    captureCondition:new Set(system.captureUnits.filter(c=>!isReferenced(references,'captureUnit',c.name)&&!isReferenced(references,'captureUnit',c.id)).map(c=>c.name)),
    model:new Set((system.models??[]).filter(m=>!isReferenced(references,'model',m.name)&&!isReferenced(references,'model',m.id)).map(m=>m.name)),
  }),[system,references]);
  const deleteDefinition=(category:string,nameOrId:string)=>{
    // One deletion path for tabs and selection screens alike:
    // re-collect references at deletion time and re-check BOTH the
    // name and the id of the actual definition (a reference may
    // carry either). No substring search over job JSON.
    const cat=(category==='captureCondition'?'captureUnit':category) as 'job'|'source'|'captureUnit'|'roi'|'preprocess'|'master'|'model';
    const defs:{id:string;name:string}[]=
      cat==='roi'?system.rois:
      cat==='preprocess'?(system.preprocessDefs??[]):
      cat==='master'?(system.masterImages??[]):
      cat==='captureUnit'?system.captureUnits:
      cat==='model'?(system.models??[]):
      cat==='source'?system.sources:jobs;
    const def=defs.find(d=>d.name===nameOrId)??defs.find(d=>d.id===nameOrId);
    if(!def){Alert.alert('削除できません',`「${nameOrId}」がありません`);return}
    if(cat==='job'&&jobs.length<=1){Alert.alert('ジョブ','最後のジョブは削除できません');return}
    const refs=collectReferences(system,jobs);
    const referrers=[...referrersOf(refs,cat,def.name),...referrersOf(refs,cat,def.id)];
    if(referrers.length){Alert.alert('削除できません',`「${def.name}」は参照中のため削除できません（参照元: ${[...new Set(referrers)].join('、')}）`);return}
    if(cat==='roi')setSystem(prev=>({...prev,rois:prev.rois.filter(r=>r.id!==def.id)}));
    else if(cat==='preprocess')setSystem(prev=>({...prev,preprocessDefs:(prev.preprocessDefs??[]).filter(d=>d.id!==def.id)}));
    else if(cat==='master')setSystem(prev=>({...prev,masterImages:(prev.masterImages??[]).filter(m=>m.id!==def.id)}));
    else if(cat==='captureUnit')setSystem(prev=>({...prev,captureUnits:prev.captureUnits.filter(c=>c.id!==def.id)}));
    else if(cat==='model')setSystem(prev=>({...prev,models:(prev.models??[]).filter(m=>m.id!==def.id)}));
    else if(cat==='source')setSystem(prev=>({...prev,sources:prev.sources.filter(x=>x.id!==def.id)}));
    else if(cat==='job'){const rest=jobs.filter(j=>j.id!==def.id);void clearRuns(def.id);setJobs(rest);if(jobId===def.id)setJobId(rest[0].id)}
  };
  // Probe the input shape of open ONNX models with a file set, so the
  // editor can show the model's fixed size instead of hand-entered
  // values. Re-probes when the file changes (or after a re-pick bumps
  // the nonce, since the stored path stays the same); param edits do
  // not re-probe -- the display resolves shape + defined values live.
  useEffect(()=>{
    if(tab!=='models')return;
    for(const model of system.models??[]){
      if(model.kind!=='onnx'||!model.file)continue;
      if(!openIds.has(model.id)&&model.id!==focusModelId)continue;
      const key=`${model.id}:${onnxProbeNonce}:${model.file}`;
      if(onnxProbeStartedRef.current.has(key))continue;
      onnxProbeStartedRef.current.add(key);
      setOnnxProbes(prev=>({...prev,[model.id]:{file:model.file,status:'loading'}}));
      probeOnnxInput(model.file).then(probe=>{
        setOnnxProbes(prev=>prev[model.id]?.file===model.file?{...prev,[model.id]:{file:model.file,status:'ok',shape:probe.shape}}:prev);
      }).catch(e=>{
        // Allow a retry on the next tab/open change instead of
        // replaying this error for the rest of the session.
        onnxProbeStartedRef.current.delete(key);
        setOnnxProbes(prev=>prev[model.id]?.file===model.file?{...prev,[model.id]:{file:model.file,status:'error',error:e instanceof Error?e.message:String(e)}}:prev);
      });
    }
  },[tab,system.models,openIds,focusModelId,onnxProbeNonce]);
  const addModel=(kind:ModelKind):string=>{
    const base=MODEL_KIND_LABELS[kind]??'モデル';let n=1;while((system.models??[]).some(m=>m.name===`${base}${String(n).padStart(3,'0')}`))n++;
    const name=`${base}${String(n).padStart(3,'0')}`;const id=uid('model');
    const params=Object.fromEntries((MODEL_PARAM_DEFS[kind]??[]).filter(d=>d.default!==undefined).map(d=>[d.key,d.default as string|number|boolean]));
    setSystem(prev=>({...prev,models:[...(prev.models??[]),{id,name,kind,file:'',params}]}));
    return name;
  };
  const templateModel=()=>templateFlow?(system.models??[]).find(m=>m.id===templateFlow.modelId):undefined;
  const defaultRangeRoi=(image:TemplateImage):Roi|null=>{try{return roiFromTemplateRect(normalizeTemplateRect({x:image.width/4,y:image.height/4,width:image.width/2,height:image.height/2},image.width,image.height),'テンプレート範囲')}catch{return null}};
  const openTemplateRange=(modelId:string,image:TemplateImage,rangeRoi?:Roi|null)=>setTemplateFlow({modelId,step:'range',image,rangeRoi:rangeRoi===undefined?defaultRangeRoi(image):rangeRoi});
  const templateFromFile=async(modelId:string)=>{
    const ImagePicker=loadNativeModule('image-picker');
    if(!ImagePicker){Alert.alert('テンプレート作成','ImagePickerを読み込めませんでした');return}
    const r=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],quality:1});
    if(r.canceled||!r.assets?.[0]){setTemplateFlow(null);return}
    const a=r.assets[0];
    if(!(a.width>0)||!(a.height>0)){Alert.alert('テンプレート作成','画像サイズを取得できませんでした。別の画像を選んでください');setTemplateFlow(null);return}
    try{
      const norm=await normalizeCapturedImage(a.uri,a.width,a.height,'テンプレート元画像（ファイル）');assertOrientationBaked(norm.orientationBaked,'テンプレート元画像（ファイル）');
      openTemplateRange(modelId,{uri:norm.uri,width:norm.width,height:norm.height,origin:'file',sourceName:'画像ファイル'});
    }catch(e){Alert.alert('テンプレート作成',e instanceof Error?e.message:String(e));setTemplateFlow(null)}
  };
  const templateFromCaptureCondition=async(modelId:string,conditionName:string)=>{
    const cap=system.captureUnits.find(c=>c.name===conditionName);
    if(!cap){Alert.alert('テンプレート作成',`撮像条件「${conditionName}」がありません`);return}
    const resolvedSource=resolveImageSource(system.sources,cap);
    if(!resolvedSource.ok){Alert.alert('テンプレート作成',resolvedSource.reason);return}
    const source=resolvedSource.value;
    if(source.kind==='phone-back'||source.kind==='phone-front'||source.kind==='usb-uvc'){
      setCameraPosition(source.kind==='phone-front'?'front':source.kind==='usb-uvc'?'external':'back');
      // Preview and shutter both use this condition's settings.
      setCameraSettingsOverride({settings:cap.settings});
      setTemplateFlow({modelId,step:'capture',captureConditionName:conditionName});
      return;
    }
    try{
      const frame=await captureFromSource(source,{settings:cap.settings,captureConditionName:cap.name});
      if(!frame.uri)throw new Error('撮像結果に画像がありません');
      if(!(frame.width>0)||!(frame.height>0))throw new Error(`撮像結果の画像サイズが不正です（${frame.width}×${frame.height}）`);
      openTemplateRange(modelId,{uri:frame.uri,width:frame.width,height:frame.height,origin:'capture',sourceName:source.name,captureConditionName:conditionName});
    }catch(e){Alert.alert('テンプレート作成',e instanceof Error?e.message:String(e));setTemplateFlow({modelId,step:'method'})}
  };
  const templateCapturePhoto=async()=>{
    if(!templateFlow)return;
    const cap=system.captureUnits.find(c=>c.name===templateFlow.captureConditionName);
    const resolvedSource=cap?resolveImageSource(system.sources,cap):undefined;
    const source=resolvedSource?.ok?resolvedSource.value:undefined;
    try{
      if(cap?.focusMode==='manual-distance')throw new Error('手動距離フォーカスは未対応です。撮像条件のフォーカスをタップAF／中央AF／常時AFにしてください');
      if(!hasPermission)await cameraRef.current?.requestPermission();
      await applyCameraSettings(cap?.settings);
      if(cap?.focusMode==='center')await cameraRef.current?.focusCenterForCapture();
      const photo=await cameraRef.current?.takePhoto();
      if(!photo)throw new Error('撮像できませんでした。カメラが表示されているか確認してください');
      if(!(photo.width>0)||!(photo.height>0))throw new Error(`撮像結果の画像サイズが不正です（${photo.width}×${photo.height}）`);
      logDebug('info','model','template_capture_photo',{width:photo.width,height:photo.height,orientation:photo.orientation??null,displayRotation:photoOrientationToDisplayRotation(photo.orientation),isMirrored:photo.isMirrored??null});
      const norm=await normalizeCapturedImage(`file://${photo.path}`,photo.width,photo.height,'テンプレート元画像（撮像）');assertOrientationBaked(norm.orientationBaked,'テンプレート元画像（撮像）');
      openTemplateRange(templateFlow.modelId,{uri:norm.uri,width:norm.width,height:norm.height,origin:'capture',sourceName:source?.name,captureConditionName:templateFlow.captureConditionName});
    }catch(e){Alert.alert('テンプレート作成',e instanceof Error?e.message:String(e))}
  };
  const templateReEdit=(model:ModelDef)=>{
    const src=model.templateSource;
    if(!src)return;
    openTemplateRange(model.id,{uri:src.file,width:src.width,height:src.height,origin:src.origin,sourceName:src.sourceName,captureConditionName:src.captureConditionName},roiFromTemplateRect(src.rect,'テンプレート範囲'));
  };
  const confirmTemplateRange=async()=>{
    const model=templateModel();const image=templateFlow?.image;const rangeRoi=templateFlow?.rangeRoi;
    if(!model||!image)return;
    if(!rangeRoi){Alert.alert('テンプレート作成','範囲が描かれていません。画像上をドラッグして矩形を描いてください');return}
    setTemplateFlow(f=>f?{...f,busy:true}:f);
    try{
      const rect=templateRectFromRoi(rangeRoi,image.width,image.height);
      const sourceStored=await copyToModelStorage(image.uri,model.id,'source');
      const dest=await modelStorageUri(model.id,'template','png');
      await cropTemplateImage(sourceStored,rect,dest);
      setSystem(prev=>({...prev,models:(prev.models??[]).map(m=>m.id===model.id?withTemplateCrop(m,dest,{file:sourceStored,width:image.width,height:image.height,origin:image.origin,captureConditionName:image.captureConditionName,sourceName:image.sourceName,createdAt:new Date().toISOString(),rect}):m)}));
      logDebug('info','model','template_created',{model:model.name,rect,origin:image.origin});
      setTemplateFlow(null);
      Alert.alert('テンプレート作成',`「${model.name}」を ${rect.width}×${rect.height}px で作成しました。元画像と範囲はモデル定義に保持され、「範囲を編集」で直せます`);
    }catch(e){
      setTemplateFlow(f=>f?{...f,busy:false}:f);
      Alert.alert('テンプレート作成',e instanceof Error?e.message:String(e));
    }
  };
  const pickDirectModelFile=async(model:ModelDef)=>{
    const DocumentPicker=loadNativeModule('document-picker');
    if(!DocumentPicker){Alert.alert('ファイル選択','DocumentPickerを読み込めませんでした');return}
    try{
      const picked=await DocumentPicker.getDocumentAsync({copyToCacheDirectory:true});
      if(picked.canceled)return;
      const uri=picked.assets?.[0]?.uri;if(!uri)return;
      const path=await copyToModelStorage(uri,model.id,'file');
      // Same stored path, possibly new contents: cached ONNX
      // sessions/probes would keep the old model's input shape.
      if(model.kind==='onnx'){invalidateOnnxSessions();setOnnxProbeNonce(n=>n+1)}
      setSystem(prev=>({...prev,models:(prev.models??[]).map(m=>m.id===model.id?withDirectModelFile(m,path):m)}));
    }catch(e){Alert.alert('モデルファイル',String(e))}
  };
  // Processed-image preview from a job preprocess block: upstream preprocess
  // blocks in order, each group carrying that block's ROI setting (roiRefs
  // resolved against the preview image size; unset = full frame).
  const previewPreprocessBlock=async(u:FlowUnit)=>{
    const master=(system.masterImages??[])[0];
    const uri=lastFrameUri??master?.uri;
    if(!uri){Alert.alert('処理後画像','マスター画像を登録するか、実行タブで撮像してください');return}
    const size=lastFrameUri?lastFrameSize:master?{width:master.width,height:master.height}:lastFrameSize;
    const resolveAnchor=(r:any)=>{if(!r.anchor||r.anchor==='arbitrary')return r;const W=size.width,H=size.height,w=Math.min(r.width,W),h=Math.min(r.height,H);const pos:any={'full':{x:0,y:0,width:W,height:H},'center':{x:(W-w)/2,y:(H-h)/2,width:w,height:h},'top-left':{x:0,y:0,width:w,height:h},'top-right':{x:W-w,y:0,width:w,height:h},'bottom-right':{x:W-w,y:H-h,width:w,height:h},'bottom-left':{x:0,y:H-h,width:w,height:h}};return{...r,...pos[r.anchor]}};
    try{
      const groups:any[]=[];const seen=new Set<string>();let cur:FlowUnit|undefined=u;
      while(cur&&cur.kind==='preprocess'&&!seen.has(cur.id)){
        seen.add(cur.id);
        if(cur.roiBlockName)throw new Error('ROI出力ブロックのROIはプレビューできません（実行時に決まります）');
        const rois=(cur.roiRefs??[]).map(n=>{const r=system.rois.find(x=>x.name===n);if(!r)throw new Error(`システムROI「${n}」がありません`);return resolveAnchor(r)});
        groups.unshift({steps:[...((system.preprocessDefs??[]).find(d=>d.name===cur!.preprocessRefName)?.steps??[]),...(cur.preprocess??[])],rois:rois.length?rois:undefined});
        cur=job.units.find(x=>x.name===cur!.captureBlockName);
      }
      setPreviewUri(await preprocessPreview(uri,groups,loadNativeModule('opencv'),size));
    }catch(e){Alert.alert('処理後画像',String(e))}
  };

  useEffect(()=>{const info=getLoggerInfo();if(info.previousCrashed)Alert.alert('前回クラッシュ',`最後の節目: ${info.previousSession?.lastBreadcrumb??'不明'}`);logDebug('info','boot','first_render');(async()=>{const saved=await loadDefinitions();if(saved.status==='ok'){const migrated=migrateLegacyNames(saved.system,saved.jobs);setSystem(migrated.system);if(migrated.system.debugLog)setDebugLogConfig({maxFileBytes:migrated.system.debugLog.maxFileKiB*1024,generations:migrated.system.debugLog.generations});setJobs(migrated.jobs);setJobId(migrated.jobs[0]?.id??'');setDefinitionsReady(true)}else if(saved.status==='missing'){setDefinitionsReady(true)}else{setDefinitionsError(saved.error);Alert.alert('定義ファイルエラー',`${saved.error}\n既定値で上書きしないよう、保存を停止しています。${saved.backupUri?`壊れたファイルは ${saved.backupUri} に退避しました。`:''}`)}logDebug('info','boot','initial_load_done',{status:saved.status})})().catch(e=>{logDebug('error','boot','initial_load_failed',{error:e});setDefinitionsError(`定義の読み込みに失敗しました: ${e instanceof Error?e.message:String(e)}`);Alert.alert('定義ファイルエラー',`定義の読み込みに失敗しました。既定値で上書きしないよう、保存を停止しています。\n${e instanceof Error?e.message:String(e)}`)})},[]);
  useEffect(()=>{if(!shouldSaveDefinitions(definitionsReady,definitionsError))return;saveDefinitions(system,jobs).catch(e=>logDebug('warn','storage','save_definitions_failed',{error:e}))},[system,jobs,definitionsReady,definitionsError]);
  const refreshLog=()=>{setLogText(readDebugLogText(8000));setLoggerInfo(getLoggerInfo())};

  const updateJob=(next:Job)=>setJobs(prev=>prev.map(j=>j.id===next.id?next:j));
  const updateUnits=(units:FlowUnit[])=>updateJob({...job,units});
  const capture=async(captureUnitId:string,unit?:FlowUnit,options?:{simulation?:boolean}):Promise<FrameRef>=>{
    // Name-first (core/captureRefs): captureUnitName is the
    // reference; the id argument is only for name-less legacy blocks.
    // The old OR search let a stale captureUnitId (back camera) win
    // over a GUI-changed captureUnitName (file), 2026-12-26.
    const resolvedCap=resolveCaptureUnit(system.captureUnits,{captureUnitName:unit?.captureUnitName,captureUnitId:unit?.captureUnitId??captureUnitId});
    if(!resolvedCap.ok)throw new Error(resolvedCap.reason);
    const cap=resolvedCap.value;
    const resolvedSource=resolveImageSource(system.sources,cap);
    if(!resolvedSource.ok)throw new Error(`撮像条件「${cap.name}」の${resolvedSource.reason}`);
    const source=resolvedSource.value;
    logDebug('info','camera','capture_start',{source:source.name,kind:source.kind,focusMode:cap.focusMode});
    // Stage timing (2026-12-25): one capture_timing line per capture
    // shows where the wait went (permission / camera_ready / focus /
    // take_photo, or source_capture for file/network sources).
    const timer=new StageTimer();
    if(source.kind==='axis-vapix'||source.kind==='onvif'||source.kind==='image-file'||source.kind==='folder'){
      const frame=await captureFromSource(source,{simulation:options?.simulation,settings:cap.settings,captureConditionName:cap.name});
      timer.mark('source_capture');
      logDebug('info','camera','capture_timing',{source:source.name,kind:source.kind,...timer.summary()});
      if(frame.uri){setLastFrameUri(frame.uri);setLastFrameSize({width:frame.width,height:frame.height})}
      return frame;
    }
    if(source.kind==='phone-back'||source.kind==='phone-front'||source.kind==='usb-uvc'){
      if(options?.simulation){
        // Simulation never takes a real photo: reuse the last captured
        // (saved) frame, or say plainly that there is none.
        if(lastFrameUri)return{id:uid('frame'),sourceId:source.id,uri:lastFrameUri,width:lastFrameSize.width,height:lastFrameSize.height,timestamp:formatLocalIso(new Date()),orientation:lastFrameOrientation,mirrored:source.kind==='phone-front'};
        throw new Error('シミュレーションでは実撮像しません。先に通常実行で保存画像を作るか、画像ファイル／フォルダ撮像条件を使ってください');
      }
      const pos=source.kind==='phone-front'?'front':source.kind==='usb-uvc'?'external':'back';
      const positionSwitched=pos!==cameraPosition;setCameraPosition(pos);
      if(!hasPermission)await cameraRef.current?.requestPermission();
      timer.mark('permission');
      if(cap.focusMode==='manual-distance')throw new Error('手動距離フォーカスは未対応です。撮像条件のフォーカスをタップAF／中央AF／常時AFにしてください');
      // After a position switch the session restarts; focusing or
      // shooting before it is running made the first capture wait
      // inside takePhoto (or silently lose the focus call). Wait for
      // the started signal, bounded so a stuck session still errors
      // through the normal capture_failed path instead of hanging.
      if(positionSwitched||!cameraRef.current?.isReady()){
        const ready=await cameraRef.current?.waitReady(3000);
        timer.mark('camera_ready');
        if(!ready)logDebug('warn','camera','camera_ready_timeout',{source:source.name,kind:source.kind,positionSwitched});
      }
      // This block's condition settings, even when an earlier block in
      // the same job shot with different ones (no-op when unchanged).
      await applyCameraSettings(cap.settings);
      timer.mark('settings');
      let focusResult:{source:string;waitedMs:number;prefocusAgeMs:number|null}|undefined;
      if(cap.focusMode==='center')focusResult=await cameraRef.current?.focusCenterForCapture();
      timer.mark('focus');
      // tap: focus point is set by tapping the preview (CameraPanel).
      // continuous: no one-shot focus call; the device keeps autofocusing.
      if(cap.settings?.captureMode==='snapshot'){
        const snap=await cameraRef.current?.takeSnapshot({quality:85});
        timer.mark('take_snapshot');
        if(snap){
          const snapUri=snap.path.startsWith('file://')?snap.path:`file://${snap.path}`;
          logDebug('info','camera','capture_timing',{source:source.name,kind:source.kind,captureMode:'snapshot',focusMode:cap.focusMode,focusSource:focusResult?.source??null,prefocusAgeMs:focusResult?.prefocusAgeMs??null,positionSwitched,width:snap.width,height:snap.height,normalized:true,isMirrored:snap.isMirrored??null,...timer.summary()});
          setLastFrameUri(snapUri);setLastFrameSize({width:snap.width,height:snap.height});setLastFrameOrientation(0);
          return{id:uid('frame'),sourceId:source.id,uri:snapUri,width:snap.width,height:snap.height,timestamp:formatLocalIso(new Date()),orientation:0,mirrored:snap.isMirrored??pos==='front'};
        }
      }else{
        const photo=await cameraRef.current?.takePhoto();
        timer.mark('take_photo');
        // FrameRef.orientation = clockwise degrees turning the stored
        // pixels into display orientation (core/orientation). Stored
        // width/height are kept as-is. An unrecognised orientation
        // string is logged and recorded as 0 rather than guessed.
        const displayRotation=photo?photoOrientationToDisplayRotation(photo.orientation):null;
        if(photo&&displayRotation===null)logDebug('warn','camera','photo_orientation_unknown',{source:source.name,orientation:photo.orientation??null,width:photo.width,height:photo.height});
        if(photo){
          // Bake EXIF rotation into the pixels (2026-12-27): from here
          // on, display / ML Kit / OpenCV / ONNX / overlay / log images
          // share the normalized coordinate system, FrameRef dimensions
          // are the normalized ones and orientation is 0. Only the
          // old-APK fallback (orientationBaked=false) keeps the old
          // stored dimensions + displayRotation.
          const norm=await normalizeCapturedImage(`file://${photo.path}`,photo.width,photo.height,`${source.name}（${source.kind}）`);
          timer.mark('normalize');
          if(norm.orientationBaked&&displayRotation!==null&&norm.rotationDeg!==undefined&&norm.rotationDeg!==displayRotation)logDebug('warn','camera','orientation_exif_mismatch',{source:source.name,photoOrientation:photo.orientation??null,displayRotation,exifOrientation:norm.exifOrientation??null,exifRotationDeg:norm.rotationDeg});
          logDebug('info','camera','capture_timing',{source:source.name,kind:source.kind,captureMode:'photo',focusMode:cap.focusMode,focusSource:focusResult?.source??null,prefocusAgeMs:focusResult?.prefocusAgeMs??null,positionSwitched,photoOrientation:photo.orientation??null,displayRotation,exifOrientation:norm.exifOrientation??null,normalized:norm.orientationBaked,width:norm.width,height:norm.height,isMirrored:photo.isMirrored??null,...timer.summary()});
          const orientation=frameOrientation(norm.orientationBaked,displayRotation,`${source.name}（${source.kind}）`);if(!norm.orientationBaked)logDebug('warn','camera','orientation_fallback_old_apk',{source:source.name,displayRotation});setLastFrameUri(norm.uri);setLastFrameSize({width:norm.width,height:norm.height});setLastFrameOrientation(orientation);
          return{id:uid('frame'),sourceId:source.id,uri:norm.uri,width:norm.width,height:norm.height,timestamp:formatLocalIso(new Date()),orientation,mirrored:photo.isMirrored??pos==='front'};
        }
      }
    }
    logDebug('error','camera','capture_failed',{source:source.name,kind:source.kind});
    throw new Error(`撮像できませんでした（${source.name} / ${source.kind}）。実行タブでカメラが表示されているか確認してください`);
  };
  const lastCaptureUriByBlockRef=useRef(new Map<string,string>());
  const captureWithCleanup=async(captureUnitId:string,unit?:FlowUnit,options?:{simulation?:boolean}):Promise<FrameRef>=>{
    const frame=await capture(captureUnitId,unit,options);
    const key=unit?.name??captureUnitId;
    const previous=lastCaptureUriByBlockRef.current.get(key);
    if(frame.uri)lastCaptureUriByBlockRef.current.set(key,frame.uri);
    // Only the last valid frame per block stays in the cache; a
    // monitoring loop must not accumulate superseded captures.
    if(previous&&previous!==frame.uri)void deleteCacheFile(previous);
    return frame;
  };
  const captureRef=useRef(captureWithCleanup);captureRef.current=captureWithCleanup;
  const engine=useMemo(()=>new ExecutionEngine(system,jobs,{
    capture:(id,unit,opts)=>captureRef.current(id,unit,opts),
    wait:(unit)=>openWaitPrompt(unit),
    onSetupConfirm:(unit)=>openSetupConfirm(unit),
    onVibrate:(pattern,repeat)=>vibratePattern(pattern,repeat),
    onStateGuidance:(info)=>openStateGuidance(info),
    communicate:(unit)=>communicate(unit),
    inspectNative,
    saveRegion:saveRegionFile,
    saveRegions:saveRegionFiles,
    saveCroppedImages,
    loadRegion:loadRegionFile,
    loadRaster:(frame,roi)=>frame.uri?rasterizePhotoRegion(frame.uri,frame.width,frame.height,roi):Promise.resolve(null),
    onUnitStart:(u)=>breadcrumb('job',`unit_start:${u.name}`,{kind:u.kind,inspectionType:u.inspectionType,method:u.method}),
    onUnitLog:async(info)=>{const session=activeLogSessionRef.current??await activeLogSessionPromiseRef.current;if(session)await saveUnitLog(session,info)},
    onRunStart:beginOpenCVRunScope,
    onRunEnd:endOpenCVRunScope,
    onUnit:(r,u)=>{const scalars=Object.fromEntries(Object.entries(r.outputs).filter(([,v])=>v===null||['number','string','boolean'].includes(typeof v)));logDebug(r.error?'error':'info','job','unit_done',{unit:r.unitName,judgement:r.judgement,ms:Date.parse(r.finishedAt)-Date.parse(r.startedAt),error:r.error,outputs:scalars});if(u.kind==='image-save'&&Number(r.outputs.count??0)>0){const added=Number(r.outputs.count??0);const fileUri=String(r.outputs.file??'');setLiveSaved(prev=>({count:(prev?.count??0)+added,lastUri:fileUri,blockName:r.unitName}))}setStatus(`${r.unitName}: ${r.judgement}`)},
  }),[system,jobs]);

  // Persistent variables (persist:true): start from the saved value,
  // write back after a real run. Simulation expands the saved value
  // but never writes back.
  const persistentFromSaved=(sys:SystemDef,j:Job,saved:Record<string,unknown>)=>{const out:Record<string,any>={};for(const v of [...sys.variables,...j.variables])if(v.persist&&`${v.scope}.${v.name}` in saved)out[`${v.scope}.${v.name}`]=saved[`${v.scope}.${v.name}`];return out};
  const persistentValues=async(sys:SystemDef,j:Job)=>{if(!persistentCacheRef.current)persistentCacheRef.current=await loadPersistentVariables();return persistentFromSaved(sys,j,persistentCacheRef.current)};
  const storePersistentValues=async(sys:SystemDef,j:Job,values:Record<string,unknown>)=>{const out:Record<string,unknown>={};for(const v of [...sys.variables,...j.variables])if(v.persist&&`${v.scope}.${v.name}` in values)out[`${v.scope}.${v.name}`]=values[`${v.scope}.${v.name}`];persistentCacheRef.current={...(persistentCacheRef.current??{}),...out};setPersistentDisplay(persistentCacheRef.current);await savePersistentVariables(out)};
  const variableCurrentValues={...persistentDisplay,...(lastRun?.variables??{})};
  const renameVariable=(scope:'system'|'job',oldName:string,newName:string)=>{
    const esc=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const re=new RegExp(`${scope}\\.${esc(oldName)}(?![\\w\\u3040-\\u30ff\\u3400-\\u9fff])`,'g');
    const sweep=(value:unknown):unknown=>{
      if(typeof value==='string')return value.replace(re,`${scope}.${newName}`);
      if(Array.isArray(value))return value.map(sweep);
      if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,sweep(v)]));
      return value;
    };
    if(scope==='system')setSystem(prev=>({...prev,variables:prev.variables.map(v=>v.name===oldName?{...v,name:newName}:v)}));
    setJobs(prev=>prev.map(j=>{
      const swept=sweep(j) as Job;
      if(scope==='job'&&j.id===job.id)swept.variables=j.variables.map(v=>v.name===oldName?{...v,name:newName}:v);
      return swept;
    }));
    const oldKey=`${scope}.${oldName}`,newKey=`${scope}.${newName}`;
    if(persistentCacheRef.current&&oldKey in persistentCacheRef.current){
      const next={...persistentCacheRef.current,[newKey]:persistentCacheRef.current[oldKey]};
      delete next[oldKey];
      persistentCacheRef.current=next;setPersistentDisplay(next);
      void savePersistentVariables({[newKey]:next[newKey]});
    }
  };
  const deleteVariable=(scope:'system'|'job',variable:{id:string;name:string})=>{
    const key=`${scope}.${variable.name}`;
    const esc=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const re=new RegExp(`${scope}\\.${esc(variable.name)}(?![\\w\\u3040-\\u30ff\\u3400-\\u9fff])`);
    const targetJobs=scope==='job'?jobs.filter(j=>j.id===job.id):jobs;
    const referrers=targetJobs.filter(j=>re.test(JSON.stringify({...j,variables:[]})) ).map(j=>j.name);
    if(referrers.length){Alert.alert('削除できません',`「${key}」は参照中のため削除できません（参照元: ${referrers.join('、')}）`);return}
    if(scope==='system')setSystem(prev=>({...prev,variables:prev.variables.filter(v=>v.id!==variable.id)}));
    else setJobs(prev=>prev.map(j=>j.id===job.id?{...j,variables:j.variables.filter(v=>v.id!==variable.id)}:j));
  };
  const resetVariableValue=(scope:'system'|'job',variable:{name:string;initial:unknown[]})=>{
    const key=`${scope}.${variable.name}`;
    const value=variable.initial.length===1?variable.initial[0]:[...variable.initial];
    persistentCacheRef.current={...(persistentCacheRef.current??{}),[key]:value};
    setPersistentDisplay(persistentCacheRef.current);
    void savePersistentVariables({[key]:value});
  };
  // Load persistent variables once at startup, off the shutter path.
  useEffect(()=>{loadPersistentVariables().then(v=>{persistentCacheRef.current=v;setPersistentDisplay(v)}).catch(()=>{})},[]);
  const hasSaveLogUnit=(units:FlowUnit[]):boolean=>units.some(u=>u.saveLog||hasSaveLogUnit(u.body??[])||(u.cases??[]).some(c=>hasSaveLogUnit(c.units)));

  const cancelRun=()=>{
    runCancelledRef.current=true;
    activeEngineRef.current?.cancel();
    engine.cancel();
    if(promptRef.current)settlePrompt({action:'cancelled',button:'途中終了',buttonIndex:-1});
    setStatus('途中終了を要求しました…');
  };
  const run=async(simulation=false,count=1)=>{
    if(running)return;
    runCancelledRef.current=false;
    setLiveSaved(null);
    setRunning(true);
    let completed=false;
    logDebug('info','job','run_start',{job:job.name,simulation,count});
    try{
      setStatus('実行中');
      const needLog=hasSaveLogUnit(job.units)||job.imageSave!=='none';
      for(let i=0;i<count;i++){
        if(runCancelledRef.current)break;
        // Press -> capture first (2026-12-28): nothing serializes in
        // front of the shutter. Persistent variables come from the
        // in-memory cache (loaded at startup); the log session is
        // created in parallel with the first capture and unit logs
        // await it. run_timing records press-to-engine-start, and
        // run_prep_done when the parallel preparation finished.
        const pressTimer=new StageTimer();
        const initialVariables=persistentCacheRef.current
          ? persistentFromSaved(system,job,persistentCacheRef.current)
          : await persistentValues(system,job);
        const sessionPromise=needLog?createRunLogSession(job.name,system.runLog,job.imageSave):Promise.resolve(null);
        activeLogSessionPromiseRef.current=sessionPromise;
        void sessionPromise.then(session=>{activeLogSessionRef.current=session;logDebug('info','job','run_prep_done',{job:job.name,iteration:i,ms:pressTimer.elapsedMs()})}).catch(e=>logDebug('warn','job','run_prep_failed',{error:e}));
        pressTimer.mark('press_to_engine');
        logDebug('info','job','run_timing',{job:job.name,iteration:i,...pressTimer.summary()});
        try{
          activeEngineRef.current=engine;
          const r=await engine.run(job.id,simulation,{forceSaveLog:needLog,initialVariables});
          const session=await sessionPromise.catch(()=>null);
          if(session)r.logDir=await finalizeRunLog(session,r);
          await saveRun(r);
          setLastRun(r);completed=true;
          void pruneTransientCache(r.units.filter(u=>u.judgement==='OK'&&u.overlayFrame?.uri).map(u=>u.overlayFrame!.uri!));
          if(!simulation)await storePersistentValues(system,job,r.variables);
          setStatus(runCancelledRef.current?`${r.jobName}: 途中終了（${r.judgement}）`:`${r.jobName}: ${r.judgement}`);
          logDebug('info','job','run_done',{job:r.jobName,judgement:r.judgement,logDir:r.logDir});
          if(r.judgement==='BUSY'||runCancelledRef.current)break;
        }finally{
          activeEngineRef.current=null;
          activeLogSessionRef.current=null;
          activeLogSessionPromiseRef.current=null;
        }
      }
    }
    catch(e){logDebug('error','job','run_failed',{error:e});Alert.alert('実行エラー',e instanceof Error?e.message:String(e));setStatus('エラー')}finally{setRunning(false);if(completed)setShowResult(true)}
  };

  // Warm-up (2026-12-25): when the run tab is shown, load the native
  // modules this job will need so first-use require/.so load cost does
  // not land between shutter press and inspection result. Only modules
  // the job actually uses; delayed so tab transition stays smooth.
  useEffect(()=>{
    if(tab!=='run')return;
    const timer=setTimeout(()=>{
      const needed=new Set<string>();
      for(const u of collectUnits(job.units)){
        const t=u.inspectionType??'';
        if(MLKIT_TYPES.includes(t)){needed.add('mlkit');needed.add('opencv')}
        else if(t.startsWith('onnx'))needed.add('onnx');
        else if(t==='feature-matching'||t==='shape-matching'){needed.add('hgp-vision');needed.add('opencv')}
        else if(u.kind==='image-save'){needed.add('image-manipulator');if(u.params?.maskOutside==='darken')needed.add('opencv')}
        else if(u.kind==='inspection'||u.kind==='preprocess'||u.kind==='position-correction'||u.kind==='mask-op')needed.add('opencv');
      }
      for(const name of needed){
        const started=Date.now();
        const mod=loadNativeModule(name as any);
        logDebug('info','native',`warmup:${name}`,{ms:Date.now()-started,ok:Boolean(mod)});
      }
    },300);
    return ()=>clearTimeout(timer);
  },[tab,job]);

  // Hidden USB-debugging-only bridge (never rendered in UI; only binds 127.0.0.1 when ADB_ENABLED == 1).
  useEffect(()=>{
    let sub:{remove:()=>void}|null=null;
    try{
      if(!isAdbEnabled())return;
      if(!startAdbBridge(18765))return;
      sub=addAdbRequestListener((event)=>{
        void (async()=>{
          const reply=(status:number,data:unknown)=>{
            try{resolveAdbResponse(event.requestId,status,JSON.stringify(data))}catch{/* ignore */}
          };
          try{
            const cur=stateRef.current;
            if(event.method==='GET'&&event.path==='/health'){
              reply(200,{ok:true,jsBuild:JS_BUILD,adbEnabled:true,externalFilesDir:getExternalFilesDir(),jobs:cur.jobs.map(j=>({id:j.id,name:j.name}))});
              return;
            }
            if(event.method==='GET'&&event.path==='/debug-log'){
              reply(200,{ok:true,text:readDebugLogText(60000)});
              return;
            }
            if(event.method==='POST'&&event.path==='/import'){
              const raw=JSON.parse(event.body||'{}');
              const bytes=new TextEncoder().encode(JSON.stringify(raw));
              const pkg=importPackage(bytes);
              let candidateSystem=cur.system;let candidateJobs=cur.jobs;let importedJob:Job|undefined;const areaColorConverted:{jobName:string;unitName:string}[]=[];const modelConverted:{jobName:string;unitName:string;modelName:string}[]=[];
              if(pkg.kind==='job'){
                importedJob=reassignIds(pkg.payload) as Job;
                importedJob.name=uniqueJobName(importedJob.name,cur.jobs.map(j=>j.name));
                let migrated=migrateInlinePreprocess(cur.system,[...cur.jobs,importedJob]);
                migrated=migrateInlineRois(migrated.system,migrated.jobs);
                migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
                {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
                candidateSystem=migrated.system;candidateJobs=migrated.jobs;importedJob=migrated.jobs[migrated.jobs.length-1];
                pkg.payload=importedJob;
              }else if(pkg.kind==='bundle'){
                const bundlePayload=pkg.payload as {system:SystemDef;job:Job};
                const bundleSystem=reassignIds(bundlePayload.system) as SystemDef;
                importedJob=reassignIds(bundlePayload.job) as Job;
                importedJob.name=uniqueJobName(importedJob.name,cur.jobs.map(j=>j.name));
                let migrated=migrateInlinePreprocess(bundleSystem,[...cur.jobs,importedJob]);
                migrated=migrateInlineRois(migrated.system,migrated.jobs);
                migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
                {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
                candidateSystem=migrated.system;candidateJobs=migrated.jobs;importedJob=migrated.jobs[migrated.jobs.length-1];
                pkg.payload={system:candidateSystem,job:importedJob};
              }else if(pkg.kind==='system'){
                const migrated=migrateMeanFilterSteps(...(()=>{const m=migrateInlineRois(reassignIds(pkg.payload) as SystemDef,cur.jobs);return[m.system,m.jobs] as const})());
                {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);candidateSystem=ac.system;candidateJobs=ac.jobs;areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(candidateSystem,candidateJobs);candidateSystem=mm.system;candidateJobs=mm.jobs;modelConverted.push(...mm.converted)}pkg.payload=candidateSystem;
              }else if(pkg.kind==='units'){
                if(!Array.isArray(pkg.payload))throw new Error('unitsパッケージのpayloadは配列でなければなりません');
                const targetJob=cur.jobs.find(j=>j.id===cur.jobId);
                if(!targetJob)throw new Error('追加先ジョブがありません');
                const appended=(pkg.payload as FlowUnit[]).map(u=>reassignIds(u) as FlowUnit);
                const mergedJob:Job=appendUnits(targetJob,appended).job;
                let migrated=migrateInlinePreprocess(cur.system,cur.jobs.map(j=>j.id===targetJob.id?mergedJob:j));
                migrated=migrateInlineRois(migrated.system,migrated.jobs);
                migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
                {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
                candidateSystem=migrated.system;candidateJobs=migrated.jobs;
                importedJob=migrated.jobs.find(j=>j.id===targetJob.id);
                pkg.payload=importedJob?.units.slice(targetJob.units.length)??appended;
              }
              const val=validatePackage(pkg,{system:candidateSystem,jobs:candidateJobs});
              areaColorConverted.forEach(c=>val.warnings.push({level:'warning',path:'import',code:'legacy-inspection-type',message:`ジョブ「${c.jobName}」のブロック「${c.unitName}」: エリア＋色（area-color）を濃淡検査（gray）へ変換しました`}));
              modelConverted.forEach(c=>val.warnings.push({level:'warning',path:'import',code:'legacy-model-uri',message:`ジョブ「${c.jobName}」のブロック「${c.unitName}」: テンプレート／モデルURIをシステムモデル「${c.modelName}」へ変換しました`}));
              if(pkg.kind==='units'&&importedJob){const merged=validateJob(importedJob,{system:candidateSystem,jobs:candidateJobs});val.errors.push(...merged.errors);val.warnings.push(...merged.warnings);val.needsReassign.push(...merged.needsReassign)}
              if(val.errors.length){
                reply(400,{ok:false,errors:val.errors});
                return;
              }
              setSystem(candidateSystem);
              setJobs(candidateJobs);
              if(importedJob)setJobId(importedJob.id);
              stateRef.current={system:candidateSystem,jobs:candidateJobs,jobId:importedJob?.id??cur.jobId};
              reply(200,{ok:true,kind:pkg.kind,jobId:importedJob?.id,jobName:importedJob?.name,warnings:val.warnings,needsReassign:val.needsReassign});
              return;
            }
            if(event.method==='POST'&&event.path==='/run'){
              const req=JSON.parse(event.body||'{}') as {jobId?:string;jobName?:string;imagePath?:string;forceSaveLog?:boolean;simulation?:boolean;showResult?:boolean};
              // Name-first like every other reference; no silent
              // jobs[0] substitute when the named/selected job is gone.
              const resolvedTarget=(req.jobId||req.jobName)?resolveByNameOrId(cur.jobs,req.jobName,req.jobId,'ジョブ'):(()=>{const selected=cur.jobs.find(j=>j.id===cur.jobId);return selected?{ok:true as const,value:selected,via:'id' as const}:{ok:false as const,reason:'選択中のジョブがありません（jobName / jobIdを指定してください）'}})();
              if(!resolvedTarget.ok){reply(404,{ok:false,error:resolvedTarget.reason});return}
              const target=resolvedTarget.value;
              if(req.showResult)setStatus('実行中…');
              const forceSaveLog=req.forceSaveLog!==false;
              const session=forceSaveLog||hasSaveLogUnit(target.units)||target.imageSave!=='none'?await createRunLogSession(target.name,cur.system.runLog,target.imageSave):null;
              const adbEngine=new ExecutionEngine(cur.system,cur.jobs,{
                capture:async(captureUnitId,unit)=>{
                  if(req.imagePath){
                    const FileSystem=require('expo-file-system/legacy');
                    const ext=(req.imagePath.split('?')[0].match(/\.([A-Za-z0-9]{1,5})$/)?.[1]||'png').toLowerCase();
                    const cacheDest=`${FileSystem.cacheDirectory}adb-input-${Date.now()}.${ext}`;
                    copyFile(req.imagePath,cacheDest);
                    return captureFromSource({id:'adb-image',name:'adb-image',kind:'image-file',uri:cacheDest,capabilities:[]});
                  }
                  return captureRef.current(captureUnitId,unit,{simulation:Boolean(req.simulation)});
                },
                wait:(unit)=>openWaitPrompt(unit),
                onSetupConfirm:(unit)=>openSetupConfirm(unit),
                onVibrate:(pattern,repeat)=>vibratePattern(pattern,repeat),
                onStateGuidance:(info)=>openStateGuidance(info),
                communicate:(unit)=>communicate(unit),
                inspectNative,
                saveRegion:saveRegionFile,
                saveRegions:saveRegionFiles,
                loadRegion:loadRegionFile,
                loadRaster:(frame,roi)=>frame.uri?rasterizePhotoRegion(frame.uri,frame.width,frame.height,roi):Promise.resolve(null),
                onUnitLog:async(info)=>{if(session)await saveUnitLog(session,info)},
                onRunStart:beginOpenCVRunScope,
                onRunEnd:endOpenCVRunScope,
              });
              const r=await adbEngine.run(target.id,Boolean(req.simulation),{forceSaveLog,initialVariables:await persistentValues(cur.system,target)});
              if(session)r.logDir=await finalizeRunLog(session,r);
              await saveRun(r);
              if(!req.simulation)await storePersistentValues(cur.system,target,r.variables);
              if(req.showResult){setJobId(target.id);setTab('run');setLastRun(r);setShowResult(true);setStatus(`${r.jobName}: ${r.judgement}`)}
              const totalMs=Math.max(0,Date.parse(r.finishedAt)-Date.parse(r.startedAt));
              reply(200,{
                ok:true,
                runId:r.runId,
                jobId:r.jobId,
                jobName:r.jobName,
                judgement:r.judgement,
                totalMs,
                logDir:r.logDir,
                units:r.units.map(u=>{
                  const o=u.outputs as Record<string,unknown>;
                  return {
                    unitName:u.unitName,
                    judgement:u.judgement,
                    ms:Math.max(0,Date.parse(u.finishedAt)-Date.parse(u.startedAt)),
                    error:u.error,
                    count:o.count,
                    area:o.area,
                    mean:o.mean,
                    score:o.score,
                  };
                }),
              });
              return;
            }
            if(event.method==='POST'&&event.path==='/reset-folder-consumed'){
              // Folder sources remember consumed files, so re-running a
              // folder job (e.g. CAP02) needs this reset between runs;
              // the only UI route is the per-source button in the
              // sources tab. Scope is deliberately narrow: one named
              // folder source, or all of them only when all:true is
              // explicit. This grants nothing beyond what /import
              // (replace system+jobs) and /run already allow on this
              // USB-debugging-only, 127.0.0.1 bridge.
              const req=JSON.parse(event.body||'{}') as {sourceId?:string;sourceName?:string;all?:boolean};
              const folderSources=cur.system.sources.filter(s=>s.kind==='folder');
              const targets=req.all?folderSources:folderSources.filter(s=>req.sourceName?s.name===req.sourceName:s.id===req.sourceId);
              if(!req.all&&!req.sourceId&&!req.sourceName){reply(400,{ok:false,error:'sourceId / sourceName / all:true のいずれかが必要です'});return}
              if(targets.length===0){reply(404,{ok:false,error:'folder source not found'});return}
              for(const source of targets)await resetFolderConsumed(source);
              reply(200,{ok:true,reset:targets.map(s=>({id:s.id,name:s.name}))});
              return;
            }
            if(event.method==='POST'&&event.path==='/stage-folder'){
              const req=JSON.parse(event.body||'{}') as {dirName?:string;files?:{srcPath?:string;name?:string}[];clean?:boolean};
              const safeName=/^[A-Za-z0-9._-]+$/;
              if(typeof req.dirName!=='string'||!safeName.test(req.dirName)||req.dirName==='.'||req.dirName.includes('..')){
                reply(400,{ok:false,error:'invalid dirName'});return;
              }
              if(!Array.isArray(req.files)||req.files.some(f=>!f||typeof f.name!=='string'||!safeName.test(f.name)||f.name.includes('..')||typeof f.srcPath!=='string'||!f.srcPath)){
                reply(400,{ok:false,error:'invalid files'});return;
              }
              const extDir=getExternalFilesDir();
              if(!extDir){reply(500,{ok:false,error:'externalFilesDir unavailable'});return}
              const destDir=`${extDir}/${req.dirName}`;
              if(req.clean!==false)deletePath(destDir);
              ensureDir(destDir);
              for(const f of req.files)copyFile(f.srcPath!,`${destDir}/${f.name!}`);
              reply(200,{ok:true,dir:destDir,count:req.files.length});
              return;
            }
            if(event.method==='POST'&&event.path==='/prompt'){
              const req=JSON.parse(event.body||'{}') as {
                title?:string;
                subtitle?:string;
                message?:string;
                buttons?:string[];
                showCancel?:boolean;
                timeoutSeconds?:number;
                tab?:'jobs'|'sources'|'roi'|'preprocess'|'models'|'variables'|'run'|'logs'|'settings';
                jobName?:string;
                showResult?:boolean;
                async?:boolean;
              };
              const validTabs=new Set(['jobs','sources','roi','preprocess','models','variables','run','logs','settings']);
              if(req.tab&&validTabs.has(req.tab))setTab(req.tab);
              if(req.jobName){
                const target=cur.jobs.find(j=>j.name===req.jobName);
                if(target){
                  setJobId(target.id);
                  stateRef.current={...cur,jobId:target.id};
                }
              }
              if(typeof req.showResult==='boolean')setShowResult(req.showResult);
              const promptOpts={
                title:typeof req.title==='string'?req.title:undefined,
                subtitle:typeof req.subtitle==='string'?req.subtitle:undefined,
                message:String(req.message??'確認してください'),
                buttons:effectiveWaitButtons(req.buttons),
                showCancel:req.showCancel!==false,
                timeoutSeconds:Number(req.timeoutSeconds??0),
              };
              if(req.async){
                const promptId=uid('prompt');
                promptResultsRef.current.set(promptId,{pending:true});
                void openPrompt(promptOpts).then((outcome)=>{
                  promptResultsRef.current.set(promptId,{pending:false,outcome});
                });
                reply(200,{ok:true,promptId});
                return;
              }
              const outcome=await openPrompt(promptOpts);
              reply(200,{ok:true,action:outcome.action,button:outcome.button??'',buttonIndex:outcome.buttonIndex??-1});
              return;
            }
            if(event.method==='POST'&&event.path==='/prompt-status'){
              const req=JSON.parse(event.body||'{}') as {promptId?:string};
              if(!req.promptId){reply(400,{ok:false,error:'promptId is required'});return}
              const entry=promptResultsRef.current.get(req.promptId);
              if(!entry){reply(404,{ok:false,error:'prompt not found'});return}
              if(entry.pending){reply(200,{ok:true,pending:true});return}
              promptResultsRef.current.delete(req.promptId);
              reply(200,{
                ok:true,
                pending:false,
                action:entry.outcome?.action??'cancelled',
                button:entry.outcome?.button??'',
                buttonIndex:entry.outcome?.buttonIndex??-1,
              });
              return;
            }
            reply(404,{ok:false,error:`unknown endpoint: ${event.method} ${event.path}`});
          }catch(e){
            reply(500,{ok:false,error:e instanceof Error?e.message:String(e)});
          }
        })();
      });
    }catch{/* ignore bridge init errors */}
    return ()=>{sub?.remove();stopAdbBridge()};
  },[]);
  const addSource=()=>setSystem({...system,sources:[...system.sources,{id:uid('src'),name:(()=>{let n=1;while(system.sources.some(x=>x.name===`画像ソース${String(n).padStart(3,'0')}`))n++;return `画像ソース${String(n).padStart(3,'0')}`})(),kind:'phone-back',capabilities:['preview','capture','focus']}]});
  const addMaster=async(uri:string,width:number,height:number,origin:'capture'|'file',sourceName?:string)=>{
    const id=uid('master');
    try{
      const norm=await normalizeCapturedImage(uri,width,height,'マスター画像');assertOrientationBaked(norm.orientationBaked,'マスター画像');
      uri=norm.uri;width=norm.width;height=norm.height;
      const stored=await copyToMasterStorage(uri,id);
      let n=1;while((system.masterImages??[]).some(m=>m.name===`マスター${String(n).padStart(3,'0')}`))n++;const name=`マスター${String(n).padStart(3,'0')}`;
      setSystem({...system,masterImages:[...(system.masterImages??[]),{id,name,uri:stored,width,height,origin,sourceName,createdAt:new Date().toISOString()}]});
      logDebug('info','master','register',{id,width,height,origin,sourceName});
      Alert.alert('マスター画像',`${name}（${width}×${height}）を登録しました`);
    }catch(e){Alert.alert('マスター登録エラー',e instanceof Error?e.message:String(e));throw e}
  };
  const addMasterFromFile=async()=>{
    const ImagePicker=loadNativeModule('image-picker');
    if(!ImagePicker){Alert.alert('マスター画像','ImagePickerを読み込めませんでした');return}
    const r=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],quality:1});
    if(r.canceled||!r.assets?.[0])return;
    const a=r.assets[0];
    await addMaster(a.uri,a.width,a.height,'file','画像ファイル');
  };
  const addMasterFromCapture=async()=>{ setMasterFlow({step:'source'}); };
  const masterCapture=async()=>{
    // Master registration picks a source, not a capture condition, so
    // there are no condition settings to apply; clear any settings a
    // previous job/template capture left on the panel.
    await applyCameraSettings(undefined);
    const photo=await cameraRef.current?.takePhoto();
    if(!photo){Alert.alert('マスター画像','撮像できませんでした');return}
    // Normalization happens in addMaster; orientation logged here.
    logDebug('info','master','capture_photo',{width:photo.width,height:photo.height,orientation:photo.orientation??null,displayRotation:photoOrientationToDisplayRotation(photo.orientation),isMirrored:photo.isMirrored??null});
    setMasterFlow(f=>f?{...f,step:'confirm',photo}:f);
  };
  const masterSave=async()=>{
    if(!masterFlow?.photo)return;
    const src=system.sources.find(x=>x.id===masterFlow.sourceId);
    try{await addMaster(`file://${masterFlow.photo.path}`,masterFlow.photo.width,masterFlow.photo.height,'capture',src?.name);setMasterFlow(null)}catch{/* keep confirm screen for retry */}
  };
  const refreshRuns=async()=>{try{setStats(await runStats(job.id));setRunCards(await latestRuns(job.id,runFilter,10));setRunAggregate(summarizeRuns(await loadRuns()))}catch(e){logDebug('warn','storage','refresh_runs_failed',{error:e})}};
  useEffect(()=>{if(tab==='logs')void refreshRuns()},[tab,job.id,runFilter]);
  // Result display starts at the top: the shared ScrollView keeps its
  // offset from the run controls, which hid the judgement banner.
  useEffect(()=>{if(showResult)mainScrollRef.current?.scrollTo({y:0,animated:false})},[showResult,lastRun]);
  useEffect(()=>{if(!running&&guidanceRef.current)settleGuidance({action:'timeout'})},[running]);
  const exportCsv=async()=>{const name=`inspection-log-${Date.now()}.csv`;const uri=await exportTextFile(name,runsToCsv(await allRunsForJob(job.id)),'text/csv');Alert.alert('CSV出力',uri?`${name} を出力しました`:'キャンセルしました')};
  const exportJob=async()=>{const bytes=exportPackage(makePackage('job',job));const uri=await exportTextFile(`${job.name}.json`,new TextDecoder().decode(bytes),'application/json');Alert.alert('エクスポート',uri?`${job.name}.json を出力しました`:'キャンセルしました')};
  const exportBundle=async()=>{const bytes=exportPackage(makePackage('bundle',{system,job}));const uri=await exportTextFile(`${job.name}-bundle.json`,new TextDecoder().decode(bytes),'application/json');Alert.alert('エクスポート',uri?`${job.name}-bundle.json を出力しました`:'キャンセルしました')};
  const exportSystem=async()=>{const bytes=exportPackage(makePackage('system',system));const uri=await exportTextFile('system.json',new TextDecoder().decode(bytes),'application/json');Alert.alert('エクスポート',uri?'system.json を出力しました':'キャンセルしました')};
  const importFromFile=async()=>{
    const DocumentPicker=loadNativeModule('document-picker');
    if(!DocumentPicker){Alert.alert('インポート','DocumentPickerを読み込めませんでした');return}
    const r=await DocumentPicker.getDocumentAsync({copyToCacheDirectory:true});
    if(r.canceled)return;
    try{
      const FileSystem=require('expo-file-system/legacy');
      const b64=await FileSystem.readAsStringAsync(r.assets[0].uri,{encoding:'base64'});
      const bin=atob(b64);const bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
      const pkg=importPackage(bytes);
      // Legacy forms (unit.rois / inline preprocess steps, gROI names, mean steps)
      // migrate to system definitions + name references before validation;
      // the candidate is only committed if the import goes ahead.
      let candidateSystem=system;let candidateJobs=jobs;let importedJob:Job|undefined;const areaColorConverted:{jobName:string;unitName:string}[]=[];const modelConverted:{jobName:string;unitName:string;modelName:string}[]=[];
      if(pkg.kind==='job'){
        importedJob=reassignIds(pkg.payload) as Job;
        importedJob.name=uniqueJobName(importedJob.name,jobs.map(j=>j.name));
        let migrated=migrateInlinePreprocess(system,[...jobs,importedJob]);
        migrated=migrateInlineRois(migrated.system,migrated.jobs);
        migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
        {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
        candidateSystem=migrated.system;candidateJobs=migrated.jobs;importedJob=migrated.jobs[migrated.jobs.length-1];
        pkg.payload=importedJob;
      }else if(pkg.kind==='bundle'){
        const bundlePayload=pkg.payload as {system:SystemDef;job:Job};
        const bundleSystem=reassignIds(bundlePayload.system) as SystemDef;
        importedJob=reassignIds(bundlePayload.job) as Job;
        importedJob.name=uniqueJobName(importedJob.name,jobs.map(j=>j.name));
        let migrated=migrateInlinePreprocess(bundleSystem,[...jobs,importedJob]);
        migrated=migrateInlineRois(migrated.system,migrated.jobs);
        migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
        {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
        {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
        candidateSystem=migrated.system;candidateJobs=migrated.jobs;importedJob=migrated.jobs[migrated.jobs.length-1];
        pkg.payload={system:candidateSystem,job:importedJob};
      }else if(pkg.kind==='system'){
        const migrated=migrateMeanFilterSteps(...(()=>{const m=migrateInlineRois(reassignIds(pkg.payload) as SystemDef,jobs);return[m.system,m.jobs] as const})());
        {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);candidateSystem=ac.system;candidateJobs=ac.jobs;areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(candidateSystem,candidateJobs);candidateSystem=mm.system;candidateJobs=mm.jobs;modelConverted.push(...mm.converted)}pkg.payload=candidateSystem;
      }else if(pkg.kind==='units'){
        if(!Array.isArray(pkg.payload))throw new Error('unitsパッケージのpayloadは配列でなければなりません');
        const appended=(pkg.payload as FlowUnit[]).map(u=>reassignIds(u) as FlowUnit);
        const mergedJob:Job=appendUnits(job,appended).job;
        let migrated=migrateInlinePreprocess(system,jobs.map(j=>j.id===job.id?mergedJob:j));
        migrated=migrateInlineRois(migrated.system,migrated.jobs);
        migrated=migrateMeanFilterSteps(migrated.system,migrated.jobs);
        {const ac=migrateAreaColorToGray(migrated.system,migrated.jobs);migrated={system:ac.system,jobs:ac.jobs};areaColorConverted.push(...ac.converted)}
                {const mm=migrateModelUris(migrated.system,migrated.jobs);migrated={system:mm.system,jobs:mm.jobs};modelConverted.push(...mm.converted)}
        candidateSystem=migrated.system;candidateJobs=migrated.jobs;importedJob=migrated.jobs.find(j=>j.id===job.id);
        pkg.payload=importedJob?.units.slice(job.units.length)??appended;
      }
      const result=validatePackage(pkg,{system:candidateSystem,jobs:candidateJobs});
      areaColorConverted.forEach(c=>result.warnings.push({level:'warning',path:'import',code:'legacy-inspection-type',message:`ジョブ「${c.jobName}」のブロック「${c.unitName}」: エリア＋色（area-color）を濃淡検査（gray）へ変換しました`}));
      modelConverted.forEach(c=>result.warnings.push({level:'warning',path:'import',code:'legacy-model-uri',message:`ジョブ「${c.jobName}」のブロック「${c.unitName}」: テンプレート／モデルURIをシステムモデル「${c.modelName}」へ変換しました`}));
      if(pkg.kind==='units'&&importedJob){const merged=validateJob(importedJob,{system:candidateSystem,jobs:candidateJobs});result.errors.push(...merged.errors);result.warnings.push(...merged.warnings);result.needsReassign.push(...merged.needsReassign)}
      logDebug(result.errors.length?'error':'info','job','import_validate',{kind:pkg.kind,errors:result.errors.length,warnings:result.warnings.length,needsReassign:result.needsReassign.length});
      if(result.errors.length){Alert.alert('インポートできません',result.errors.map(e=>`${e.path}: ${e.message}`).join('\n'));return}
      const notes=[...result.warnings,...result.needsReassign].map(e=>`${e.path}: ${e.message}`);
      const doImport=(finalSystem:SystemDef)=>{
        if((pkg.kind==='job'||pkg.kind==='bundle')&&importedJob){
          setSystem(finalSystem);
          setJobs(candidateJobs);setJobId(importedJob.id);
          Alert.alert('インポート完了',pkg.kind==='bundle'?`システム定義を取り込み、ジョブ「${importedJob.name}」を追加しました`:`ジョブ「${importedJob.name}」を追加しました`);
        }else if(pkg.kind==='system'){
          setSystem(finalSystem);setJobs(candidateJobs);
          Alert.alert('インポート完了','システム定義を取り込みました');
        }else if(pkg.kind==='units'&&importedJob){
          setSystem(finalSystem);setJobs(candidateJobs);setJobId(importedJob.id);
          Alert.alert('インポート完了',`ジョブ「${importedJob.name}」にユニットを追加しました`);
        }else{
          Alert.alert('インポート','未対応のパッケージ種別です');
        }
      };
      const confirmNotes=(finalSystem:SystemDef,finalNotes:string[])=>{
        if(finalNotes.length)Alert.alert('警告があります',finalNotes.join('\n'),[{text:'やめる',style:'cancel'},{text:'取り込む',onPress:()=>doImport(finalSystem)}]);
        else doImport(finalSystem);
      };
      const collisions=(pkg.kind==='system'||pkg.kind==='bundle')?findSystemCollisions(system,candidateSystem):[];
      if(collisions.length){
        setOverwritePrompt({items:collisions,checked:new Set(collisions.map(c=>c.key)),apply:(overwrite)=>{
          const merged=mergeSystemDefinitions(system,candidateSystem,overwrite) as SystemDef;
          const mergedPkg=pkg.kind==='bundle'?{...pkg,payload:{system:merged,job:importedJob}}:{...pkg,payload:merged};
          const mergedResult=validatePackage(mergedPkg,{system:merged,jobs:candidateJobs});
          if(mergedResult.errors.length){Alert.alert('インポートできません',mergedResult.errors.map(e=>`${e.path}: ${e.message}`).join('\n'));return}
          confirmNotes(merged,[...mergedResult.warnings,...mergedResult.needsReassign].map(e=>`${e.path}: ${e.message}`));
        }});
      }else confirmNotes(candidateSystem,notes);
    }catch(e){logDebug('error','job','import_failed',{error:e});Alert.alert('インポート失敗',e instanceof Error?e.message:String(e))}
  };

  // Block JSON mode: migration + validation in core/blockJson;
  // commit only when it returns ok.
  const applyUnitJson=(unitId:string,next:FlowUnit):string|null=>{
    const result=applyBlockJson(system,jobs,job.id,unitId,next);
    if(!result.ok)return result.error;
    setSystem(result.system);setJobs(result.jobs);
    return null;
  };

  return <View style={styles.root}>
    <View style={[styles.header,landscape&&{paddingTop:8,paddingBottom:8,flexDirection:'row',alignItems:'baseline',gap:12}]}><Text style={[styles.title,landscape&&{fontSize:18}]}>HandyGazePix</Text><Text>{status}</Text></View>
    <View style={styles.tabs}>{(['jobs','sources','roi','preprocess','models','variables','run','logs','settings'] as const).map(t=>{const meta=({jobs:['▦','ジョブ'],sources:['◉','画像'],roi:['⬚','ROI'],preprocess:['≋','前処理'],models:['◆','モデル'],variables:['(x)','変数'],run:['▶','実行'],logs:['☰','ログ'],settings:['⚙','設定']} as any)[t];return <Pressable key={t} onPress={()=>{logDebug('info','nav',`tab:${t}`);setFocusPreprocessId(null);setFocusRoiId(null);setFocusModelId(null);setTab(t);if(t==='logs')refreshLog()}} style={[styles.tab,landscape&&{paddingVertical:2},tab===t&&styles.tabActive]}><TabIcon tab={t} active={tab===t}/><Text numberOfLines={1} style={[styles.tabLabel,tab===t&&styles.tabTextActive]}>{meta[1]}</Text></Pressable>})}</View>
    <ScrollView ref={mainScrollRef} scrollEnabled={!roiDrawing} contentContainerStyle={styles.body}>
      {tab==='jobs'&&<>
        <Text style={styles.label}>現在のジョブ（全{jobs.length}件）</Text>
        <View style={{flexDirection:'row',alignItems:'center',gap:8}}><Text style={[styles.cardTitle,{flex:1}]}>{job.name}</Text><Button title="✕" onPress={()=>confirmDelete('ジョブ',job.name,()=>deleteDefinition('job',job.id))}/></View>
        <View style={{flexDirection:'row',gap:6}}><Button title="ジョブを選択" onPress={()=>setJobPicker(true)}/><Button title="ジョブ追加" onPress={addJob}/></View>
        <Text style={styles.label}>ジョブ名</Text><TextInput key={`job-name-${job.id}-${job.name}-${jobNameFieldNonce}`} style={styles.input} defaultValue={job.name} onEndEditing={e=>{const decision=decideJobNameEdit(job.name,e.nativeEvent.text);if(decision.kind==='rename')setJobs(prev=>renameJob(prev,job.id,decision.name));else if(decision.kind==='restore')setJobNameFieldNonce(n=>n+1)}}/>
        <Text style={styles.meta}>改名の確定は入力欄を離れたときです。空欄では確定しません（参照は壊れません）。</Text>
        <Text style={styles.label}>終了判定式</Text>
        <ExpressionInput
          mode="final"
          allowEmpty
          value={job.finalJudgementExpression}
          placeholder="例: 濃淡検査001.ok and ブロブ検査001.ok（空欄=常にNG）"
          blocks={collectExecutedUnits(job.units)}
          variableNames={[...system.variables,...job.variables].map(v=>`${v.scope}.${v.name}`)}
          onChange={finalJudgementExpression=>updateJob({...job,finalJudgementExpression})}
        />
        <Text style={styles.label}>ジョブの正常性</Text>
        {jobHealth.errors.length===0&&jobHealth.warnings.length===0&&jobHealth.needsReassign.length===0?<Text>正常です（エラー・警告なし）</Text>:<>
          {jobHealth.errors.map((e,i)=><Text key={`e${i}`} style={{color:'red'}}>エラー: {e.path}: {e.message}</Text>)}
          {jobHealth.needsReassign.map((e,i)=><Text key={`r${i}`} style={{color:'#e65100'}}>要再割り当て: {e.path}: {e.message}</Text>)}
          {jobHealth.warnings.map((e,i)=><Text key={`w${i}`} style={{color:'#e65100'}}>警告: {e.path}: {e.message}</Text>)}
        </>}
        {renderUnitList(job.units,{kind:'root'},[],0)}
        <Button title="ジョブをエクスポート" onPress={exportJob}/><Button title="システム＋ジョブを1ファイルでエクスポート" onPress={exportBundle}/><Button title="ジョブ／システムをインポート" onPress={importFromFile}/>
      </>}
      {tab==='sources'&&<>
        <Button title="画像ソース追加" onPress={addSource}/>
        {collapseControls(system.sources.map(s=>s.id))}
        {system.sources.map(source=><View key={source.id} style={styles.card}>{header(source.id,source.name,()=>confirmDelete('画像ソース',source.name,()=>deleteDefinition('source',source.id)))}{openIds.has(source.id)&&<>
          {system.sources.filter(x=>x.name===source.name).length>1&&<Text style={{color:'red'}}>名前が重複しています</Text>}
          <TextInput style={styles.input} value={source.name} onChangeText={name=>setSystem(prev=>renameImageSource(prev,source.id,name))}/>
          <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{sourceKinds.map(kind=><Pressable key={kind} style={[styles.chip,source.kind===kind&&styles.chipActive]} onPress={()=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,kind}:s)})}><Text>{SOURCE_KIND_LABELS[kind]}</Text></Pressable>)}</View>
          {(source.kind==='axis-vapix'||source.kind==='onvif')&&<>
            <Text style={styles.label}>カメラURL（例 http://192.168.0.10）</Text>
            <TextInput style={styles.input} placeholder="http://192.168.0.10" autoCapitalize="none" autoCorrect={false} value={source.uri??''} onChangeText={uri=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,uri}:s)})}/>
            <Text style={styles.label}>スナップショットURL（空なら既定パス）</Text>
            <TextInput style={styles.input} placeholder={source.kind==='axis-vapix'?'空なら /axis-cgi/jpg/image.cgi':'ONVIFスナップショットURI'} autoCapitalize="none" autoCorrect={false} value={source.snapshotUrl??''} onChangeText={snapshotUrl=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,snapshotUrl}:s)})}/>
            <Text style={styles.label}>認証方式</Text>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{(['none','basic','digest'] as const).map(mode=><Pressable key={mode} style={[styles.chip,(source.authMode??'digest')===mode&&styles.chipActive]} onPress={()=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,authMode:mode}:s)})}><Text>{AUTH_MODE_LABELS[mode]}</Text></Pressable>)}</View>
            {(source.authMode??'digest')!=='none'&&<>
              <Text style={styles.label}>ユーザー名</Text>
              <TextInput style={styles.input} autoCapitalize="none" autoCorrect={false} value={source.username??''} onChangeText={username=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,username}:s)})}/>
              <Text style={styles.label}>パスワード（端末内SecureStoreに保存、設定JSONには入れません）</Text>
              <TextInput style={styles.input} secureTextEntry placeholder={source.credentialRef?'保存済み（変更時のみ入力）':'パスワード'} onEndEditing={async e=>{const pw=e.nativeEvent.text;if(!pw)return;const ref=source.credentialRef??`source-${source.id}`;try{await saveCredential(ref,`${source.username??''}:${pw}`);setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,credentialRef:ref}:s)});Alert.alert('認証情報','保存しました')}catch(err){Alert.alert('認証情報',String(err))}}}/>
            </>}
            <Text style={styles.label}>タイムアウト（ms）</Text>
            <TextInput style={styles.input} keyboardType="numeric" defaultValue={String(source.timeoutMs??10000)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(v>0)setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,timeoutMs:v}:s)})}}/>
          </>}
          {source.kind==='image-file'&&<>
            <Text style={styles.label}>画像ファイル</Text>
            <Text style={styles.meta}>{source.uri||'未選択'}</Text>
            <View style={styles.row}>
              <Button title="ファイルを選択" onPress={async()=>{const DocumentPicker=loadNativeModule('document-picker');if(!DocumentPicker){Alert.alert('ファイル選択','DocumentPickerを読み込めませんでした');return}try{const r=await DocumentPicker.getDocumentAsync({type:'image/*',copyToCacheDirectory:true});if(!r.canceled&&r.assets?.[0]?.uri){const uri=r.assets[0].uri;setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,uri}:s)}))}}catch(e){Alert.alert('ファイル選択',String(e))}}}/>
              {source.uri?<Button title="クリア" onPress={()=>setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,uri:''}:s)}))}/>:null}
            </View>
          </>}
          {source.kind==='folder'&&<>
            <Text style={styles.label}>フォルダ</Text>
            <Text style={styles.meta}>{source.uri||'未選択'}</Text>
            <View style={styles.row}>
              <Button title="フォルダを選択" onPress={async()=>{try{const uri=await pickDirectoryUri();if(uri)setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,uri}:s)}))}catch(e){Alert.alert('フォルダ選択',String(e))}}}/>
              {source.uri?<Button title="クリア" onPress={()=>setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,uri:''}:s)}))}/>:null}
            </View>
            <Text style={styles.label}>読み込み順序</Text>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{([['name','ファイル名順'],['modified','更新時刻順']] as const).map(([v,label])=><Pressable key={v} style={[styles.chip,(source.folderOrder??'name')===v&&styles.chipActive]} onPress={()=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,folderOrder:v}:s)})}><Text>{label}</Text></Pressable>)}</View>
            <Text style={styles.label}>対象拡張子（カンマ区切り）</Text>
            <TextInput style={styles.input} autoCapitalize="none" autoCorrect={false} defaultValue={(source.fileExtensions??['jpg','jpeg','png','bmp']).join(',')} onEndEditing={e=>setSystem({...system,sources:system.sources.map(s=>s.id===source.id?{...s,fileExtensions:e.nativeEvent.text.split(',').map(x=>x.trim().toLowerCase()).filter(Boolean)}:s)})}/>
            <Text style={styles.label}>読み込み後移動フォルダー（未選択なら移動しない）</Text>
            <Text style={styles.meta}>{source.moveAfterReadUri||'未選択（移動しない）'}</Text>
            <View style={styles.row}>
              <Button title="移動先フォルダを選択" onPress={async()=>{try{const uri=await pickDirectoryUri();if(uri)setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,moveAfterReadUri:uri}:s)}))}catch(e){Alert.alert('フォルダ選択',String(e))}}}/>
              {source.moveAfterReadUri?<Button title="クリア" onPress={()=>setSystem(prev=>({...prev,sources:prev.sources.map(s=>s.id===source.id?{...s,moveAfterReadUri:''}:s)}))}/>:null}
            </View>
            <Button title="処理済みリストのリセット" onPress={async()=>{try{await resetFolderConsumed(source);Alert.alert('フォルダ','処理済みリストをリセットしました')}catch(e){Alert.alert('フォルダ',String(e))}}}/>
          </>}
          {source.kind==='usb-uvc'&&<Text>USB UVCカメラを接続し、実行タブで撮像します（撮像のみ）。外部カメラが見つからない場合はその旨表示されます。</Text>}
</>}
        </View>)}
        <Text style={styles.section}>撮像条件</Text>
        <Button title="撮像条件追加" onPress={()=>{let n=1;while(system.captureUnits.some(c=>c.name===`撮像条件${String(n).padStart(3,'0')}`))n++;setSystem({...system,captureUnits:[...system.captureUnits,{id:uid('cap'),name:`撮像条件${String(n).padStart(3,'0')}`,sourceId:system.sources[0]?.id??'',sourceName:system.sources[0]?.name,focusMode:'center'}]})}}/>
        {collapseControls(system.captureUnits.map(c=>c.id))}
        {system.captureUnits.map(cap=><View key={cap.id} style={styles.card}>{header(cap.id,cap.name,()=>confirmDelete('撮像条件',cap.name,()=>deleteDefinition('captureCondition',cap.id)))}{openIds.has(cap.id)&&<>
          {system.captureUnits.filter(x=>x.name===cap.name).length>1&&<Text style={{color:'red'}}>名前が重複しています</Text>}
          <TextInput style={styles.input} defaultValue={cap.name} onEndEditing={e=>{const name=e.nativeEvent.text;if(!name||name===cap.name)return;const r=renameCaptureUnit(system,jobs,cap.id,name);setSystem(r.system);setJobs(r.jobs)}}/>
          {(()=>{const resolved=resolveImageSource(system.sources,cap);return <CaptureConditionEditor cap={cap} source={resolved.ok?resolved.value:undefined} sourceError={resolved.ok?undefined:resolved.reason} onPickSource={()=>setCapSourcePickerId(cap.id)} onChange={patch=>setSystem(prev=>({...prev,captureUnits:prev.captureUnits.map(c=>c.id===cap.id?{...c,...patch}:c)}))}/>})()}
</>}
        </View>)}
        <Text style={styles.section}>マスター画像</Text>
        <View style={styles.row}><Button title="撮像から登録" onPress={()=>void addMasterFromCapture()}/><Button title="画像読み込み" onPress={()=>void addMasterFromFile()}/></View>
        {collapseControls((system.masterImages??[]).map(m=>m.id))}
        {(system.masterImages??[]).map(m=><View key={m.id} style={styles.card}>{header(m.id,m.name,()=>confirmDelete('マスター画像',m.name,()=>deleteDefinition('master',m.id)))}{openIds.has(m.id)&&<>
          {(system.masterImages??[]).filter(x=>x.name===m.name).length>1&&<Text style={{color:'red'}}>名前が重複しています</Text>}
          <TextInput style={styles.input} value={m.name} onChangeText={name=>{const r=renameMasterImage(system,jobs,m.id,name);setSystem(r.system);setJobs(r.jobs)}}/>
          <Text>{m.width}×{m.height} / {m.origin==='capture'?'撮像':'画像読み込み'} / {m.sourceName??'-'}</Text>
</>}
        </View>)}
      </>}
      {tab==='roi'&&<>
        <Text style={styles.section}>ROI</Text>
        {!focusRoiId&&<Button title="ROI追加" onPress={()=>{let n=1;while(system.rois.some(r=>r.name===`ROI${String(n).padStart(3,'0')}`))n++;setSystem({...system,rois:[...system.rois,{id:uid('roi'),name:`ROI${String(n).padStart(3,'0')}`,shape:'rect',x:0,y:0,width:200,height:200,maskMode:'inside',anchor:'full'}]})}}/>}
        {!focusRoiId&&collapseControls(system.rois.map(r=>r.id))}
        {system.rois.filter(r=>!focusRoiId||r.id===focusRoiId).map((r,idx)=><View key={r.id} style={styles.card}>{header(r.id,r.name,()=>confirmDelete('ROI',r.name,()=>deleteDefinition('roi',r.id)))}{openIds.has(r.id)&&<>
          {system.rois.filter(x=>x.name===r.name).length>1&&<Text style={{color:'red'}}>名前が重複しています</Text>}
          <Text><Text style={{color:['#1976d2','#d32f2f','#388e3c','#f57c00','#7b1fa2','#0097a7','#c2185b','#5d4037'][idx%8]}}>■</Text> {r.name}</Text>
          <TextInput style={styles.input} defaultValue={r.name} onEndEditing={e=>{const name=e.nativeEvent.text;if(!name||name===r.name)return;const res=renameRoi(system,jobs,r.id,name);setSystem(res.system);setJobs(res.jobs)}}/>
          <Text>撮像条件</Text>
          <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
            <Pressable style={[styles.chip,!r.captureConditionName&&styles.chipActive]} onPress={()=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,captureConditionName:undefined,anchor:x.anchor??'full'}:x)})}><Text>選択しない</Text></Pressable>
            {system.captureUnits.map(c=><Pressable key={c.id} style={[styles.chip,r.captureConditionName===c.name&&styles.chipActive]} onPress={()=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,captureConditionName:c.name,anchor:undefined}:x)})}><Text>{c.name}</Text></Pressable>)}
          </View>
          {!r.captureConditionName&&<>
            <Text>決め方</Text>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{([['full','全画面'],['center','中央'],['top-left','左上'],['top-right','右上'],['bottom-right','右下'],['bottom-left','左下'],['arbitrary','任意']] as const).map(([a,label])=><Pressable key={a} style={[styles.chip,(r.anchor??'full')===a&&styles.chipActive]} onPress={()=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,anchor:a}:x)})}><Text>{label}</Text></Pressable>)}</View>
            {r.anchor&&r.anchor!=='full'&&r.anchor!=='arbitrary'&&<View style={styles.row}>
              <Text>幅</Text><TextInput style={[styles.input,{flex:1}]} keyboardType="numeric" defaultValue={String(r.width)} onEndEditing={e=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,width:Math.max(1,Number(e.nativeEvent.text)||1)}:x)})}/>
              <Text>高さ</Text><TextInput style={[styles.input,{flex:1}]} keyboardType="numeric" defaultValue={String(r.height)} onEndEditing={e=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,height:Math.max(1,Number(e.nativeEvent.text)||1)}:x)})}/>
            </View>}
            {r.anchor==='arbitrary'&&(()=>{const cw=r.canvasWidth??640;const ch=r.canvasHeight??480;const setCanvas=(w:number,h:number)=>setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...x,canvasWidth:Math.max(16,Math.round(w)),canvasHeight:Math.max(16,Math.round(h))}:x)});return <>
              <Text style={styles.label}>キャンバスサイズ（px）</Text>
              <View style={styles.row}>
                <Text>幅</Text><TextInput key={`cw-${r.id}-${cw}`} style={[styles.input,{flex:1}]} keyboardType="numeric" defaultValue={String(cw)} onEndEditing={e=>{const v=Number(e.nativeEvent.text);if(Number.isFinite(v)&&v>0)setCanvas(v,ch)}}/>
                <Text>高さ</Text><TextInput key={`ch-${r.id}-${ch}`} style={[styles.input,{flex:1}]} keyboardType="numeric" defaultValue={String(ch)} onEndEditing={e=>{const v=Number(e.nativeEvent.text);if(Number.isFinite(v)&&v>0)setCanvas(cw,v)}}/>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:6,paddingVertical:2}}>
                {([[640,480],[1280,720],[1920,1080],[3024,4032],[4032,3024]] as const).map(([pw,ph])=><Pressable key={`${pw}x${ph}`} style={[styles.chip,cw===pw&&ch===ph&&styles.chipActive]} onPress={()=>setCanvas(pw,ph)}><Text>{pw}×{ph}</Text></Pressable>)}
                <Pressable style={styles.chip} onPress={()=>setCanvas(ch,cw)}><Text>縦横入替</Text></Pressable>
              </ScrollView>
              <RoiEditor rois={[r]} imageWidth={cw} imageHeight={ch} onDrawingChange={setRoiDrawing} onChange={rois=>{const next=rois[rois.length-1];if(next)setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...next,id:r.id,name:r.name,anchor:'arbitrary',canvasWidth:cw,canvasHeight:ch}:x)})}}/>
            </>})()}
          </>}
          {r.captureConditionName&&(()=>{const resolved=(r.masterImageName||r.masterImageId)?resolveByNameOrId(system.masterImages??[],r.masterImageName,r.masterImageId,'マスター画像'):null;const m=resolved?(resolved.ok?resolved.value:undefined):(system.masterImages??[]).find(x=>x.captureConditionName===r.captureConditionName);return m?<RoiEditor rois={[r]} imageWidth={m.width} imageHeight={m.height} imageUri={m.uri} onDrawingChange={setRoiDrawing} onChange={rois=>{const next=rois[rois.length-1];if(next)setSystem({...system,rois:system.rois.map(x=>x.id===r.id?{...next,id:r.id,name:r.name,captureConditionName:r.captureConditionName,masterImageId:m.id,masterImageName:m.name}:x)})}}/>:<Text>{resolved&&!resolved.ok?resolved.reason:'マスター画像がありません'}</Text>})()}
</>}
        </View>)}
        {focusRoiId&&<Button title="ジョブに戻る" onPress={()=>{setFocusRoiId(null);setTab('jobs')}}/>}
      </>}
      {tab==='preprocess'&&<>
        <Text style={styles.section}>前処理</Text>
        {!focusPreprocessId&&<Button title="前処理追加" onPress={()=>{let n=1;while((system.preprocessDefs??[]).some(d=>d.name===`前処理定義${String(n).padStart(3,'0')}`))n++;setSystem({...system,preprocessDefs:[...(system.preprocessDefs??[]),{id:uid('predef'),name:`前処理定義${String(n).padStart(3,'0')}`,steps:[]}]})}}/>}
        {!focusPreprocessId&&collapseControls((system.preprocessDefs??[]).map(d=>d.id))}
        {(system.preprocessDefs??[]).filter(d=>!focusPreprocessId||d.id===focusPreprocessId).map(d=><View key={d.id} style={styles.card}>{header(d.id,d.name,()=>confirmDelete('前処理',d.name,()=>deleteDefinition('preprocess',d.id)))}{openIds.has(d.id)&&<>
          {(system.preprocessDefs??[]).filter(x=>x.name===d.name).length>1&&<Text style={{color:'red'}}>名前が重複しています</Text>}
          <TextInput style={styles.input} defaultValue={d.name} onEndEditing={e=>{const name=e.nativeEvent.text;if(!name||name===d.name)return;const res=renamePreprocessDef(system,jobs,d.id,name);setSystem(res.system);setJobs(res.jobs)}}/>
          <PreprocessStepsEditor steps={d.steps} onChange={steps=>setSystem({...system,preprocessDefs:(system.preprocessDefs??[]).map(x=>x.id===d.id?{...x,steps}:x)})}/>
          <Button title="処理後画像を確認" onPress={async()=>{if(focusPreprocessId){const uri=lastFrameUri??(system.masterImages??[])[0]?.uri;if(!uri){Alert.alert('処理後画像','マスター画像を登録するか、実行タブで撮像してください');return}try{setPreviewUri(await preprocessPreview(uri,d.steps,loadNativeModule('opencv')))}catch(e){Alert.alert('処理後画像',String(e))}return}const masters=system.masterImages??[];if(!masters.length){Alert.alert('処理後画像','マスター画像を登録してください');return}setPicker({title:'マスター画像を選択',items:masters.map(m=>({label:m.name,value:m.name,deletable:deletableNames.master.has(m.name)})),deleteNoun:'マスター画像',onDelete:(name)=>deleteDefinition('master',name),onPick:async(name)=>{const m=masters.find(x=>x.name===name);if(!m)return;try{setPreviewUri(await preprocessPreview(m.uri,d.steps,loadNativeModule('opencv')))}catch(e){Alert.alert('処理後画像',String(e))}}})}}/>
</>}
        </View>)}
        {focusPreprocessId&&<Button title="ジョブに戻る" onPress={()=>{setFocusPreprocessId(null);setTab('jobs')}}/>}
      </>}
      {tab==='models'&&<>
        <Text style={styles.section}>モデル（{MODEL_KIND_LABELS['shape-template']}／NCC／ORB／ONNX、ブロックから名前で参照）</Text>
        <Text style={styles.meta}>モデル生成に関わるパラメータ（勾配しきい値・最大特徴点数・ONNX入力サイズ/契約/ラベル等）はここ、探索・判定パラメータはブロック側にあります。参照中のモデルは削除できません（選択画面に✕が出ません）。テンプレート（形状/NCC/ORB）はファイルまたは撮像から画像を取り込み、範囲を設定して作成します（範囲設定はROIと同じ描画操作ですが、システムROI・マスター画像には登録されません）。ONNXはファイル選択のみです。</Text>
        {/* Equal quarters: flex:1 on every button, stretch for equal
            height, so the shorter ONNX label does not shrink its
            button. Works in both orientations. */}
        <View style={{flexDirection:'row',alignItems:'stretch',gap:8}}>
          {(Object.keys(MODEL_KIND_LABELS) as ModelKind[]).map(kind=><Button key={kind} style={{flex:1}} title={`${MODEL_KIND_LABELS[kind]}追加`} onPress={()=>{const name=addModel(kind);setTab('models')}}/>)}
        </View>
        {collapseControls((system.models??[]).map(m=>m.id),()=>setFocusModelId(null))}
        {(system.models??[]).map(model=>{const open=openIds.has(model.id)||model.id===focusModelId;const refs=references.get(`model:${model.name}`)??[];return <View key={model.id} style={styles.card}>
          <View style={{flexDirection:'row',alignItems:'center',gap:8}}><Pressable style={{flex:1}} onPress={()=>{setFocusModelId(null);toggleOpen(model.id)}}><Text style={styles.cardTitle}>{model.name}（{MODEL_KIND_LABELS[model.kind]}）{open?'▲':'▼'}</Text></Pressable><Button title="✕" onPress={()=>confirmDelete('モデル',model.name,()=>deleteDefinition('model',model.name))}/></View>
          <Text style={styles.meta}>{model.file||'ファイル未設定'}{refs.length?` ／ 参照: ${refs.join('、')}`:' ／ 未参照'}</Text>
          {model.templateSource&&<Text style={styles.meta}>元画像 {model.templateSource.width}×{model.templateSource.height}（{model.templateSource.origin==='capture'?`撮像${model.templateSource.captureConditionName?`: ${model.templateSource.captureConditionName}`:''}`:'ファイル'}）／ 範囲 x={model.templateSource.rect.x} y={model.templateSource.rect.y} {model.templateSource.rect.width}×{model.templateSource.rect.height}px</Text>}
          {isTemplateKind(model.kind)&&model.file?<Image source={{uri:model.file}} style={{width:'100%',height:96,resizeMode:'contain',backgroundColor:'#111',borderRadius:8}}/>:null}
          {open&&<>
            <TextInput style={styles.input} value={model.name} onChangeText={name=>{const r=renameModel(system,jobs,model.id,name);setSystem(r.system);setJobs(r.jobs)}} placeholder="モデル名（ブロックのmodelNameで参照）"/>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
              {isTemplateKind(model.kind)&&<Button title="画像からテンプレート作成" onPress={()=>setTemplateFlow({modelId:model.id,step:'method'})}/>}
              {isTemplateKind(model.kind)&&model.templateSource&&<Button title="範囲を編集" onPress={()=>templateReEdit(model)}/>}
              <Button title={isTemplateKind(model.kind)?'ファイル選択（切り取りなし）':'ファイル選択'} onPress={()=>{if(model.templateSource)Alert.alert('ファイル選択','選択したファイルをそのままテンプレートにし、保持中の元画像・範囲情報は破棄します。よろしいですか？',[{text:'キャンセル',style:'cancel'},{text:'ファイル選択へ',onPress:()=>void pickDirectModelFile(model)}]);else void pickDirectModelFile(model)}}/>
            </View>
            {(MODEL_PARAM_DEFS[model.kind]??[]).map(def=>{
              // ONNX input size: a static model dimension is shown
              // from the model file, not hand-entered; only dynamic
              // dimensions (or a failed/unreadable probe) keep the
              // manual field, with that fact stated.
              let onnxSizeNote:string|null=null;
              if(model.kind==='onnx'&&(def.key==='inputWidth'||def.key==='inputHeight')&&model.file){
                const probe=onnxProbes[model.id]?.file===model.file?onnxProbes[model.id]:undefined;
                const safe=(v:unknown)=>{const n=Number(v??640);return Number.isInteger(n)&&n>0?n:640};
                const definedW=safe(model.params?.inputWidth),definedH=safe(model.params?.inputHeight);
                if(probe?.status==='ok'){
                  const size=resolveOnnxInputSize(probe.shape,definedW,definedH);
                  const staticDim=def.key==='inputWidth'?size.modelWidth:size.modelHeight;
                  if(size.shapeReadable&&staticDim!==undefined){
                    if(def.key==='inputHeight'&&size.modelWidth!==undefined)return null;
                    return <View key={def.key} style={{gap:4}}>
                      <Text>モデル入力サイズ: {size.modelWidth??'動的'}×{size.modelHeight??'動的'}（モデルから取得）</Text>
                      {size.mismatch&&<Text style={styles.meta}>定義値 {definedW}×{definedH} は静的入力のため使われません</Text>}
                    </View>;
                  }
                  onnxSizeNote=size.shapeReadable?'動的入力のため定義値を使用':'モデル入力形状を取得できませんでした。定義値を使用します';
                }else if(probe?.status==='error'){
                  onnxSizeNote=`モデル入力サイズを取得できませんでした: ${probe.error}（定義値を使用）`;
                }else{
                  onnxSizeNote='モデル入力サイズを取得中…（定義値を使用）';
                }
              }
              return <View key={def.key} style={{gap:4}}>
              <Text>{def.label}{def.unit?`（${def.unit}）`:''}</Text>
              {def.type==='enum'?<View style={styles.row}>{(def.options??[]).map(opt=><Pressable key={opt} style={[styles.chip,(model.params?.[def.key]??def.default)===opt&&styles.chipActive]} onPress={()=>setSystem(prev=>({...prev,models:(prev.models??[]).map(m=>m.id===model.id?{...m,params:{...(m.params??{}),[def.key]:opt}}:m)}))}><Text>{enumOptionLabel(opt)}</Text></Pressable>)}</View>
              :<TextInput style={styles.input} value={model.params?.[def.key]!==undefined?String(model.params[def.key]):''} placeholder={def.default!==undefined?`既定 ${def.default}`:def.description} keyboardType={def.type==='number'||def.type==='integer'?'numeric':'default'} onChangeText={text=>setSystem(prev=>({...prev,models:(prev.models??[]).map(m=>{if(m.id!==model.id)return m;const params={...(m.params??{})};if(text.trim()==='')delete params[def.key];else params[def.key]=(def.type==='number'||def.type==='integer')?(Number.isNaN(Number(text))?text:Number(text)):text;return {...m,params}})}))}/>}
              {onnxSizeNote&&def.key==='inputWidth'?<Text style={{color:'#e65100',fontSize:12}}>{onnxSizeNote}</Text>:null}
              {def.description?<Text style={styles.meta}>{def.description}</Text>:null}
            </View>;
            })}
          </>}
        </View>})}
      </>}
      {tab==='variables'&&<>
        <Text style={styles.section}>変数</Text>
        <VariablesEditor title="システム変数（グローバル）" note="全ジョブ共通の変数です。式では system.名前 で参照し、四則演算ブロックで代入できます。状態遷移の状態や累計カウンタはここに置き、永続化するとアプリ再起動後も値を保持します。" scope="system" variables={system.variables} currentValues={variableCurrentValues} onChange={variables=>setSystem({...system,variables})} onRename={(oldName,newName)=>renameVariable('system',oldName,newName)} onDelete={v=>deleteVariable('system',v)} onResetValue={v=>resetVariableValue('system',v)} makeId={()=>uid('var')}/>
        <VariablesEditor title="ジョブ変数" note="このジョブの中だけで使う変数です。式では job.名前 で参照し、四則演算ブロックで代入できます。永続化すると実行をまたいで値を保持します。" scope="job" variables={job.variables} currentValues={variableCurrentValues} onChange={variables=>updateJob({...job,variables})} onRename={(oldName,newName)=>renameVariable('job',oldName,newName)} onDelete={v=>deleteVariable('job',v)} onResetValue={v=>resetVariableValue('job',v)} makeId={()=>uid('var')}/>
      </>}
      {tab==='run'&&<>
        {/* CameraPanel mounts only when this job actually captures
            from a phone/USB camera (runPreview, name-first resolution
            over every capture block). File/folder/network jobs show
            their capture conditions instead and never start the
            camera session (2026-12-26). When mounted, it stays under
            the result view (collapsed, session active) so returning
            to capture does not pay camera session restart on the next
            shutter press (2026-12-25). */}
        {runPreview.needsCameraPreview&&<View style={showResult&&lastRun&&lastRun.jobId===job.id&&!running?{height:1,opacity:0,overflow:'hidden'}:[styles.cameraBox,{height:cameraBoxHeight}]}><CameraPanel ref={cameraRef} position={cameraPosition} resizeMode={landscape?'contain':'cover'} settings={effectiveCameraSettings} prefocusCenter={prefocusCenter&&!(showResult&&lastRun&&lastRun.jobId===job.id&&!running)} onPermissionChange={setHasPermission}/></View>}
        {showResult&&lastRun&&lastRun.jobId===job.id&&!running
          ? <ResultView run={lastRun} maxHeight={resultMaxHeight} pageSize={system.resultPageSize??20} onRecapture={()=>setShowResult(false)}/>
          : <>
        {runPreview.needsCameraPreview
          ? <View style={{flexDirection:'row',alignItems:'stretch',gap:8}}>
              {/* Equal fifths, horizontal labels, slightly smaller font
                  (user, 2026-12-30: horizontal is more compact than the
                  vertical .29). 中央AF and マスター登録 break into two
                  lines; the rest fit on one. */}
              <Button title="背面" style={{flex:1,paddingHorizontal:4}} textStyle={{fontSize:12,lineHeight:15}} onPress={()=>setCameraPosition('back')}/>
              <Button title="前面" style={{flex:1,paddingHorizontal:4}} textStyle={{fontSize:12,lineHeight:15}} onPress={()=>setCameraPosition('front')}/>
              <Button title="UVC" style={{flex:1,paddingHorizontal:4}} textStyle={{fontSize:12,lineHeight:15}} onPress={()=>setCameraPosition('external')}/>
              <Button title={'中央\nAF'} style={{flex:1,paddingHorizontal:4}} textStyle={{fontSize:12,lineHeight:15}} onPress={()=>void cameraRef.current?.focusCenter()}/>
              <Button title={'マスター\n登録'} style={{flex:1,paddingHorizontal:4}} textStyle={{fontSize:12,lineHeight:15}} onPress={()=>void addMasterFromCapture()}/>
            </View>
          : <View style={styles.card}>
              {runPreview.entries.length===0&&<Text>このジョブに撮像ブロックはありません</Text>}
              {runPreview.entries.map((entry,i)=>{
                const src=entry.source;
                const rawName=src?.uri?src.uri.split('?')[0].split('/').filter(Boolean).pop()??src.uri:'';
                let fileName=rawName;try{fileName=decodeURIComponent(rawName)}catch{/* keep raw */}
                return <View key={`${entry.jobName}:${entry.blockName}:${i}`} style={{gap:4}}>
                  <Text style={styles.label}>{entry.blockName}{entry.captureUnit?`（${entry.captureUnit.name}）`:''}</Text>
                  {entry.unresolvedReason
                    ? <Text style={{color:'red'}}>撮像先が解決できません: {entry.unresolvedReason}</Text>
                    : src?.kind==='image-file'
                      ? <>{src.uri?<Image source={{uri:src.uri}} style={{width:'100%',height:240,resizeMode:'contain',backgroundColor:'#111',borderRadius:8}}/>:null}<Text>ファイル読み込み: {fileName||'未選択'}</Text></>
                      : src?.kind==='folder'
                        ? <><Text>フォルダ: {src.name}</Text>{src.uri?<Text style={styles.meta}>{src.uri}</Text>:null}</>
                        : src?.kind==='axis-vapix'||src?.kind==='onvif'
                          ? <Text>ネットワークカメラ: {src.name}（{sourceKindLabel(src.kind)}、実行時に取得します）</Text>
                          : <Text>{src?`${src.name}（${sourceKindLabel(src.kind)}）`:'撮像先不明'}</Text>}
                </View>;
              })}
            </View>}
        {runPreview.needsCameraPreview&&runPreview.hasUnresolved&&runPreview.entries.filter(e=>e.unresolvedReason).map((entry,i)=><Text key={`unresolved-${i}`} style={{color:'red'}}>{entry.blockName}: 撮像先が解決できません: {entry.unresolvedReason}</Text>)}
        <Text style={styles.section}>{job.name}</Text>
        {liveSaved&&<View style={styles.card}>
          <Text style={styles.cardTitle}>画像保存済み: {liveSaved.count}枚（{liveSaved.blockName}）</Text>
          {liveSaved.lastUri?<Image source={{uri:liveSaved.lastUri}} style={{width:'100%',height:140,resizeMode:'contain',backgroundColor:'#111',borderRadius:8}}/>:null}
        </View>}
        <Button disabled={running} title={running?'実行中…':'1回実行'} onPress={()=>run(false,1)}/>
        <Button disabled={running} title={running?'実行中…':`規定回数実行（${system.repeatRunCount??5}回）`} onPress={()=>run(false,system.repeatRunCount??5)}/>
        <Button disabled={running} title={running?'実行中…':'シミュレーション実行'} onPress={()=>run(true,1)}/>
        <Button disabled={!running&&!promptState} title="途中終了" onPress={cancelRun}/>
        {lastRun&&lastRun.jobId===job.id&&<Button title="前回の結果を表示" onPress={()=>setShowResult(true)}/>}
          </>}
      </>}
      {tab==='logs'&&<>
        <Text style={styles.section}>実行ログ</Text>
        <Text>{job.name}: 全{stats.total}件 / OK {stats.ok} / NG {stats.ng}{stats.busy?` / BUSY ${stats.busy}`:''}</Text>
        <Text style={styles.section}>集計（作業解析）</Text>
        {runAggregate.length===0&&<Text style={styles.meta}>保存済み実行がありません</Text>}
        {runAggregate.map(agg=><View key={agg.jobId||agg.jobName} style={styles.card}>
          <Text style={styles.cardTitle}>{agg.jobName}</Text>
          <Text>実行{agg.runCount}回 / OK {agg.okCount} / NG {agg.ngCount} / OK率{Math.round(agg.okRate*100)}% / 平均実行時間{(agg.avgDurationMs/1000).toFixed(1)}秒 / 最大{(agg.maxDurationMs/1000).toFixed(1)}秒</Text>
          {agg.states.length>0&&<Text style={styles.label}>状態別滞在時間</Text>}
          {agg.states.map(st=><Text key={st.state}>{st.state}: {st.visits}回 / 平均{(st.avgStayMs/1000).toFixed(1)}秒 / 最大{(st.maxStayMs/1000).toFixed(1)}秒 / 合計{(st.totalStayMs/1000).toFixed(1)}秒</Text>)}
        </View>)}
        <View style={{flexDirection:'row',gap:6}}>{(['ALL','OK','NG'] as const).map(f=><Pressable key={f} style={[styles.chip,runFilter===f&&styles.chipActive]} onPress={()=>setRunFilter(f)}><Text>{f==='ALL'?'すべて':f}</Text></Pressable>)}</View>
        <View style={styles.row}><Button title="CSV出力" onPress={exportCsv}/><Button title="このジョブのログをクリア" onPress={()=>Alert.alert('クリア',`${job.name}の実行ログを削除しますか`,[{text:'キャンセル'},{text:'削除',style:'destructive',onPress:async()=>{try{await clearRuns(job.id);await refreshRuns();Alert.alert('クリア','削除しました')}catch(e){Alert.alert('クリア失敗',String(e))}}}])}/></View>
        {collapseControls(runCards.map(r=>r.runId))}
        {runCards.map(r=><View key={r.runId} style={styles.card}>{header(r.runId,`${r.startedAt.slice(5,19)} ${r.jobName}: ${r.judgement}`)}{openIds.has(r.runId)&&<ResultView run={r} compact pageSize={system.resultPageSize??20} maxHeight={landscape?resultMaxHeight:undefined}/>}</View>)}
        <Text style={styles.section}>デバッグログ</Text>
        <Text>セッション: {loggerInfo.sessionId}{loggerInfo.previousCrashed?' / 前回クラッシュの可能性あり':''}</Text>
        {loggerInfo.previousSession?.lastBreadcrumb&&<Text>前回の最後の節目: {loggerInfo.previousSession.lastBreadcrumb}</Text>}
        <Text>上限: 1ファイル{Math.round(loggerInfo.maxFileBytes/1024)}KiB × {loggerInfo.generations}世代 / 現在: {loggerInfo.files.map(f=>`${f.name} ${Math.round(f.size/1024)}KiB`).join(', ')||'なし'}</Text>
        <View style={styles.row}><Button title="再読込" onPress={refreshLog}/><Button title="共有" onPress={()=>void Share.share({message:readDebugLogText(200000)})}/><Button title="ファイル出力" onPress={()=>void exportTextFile('app.log',readDebugLogRange(),'text/plain')}/><Button title="削除" onPress={()=>{clearDebugLogs();refreshLog()}}/></View>
        <Text>範囲指定でファイル出力（空欄は先頭／最後まで）</Text>
        <TextInput style={styles.input} placeholder="開始 例 2026-12-18 20:00:00" value={logFrom} onChangeText={setLogFrom} autoCapitalize="none" autoCorrect={false}/>
        <TextInput style={styles.input} placeholder="終了 例 2026-12-18 21:00:00" value={logTo} onChangeText={setLogTo} autoCapitalize="none" autoCorrect={false}/>
        <Button title="範囲指定でファイル出力" onPress={async()=>{const re=/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;if((logFrom.trim()&&!re.test(logFrom.trim()))||(logTo.trim()&&!re.test(logTo.trim()))){Alert.alert('範囲指定','形式は 2026-12-18 20:00:00 です');return}if(logFrom.trim()&&logTo.trim()&&logFrom.trim()>logTo.trim()){Alert.alert('範囲指定','開始が終了より後です');return}const text=readDebugLogRange(logFrom,logTo);const n=text?text.split('\n').length:0;const uri=await exportTextFile('app.log',text,'text/plain');Alert.alert('範囲指定でファイル出力',uri?`${n}件を出力しました`:'キャンセルしました')}}/>
        <Text selectable style={styles.logBox}>{logText||'「再読込」で表示します'}</Text>

      </>}
      {tab==='settings'&&<>
        <Text style={styles.section}>バージョン</Text>
        <Text>JSビルド: {JS_BUILD}</Text>
        <Button title="更新を確認して再起動" onPress={async()=>{try{const U=await import('expo-updates');const r=await U.checkForUpdateAsync();if(!r.isAvailable){Alert.alert('更新','新しい更新はありません');return}await U.fetchUpdateAsync();await U.reloadAsync()}catch(e){Alert.alert('更新',String(e))}}}/>
        <Text>{updateInfo()}</Text>
        <Text style={styles.section}>デバッグログ</Text>
        <Text style={styles.label}>1ファイル上限（KiB、64〜16384）</Text>
        <TextInput key={`logkib-${system.debugLog?.maxFileKiB??200}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.debugLog?.maxFileKiB??200)} onEndEditing={e=>{const kib=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(kib)||kib<=0)return;const applied=setDebugLogConfig({maxFileBytes:kib*1024});setSystem({...system,debugLog:{maxFileKiB:Math.round(applied.maxFileBytes/1024),generations:applied.generations}});setLoggerInfo(getLoggerInfo())}}/>
        <Text style={styles.label}>世代数（1〜50）</Text>
        <TextInput key={`loggen-${system.debugLog?.generations??50}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.debugLog?.generations??50)} onEndEditing={e=>{const gen=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(gen)||gen<=0)return;const applied=setDebugLogConfig({generations:gen});setSystem({...system,debugLog:{maxFileKiB:Math.round(applied.maxFileBytes/1024),generations:applied.generations}});setLoggerInfo(getLoggerInfo())}}/>
        <Text>合計上限は約{Math.round((system.debugLog?.maxFileKiB??200)*(system.debugLog?.generations??50)/1024)}MiB。世代数を減らすと古い世代は削除されます。</Text>
        <Text style={styles.section}>結果表示</Text>
        <Text style={styles.label}>結果ブロックを一度に表示する数（1〜500、既定20）</Text>
        <TextInput key={`resultpage-${system.resultPageSize??20}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.resultPageSize??20)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(v)||v<1||v>500)return;setSystem({...system,resultPageSize:v})}}/>
        <Text style={styles.label}>規定回数実行の回数（1〜1000、既定5）</Text>
        <TextInput key={`repeatcount-${system.repeatRunCount??5}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.repeatRunCount??5)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(v)||v<1||v>1000)return;setSystem({...system,repeatRunCount:v})}}/>
        <Text style={styles.section}>ブロックログ出力（オーバーレイ描画上限）</Text>
        <Text style={styles.label}>最大マスク数（1〜200）</Text>
        <TextInput key={`ovmasks-${system.runLog?.overlayMaxMasks??20}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.runLog?.overlayMaxMasks??20)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(v)||v<1||v>200)return;setSystem({...system,runLog:{overlayMaxMasks:v,overlayMaxRunsPerMask:system.runLog?.overlayMaxRunsPerMask??3000,overlayMaxBlobs:system.runLog?.overlayMaxBlobs??500}})}}/>
        <Text style={styles.label}>1マスクあたり最大ラン数（100〜50000）</Text>
        <TextInput key={`ovruns-${system.runLog?.overlayMaxRunsPerMask??3000}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.runLog?.overlayMaxRunsPerMask??3000)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(v)||v<100||v>50000)return;setSystem({...system,runLog:{overlayMaxMasks:system.runLog?.overlayMaxMasks??20,overlayMaxRunsPerMask:v,overlayMaxBlobs:system.runLog?.overlayMaxBlobs??500}})}}/>
        <Text style={styles.label}>最大ブロブ描画数（1〜5000）</Text>
        <TextInput key={`ovblobs-${system.runLog?.overlayMaxBlobs??500}`} style={styles.input} keyboardType="numeric" defaultValue={String(system.runLog?.overlayMaxBlobs??500)} onEndEditing={e=>{const v=Math.round(Number(e.nativeEvent.text));if(!Number.isFinite(v)||v<1||v>5000)return;setSystem({...system,runLog:{overlayMaxMasks:system.runLog?.overlayMaxMasks??20,overlayMaxRunsPerMask:system.runLog?.overlayMaxRunsPerMask??3000,overlayMaxBlobs:v}})}}/>
        <Text style={styles.section}>ネイティブモジュール（個別読み込み確認）</Text>
        <Text>起動時には読み込みません。1つずつ確認すると、落ちるモジュールを特定できます。</Text>
        {NATIVE_MODULE_NAMES.map(name=><View key={name} style={styles.row}><Text>{name}: {nativeStates[name]}</Text><Button title="読み込む" onPress={()=>{checkNativeModule(name);setNativeStates(nativeModuleStates())}}/></View>)}
        <Button title="システムをエクスポート" onPress={exportSystem}/>
        <Text>preview APK＋OTA運用。JS/TS変更はOTA、ネイティブ変更時はAPK再ビルド。</Text>
      </>}
    </ScrollView>
    <SelectionPicker visible={capSourcePickerId!==null} title="画像ソースを選択" items={system.sources.map(src=>({label:`${src.name}（${sourceKindLabel(src.kind)}）`,value:src.id,deletable:!isReferenced(references,'source',src.id)&&!isReferenced(references,'source',src.name)}))} selectedValue={(()=>{const cap=system.captureUnits.find(c=>c.id===capSourcePickerId);const resolved=cap?resolveImageSource(system.sources,cap):undefined;return resolved?.ok?resolved.value.id:undefined})()} deleteNoun="画像ソース" onDelete={id=>deleteDefinition('source',id)} onPick={id=>{const src=system.sources.find(x=>x.id===id);const capId=capSourcePickerId;setCapSourcePickerId(null);if(!src||!capId)return;setSystem(prev=>({...prev,captureUnits:prev.captureUnits.map(c=>c.id===capId?{...c,sourceId:src.id,sourceName:src.name,settings:pruneCaptureSettings(src.kind,c.settings)}:c)}))}} onCancel={()=>setCapSourcePickerId(null)}/>
    <SelectionPicker visible={masterFlow?.step==='source'} title="画像ソースを選択" items={system.sources.map(src=>({label:`${src.name}（${sourceKindLabel(src.kind)}）`,value:src.id,deletable:!isReferenced(references,'source',src.id)&&!isReferenced(references,'source',src.name)}))} deleteNoun="画像ソース" onDelete={id=>deleteDefinition('source',id)} onPick={async(id)=>{const src=system.sources.find(x=>x.id===id);if(!src)return;if(src.kind!=='phone-front'&&src.kind!=='phone-back'){try{const frame=await captureFromSource(src);if(frame.uri)await addMaster(frame.uri,frame.width,frame.height,'capture',src.name);setMasterFlow(null)}catch(e){Alert.alert('マスター画像',String(e))}return}if(src.kind==='phone-front')setCameraPosition('front');else if(src.kind==='phone-back')setCameraPosition('back');setCameraSettingsOverride({settings:undefined});setMasterFlow({step:'capture',sourceId:src.id})}} onCancel={()=>setMasterFlow(null)}/>
    <Modal visible={masterFlow!==null&&masterFlow.step!=='source'} animationType="slide" supportedOrientations={['portrait','landscape']}><View style={{flex:1,padding:16,paddingTop:modalPaddingTop,gap:12,backgroundColor:'#f4f6f8'}}>
      <Text style={styles.section}>マスター画像登録</Text>
      {masterFlow?.step==='capture'&&<>
        <Text>2. 撮像（{system.sources.find(x=>x.id===masterFlow.sourceId)?.name}）</Text>
        <View style={[styles.cameraBox,{height:cameraBoxHeight}]}><CameraPanel ref={cameraRef} position={cameraPosition} resizeMode={landscape?'contain':'cover'} settings={effectiveCameraSettings} onPermissionChange={setHasPermission}/></View>
        <View style={styles.row}><Button title="中央AF" onPress={()=>void cameraRef.current?.focusCenter()}/><Button title="撮像" onPress={()=>void masterCapture()}/></View>
        <Button title="戻る" onPress={()=>setMasterFlow({step:'source'})}/>
      </>}
      {masterFlow?.step==='confirm'&&masterFlow.photo&&<>
        <Text>3. 確認（{masterFlow.photo.width}×{masterFlow.photo.height}）</Text>
        <Image source={{uri:`file://${masterFlow.photo.path}`}} style={{width:'100%',height:cameraBoxHeight,resizeMode:'contain',backgroundColor:'#111'}}/>
        <View style={styles.row}><Button title="撮り直し" onPress={()=>setMasterFlow(f=>f?{...f,step:'capture',photo:undefined}:f)}/><Button title="OK、保存" onPress={()=>void masterSave()}/></View>
        <Button title="キャンセル" onPress={()=>setMasterFlow(null)}/>
      </>}
    </View></Modal>
    <SelectionPicker visible={templateFlow?.step==='method'} title={`テンプレート作成（${templateModel()?.name??''}）`} items={[...(templateModel()?.templateSource?['範囲を編集し直す']:[]),'ファイルから取り込む','撮像から取り込む']} onPick={method=>{const model=templateModel();if(!model)return;if(method==='範囲を編集し直す')templateReEdit(model);else if(method==='ファイルから取り込む')void templateFromFile(model.id);else setTemplateFlow({modelId:model.id,step:'captureCondition'})}} onCancel={()=>setTemplateFlow(null)}/>
    <SelectionPicker visible={templateFlow?.step==='captureCondition'} title="撮像条件を選択" items={system.captureUnits.map(c=>{const resolved=resolveImageSource(system.sources,c);return{label:`${c.name}（${resolved.ok?`${resolved.value.name} / ${sourceKindLabel(resolved.value.kind)}`:'画像ソース不明'}）`,value:c.name,deletable:deletableNames.captureCondition.has(c.name)}})} deleteNoun="撮像条件" onDelete={name=>deleteDefinition('captureCondition',name)} onPick={name=>{if(templateFlow)void templateFromCaptureCondition(templateFlow.modelId,name)}} onCancel={()=>setTemplateFlow(f=>f?{modelId:f.modelId,step:'method'}:f)}/>
    <Modal visible={templateFlow!==null&&(templateFlow.step==='capture'||templateFlow.step==='range')} animationType="slide" supportedOrientations={['portrait','landscape']}><View style={{flex:1,padding:16,paddingTop:modalPaddingTop,gap:12,backgroundColor:'#f4f6f8'}}>
      <Text style={styles.section}>テンプレート作成（{templateModel()?.name}）</Text>
      {templateFlow?.step==='capture'&&<>
        <Text>撮像（{templateFlow.captureConditionName}）</Text>
        <View style={[styles.cameraBox,{height:cameraBoxHeight}]}><CameraPanel ref={cameraRef} position={cameraPosition} resizeMode={landscape?'contain':'cover'} settings={effectiveCameraSettings} onPermissionChange={setHasPermission}/></View>
        <View style={styles.row}><Button title="中央AF" onPress={()=>void cameraRef.current?.focusCenter()}/><Button title="撮像" onPress={()=>void templateCapturePhoto()}/></View>
        <Button title="戻る" onPress={()=>setTemplateFlow(f=>f?{modelId:f.modelId,step:'captureCondition'}:f)}/>
      </>}
      {templateFlow?.step==='range'&&templateFlow.image&&<>
        <Text>範囲設定（元画像 {templateFlow.image.width}×{templateFlow.image.height}、{templateFlow.image.origin==='capture'?`撮像: ${templateFlow.image.captureConditionName??templateFlow.image.sourceName??''}`:'ファイル'}）</Text>
        <Text style={styles.meta}>この範囲はモデル定義自体の設定です。システムROI・マスター画像には登録されません。確定すると範囲を切り取った画像がテンプレートになり、元画像と範囲は再編集用にモデル定義へ保持されます。</Text>
        <ScrollView style={{flex:1}}>
          <RoiEditor title="テンプレート範囲" allowedModes={['rect']} hideIdentityFields initialSelectedId={templateFlow.rangeRoi?.id} hint="空いている場所をドラッグして矩形を描きます。矩形内ドラッグで移動、四隅のハンドルで大きさ変更。拡大・縮小・フィットと数値微調整も使えます。" emptyText="範囲がありません。画像上をドラッグして矩形を描いてください。" rois={templateFlow.rangeRoi?[templateFlow.rangeRoi]:[]} imageWidth={templateFlow.image.width} imageHeight={templateFlow.image.height} imageUri={templateFlow.image.uri} onChange={rois=>setTemplateFlow(f=>f?{...f,rangeRoi:rois.length?{...rois[rois.length-1],shape:'rect',name:'テンプレート範囲'}:null}:f)}/>
        </ScrollView>
        <Text>{(()=>{try{const r=templateFlow.rangeRoi?templateRectFromRoi(templateFlow.rangeRoi,templateFlow.image.width,templateFlow.image.height):null;return r?`切り取り範囲: x=${r.x} y=${r.y} ${r.width}×${r.height}px`:'切り取り範囲: 未設定'}catch(e){return `切り取り範囲: ${e instanceof Error?e.message:String(e)}`}})()}</Text>
        <View style={styles.row}><Button title="キャンセル" onPress={()=>setTemplateFlow(null)}/><Button disabled={templateFlow.busy||!templateFlow.rangeRoi} title={templateFlow.busy?'切り取り中…':'この範囲でテンプレート確定'} onPress={()=>void confirmTemplateRange()}/></View>
      </>}
    </View></Modal>
    <Modal visible={previewUri!==null} animationType="slide" supportedOrientations={['portrait','landscape']}><View style={{flex:1,padding:16,paddingTop:modalPaddingTop,gap:12}}><Text style={styles.section}>処理後画像</Text>{previewUri&&<Image source={{uri:previewUri}} style={{width:'100%',height:landscape?Math.round(windowHeight*0.62):480,resizeMode:'contain',backgroundColor:'#111'}}/>}<Button title="閉じる" onPress={()=>setPreviewUri(null)}/></View></Modal>
    <Modal visible={overwritePrompt!==null} animationType="slide" supportedOrientations={['portrait','landscape']}><View style={{flex:1,padding:16,paddingTop:modalPaddingTop,gap:12,backgroundColor:'#f4f6f8'}}>
      <Text style={styles.section}>上書きするものにチェック</Text>
      <Text style={styles.meta}>チェックあり＝上書き、なし＝今のまま。新しい定義は追加されます。</Text>
      <View style={{flexDirection:'row',gap:8,flexWrap:'wrap'}}>
        <Button title="OK" onPress={()=>{const prompt=overwritePrompt;setOverwritePrompt(null);prompt?.apply(prompt.checked)}}/>
        <Button title="キャンセル" onPress={()=>setOverwritePrompt(null)}/>
        <Button title="全選択" onPress={()=>setOverwritePrompt(prev=>prev?{...prev,checked:new Set(prev.items.map(i=>i.key))}:prev)}/>
        <Button title="全解除" onPress={()=>setOverwritePrompt(prev=>prev?{...prev,checked:new Set<string>()}:prev)}/>
      </View>
      <ScrollView style={{flex:1}}>
        {(overwritePrompt?.items??[]).map(item=><Pressable key={item.key} style={{flexDirection:'row',alignItems:'center',gap:12,paddingVertical:12,borderBottomWidth:1,borderBottomColor:'#ddd'}} onPress={()=>setOverwritePrompt(prev=>{if(!prev)return prev;const checked=new Set(prev.checked);if(checked.has(item.key))checked.delete(item.key);else checked.add(item.key);return{...prev,checked}})}>
          <Text style={{fontSize:22}}>{overwritePrompt?.checked.has(item.key)?'☑':'☐'}</Text>
          <Text style={{fontSize:16,flex:1}}>{item.label}</Text>
        </Pressable>)}
      </ScrollView>
    </View></Modal>
    <SelectionPicker visible={jobPicker} title={`ジョブを選択（全${jobs.length}件）`} items={jobs.map(j=>({label:`${j.name}（${j.units.length}ブロック）${j.id===job.id?'（選択中）':''}`,value:j.id,deletable:jobs.length>1&&!isReferenced(references,'job',j.name)&&!isReferenced(references,'job',j.id)}))} selectedValue={job.id} onPick={id=>{setJobId(id);setJobPicker(false)}} deleteNoun="ジョブ" onDelete={id=>deleteDefinition('job',id)} extraAction={{title:'ジョブ追加',onPress:()=>{addJob();setJobPicker(false)}}} onCancel={()=>setJobPicker(false)}/>
    <SelectionPicker visible={picker!==null} title={picker?.title??''} items={picker?.items??[]} onPick={item=>{picker?.onPick(item);setPicker(null)}} onDelete={picker?.onDelete} deleteNoun={picker?.deleteNoun} onCancel={()=>setPicker(null)}/>
    <SelectionPicker visible={insertTarget!==null} title="ブロックを選択" items={unitTemplates.map(t=>t.label)} onPick={label=>{const target=insertTarget;if(!target)return;const t=unitTemplates.find(x=>x.label===label);if(!t)return;const all=collectUnits(job.units);const prior=collectPrecedingUnits(job.units,target);const made=t.make();let n=1;while(all.some(x=>x.name===`${made.name}${String(n).padStart(3,'0')}`))n++;made.name=`${made.name}${String(n).padStart(3,'0')}`;if(made.kind==='capture'){made.captureUnitName=system.captureUnits[0]?.name??'';made.captureUnitId=system.captureUnits[0]?.id}if(made.kind==='inspection'||made.kind==='preprocess'||made.kind==='position-correction')made.captureBlockName=prior.filter(x=>x.kind==='capture'||x.kind==='preprocess'||x.kind==='position-correction').slice(-1)[0]?.name;if(made.kind==='logic')made.targetBlockNames=prior.filter(x=>x.kind==='inspection').map(x=>x.name);if(made.kind==='state-machine'&&!system.variables.some(v=>v.scope==='system'&&v.name==='状態'))setSystem(prev=>prev.variables.some(v=>v.scope==='system'&&v.name==='状態')?prev:{...prev,variables:[...prev.variables,{id:uid('var'),name:'状態',scope:'system',type:'string',initial:[''],persist:true}]});updateUnits(insertUnitIntoTarget(job.units,target,made));setInsertTarget(null)}} onCancel={()=>setInsertTarget(null)}/>
    <SelectionPicker visible={unitMenu!==null} title={`${unitMenu!==null?job.units[unitMenu]?.name??'':''} 操作を選択`} items={['上へ','下へ','コピー','削除']} onPick={action=>{const index=unitMenu;setUnitMenu(null);if(index===null)return;const unit=job.units[index];if(!unit)return;if(action==='上へ'){if(index===0)return;const u=[...job.units];[u[index-1],u[index]]=[u[index],u[index-1]];updateUnits(u)}else if(action==='下へ'){if(index>=job.units.length-1)return;const u=[...job.units];[u[index+1],u[index]]=[u[index],u[index+1]];updateUnits(u)}else if(action==='コピー'){const u=[...job.units];let copyName=`${unit.name}_コピー`;let cn=2;while(u.some(x=>x.name===copyName))copyName=`${unit.name}_コピー${cn++}`;u.splice(index+1,0,{...JSON.parse(JSON.stringify(unit)),id:uid('unit'),name:copyName});updateUnits(u)}else if(action==='削除')updateUnits(job.units.filter((_,i)=>i!==index))}} onCancel={()=>setUnitMenu(null)}/>
    {guidanceState&&<StateGuidanceSheet info={guidanceState.info} landscape={landscape} onAction={settleGuidance}/>}
    <BottomPromptSheet
      visible={Boolean(promptState)}
      title={promptState?.title}
      subtitle={promptState?.subtitle}
      message={promptState?.message??''}
      buttons={promptState?.buttons??['次へ']}
      showCancel={promptState?.showCancel!==false}
      landscape={landscape}
      onPressButton={(button,buttonIndex)=>settlePrompt({action:'pressed',button,buttonIndex})}
      onCancel={()=>settlePrompt({action:'cancelled',button:'途中終了',buttonIndex:-1})}
    />
    <SetupConfirmSheet
      visible={Boolean(setupState)}
      title={setupState?.title??''}
      message={setupState?.message??''}
      operators={setupState?.operators??[]}
      checks={setupState?.checks??[]}
      landscape={landscape}
      onDone={settleSetup}
    />
  </View>;
}
const styles=StyleSheet.create({
 root:{flex:1,backgroundColor:'#f4f6f8'},header:{padding:16,paddingTop:48,backgroundColor:'#123c5a'},title:{color:'white',fontSize:24,fontWeight:'700'},
 tabs:{flexDirection:'row',backgroundColor:'white'},tab:{flex:1,paddingVertical:8,alignItems:'center',gap:2},tabActive:{borderBottomWidth:3,borderBottomColor:'#1976d2'},tabIcon:{fontSize:22,color:'#555',lineHeight:24},tabLabel:{fontSize:11,color:'#555'},tabTextActive:{color:'#1976d2',fontWeight:'700'},
 body:{padding:16,gap:12},label:{fontWeight:'600',marginTop:8},input:{backgroundColor:'white',borderWidth:1,borderColor:'#bbb',borderRadius:8,padding:10},multiline:{minHeight:110,textAlignVertical:'top'},
 card:{backgroundColor:'white',borderRadius:12,padding:14,gap:8,elevation:2},cardActive:{borderWidth:2,borderColor:'#1976d2'},cardTitle:{fontSize:17,fontWeight:'700'},
 plus:{alignItems:'center',padding:8},plusText:{color:'#1976d2',fontWeight:'600'},chip:{backgroundColor:'#e3edf7',borderRadius:16,paddingHorizontal:12,paddingVertical:8,marginRight:8},chipActive:{backgroundColor:'#90caf9'},
 nestedCard:{backgroundColor:'#ffffff',borderWidth:1,borderColor:'#d6e2ef',elevation:0,padding:10},
 branchFrame:{marginTop:4,marginLeft:8,borderLeftWidth:3,borderLeftColor:'#1976d2',borderWidth:1,borderColor:'#c5d8eb',borderRadius:10,backgroundColor:'#f8fbff',overflow:'hidden'},
 branchTabRow:{paddingHorizontal:8,paddingTop:8,paddingBottom:4,gap:6,alignItems:'center'},
 branchChip:{backgroundColor:'#e3edf7',borderRadius:16,paddingHorizontal:12,paddingVertical:7},
 branchChipActive:{backgroundColor:'#1976d2'},
 branchChipText:{color:'#123c5a',fontWeight:'600',fontSize:13},
 branchChipTextActive:{color:'#ffffff'},
 branchAddChip:{borderWidth:1,borderColor:'#1976d2',borderStyle:'dashed',borderRadius:16,paddingHorizontal:10,paddingVertical:6},
 branchAddChipText:{color:'#1976d2',fontWeight:'600',fontSize:13},
 branchBody:{paddingHorizontal:10,paddingVertical:6,gap:6},
 mergeBar:{backgroundColor:'#e3edf7',paddingVertical:6,alignItems:'center',borderTopWidth:1,borderTopColor:'#c5d8eb'},
 mergeBarText:{color:'#123c5a',fontSize:12,fontWeight:'600'},
 repeatFrame:{marginTop:4,marginLeft:8,borderLeftWidth:3,borderLeftColor:'#2e7d32',borderWidth:1,borderColor:'#c8e0ca',borderRadius:10,backgroundColor:'#f7fbf7',overflow:'hidden'},
 repeatHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:10,paddingVertical:8,backgroundColor:'#e8f5e9'},
 repeatHeaderText:{color:'#1b5e20',fontWeight:'600',fontSize:13},
 repeatBar:{backgroundColor:'#e8f5e9',paddingVertical:6,alignItems:'center',borderTopWidth:1,borderTopColor:'#c8e0ca'},
 repeatBarText:{color:'#1b5e20',fontSize:12,fontWeight:'600'},
 detail:{backgroundColor:'#eef4fa',padding:12,borderRadius:12},section:{fontSize:20,fontWeight:'700',marginTop:12},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:8},
 cameraBox:{height:360,backgroundColor:'#111',borderRadius:16,overflow:'hidden'},center:{flex:1,alignItems:'center',justifyContent:'center',gap:12},
 modal:{margin:24,marginTop:100,backgroundColor:'white',borderRadius:16,padding:20,maxHeight:'75%'},logText:{fontSize:11},logBox:{backgroundColor:'white',borderRadius:8,padding:8,borderWidth:1,borderColor:'#ccc',fontSize:11,color:'#111'},
 meta:{color:'#555',fontSize:12},deleteButton:{backgroundColor:'#d32f2f',borderRadius:8,paddingHorizontal:14,paddingVertical:8},deleteButtonText:{color:'#ffffff',fontWeight:'700'}
});
