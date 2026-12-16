import * as SecureStore from 'expo-secure-store';
export async function saveCredential(ref:string,value:string){await SecureStore.setItemAsync(ref,value)}
export async function loadCredential(ref:string){return SecureStore.getItemAsync(ref)}
export async function deleteCredential(ref:string){await SecureStore.deleteItemAsync(ref)}
