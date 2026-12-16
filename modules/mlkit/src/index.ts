import { requireNativeModule } from 'expo-modules-core';
const native=requireNativeModule('MlKit');
export async function analyze(task:string,uri:string){return native.analyze(task,uri)}
