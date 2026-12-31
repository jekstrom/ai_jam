/**
 * Ring buffer of recent logs and errors, installed in dev builds so automation
 * can read them through the dev bridge (logs.recent).
 */
export type LogLevel = 'debug' | 'log' | 'info' | 'warn' | 'error';
export type LogSource = 'console' | 'window' | 'rejection' | 'hmr';

export interface LogEntry {
  seq: number;
  time: string;
  level: LogLevel;
  source: LogSource;
  message: string;
}

function formatArg(a: unknown): string {
  if (typeof a === 'string') return a;
  if (a instanceof Error) return `${a.name}: ${a.message}${a.stack ? '\n' + a.stack : ''}`;
  try {
    return JSON.stringify(a) ?? String(a);
  } catch {
    return String(a);
  }
}

export class LogBuffer {
  private entries: LogEntry[] = [];
  private seq = 0;
  private dropped = 0;
  readonly limit: number;

  constructor(limit = 500) {
    this.limit = limit;
  }

  push(level: LogLevel, source: LogSource, args: unknown[]): void {
    this.seq += 1;
    this.entries.push({
      seq: this.seq,
      time: new Date().toISOString(),
      level,
      source,
      message: args.map(formatArg).join(' ').slice(0, 4000),
    });
    if (this.entries.length > this.limit) {
      this.entries.shift();
      this.dropped += 1;
    }
  }

  recent(opts: { limit?: number; level?: LogLevel; sinceSeq?: number } = {}): { entries: LogEntry[]; latestSeq: number; dropped: number } {
    let list = this.entries;
    if (opts.sinceSeq !== undefined) list = list.filter((e) => e.seq > opts.sinceSeq!);
    if (opts.level) list = list.filter((e) => e.level === opts.level);
    const limit = opts.limit ?? 100;
    return { entries: list.slice(-limit), latestSeq: this.seq, dropped: this.dropped };
  }
}

let installed: LogBuffer | null = null;

/** Installs console/error capture once per page (survives HMR via the module instance on globalThis). */
export function installLogCapture(): LogBuffer {
  const g = globalThis as unknown as { [k: symbol]: LogBuffer | undefined };
  const key = Symbol.for('aijam.devloop.logBuffer');
  if (g[key]) {
    installed = g[key]!;
    return installed;
  }
  const buffer = new LogBuffer();
  g[key] = buffer;
  installed = buffer;
  if (typeof console !== 'undefined') {
    for (const level of ['debug', 'log', 'info', 'warn', 'error'] as const) {
      const original = console[level].bind(console);
      console[level] = (...args: unknown[]) => {
        buffer.push(level, 'console', args);
        original(...args);
      };
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('error', (e) => buffer.push('error', 'window', [e.error ?? e.message]));
    window.addEventListener('unhandledrejection', (e) => buffer.push('error', 'rejection', [e.reason]));
  }
  return buffer;
}

export function getLogBuffer(): LogBuffer {
  return installed ?? installLogCapture();
}
