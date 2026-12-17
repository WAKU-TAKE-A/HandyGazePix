import type { Job, SystemDef } from './types';
export const uid=(p='id')=>`${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
export const defaultSystem=():SystemDef=>({version:1,backgroundExecution:false,masterImages:[],debugLog:{maxFileKiB:1024,generations:10},sources:[
 {id:'src-back',name:'スマホ背面カメラ',kind:'phone-back',capabilities:['preview','capture','focus']},
 {id:'src-front',name:'スマホ前面カメラ',kind:'phone-front',capabilities:['preview','capture','focus']},
 {id:'src-usb',name:'USB_Webカメラ',kind:'usb-uvc',capabilities:['capture']},
 {id:'src-axis',name:'Axisカメラ',kind:'axis-vapix',uri:'http://192.168.0.90/axis-cgi/jpg/image.cgi',capabilities:['snapshot','ptz']},
 {id:'src-onvif',name:'ONVIFカメラ',kind:'onvif',uri:'http://192.168.0.91/onvif/snapshot',capabilities:['snapshot']},
 {id:'src-file',name:'画像ファイル',kind:'image-file',capabilities:['file']},
 {id:'src-folder',name:'フォルダ',kind:'folder',capabilities:['folder']}],
 captureUnits:[
  {id:'cap-back',name:'撮像ユニット1_背面',sourceId:'src-back',focusMode:'center',preprocess:[]},
  {id:'cap-front',name:'撮像ユニット2_前面',sourceId:'src-front',focusMode:'tap',preprocess:[]},
  {id:'cap-folder',name:'撮像ユニット3_フォルダ',sourceId:'src-folder',focusMode:'continuous',preprocess:[]}],
 rois:[{id:'roi-main',name:'メインROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],
 variables:[{id:'var-total-ng',name:'累計NG数',scope:'system',type:'number',initial:[0],persist:true}]});
export const defaultJob=():Job=>({id:'job-demo',name:'デモ検査ジョブ',version:1,imageSave:'NG',finalJudgementExpression:'濃淡検査.判定 = OK and ブロブ検査.判定 = OK',variables:[{id:'var-ng',name:'NG数',scope:'job',type:'number',initial:[0]}],units:[
 {id:'u-capture',name:'撮像',kind:'capture',captureUnitId:'cap-back',captureUnitName:'撮像ユニット1_背面'},
 {id:'u-gray',name:'濃淡検査',kind:'inspection',inspectionType:'gray',rois:[{id:'roi-gray',name:'ROI',shape:'rect',x:40,y:30,width:240,height:180,maskMode:'inside'}],preprocess:[{id:'pre-diff',type:'smoothed-difference',params:{small_ksize_x:3,small_ksize_y:3,large_ksize_x:31,large_ksize_y:31,offset:128}}],params:{},judgement:[{output:'mean',min:20,max:240}]},
 {id:'u-blob',name:'ブロブ検査',kind:'inspection',inspectionType:'blob',params:{threshold:100},judgement:[{output:'count',min:1}]},
 {id:'u-wait',name:'確認待ち',kind:'wait',params:{message:'ステップ2: 対象を確認してください',timeoutSeconds:0,timeoutAction:'ng-next'}}
]});
