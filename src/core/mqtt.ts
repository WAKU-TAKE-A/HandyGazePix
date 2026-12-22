// Minimal MQTT 3.1.1 publish-only packet builders.
//
// Why not the `mqtt` package for mqtt:// URLs: its react-native entry
// point is the browser build (package.json exports["."].react-native =
// dist/mqtt.esm.js), whose transports are WebSocket only (ws/wss).
// A mqtt:// URL therefore has no raw-TCP transport there and the
// client retries forever instead of connecting (device test COMM04
// timed out). Raw TCP is available via react-native-tcp-socket, which
// the tcp communication block already uses successfully, so the
// publish path is implemented directly on top of it. ws:// / wss://
// URLs still go through the `mqtt` package (see platform/external.ts).
//
// Scope: CONNECT (clean session, optional username/password),
// CONNACK check, one QoS 0 PUBLISH, DISCONNECT. No subscribe, no
// QoS 1/2, no TLS (mqtts:// is rejected by the caller, not faked).

const utf8 = (s: string) => new TextEncoder().encode(s);

function remainingLength(length: number): number[] {
  const bytes: number[] = [];
  let value = length;
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value > 0) byte |= 0x80;
    bytes.push(byte);
  } while (value > 0);
  return bytes;
}

function lengthPrefixed(bytes: Uint8Array): number[] {
  if (bytes.length > 0xffff) throw new Error('MQTT文字列が長すぎます（65535バイト上限）');
  return [(bytes.length >> 8) & 0xff, bytes.length & 0xff, ...bytes];
}

function packet(typeAndFlags: number, body: number[]): Uint8Array {
  return new Uint8Array([typeAndFlags, ...remainingLength(body.length), ...body]);
}

export function buildMqttConnect(clientId: string, username?: string, password?: string): Uint8Array {
  // Connect flags: clean session always; username/password bits only
  // when present (password without username is not allowed by spec).
  let flags = 0x02;
  if (username) flags |= 0x80;
  if (username && password) flags |= 0x40;
  const body = [
    ...lengthPrefixed(utf8('MQTT')),
    4, // protocol level 3.1.1
    flags,
    0, 60, // keep alive 60s
    ...lengthPrefixed(utf8(clientId)),
  ];
  if (username) body.push(...lengthPrefixed(utf8(username)));
  if (username && password) body.push(...lengthPrefixed(utf8(password)));
  return packet(0x10, body);
}

export function buildMqttPublish(topic: string, payload: Uint8Array): Uint8Array {
  if (!topic) throw new Error('MQTTトピックが空です');
  if (topic.includes('+') || topic.includes('#')) {
    throw new Error(`MQTTトピックにワイルドカードは使えません: ${topic}`);
  }
  // QoS 0, no retain: fixed header 0x30, no packet identifier.
  return packet(0x30, [...lengthPrefixed(utf8(topic)), ...payload]);
}

export function buildMqttDisconnect(): Uint8Array {
  return new Uint8Array([0xe0, 0x00]);
}

const CONNACK_ERRORS: Record<number, string> = {
  1: 'プロトコルバージョンが受け付けられませんでした',
  2: 'クライアントIDが拒否されました',
  3: 'サーバーが利用できません',
  4: 'ユーザー名またはパスワードが違います',
  5: '接続が許可されていません',
};

/**
 * Inspect bytes received so far. Returns 'incomplete' when more bytes
 * are needed, 'ok' on an accepted CONNACK, and throws on a refusal or
 * on a packet that is not a CONNACK.
 */
export function parseMqttConnack(bytes: Uint8Array): 'incomplete' | 'ok' {
  if (bytes.length < 2) return 'incomplete';
  if ((bytes[0] >> 4) !== 2) {
    throw new Error(`MQTT CONNACKではない応答を受けました（packet type ${bytes[0] >> 4}）`);
  }
  // Remaining length (variable byte integer) then 2 body bytes:
  // session-present flags + return code.
  let multiplier = 1;
  let length = 0;
  let index = 1;
  for (;;) {
    if (index >= bytes.length) return 'incomplete';
    const byte = bytes[index++];
    length += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) break;
    multiplier *= 128;
    if (multiplier > 128 * 128 * 128) throw new Error('MQTT応答の長さフィールドが不正です');
  }
  if (bytes.length < index + length) return 'incomplete';
  if (length < 2) throw new Error('MQTT CONNACKが短すぎます');
  const returnCode = bytes[index + 1];
  if (returnCode !== 0) {
    throw new Error(`MQTT接続が拒否されました（code ${returnCode}: ${CONNACK_ERRORS[returnCode] ?? '不明'}）`);
  }
  return 'ok';
}
