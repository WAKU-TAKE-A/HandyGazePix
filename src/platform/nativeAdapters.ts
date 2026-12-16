import type { FlowUnit, FrameRef, Value } from '../core/types';
function load(name:string){try{switch(name){case 'opencv':return require('react-native-fast-opencv');case 'onnx':return require('onnxruntime-react-native');case 'mlkit':return require('../../modules/mlkit/src');case 'tcp':return require('react-native-tcp-socket');case 'udp':return require('react-native-udp');default:return null}}catch{return null}}
export function nativeCapabilities(){return{opencv:Boolean(load('opencv')),onnx:Boolean(load('onnx')),mlkit:Boolean(load('mlkit')),tcp:Boolean(load('tcp')),udp:Boolean(load('udp'))}}
export async function inspectNative(unit:FlowUnit,frame:FrameRef):Promise<Record<string,Value>|null>{const type=unit.inspectionType??'';
 if(['ocr','barcode','object-mlkit','pose-mlkit','face'].includes(type)){const mlkit=load('mlkit');if(!mlkit?.analyze||!frame.uri)return null;return mlkit.analyze(type,frame.uri)}
 if(type.startsWith('onnx')){const ort=load('onnx');const modelUri=String(unit.params?.modelUri??'');if(!ort||!modelUri)return null;const session=await ort.InferenceSession.create(modelUri);return{modelLoaded:true,inputs:session.inputNames as unknown as Value,outputs:session.outputNames as unknown as Value,note:'前処理・後処理契約はモデル登録時に検証'}}
 return null}
