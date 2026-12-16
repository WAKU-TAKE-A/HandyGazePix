import { loadNativeModule } from './nativeAdapters';

function secureStore(): any {
  const mod = loadNativeModule('secure-store');
  if (!mod) throw new Error('expo-secure-storeを読み込めませんでした');
  return mod;
}

export async function saveCredential(ref: string, value: string) {
  await secureStore().setItemAsync(ref, value);
}
export async function loadCredential(ref: string) {
  return secureStore().getItemAsync(ref);
}
export async function deleteCredential(ref: string) {
  await secureStore().deleteItemAsync(ref);
}
