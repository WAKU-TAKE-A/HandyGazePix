// Capture implementations for non-phone image sources: Axis VAPIX / ONVIF
// snapshot (HTTP GET), a single image file, and a folder consumed in order.
// Phone and USB-UVC cameras go through CameraPanel instead; asking for them
// here is an error, never a dummy frame. Inspection images are kept at full
// resolution. Passwords never live in the settings JSON: credentialRef is an
// expo-secure-store key holding "username:password" (see credentials.ts).
import { Image } from 'react-native';
import md5 from 'md5';
import { formatLocalIso } from '../core/debugLog';
import { uid } from '../core/defaults';
import { FolderCursor, type FolderEntry } from '../core/folder';
import type { FrameRef, ImageSource } from '../core/types';
import { loadCredential } from './credentials';
import { logDebug } from './logger';
import { loadConsumed, markConsumed, resetConsumed } from './storage';
import { copyFile, getImageDimensions, listDir } from '../../modules/hgp-vision';
import { normalizeCapturedImage } from './normalizeImage';
import { assertOrientationBaked } from '../core/orientation';

/** ImageSource plus the network/folder fields (types.ts carries the same). */
export type CaptureSource = ImageSource & {
  snapshotUrl?: string;
  authMode?: 'none' | 'basic' | 'digest';
  username?: string;
  credentialRef?: string;
  timeoutMs?: number;
  folderOrder?: 'name' | 'modified';
  fileExtensions?: string[];
  moveAfterReadUri?: string;
};

export interface CaptureOptions {
  timeoutMs?: number;
  /** Folder sources: call at session start so a fully-consumed folder
   * auto-resets (FolderCursor.beginSession). Without it, a fully-consumed
   * folder is an error rather than silently cycling. */
  beginSession?: boolean;
  /** Simulation: no side effects. Folder sources peek at the next
   * unconsumed file without marking it consumed or moving it, and
   * network cameras are not contacted. */
  simulation?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_EXTENSIONS = ['jpg', 'jpeg', 'png', 'bmp', 'gif', 'webp'];

function fs(): any {
  return require('expo-file-system/legacy');
}

/** Every non-phone capture passes orientation normalization
 * (2026-12-27): EXIF rotation is baked into the pixels so file /
 * folder / network images share the camera path's coordinate system.
 * FrameRef dimensions are the normalized ones, orientation 0. */
async function frame(source: CaptureSource, uri: string, width: number, height: number): Promise<FrameRef> {
  const norm = await normalizeCapturedImage(uri, width, height, `${source.name}（${source.kind}）`);
  // Never claim orientation 0 for an image whose EXIF rotation was
  // not actually baked in (old APK / unmaterialisable URI).
  assertOrientationBaked(norm.orientationBaked, `${source.name}（${source.kind}）`);
  return {
    id: uid('frame'),
    sourceId: source.id,
    uri: norm.uri,
    width: norm.width,
    height: norm.height,
    timestamp: formatLocalIso(new Date()),
    orientation: 0,
    mirrored: false,
  };
}

function imageSize(uri: string): Promise<{ width: number; height: number }> {
  if (uri.startsWith('file://') || uri.startsWith('/')) {
    try {
      const dims = getImageDimensions(uri);
      if (dims.width > 0 && dims.height > 0) return Promise.resolve(dims);
    } catch {
      // fall back to Image.getSize
    }
  }
  return new Promise((resolve, reject) => {
    Image.getSize(
      uri,
      (width, height) => {
        if (width > 0 && height > 0) resolve({ width, height });
        else reject(new Error(`画像寸法が取得できませんでした (${width}x${height}): ${uri}`));
      },
      (e) => reject(new Error(`画像として読み込めませんでした: ${uri} (${String((e as Error)?.message ?? e)})`)),
    );
  });
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}

function utf8Bytes(text: string): Uint8Array {
  const enc = (globalThis as any).TextEncoder;
  if (enc) return new enc().encode(text);
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i) ?? 0;
    if (cp > 0xffff) i++; // skip the low surrogate
    if (cp < 0x80) bytes.push(cp);
    else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  }
  return new Uint8Array(bytes);
}

