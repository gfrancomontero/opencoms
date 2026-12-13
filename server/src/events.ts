import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { log, onLog } from './logger.ts';

/** Server-sent events to the UI: progress of long jobs and log lines. */
export const bus = new EventEmitter();
bus.setMaxListeners(100);

export interface Progress {
  job: string; // scan | profile | cleanup | restructure | apply | undo | pull | watch
  phase: string;
  current: number;
  total: number;
  message: string;
  done?: boolean;
  error?: string;
}

const lastProgress = new Map<string, Progress>();

export function progress(p: Progress): void {
  lastProgress.set(p.job, p);
  bus.emit('event', { type: 'progress', ...p });
  if (p.error) log.error(p.message);
  else if (p.phase !== 'tick') log.info(p.message);
}

export function snapshot(): Progress[] {
  return [...lastProgress.values()];
}

export function emit(type: string, data: Record<string, unknown> = {}): void {
  bus.emit('event', { type, ...data });
}

onLog((level, message) => bus.emit('event', { type: 'log', level, message, at: Date.now() }));

/** Only one long job of each kind at a time. */
const running = new Set<string>();
export async function exclusive<T>(job: string, fn: () => Promise<T>): Promise<T> {
  if (running.has(job)) throw new Error(`A ${job} is already running.`);
  running.add(job);
  // Keep the Mac from idling to sleep while the model works (released when the job ends).
  const awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
  awake.on('error', () => {});
  try {
    return await fn();
  } catch (e: any) {
    progress({ job, phase: 'error', current: 0, total: 0, message: e?.message || String(e), done: true, error: e?.message });
    throw e;
  } finally {
    awake.kill();
    running.delete(job);
    cancelled.delete(job);
  }
}

export function isRunning(job: string): boolean {
  return running.has(job);
}

/** Ask a running job to stop after the item it is working on. */
const cancelled = new Set<string>();
export function cancel(job: string): void {
  if (running.has(job)) cancelled.add(job);
}
export function isCancelled(job: string): boolean {
  return cancelled.has(job);
}
