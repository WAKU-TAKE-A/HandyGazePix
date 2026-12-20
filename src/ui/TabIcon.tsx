import React from 'react';
import { View } from 'react-native';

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
  if (tab === 'run') return <View style={box}><View style={{width:0,height:0,borderTopWidth:8,borderBottomWidth:8,borderLeftWidth:13,borderTopColor:'transparent',borderBottomColor:'transparent',borderLeftColor:c,marginLeft:3}}/></View>;
  if (tab === 'logs') return <View style={box}>{[0,1,2].map(i=><View key={i} style={{width:i===2?14:20,height:2.5,backgroundColor:c,borderRadius:2,marginTop:i?4:0,alignSelf:'flex-start',marginLeft:3}}/>)}</View>;
  // settings gear: solid silhouette, white centre hole
  return <View style={box}><View style={{width:22,height:22,alignItems:'center',justifyContent:'center'}}>{[0,45,90,135].map(a=><View key={a} style={{position:'absolute',width:22,height:7,backgroundColor:c,borderRadius:2,transform:[{rotate:`${a}deg`}]}}/>)}<View style={{width:17,height:17,borderRadius:9,backgroundColor:c,alignItems:'center',justifyContent:'center'}}><View style={{width:8,height:8,borderRadius:4,backgroundColor:'white'}}/></View></View></View>;
}