// ---- network cameras (Axis VAPIX / ONVIF snapshot) ----

interface Credential {
  username: string;
  password: string;
}

async function resolveCredential(source: CaptureSource): Promise<Credential> {
  if (!source.credentialRef) {
    throw new Error(
      `「${source.name}」は認証が必要ですが認証情報が登録されていません（credentialRef未設定）。画像ソース設定でユーザー名とパスワードを登録してください`,
    );
  }
  let stored: string | null;
  try {
    stored = await loadCredential(source.credentialRef);
  } catch (e) {
    throw new Error(`認証情報を読み込めませんでした: ${String((e as Error)?.message ?? e)}`);
  }
  if (!stored) {
    throw new Error(`「${source.name}」の認証情報が端末に保存されていません。再登録してください`);
  }
  const sep = stored.indexOf(':');
  const username = source.username || (sep >= 0 ? stored.slice(0, sep) : '');
  const password = sep >= 0 ? stored.slice(sep + 1) : stored;
  if (!username) throw new Error(`「${source.name}」のユーザー名が未設定です`);
  return { username, password };
}

function snapshotUrl(source: CaptureSource): string {
  const raw = source.snapshotUrl?.trim() || source.uri?.trim();
  if (!raw) {
    throw new Error(`「${source.name}」に接続先URL（uri / snapshotUrl）が設定されていません`);
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  if (source.snapshotUrl?.trim()) return withScheme;
  // uri alone: a path that already names an image/CGI endpoint is used as-is;
  // a bare host/base gets the vendor default snapshot path.
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`「${source.name}」のURLが不正です: ${raw}`);
  }
  const path = url.pathname;
  if (/\.(jpe?g|png|bmp|gif|webp|cgi)$/i.test(path)) return withScheme;
  if (source.kind === 'axis-vapix') {
    url.pathname = `${path.replace(/\/$/, '')}/axis-cgi/jpg/image.cgi`;
    return url.toString();
  }
  // ONVIF snapshot URIs are device-specific; uri itself is the snapshot URI.
  return withScheme;
}

function parseAuthChallenge(header: string): { scheme: string; params: Record<string, string> } {
  const m = header.trim().match(/^(\S+)\s*([\s\S]*)$/);
  const scheme = (m?.[1] ?? '').toLowerCase();
  const params: Record<string, string> = {};
  const rest = m?.[2] ?? '';
  const re = /([a-zA-Z][\w-]*)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
  let hit: RegExpExecArray | null;
  while ((hit = re.exec(rest)) !== null) params[hit[1].toLowerCase()] = hit[2] ?? hit[3] ?? '';
  return { scheme, params };
}

function basicHeader(cred: Credential): string {
  return `Basic ${bytesToBase64(utf8Bytes(`${cred.username}:${cred.password}`))}`;
}

function digestHeader(
  cred: Credential,
  params: Record<string, string>,
  method: string,
  requestUri: string,
): string {
  const realm = params.realm ?? '';
  const nonce = params.nonce ?? '';
  if (!nonce) throw new Error('Digest認証のnonceがサーバー応答にありません');
  const algorithm = (params.algorithm ?? 'MD5').toUpperCase();
  if (algorithm !== 'MD5' && algorithm !== 'MD5-SESS') {
    throw new Error(`未対応のDigestアルゴリズムです: ${params.algorithm}（MD5のみ対応）`);
  }
  const qop = (params.qop ?? '')
    .split(',')
    .map((v) => v.trim())
    .includes('auth')
    ? 'auth'
    : undefined;
  if (params.qop && !qop) throw new Error(`未対応のDigest qopです: ${params.qop}（authのみ対応）`);
  const cnonce = md5(`${Date.now()}-${Math.random()}`).slice(0, 16);
  const nc = '00000001';
  let ha1 = md5(`${cred.username}:${realm}:${cred.password}`);
  if (algorithm === 'MD5-SESS') ha1 = md5(`${ha1}:${nonce}:${cnonce}`);
  const ha2 = md5(`${method}:${requestUri}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);
  const parts = [
    `username="${cred.username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${requestUri}"`,
    `response="${response}"`,
  ];
  if (params.algorithm) parts.push(`algorithm=${params.algorithm}`);
  if (params.opaque) parts.push(`opaque="${params.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  return `Digest ${parts.join(', ')}`;
}

async function fetchWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  sourceName: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { method: 'GET', headers, signal: controller.signal });
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      throw new Error(`「${sourceName}」への接続がタイムアウトしました（${timeoutMs}ms）: ${url}`);
    }
    throw new Error(
      `「${sourceName}」に接続できませんでした: ${url} (${String((e as Error)?.message ?? e)})`,
    );
  } finally {
    clearTimeout(timer);
  }
}

