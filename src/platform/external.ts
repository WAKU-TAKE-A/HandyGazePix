import { buildMqttConnect, buildMqttDisconnect, buildMqttPublish, parseMqttConnack } from '../core/mqtt';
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
 if(unit.kind==='plc'){
  const frame=String(p.frame??'3E-binary');
  if(frame!=='3E-binary')throw new Error(`PLCフレーム ${frame} は未実装です（現在は3E-binaryのみ）。黙って3Eで送りません`);
  const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');
  const count=Number(p.count??1);
  let bytes:Uint8Array;
  if(p.operation==='write'){
   const listed=String(p.values??'').split(',').map(s=>s.trim()).filter(Boolean).map(Number);
   if(listed.some(v=>!Number.isFinite(v)))throw new Error(`書込値一覧（values）が不正です: ${String(p.values)}`);
   const values=listed.length?listed:[Number(p.value??0)];
   if(values.length!==count)throw new Error(`PLC書込の点数（count=${count}）と書込値の個数（${values.length}）が一致しません。複数点はvaluesにカンマ区切りで指定してください`);
   bytes=buildMcWrite(p.series??'Q',p.device??'D',Number(p.address??0),values);
  }else bytes=buildMcRead(p.series??'Q',p.device??'D',Number(p.address??0),count);
  const response=await tcpExchange(tcp,p.host,Number(p.port??5000),bytes,{timeoutMs:timeoutOf(p),expectResponse:true});
  const parsed=parseMcResponse(response);
  return{sent:true,endCode:parsed.endCode,values:parsed.values as unknown as Value}
 }
 if(p.protocol==='http'){const method=String(p.method??'POST').toUpperCase();const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),timeoutOf(p));try{const r=await fetch(String(p.url),{method,headers:{'Content-Type':'application/json'},...(method==='GET'||method==='HEAD'||method==='DELETE'?{}:{body:payload}),signal:ctrl.signal});return{sent:true,status:r.status,ok:r.ok}}finally{clearTimeout(timer)}}
 if(p.protocol==='mqtt'){await mqttPublish(p,payload);return{sent:true}}
 if(p.protocol==='tcp'){const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');await tcpExchange(tcp,p.host,Number(p.port),new TextEncoder().encode(payload),{timeoutMs:timeoutOf(p),expectResponse:false});return{sent:true}}
 if(p.protocol==='udp'){const dgram=req('udp');if(!dgram)throw new Error('UDPネイティブモジュールがありません');await udpSend(dgram,String(p.host??''),Number(p.port),new TextEncoder().encode(payload),timeoutOf(p));return{sent:true}}
 throw new Error(`未対応のプロトコルです: ${String(p.protocol)}（http / tcp / udp / mqtt）`)}
function timeoutOf(p:Record<string,any>):number{const v=Number(p.timeoutMs??5000);return Number.isFinite(v)&&v>0?v:5000}
function tcpExchange(tcp:any,host:string,port:number,bytes:Uint8Array,opts:{timeoutMs:number;expectResponse:boolean}):Promise<Uint8Array>{
 if(!host)throw new Error('TCP送信先ホストが未設定です');
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error(`TCP送信先ポートが不正です: ${port}`);
 return new Promise((resolve,reject)=>{
  const chunks:number[]=[];let settled=false;let written=false;let socket:any=null;
  const timer=setTimeout(()=>done(new Error(opts.expectResponse?`TCP応答がタイムアウトしました（${opts.timeoutMs}ms）: ${host}:${port}`:`TCP送信がタイムアウトしました（${opts.timeoutMs}ms）: ${host}:${port}`)),opts.timeoutMs);
  const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{socket?.destroy()}catch{/* already closed */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve(new Uint8Array(chunks))};
  try{
   socket=tcp.createConnection({host,port},()=>{
    try{
     socket.write(bytes,undefined,(e?:Error)=>{
      if(e){done(e);return}
      written=true;
      // Send-only TCP: sent means the write flushed. Give the peer a
      // short grace period to surface an error/response, then finish;
      // a silent peer is not a send failure. PLC (expectResponse) waits
      // for the reply until timeoutMs instead of resolving empty.
      if(!opts.expectResponse)setTimeout(()=>done(),Math.min(500,opts.timeoutMs));
     });
    }catch(e){done(e)}
   });
   socket.on('data',(d:any)=>{chunks.push(...new Uint8Array(d));if(opts.expectResponse&&chunks.length>=11)done();else if(!opts.expectResponse&&written)done()});
   socket.on('error',done);
   socket.on('close',()=>{if(opts.expectResponse&&chunks.length<11)done(new Error(`TCP接続が応答前に閉じられました: ${host}:${port}`))});
  }catch(e){done(e)}
 });
}

// react-native-udp differs from Node dgram here: send() on an unbound
// socket throws ERR_SOCKET_BAD_PORT instead of auto-binding (see
// UdpSocket.send in the library). Bind an ephemeral port first, then
// send. That missing bind was device test COMM03's failure.
function udpSend(dgram:any,host:string,port:number,buf:Uint8Array,timeoutMs:number):Promise<void>{
 if(!host)throw new Error('UDP送信先ホストが未設定です');
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error(`UDP送信先ポートが不正です: ${port}`);
 return new Promise<void>((resolve,reject)=>{
  const socket=dgram.createSocket({type:'udp4'});
  let settled=false;
  const timer=setTimeout(()=>done(new Error(`UDP送信がタイムアウトしました（${timeoutMs}ms）: ${host}:${port}`)),timeoutMs);
  const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{socket.close()}catch{/* already closed */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve()};
  socket.on('error',done);
  try{
   socket.bind(0,(bindError?:unknown)=>{
    if(bindError){done(bindError);return}
    try{socket.send(buf,0,buf.length,port,host,(e?:unknown)=>done(e??undefined))}
    catch(e){done(e)}
   });
  }catch(e){done(e)}
 });
}

