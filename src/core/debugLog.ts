// Debug log policy: pure logic, unit-tested. Platform I/O lives in src/platform/logger.ts.
export const DEBUG_LOG_MAX_FILE_BYTES = 1024 * 1024; // default 1 MiB per file
export const DEBUG_LOG_GENERATIONS = 10; // default: app.log + app.1.log .. app.9.log (total <= 10 MiB)
export const DEBUG_LOG_MIN_FILE_BYTES = 64 * 1024;
export const DEBUG_LOG_MAX_FILE_BYTES_LIMIT = 16 * 1024 * 1024;
export const DEBUG_LOG_MAX_GENERATIONS = 50;

export interface DebugLogConfig {
  maxFileBytes: number;
  generations: number;
}

export function normalizeDebugLogConfig(input?: Partial<DebugLogConfig> | null): DebugLogConfig {
  const maxFileBytes = Math.round(Number(input?.maxFileBytes ?? DEBUG_LOG_MAX_FILE_BYTES));
  const generations = Math.round(Number(input?.generations ?? DEBUG_LOG_GENERATIONS));
  return {
    maxFileBytes: Number.isFinite(maxFileBytes)
      ? Math.min(DEBUG_LOG_MAX_FILE_BYTES_LIMIT, Math.max(DEBUG_LOG_MIN_FILE_BYTES, maxFileBytes))
      : DEBUG_LOG_MAX_FILE_BYTES,
    generations: Number.isFinite(generations)
      ? Math.min(DEBUG_LOG_MAX_GENERATIONS, Math.max(1, generations))
      : DEBUG_LOG_GENERATIONS,
  };
}
export const DEBUG_LOG_MAX_RECORD_BYTES = 8192; // per record, truncated beyond this

export type DebugLogLevel = 'debug' | 'info' | 'warn' | 'error';

export function debugLogFileName(generation: number): string {
  return generation <= 0 ? 'app.log' : `app.${generation}.log`;
}

export function shouldRotateDebugLog(currentSize: number, incomingBytes: number, maxBytes = DEBUG_LOG_MAX_FILE_BYTES): boolean {
  return currentSize > 0 && currentSize + incomingBytes > maxBytes;
}

const SENSITIVE_KEY = /pass(word)?|token|secret|credential|authorization|api[-_]?key/i;

export function redactForLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Error) return { name: value.name, message: value.message, stack: value.stack };
  if (typeof value !== 'object') return value;
  if (depth >= 4) return '[depth-limit]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redactForLog(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
    out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redactForLog(v, depth + 1);
  }
  return out;
}

function byteLength(s: string): number {
  // TextEncoder exists in Hermes and Node; fall back to a rough estimate.
  const enc = (globalThis as any).TextEncoder;
  return enc ? new enc().encode(s).length : s.length * 2;
}

export function truncateForLog(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (byteLength(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}...[truncated]`;
}

export interface DebugRecordInput {
  ts: string;
  session: string;
  level: DebugLogLevel;
  category: string;
  message: string;
  data?: unknown;
}

// One JSON object per line so the log stays machine-readable and grep-friendly.
export function formatDebugRecord(input: DebugRecordInput): string {
  const record: Record<string, unknown> = {
    ts: input.ts,
    session: input.session,
    level: input.level,
    category: input.category,
    message: truncateForLog(String(input.message), 2048),
  };
  if (input.data !== undefined) {
    let dataText: string;
    try {
      dataText = JSON.stringify(redactForLog(input.data));
    } catch {
      dataText = JSON.stringify(String(input.data));
    }
    if (dataText === undefined) record.data = null;
    else if (byteLength(dataText) > 4096) record.data = truncateForLog(dataText, 4096);
    else record.data = JSON.parse(dataText);
  }
  let line = JSON.stringify(record);
  if (byteLength(line) > DEBUG_LOG_MAX_RECORD_BYTES) {
    record.data = '[truncated]';
    record.message = truncateForLog(String(input.message), 1024);
    line = JSON.stringify(record);
  }
  return `${line}\n`;
}

export function debugRecordBytes(line: string): number {
  return byteLength(line);
}

// Local time with UTC offset, e.g. 2026-12-17T11:26:20.123+09:00.
// Log timestamps must read as the user's wall clock, not UTC.
export function formatLocalIso(date: Date): string {
  const p = (v: number, w = 2) => String(v).padStart(w, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return (
    `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}` +
    `T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}.${p(date.getMilliseconds(), 3)}` +
    `${sign}${p(Math.floor(abs / 60))}:${p(abs % 60)}`
  );
}
