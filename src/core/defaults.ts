import type { Job, SystemDef } from './types';
export const uid=(p='id')=>`${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
export const defaultSystem=():SystemDef=>({version:1,backgroundExecution:false,masterImages:[],debugLog:{maxFileKiB:1024,generations:10},sources:[{id:'src-back',name:'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']}],
 captureUnits:[{id:'cap-back',name:'撮像条件001',sourceId:'src-back',focusMode:'center',preprocess:[]}],
 rois:[{id:'roi-main',name:'メインROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],
 variables:[{id:'var-total-ng',name:'累計NG数',scope:'system',type:'number',initial:[0],persist:true}]});
export const defaultJob=():Job=>({id:'job-demo',name:'デモ検査ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'濃淡検査001.判定 = OK and ブロブ検査001.判定 = OK',variables:[{id:'var-ng',name:'NG数',scope:'job',type:'number',initial:[0]}],units:[
 {id:'u-capture',name:'撮像001',kind:'capture',captureUnitId:'cap-back',captureUnitName:'撮像条件001'},
 {id:'u-gray',name:'濃淡検査001',kind:'inspection',inspectionType:'gray',rois:[{id:'roi-gray',name:'ROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],preprocess:[{id:'pre-diff',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}],params:{},judgement:[{output:'mean',min:20,max:240}]},
 {id:'u-blob',name:'ブロブ検査001',kind:'inspection',inspectionType:'blob',params:{threshold:100},judgement:[{output:'count',min:1}]},
 {id:'u-wait',name:'確認待ち001',kind:'wait',params:{message:'ステップ2: 対象を確認してください',timeoutSeconds:0,timeoutAction:'ng-next'}}
]});
