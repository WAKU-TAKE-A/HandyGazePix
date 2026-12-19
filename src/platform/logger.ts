import { AppState, Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';
import {
  debugLogFileName,
  debugRecordBytes,
  formatDebugRecord,
  formatLocalIso,
  normalizeDebugLogConfig,
  shouldRotateDebugLog,
  type DebugLogConfig,
  type DebugLogLevel,
} from '../core/debugLog';

// Synchronous file appends on purpose: a breadcrumb written just before a risky
// native-module load must be on disk before that load can crash the process.
// Limits default to 200 KiB per file x 50 generations and are configurable in
// system settings; the last applied config persists in logs/config.json so
// boot logging already uses it. See core/debugLog.ts.

const sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let lastLoggerError: string | null = null;
let config: DebugLogConfig = normalizeDebugLogConfig(null);
let writingConsole = false;

interface SessionMarker {
  sessionId: string;
  startedAt: string;
  cleanExit: boolean;
  lastBreadcrumb?: string;
  lastBreadcrumbAt?: string;
}

let previousSession: SessionMarker | null = null;
let marker: SessionMarker = { sessionId, startedAt: formatLocalIso(new Date()), cleanExit: false };

function logDir(): Directory {
  return new Directory(Paths.document, 'vision-inspection', 'logs');
}

function logFile(generation: number): File {
  return new File(logDir(), debugLogFileName(generation));
}

function markerFile(): File {
  return new File(logDir(), 'session.json');
}

function ensureDir(): void {
  const dir = logDir();
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
}

function writeMarker(): void {
  try {
    ensureDir();
    const f = markerFile();
    if (!f.exists) f.create();
    f.write(JSON.stringify(marker));
  } catch (e) {
    lastLoggerError = e instanceof Error ? e.message : String(e);
  }
}

function configFile(): File {
  return new File(logDir(), 'config.json');
}

function pruneGenerations(): void {
  // Remove files beyond the configured generation count (scan a bit further
  // to also clean up after a previously larger setting).
  for (let gen = config.generations; gen < config.generations + 50; gen++) {
    const f = logFile(gen);
    if (f.exists) f.delete();
  }
}

export function setDebugLogConfig(input: Partial<DebugLogConfig>): DebugLogConfig {
  config = normalizeDebugLogConfig({ ...config, ...input });
  try {
    ensureDir();
    const f = configFile();
    if (!f.exists) f.create();
    f.write(JSON.stringify(config));
    pruneGenerations();
  } catch (e) {
    lastLoggerError = e instanceof Error ? e.message : String(e);
  }
  logDebug('info', 'boot', 'debug_log_config', { ...config });
  return config;
}

export function getDebugLogConfig(): DebugLogConfig {
  return { ...config };
}

function rotate(): void {
  const oldest = logFile(config.generations - 1);
  if (oldest.exists) oldest.delete();
  for (let gen = config.generations - 2; gen >= 0; gen--) {
    const src = logFile(gen);
    if (src.exists) src.move(logFile(gen + 1));
  }
}

function appendLine(line: string): void {
  ensureDir();
  const current = logFile(0);
  const size = current.exists ? current.size : 0;
  if (shouldRotateDebugLog(size, debugRecordBytes(line), config.maxFileBytes)) rotate();
  const target = logFile(0);
  if (!target.exists) target.create();
  target.write(line, { append: true });
}

export function logDebug(level: DebugLogLevel, category: string, message: string, data?: unknown): void {
  try {
    appendLine(formatDebugRecord({ ts: formatLocalIso(new Date()), session: sessionId, level, category, message, data }));
  } catch (e) {
    lastLoggerError = e instanceof Error ? e.message : String(e);
  }
}

// Record the intent before a risky operation so a native crash still leaves a trace.
export function breadcrumb(category: string, message: string, data?: unknown): void {
  marker = { ...marker, lastBreadcrumb: `${category}: ${message}`, lastBreadcrumbAt: formatLocalIso(new Date()) };
  writeMarker();
  logDebug('info', category, message, data);
}

export interface LoggerInfo {
  sessionId: string;
  previousCrashed: boolean;
  previousSession: SessionMarker | null;
  lastLoggerError: string | null;
  maxFileBytes: number;
  generations: number;
  files: { name: string; size: number; uri: string }[];
}

export function getLoggerInfo(): LoggerInfo {
  const files: LoggerInfo['files'] = [];
  try {
    for (let gen = 0; gen < config.generations; gen++) {
      const f = logFile(gen);
      if (f.exists) files.push({ name: debugLogFileName(gen), size: f.size, uri: f.uri });
    }
  } catch {
    // listing is best-effort
  }
  return {
    sessionId,
    previousCrashed: Boolean(previousSession && !previousSession.cleanExit),
    previousSession,
    lastLoggerError,
    maxFileBytes: config.maxFileBytes,
    generations: config.generations,
    files,
  };
}

// Latest maxChars for display. Read newest generation first and stop once
// enough text is collected: with 200 KiB x 50 files, reading every file just
// to keep an 8,000-character tail loads up to ~10 MB and can freeze the UI.
// Range search (readDebugLogRange) still scans all files, as specified.
export function readDebugLogText(maxChars = 60000): string {
  const parts: string[] = [];
  let collected = 0;
  let error: string | null = null;
  try {
    // collected counts a separator per part; joined length is collected - 1,
    // so stop only once that reaches maxChars (exact tail, separator included).
    for (let gen = 0; gen < config.generations && collected <= maxChars; gen++) {
      const f = logFile(gen);
      if (!f.exists) continue;
      const part = `===== ${debugLogFileName(gen)} =====\n${f.textSync()}`;
      parts.push(part);
      collected += part.length + 1;
    }
  } catch (e) {
    error = `[log read error] ${e instanceof Error ? e.message : String(e)}`;
  }
  // Restore chronological order (oldest first) before taking the tail.
  const text = [...parts.reverse(), ...(error ? [error] : [])].join('\n');
  return text.length > maxChars ? text.slice(text.length - maxChars) : text;
}

export function clearDebugLogs(): void {
  try {
    for (let gen = 0; gen < config.generations; gen++) {
      const f = logFile(gen);
      if (f.exists) f.delete();
    }
  } catch (e) {
    lastLoggerError = e instanceof Error ? e.message : String(e);
  }
  logDebug('info', 'boot', 'debug logs cleared');
}

function initLogger(): void {
  try {
    ensureDir();
    const cf = configFile();
    if (cf.exists) {
      try {
        config = normalizeDebugLogConfig(JSON.parse(cf.textSync()));
      } catch {
        config = normalizeDebugLogConfig(null);
      }
    }
    pruneGenerations();
    const mf = markerFile();
    if (mf.exists) {
      try {
        previousSession = JSON.parse(mf.textSync()) as SessionMarker;
      } catch {
        previousSession = null;
      }
    }
  } catch (e) {
    lastLoggerError = e instanceof Error ? e.message : String(e);
  }
  writeMarker();
  logDebug('info', 'boot', 'js_entry', {
    platform: Platform.OS,
    osVersion: Platform.Version,
    previousCrashed: Boolean(previousSession && !previousSession.cleanExit),
    previousSession,
    debugLogConfig: config,
  });

  const levels: [keyof Console, DebugLogLevel][] = [
    ['log', 'debug'],
    ['info', 'info'],
    ['warn', 'warn'],
    ['error', 'error'],
  ];
  for (const [method, level] of levels) {
    const original = (console[method] as (...args: unknown[]) => void).bind(console);
    (console as any)[method] = (...args: unknown[]) => {
      original(...args);
      if (writingConsole) return;
      writingConsole = true;
      try {
        logDebug(level, 'console', args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '));
      } finally {
        writingConsole = false;
      }
    };
  }

  const errorUtils = (globalThis as any).ErrorUtils;
  if (errorUtils?.setGlobalHandler) {
    const previousHandler = errorUtils.getGlobalHandler?.();
    errorUtils.setGlobalHandler((error: Error, isFatal?: boolean) => {
      logDebug('error', 'boot', 'uncaught_js_error', { isFatal: Boolean(isFatal), error });
      previousHandler?.(error, isFatal);
    });
  }
  (globalThis as any).onunhandledrejection = (event: any) => {
    logDebug('error', 'boot', 'unhandled_rejection', { reason: event?.reason instanceof Error ? event.reason : String(event?.reason) });
  };

  AppState.addEventListener('change', (state) => {
    // Backgrounding counts as a clean exit for crash detection; returning re-arms it.
    marker = { ...marker, cleanExit: state !== 'active' };
    writeMarker();
    logDebug('info', 'boot', `app_state_${state}`);
  });
}

initLogger();

// Filter JSON-lines debug log by timestamp range. Empty bound = open end.
// Bounds are compared as local ISO strings (YYYY-MM-DDTHH:MM:SS), so partial
// input like "2026-12-18 20:00" works after normalising the space.
export function readDebugLogRange(from?: string, to?: string): string {
  const norm = (v?: string) => (v?.trim() ? v.trim().replace(' ', 'T') : undefined);
  const f = norm(from); const t = norm(to);
  const lines: string[] = [];
  for (let gen = config.generations - 1; gen >= 0; gen--) {
    const file = logFile(gen);
    if (!file.exists) continue;
    for (const line of file.textSync().split('\n')) {
      if (!line.trim()) continue;
      const m = line.match(/"ts":"([^"]+)"/);
      const ts = m ? m[1] : '';
      if (f && ts < f) continue;
      if (t && ts >= t.replace(/(\d{2})$/, (m) => String(Number(m) + 1).padStart(2, '0'))) continue;
      lines.push(line);
    }
  }
  return lines.join('\n');
}
