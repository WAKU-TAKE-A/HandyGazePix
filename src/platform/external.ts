import { buildMcRead, buildMcWrite, parseMcResponse } from '../core/plc';
import type { FlowUnit, Value } from '../core/types';
import { loadNativeModule, type NativeModuleName } from './nativeAdapters';
import { logDebug } from './logger';
const req=(name:NativeModuleName)=>loadNativeModule(name);
export async function communicate(unit:FlowUnit):Promise<Record<string,Value>>{
 const p=(unit.params??{}) as Record<string,any>;
 logDebug('info','net','communicate_start',{kind:unit.kind,protocol:p.protocol,host:p.host,port:p.port});
 try{const result=await communicateInner(unit);logDebug('info','net','communicate_ok',{kind:unit.kind,protocol:p.protocol});return result}
 catch(e){logDebug('error','net','communicate_failed',{kind:unit.kind,protocol:p.protocol,error:e});throw e}
}
async function communicateInner(unit:FlowUnit):Promise<Record<string,Value>>{const p=(unit.params??{}) as Record<string,any>;const payload=String(p.payload??'');
 if(unit.kind==='plc'){const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');const bytes=p.operation==='write'?buildMcWrite(p.series??'Q',p.device??'D',Number(p.address??0),[Number(p.value??0)]):buildMcRead(p.series??'Q',p.device??'D',Number(p.address??0),Number(p.count??1));const response=await tcpExchange(tcp,p.host,Number(p.port??5000),bytes);const parsed=parseMcResponse(response);return{endCode:parsed.endCode,values:parsed.values as unknown as Value}}
 if(p.protocol==='http'){const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),Number(p.timeoutMs??5000));try{const r=await fetch(String(p.url),{method:String(p.method??'POST'),headers:{'Content-Type':'application/json'},body:payload,signal:ctrl.signal});return{status:r.status,ok:r.ok}}finally{clearTimeout(timer)}}
 if(p.protocol==='mqtt'){const mqtt=req('mqtt');if(!mqtt)throw new Error('MQTTライブラリがありません');await new Promise<void>((resolve,reject)=>{const client=mqtt.connect(String(p.url));client.on('connect',()=>client.publish(String(p.topic??'inspection/result'),payload,{},(e:any)=>{client.end();e?reject(e):resolve()}));client.on('error',reject)});return{sent:true}}
 if(p.protocol==='tcp'){const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');await tcpExchange(tcp,p.host,Number(p.port),new TextEncoder().encode(payload));return{sent:true}}
 if(p.protocol==='udp'){const dgram=req('udp');if(!dgram)throw new Error('UDPネイティブモジュールがありません');const buf=new TextEncoder().encode(payload);await new Promise<void>((resolve,reject)=>{const s=dgram.createSocket({type:'udp4'});s.send(buf,0,buf.length,Number(p.port),String(p.host),(e:any)=>{s.close();e?reject(e):resolve()})});return{sent:true}}
 return{sent:true}}
function tcpExchange(tcp:any,host:string,port:number,bytes:Uint8Array):Promise<Uint8Array>{return new Promise((resolve,reject)=>{const chunks:number[]=[];const socket=tcp.createConnection({host,port},()=>socket.write(Buffer.from(bytes)));socket.on('data',(d:any)=>{chunks.push(...new Uint8Array(d));socket.destroy();resolve(new Uint8Array(chunks))});socket.on('error',reject);setTimeout(()=>{socket.destroy();resolve(new Uint8Array(chunks))},3000)})}
