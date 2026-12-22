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
 if(unit.kind==='plc'){const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');const bytes=p.operation==='write'?buildMcWrite(p.series??'Q',p.device??'D',Number(p.address??0),[Number(p.value??0)]):buildMcRead(p.series??'Q',p.device??'D',Number(p.address??0),Number(p.count??1));const response=await tcpExchange(tcp,p.host,Number(p.port??5000),bytes);const parsed=parseMcResponse(response);return{endCode:parsed.endCode,values:parsed.values as unknown as Value}}
 if(p.protocol==='http'){const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),Number(p.timeoutMs??5000));try{const r=await fetch(String(p.url),{method:String(p.method??'POST'),headers:{'Content-Type':'application/json'},body:payload,signal:ctrl.signal});return{status:r.status,ok:r.ok}}finally{clearTimeout(timer)}}
 if(p.protocol==='mqtt'){await mqttPublish(p,payload);return{sent:true}}
 if(p.protocol==='tcp'){const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');await tcpExchange(tcp,p.host,Number(p.port),new TextEncoder().encode(payload));return{sent:true}}
 if(p.protocol==='udp'){const dgram=req('udp');if(!dgram)throw new Error('UDPネイティブモジュールがありません');await udpSend(dgram,String(p.host??''),Number(p.port),new TextEncoder().encode(payload),timeoutOf(p));return{sent:true}}
 return{sent:true}}
function timeoutOf(p:Record<string,any>):number{const v=Number(p.timeoutMs??5000);return Number.isFinite(v)&&v>0?v:5000}
function tcpExchange(tcp:any,host:string,port:number,bytes:Uint8Array):Promise<Uint8Array>{return new Promise((resolve,reject)=>{const chunks:number[]=[];const socket=tcp.createConnection({host,port},()=>socket.write(Buffer.from(bytes)));socket.on('data',(d:any)=>{chunks.push(...new Uint8Array(d));socket.destroy();resolve(new Uint8Array(chunks))});socket.on('error',reject);setTimeout(()=>{socket.destroy();resolve(new Uint8Array(chunks))},3000)})}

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

// MQTT publish. mqtt:// (raw TCP) cannot use the `mqtt` package: its
// react-native entry is the browser build with WebSocket transports
// only, so a mqtt:// URL never connects and retries until the caller
// times out (device test COMM04). Raw TCP therefore uses the minimal
// publish client in core/mqtt.ts over react-native-tcp-socket.
// ws:// / wss:// keep using the `mqtt` package, with reconnect
// disabled and a timeout so failures surface instead of hanging.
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
 if(scheme==='ws'||scheme==='wss'){
  const mqtt=req('mqtt');if(!mqtt)throw new Error('MQTTライブラリがありません');
  await new Promise<void>((resolve,reject)=>{
   const client=mqtt.connect(withScheme,{reconnectPeriod:0,connectTimeout:timeoutMs});
   let settled=false;
   const timer=setTimeout(()=>done(new Error(`MQTT接続がタイムアウトしました（${timeoutMs}ms）: ${withScheme}`)),timeoutMs);
   const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{client.end(true)}catch{/* ignore */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve()};
   client.on('connect',()=>client.publish(topic,payload,{},(e:any)=>done(e??undefined)));
   client.on('error',done);
   client.on('close',()=>done(new Error(`MQTT接続が閉じられました: ${withScheme}`)));
  });
  return;
 }
 if(scheme!=='mqtt'&&scheme!=='tcp'){
  throw new Error(`未対応のMQTT URLスキームです: ${scheme}://（mqtt:// / ws:// / wss:// を使ってください）`);
 }
 const tcp=req('tcp');if(!tcp)throw new Error('TCPネイティブモジュールがありません');
 const host=url.hostname;
 const port=url.port?Number(url.port):1883;
 if(!host)throw new Error(`MQTT URLにホストがありません: ${rawUrl}`);
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error(`MQTTポートが不正です: ${url.port}`);
 const username=url.username?decodeURIComponent(url.username):undefined;
 const password=url.password?decodeURIComponent(url.password):undefined;
 const clientId=`hgp-${Math.random().toString(36).slice(2,10)}`;
 // Build (and thereby validate) the publish packet before connecting.
 const publishPacket=buildMqttPublish(topic,new TextEncoder().encode(payload));
 const connectPacket=buildMqttConnect(clientId,username,password);
 const disconnectPacket=buildMqttDisconnect();
 await new Promise<void>((resolve,reject)=>{
  let settled=false;
  const received:number[]=[];
  const socket=tcp.createConnection({host,port},()=>{
   socket.write(Buffer.from(connectPacket),undefined,(e?:Error)=>{if(e)done(e)});
  });
  const timer=setTimeout(()=>done(new Error(`MQTT接続がタイムアウトしました（${timeoutMs}ms）: ${host}:${port}`)),timeoutMs);
  const done=(e?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);try{socket.destroy()}catch{/* ignore */}if(e)reject(e instanceof Error?e:new Error(String(e)));else resolve()};
  socket.on('data',(d:any)=>{
   received.push(...new Uint8Array(d));
   try{
    if(parseMqttConnack(new Uint8Array(received))!=='ok')return;
   }catch(e){done(e);return}
   const tail=new Uint8Array(publishPacket.length+disconnectPacket.length);
   tail.set(publishPacket,0);tail.set(disconnectPacket,publishPacket.length);
   socket.write(Buffer.from(tail),undefined,(e?:Error)=>done(e??undefined));
  });
  socket.on('error',done);
  socket.on('close',()=>done(new Error(`MQTT接続が閉じられました: ${host}:${port}`)));
 });
}
