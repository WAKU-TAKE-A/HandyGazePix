// Image dimensions/channel count from the file header only.
//
// Why: react-native-fast-opencv's toJSValue(mat) JPEG-encodes the whole
// frame and returns it as a base64 string just to expose cols/rows/type
// (verified in its C++ convertToJSI). Calling it per inspection block
// on a full-resolution capture was a large, invisible cost between
// shutter press and result (2026-12-25). The header of the JPEG/PNG we
// already hold as base64 carries the same facts; parse that instead
// and fall back to toJSValue only when the header is unrecognized.

export interface ImageHeader {
  width: number;
  height: number;
  /** 1 = grayscale, 3 = color (alpha ignored, matching base64ToMat). */
  channels: 1 | 3;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_VALUE = new Map([...B64].map((c, i) => [c, i]));

/** Decode only the first maxBytes of a base64 string (header region). */
export function decodeBase64Prefix(base64: string, maxBytes = 262144): Uint8Array {
  const chars = Math.min(base64.length, Math.ceil(maxBytes / 3) * 4);
  const out = new Uint8Array(Math.floor(chars / 4) * 3);
  let o = 0;
  for (let i = 0; i + 4 <= chars; i += 4) {
    const a = B64_VALUE.get(base64[i]) ?? 0;
    const b = B64_VALUE.get(base64[i + 1]) ?? 0;
    const c = B64_VALUE.get(base64[i + 2]) ?? 0;
    const d = B64_VALUE.get(base64[i + 3]) ?? 0;
    out[o++] = (a << 2) | (b >> 4);
    out[o++] = ((b & 15) << 4) | (c >> 2);
    out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
}

function parseJpeg(bytes: Uint8Array): ImageHeader | null {
  // Walk marker segments until a Start-Of-Frame (SOF0/1/2, not DHT/JPG/DAC).
  let i = 2; // skip SOI
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    let marker = bytes[i + 1];
    while (marker === 0xff && i + 2 < bytes.length) {
      i += 1;
      marker = bytes[i + 1];
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    if (length < 2) return null;
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (i + 2 + length > bytes.length || length < 8) return null;
      const height = (bytes[i + 5] << 8) | bytes[i + 6];
      const width = (bytes[i + 7] << 8) | bytes[i + 8];
      const components = bytes[i + 9];
      if (width <= 0 || height <= 0) return null;
      return { width, height, channels: components === 1 ? 1 : 3 };
    }
    if (marker === 0xda) return null; // SOS before SOF: malformed
    i += 2 + length;
  }
  return null;
}

function parsePng(bytes: Uint8Array): ImageHeader | null {
  // IHDR is the first chunk: width/height BE u32 at 16/20, bit depth 24,
  // color type 25 (0=gray, 2=RGB, 3=palette, 4=gray+alpha, 6=RGBA).
  if (bytes.length < 26) return null;
  const u32 = (o: number) =>
    ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  const width = u32(16);
  const height = u32(20);
  const colorType = bytes[25];
  if (width <= 0 || height <= 0) return null;
  return { width, height, channels: colorType === 0 || colorType === 4 ? 1 : 3 };
}

/** Header facts from raw bytes, or null when unrecognized/truncated. */
export function parseImageHeader(bytes: Uint8Array): ImageHeader | null {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) return parseJpeg(bytes);
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return parsePng(bytes);
  }
  return null;
}

/** Header facts from a base64 image string (decodes the prefix only). */
export function imageHeaderFromBase64(base64: string): ImageHeader | null {
  return parseImageHeader(decodeBase64Prefix(base64));
}