function toArrayBuffer(bytes:Uint8Array):ArrayBuffer{
 return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength) as ArrayBuffer;
}

// MQTT publish. mqtt:// (raw TCP) uses the minimal MQTT 3.1.1 publish
// client in core/mqtt.ts over react-native-tcp-socket because the
// `mqtt` package's react-native entry is WebSocket-only. ws:// / wss://
// also use the same minimal packet builders over React Native's native
// WebSocket so Hermes release builds need no Node polyfills or Buffer.
async function mqttPublish(p:Record<string,any>,payload:string):Promise<void>{
 const rawUrl=String(p.url??'').trim();
 if(!rawUrl)throw new Error('MQTT URLが未設定です（例 mqtt://192.168.0.2:1883）');
 const withScheme=/^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl)?rawUrl:`mqtt://${rawUrl}`;
 let url:URL;
 try{url=new URL(withScheme)}catch{throw new Error(`MQTT URLが不正です: ${rawUrl}`)}
 const scheme=url.protocol.replace(/:$/,'').toLowerCase();
 const topic=String(p.topic??'inspection/result');
 const timeoutMs=timeoutOf(p);
 if(scheme==='mqtts'||scheme==='ssl'||scheme==='tls'){
  throw new Error('mqtts（TLS）には未対応です。mqtt:// または ws:// / wss:// を使ってください');
 }
 if(scheme!=='ws'&&scheme!=='wss'&&scheme!=='mqtt'&&scheme!=='tcp'){
  throw new Error(`未対応のMQTT URLスキームです: ${scheme}://（mqtt:// / ws:// / wss:// を使ってください）`);
 }
 const username=url.username?decodeURIComponent(url.username):undefined;
 const password=url.password?decodeURIComponent(url.password):undefined;
 const clientId=`hgp-${Math.random().toString(36).slice(2,10)}`;
 // Build (and thereby validate) the publish packet before connecting.
 const publishPacket=buildMqttPublish(topic,new TextEncoder().encode(payload));
 const connectPacket=buildMqttConnect(clientId,username,password);
 const disconnectPacket=buildMqttDisconnect();
 if(scheme==='ws'||scheme==='wss'){
  await new Promise<void>((resolve,reject)=>{
   let settled=false;
   const received:number[]=[];
   let ws:WebSocket|null=null;
   const timer=setTimeout(()=>done(new Error(`MQTT接続がタイムアウトしました（${timeoutMs}ms）: ${withScheme}`)),timeoutMs);
   const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{ws?.close()}catch{/* ignore */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve()};
   try{
    ws=new WebSocket(withScheme,['mqtt']);
    ws.binaryType='arraybuffer';
    ws.onopen=()=>{
     try{ws?.send(toArrayBuffer(connectPacket))}catch(e){done(e)}
    };
    ws.onmessage=(ev:any)=>{
     try{
      const data=ev?.data;
      if(data instanceof ArrayBuffer)received.push(...new Uint8Array(data));
      else if(ArrayBuffer.isView(data))received.push(...new Uint8Array(data.buffer,data.byteOffset,data.byteLength));
      else return;
      if(parseMqttConnack(new Uint8Array(received))!=='ok')return;
      const tail=new Uint8Array(publishPacket.length+disconnectPacket.length);
      tail.set(publishPacket,0);tail.set(disconnectPacket,publishPacket.length);
      ws?.send(toArrayBuffer(tail));
      done();
     }catch(e){done(e)}
    };
    ws.onerror=(ev:any)=>done(new Error(ev?.message?`MQTT WebSocketエラー: ${ev.message}`:`MQTT WebSocketエラー: ${withScheme}`));
    ws.onclose=()=>done(new Error(`MQTT接続が閉じられました: ${withScheme}`));
   }catch(e){done(e)}
  });
  return;
 }
 const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');
 const host=url.hostname;
 const port=url.port?Number(url.port):1883;
 if(!host)throw new Error(`MQTT URLにホストがありません: ${rawUrl}`);
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error(`MQTTポートが不正です: ${url.port}`);
 await new Promise<void>((resolve,reject)=>{
  let settled=false;
  const received:number[]=[];
  let socket:any=null;
  const timer=setTimeout(()=>done(new Error(`MQTT接続がタイムアウトしました（${timeoutMs}ms）: ${host}:${port}`)),timeoutMs);
  const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{socket?.destroy()}catch{/* ignore */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve()};
  try{
   socket=tcp.createConnection({host,port},()=>{
    try{socket.write(connectPacket,undefined,(e?:Error)=>{if(e)done(e)})}catch(e){done(e)}
   });
   socket.on('data',(d:any)=>{
    received.push(...new Uint8Array(d));
    try{
     if(parseMqttConnack(new Uint8Array(received))!=='ok')return;
    }catch(e){done(e);return}
    const tail=new Uint8Array(publishPacket.length+disconnectPacket.length);
    tail.set(publishPacket,0);tail.set(disconnectPacket,publishPacket.length);
    try{socket.write(tail,undefined,(e?:Error)=>done(e??undefined))}catch(e){done(e)}
   });
   socket.on('error',done);
   socket.on('close',()=>done(new Error(`MQTT接続が閉じられました: ${host}:${port}`)));
  }catch(e){done(e)}
 });
}
