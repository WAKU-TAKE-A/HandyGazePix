import React from 'react';
import { Text, View } from 'react-native';

// Tab icons drawn with Views (no SVG dependency, OTA-safe).
// White background / blue primary harmony. User choices 2026-12-20:
// jobs=layers, sources=photo (mountain+sun), preprocess=stacked layers
// with top two and bottom in different colours, settings=gear.
export function TabIcon({ tab, active }: { tab: string; active: boolean }) {
  const c = active ? '#1976d2' : '#666';
  const box = { width: 26, height: 24, alignItems: 'center' as const, justifyContent: 'center' as const };
  if (tab === 'jobs') return <View style={box}>{[0,1,2].map(i=><View key={i} style={{width:22,height:5,borderWidth:2,borderColor:c,borderRadius:3,marginTop:i?2:0}}/>)}</View>;
  if (tab === 'sources') return <View style={box}><View style={{width:24,height:20,borderWidth:2,borderColor:c,borderRadius:4,overflow:'hidden'}}><View style={{position:'absolute',right:3,top:2,width:6,height:6,borderWidth:2,borderColor:c,borderRadius:3}}/><View style={{position:'absolute',left:-2,bottom:-6,width:14,height:14,borderWidth:2,borderColor:c,transform:[{rotate:'45deg'}]}}/><View style={{position:'absolute',right:-2,bottom:-8,width:16,height:16,borderWidth:2,borderColor:c,transform:[{rotate:'45deg'}]}}/></View></View>;
  if (tab === 'roi') return <View style={box}><View style={{width:22,height:18,borderWidth:2,borderColor:c,borderStyle:'dashed',borderRadius:2}}/></View>;
  if (tab === 'preprocess') { const top = active ? '#1976d2' : '#888'; const bottom = active ? '#90caf9' : '#bbb'; const layer=(col:string,topOff:number)=><View style={{position:'absolute',top:topOff,width:16,height:16,backgroundColor:col,transform:[{rotate:'45deg'},{scaleY:0.55}]}}/>; return <View style={box}>{layer(bottom,10)}{layer(top,5)}{layer(top,0)}</View>; }
  if (tab === 'variables') return <View style={box}><Text style={{fontSize:17,fontWeight:'700',color:c}}>(x)</Text></View>;
  if (tab === 'run') return <View style={box}><View style={{width:0,height:0,borderTopWidth:8,borderBottomWidth:8,borderLeftWidth:13,borderTopColor:'transparent',borderBottomColor:'transparent',borderLeftColor:c,marginLeft:3}}/></View>;
  if (tab === 'logs') return <View style={box}>{[0,1,2].map(i=><View key={i} style={{width:i===2?14:20,height:2.5,backgroundColor:c,borderRadius:2,marginTop:i?4:0,alignSelf:'flex-start',marginLeft:3}}/>)}</View>;
  // models: half gear (left) with circuit traces to round terminals,
  // redrawn from the user's reference motif (gear + 4 traces).
  if (tab === 'models') {
    const seg = (x1:number,y1:number,x2:number,y2:number) => {
      const len = Math.hypot(x2-x1, y2-y1);
      const ang = Math.atan2(y2-y1, x2-x1) * 180 / Math.PI;
      return <View key={`${x1},${y1}-${x2},${y2}`} style={{position:'absolute',left:(x1+x2)/2-len/2,top:(y1+y2)/2-1.3,width:len,height:2.6,borderRadius:1.3,backgroundColor:c,transform:[{rotate:`${ang}deg`}]}}/>;
    };
    const terminal = (cx:number,cy:number) => (
      <View key={`t${cx},${cy}`} style={{position:'absolute',left:cx-2.8,top:cy-2.8,width:5.6,height:5.6,borderRadius:2.8,backgroundColor:c,alignItems:'center',justifyContent:'center'}}>
        <View style={{width:2.4,height:2.4,borderRadius:1.2,backgroundColor:'white'}}/>
      </View>
    );
    return <View style={{width:26,height:24}}>
      <View style={{position:'absolute',left:0,top:0,width:10.5,height:24,overflow:'hidden'}}>
        {[0,45,90,135].map(a=><View key={a} style={{position:'absolute',left:0.5,top:10,width:19,height:4,backgroundColor:c,transform:[{rotate:`${a}deg`}]}}/>)}
        <View style={{position:'absolute',left:3,top:5,width:14,height:14,borderRadius:7,backgroundColor:c}}/>
      </View>
      <View style={{position:'absolute',left:6.6,top:8.6,width:6.8,height:6.8,borderRadius:3.4,backgroundColor:'white'}}/>
      {seg(10,6,16,6)}{seg(16,6,19.5,3.8)}{terminal(19.5,3.8)}
      {seg(10,10.5,17.5,10.5)}{seg(17.5,10.5,23,7.8)}{terminal(23,7.8)}
      {seg(10,15,18.5,15)}{terminal(21,15)}
      {seg(10,19,15,19)}{seg(15,19,18.5,21.2)}{terminal(18.5,21.2)}
    </View>;
  }
  // settings gear: solid silhouette, white centre hole
  return <View style={box}><View style={{width:22,height:22,alignItems:'center',justifyContent:'center'}}>{[0,45,90,135].map(a=><View key={a} style={{position:'absolute',width:23,height:5,backgroundColor:c,borderRadius:2,transform:[{rotate:`${a}deg`}]}}/>)}<View style={{width:17,height:17,borderRadius:9,backgroundColor:c,alignItems:'center',justifyContent:'center'}}><View style={{width:8,height:8,borderRadius:4,backgroundColor:'white'}}/></View></View></View>;
}