function imageExtension(bytes: Uint8Array, contentType: string): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return 'png';
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  )
    return 'webp';
  const m = contentType.match(/^image\/(jpe?g|png|bmp|gif|webp)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : null;
}

async function captureNetwork(source: CaptureSource, opts?: CaptureOptions): Promise<FrameRef> {
  const url = snapshotUrl(source);
  const timeoutMs = opts?.timeoutMs ?? source.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const authMode = source.authMode ?? (source.credentialRef ? 'digest' : 'none');
  const headers: Record<string, string> = { Accept: 'image/jpeg, image/*' };
  let cred: Credential | null = null;
  if (authMode === 'basic') {
    cred = await resolveCredential(source);
    headers.Authorization = basicHeader(cred);
  }
  let res = await fetchWithTimeout(url, headers, timeoutMs, source.name);
  if (res.status === 401) {
    if (authMode === 'none') {
      throw new Error(`「${source.name}」が認証を要求しました（HTTP 401）。認証方式と認証情報を設定してください`);
    }
    const challenge = res.headers.get('www-authenticate') ?? '';
    const { scheme, params } = parseAuthChallenge(challenge);
    cred = cred ?? (await resolveCredential(source));
    const u = new URL(url);
    const requestUri = `${u.pathname}${u.search}`;
    if (scheme === 'digest') headers.Authorization = digestHeader(cred, params, 'GET', requestUri);
    else if (scheme === 'basic') headers.Authorization = basicHeader(cred);
    else {
      throw new Error(
        `「${source.name}」の認証方式に対応していません: ${scheme || challenge || '(WWW-Authenticateなし)'}（Basic/Digestのみ対応）`,
      );
    }
    res = await fetchWithTimeout(url, headers, timeoutMs, source.name);
    if (res.status === 401) {
      throw new Error(`「${source.name}」の認証に失敗しました（HTTP 401）。ユーザー名とパスワードを確認してください`);
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const snippet = body.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(
      `「${source.name}」から画像を取得できませんでした（HTTP ${res.status}）: ${url}${snippet ? ` - ${snippet}` : ''}`,
    );
  }
  const contentType = res.headers.get('content-type') ?? '';
  const bytes = new Uint8Array(await res.arrayBuffer());
  const ext = imageExtension(bytes, contentType);
  if (!ext || bytes.length === 0) {
    throw new Error(
      `「${source.name}」の応答が画像ではありません（Content-Type: ${contentType || '不明'}, ${bytes.length}バイト）: ${url}`,
    );
  }
  const dir = `${fs().cacheDirectory}captures/`;
  await fs().makeDirectoryAsync(dir, { intermediates: true }).catch(() => {});
  const dest = `${dir}${uid('frame')}.${ext}`;
  await fs().writeAsStringAsync(dest, bytesToBase64(bytes), { encoding: fs().EncodingType.Base64 });
  const { width, height } = await imageSize(dest);
  logDebug('info', 'capture', 'network_capture_ok', {
    source: source.name,
    kind: source.kind,
    width,
    height,
    bytes: bytes.length,
  });
  return await frame(source, dest, width, height);
}

// ---- image file / folder ----

function normalizeLocalUri(uri: string): string {
  const trimmed = uri.trim();
  if (trimmed.startsWith('/')) return `file://${trimmed}`;
  return trimmed;
}

async function captureImageFile(source: CaptureSource): Promise<FrameRef> {
  const rawUri = source.uri?.trim();
  if (!rawUri) throw new Error(`「${source.name}」に画像ファイル（uri）が設定されていません`);
  const uri = normalizeLocalUri(rawUri);
  if (/^(file|content):/i.test(uri)) {
    const info = await fs().getInfoAsync(uri).catch(() => null);
    if (!info?.exists) {
      // Fallback: copy unreadable Android/data file path via native helper into cache
      if (/^file:\/\//i.test(uri)) {
        try {
          const rawPath = uri.replace(/^file:\/\//i, '');
          const ext = (rawPath.split('?')[0].match(/\.([A-Za-z0-9]{1,5})$/)?.[1] || 'png').toLowerCase();
          const cacheDest = `${fs().cacheDirectory}src-input-${Date.now()}.${ext}`;
          copyFile(rawPath, cacheDest);
          const { width, height } = await imageSize(cacheDest);
          logDebug('info', 'capture', 'image_file_ok', { source: source.name, width, height, via: 'native-copy' });
          return await frame(source, cacheDest, width, height);
        } catch {
          // fall through to original error
        }
      }
      throw new Error(`画像ファイルが存在しません: ${uri}`);
    }
    if (info.isDirectory) throw new Error(`uriはフォルダです（画像ファイルを指定してください）: ${uri}`);
  }
  const { width, height } = await imageSize(uri);
  logDebug('info', 'capture', 'image_file_ok', { source: source.name, width, height });
  return await frame(source, uri, width, height);
}

function joinUri(base: string, name: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(name)) return name; // SAF returns full URIs
  return `${base.replace(/\/?$/, '/')}${name}`;
}

function baseName(path: string): string {
  const clean = path.split('?')[0].replace(/\/$/, '');
  const last = clean.slice(clean.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

async function listFolderEntries(source: CaptureSource): Promise<FolderEntry[]> {
  const rawUri = source.uri?.trim();
  if (!rawUri) throw new Error(`「${source.name}」にフォルダ（uri）が設定されていません`);
  const uri = normalizeLocalUri(rawUri);
  const allowed = new Set(
    (source.fileExtensions?.length ? source.fileExtensions : DEFAULT_EXTENSIONS).map((e) =>
      e.replace(/^\./, '').toLowerCase(),
    ),
  );
  let names: string[];
  try {
    names = await fs().readDirectoryAsync(uri);
  } catch (e) {
    if (/^file:\/\//i.test(uri)) {
      try {
        names = listDir(uri.replace(/^file:\/\//i, ''));
      } catch {
        throw new Error(
          `フォルダを読み取れませんでした: ${uri} (${String((e as Error)?.message ?? e)})。フォルダの選択とアクセス許可を確認してください`,
        );
      }
    } else {
      throw new Error(
        `フォルダを読み取れませんでした: ${uri} (${String((e as Error)?.message ?? e)})。フォルダの選択とアクセス許可を確認してください`,
      );
    }
  }
  const entries: FolderEntry[] = [];
  for (const name of names) {
    const path = joinUri(uri, name);
    if (!allowed.has(extensionOf(path))) continue;
    const info = await fs().getInfoAsync(path).catch(() => null);
    if (!info?.exists || info.isDirectory) {
      if (/^file:\/\//i.test(path)) {
        entries.push({ path, size: 0, modified: 0 });
      }
      continue;
    }
    entries.push({ path, size: Number(info.size ?? 0), modified: Number(info.modificationTime ?? 0) });
  }
  return entries;
}

async function captureFolder(source: CaptureSource, opts?: CaptureOptions): Promise<FrameRef> {
  const entries = await listFolderEntries(source);
  if (entries.length === 0) {
    throw new Error(`「${source.name}」のフォルダに画像ファイルがありません: ${source.uri}`);
  }
  const consumed = await loadConsumed(source.id);
  const cursor = new FolderCursor(source.folderOrder ?? 'name');
  // Seed the cursor with persisted consumed records (path+size+modified).
  const byKey = new Map(entries.map((e) => [`${e.path}\0${e.size}\0${e.modified}`, e]));
  for (const c of consumed) {
    const hit = byKey.get(`${c.path}\0${c.size}\0${c.modified}`);
    if (hit) cursor.next([hit]);
  }
  if (opts?.beginSession && !opts?.simulation) {
    const before = cursor.remaining(entries);
    cursor.beginSession(entries);
    if (before === 0 && cursor.remaining(entries) > 0) await resetConsumed(source.id);
  }
  const entry = cursor.next(entries);
  if (!entry) {
    throw new Error(
      `「${source.name}」のフォルダの画像は全て読み込み済みです（${entries.length}件）。処理済みリストをリセットするか、新しい画像を追加してください`,
    );
  }
  let size: { width: number; height: number };
  try {
    size = await imageSize(entry.path);
  } catch (e) {
    // Mark the unreadable file consumed so the next capture moves past it
    // instead of failing on the same file forever. Not in simulation:
    // peeking must not change the consumed list.
    if (!opts?.simulation) await markConsumed(source.id, entry);
    throw e;
  }
  let finalUri = entry.path;
  if (!opts?.simulation && source.moveAfterReadUri?.trim()) {
    const destDir = source.moveAfterReadUri.trim();
    await fs().makeDirectoryAsync(destDir, { intermediates: true }).catch(() => {});
    let dest = joinUri(destDir, baseName(entry.path));
    const existing = await fs().getInfoAsync(dest).catch(() => null);
    if (existing?.exists) {
      const name = baseName(entry.path);
      const dot = name.lastIndexOf('.');
      const stem = dot >= 0 ? name.slice(0, dot) : name;
      const ext = dot >= 0 ? name.slice(dot) : '';
      dest = joinUri(destDir, `${stem}-${uid('moved')}${ext}`);
    }
    try {
      await fs().moveAsync({ from: entry.path, to: dest });
    } catch (e) {
      throw new Error(
        `読み込み後の移動に失敗しました: ${entry.path} -> ${dest} (${String((e as Error)?.message ?? e)})`,
      );
    }
    finalUri = dest;
  }
  if (!opts?.simulation) await markConsumed(source.id, entry);
  logDebug('info', 'capture', 'folder_capture_ok', {
    source: source.name,
    file: baseName(entry.path),
    width: size.width,
    height: size.height,
    remaining: cursor.remaining(entries),
    moved: finalUri !== entry.path,
  });
  return await frame(source, finalUri, size.width, size.height);
}

/** Explicitly clear a folder source's consumed records (manual reset). */
export async function resetFolderConsumed(source: CaptureSource): Promise<void> {
  await resetConsumed(source.id);
}

export async function captureFromSource(
  source: CaptureSource,
  opts?: CaptureOptions,
): Promise<FrameRef> {
  try {
    switch (source.kind) {
      case 'axis-vapix':
      case 'onvif':
        if (opts?.simulation) throw new Error(`シミュレーションではネットワークカメラ「${source.name}」へ接続しません。保存画像か画像ファイル／フォルダ撮像条件を使ってください`);
        return await captureNetwork(source, opts);
      case 'image-file':
        return await captureImageFile(source);
      case 'folder':
        return await captureFolder(source, opts);
      case 'phone-front':
      case 'phone-back':
      case 'usb-uvc':
        throw new Error(
          `「${source.name}」（${source.kind}）はカメラパネル経由で撮像してください。captureFromSourceでは扱いません`,
        );
      default:
        throw new Error(`未対応の画像ソース種別です: ${String((source as ImageSource).kind)}`);
    }
  } catch (e) {
    logDebug('warn', 'capture', 'capture_failed', {
      source: source.name,
      kind: source.kind,
      error: e,
    });
    throw e;
  }
}
