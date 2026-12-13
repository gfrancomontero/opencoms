import { useEffect, useState, useSyncExternalStore } from 'react';

export interface Progress {
  job: string;
  phase: string;
  current: number;
  total: number;
  message: string;
  done?: boolean;
  error?: string;
}

export interface RootAccess {
  path: string;
  role: 'inbox' | 'library';
  exists: boolean;
  readable: boolean;
  error?: string;
}

export interface RootConfig {
  path: string;
  role: 'inbox' | 'library';
  enabled: boolean;
}

export interface Settings {
  chatModel: string;
  embedModel: string;
  roots: RootConfig[];
  toSortFolder: string;
  watchEnabled: boolean;
  autoApply: boolean;
  filingRulesAuto: boolean;
  firstRunComplete: boolean;
}

export interface Status {
  ollama: {
    running: boolean;
    version: string | null;
    builtIn: boolean;
    chatModel: { name: string; installed: boolean };
    embedModel: { name: string; installed: boolean };
  };
  helper: boolean;
  access: { fullDiskAccess: boolean; roots: RootAccess[]; blocked: string[]; waiting: string[] };
  counts: { inbox: number; libraryFiles: number; libraryFolders: number };
  profileReady: boolean;
  watching: boolean;
  pending: { cleanup: number; restructure: number; watch: number };
  jobs: Progress[];
  settings: Settings;
}

export type OpStatus = 'proposed' | 'approved' | 'rejected' | 'applied' | 'failed' | 'undone' | 'stale';

export interface Op {
  id: number;
  plan_id: number;
  type: 'move' | 'merge' | 'flatten' | 'trash' | 'rmdir';
  source: string;
  dest: string | null;
  new_name: string | null;
  reason: string | null;
  confidence: number;
  status: OpStatus;
  error: string | null;
  sourceLabel: string;
  destLabel: string | null;
  meta: {
    kind?: string;
    name?: string;
    ext?: string;
    size?: number;
    excerpt?: string;
    whereFrom?: string;
    duplicateOf?: string[];
    candidates?: Array<{ path: string; label: string; score: number }>;
    newFolder?: boolean;
    rule?: string;
    children?: string[];
    category?: string;
    originalDest?: string;
  };
}

export interface Plan {
  id: number;
  kind: 'cleanup' | 'restructure' | 'watch';
  created_at: string;
  status: string;
  summary: string | null;
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data as T;
}

export const api = {
  get: <T,>(url: string) => call<T>('GET', url),
  post: <T,>(url: string, body: unknown = {}) => call<T>('POST', url, body),
};

// ---- live events (one EventSource for the whole app) ----

type Listener = () => void;
const listeners = new Set<Listener>();
let jobs: Record<string, Progress> = {};
let logs: Array<{ level: string; message: string; at: number }> = [];
let tick = 0;
let source: EventSource | null = null;

function notify() {
  tick++;
  for (const l of listeners) l();
}

function connect() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onmessage = (ev) => {
    const e = JSON.parse(ev.data);
    if (e.type === 'progress') {
      jobs = { ...jobs, [e.job]: e };
      notify();
    } else if (e.type === 'log') {
      logs = [...logs.slice(-299), e];
      notify();
    } else if (e.type === 'changed' || e.type === 'suggestions') {
      notify();
    }
  };
  source.onerror = () => {
    source?.close();
    source = null;
    setTimeout(connect, 2000);
  };
}

/** Fill in jobs that were already running before this window connected. */
export function seedJobs(list: Progress[]) {
  let changed = false;
  for (const p of list) {
    if (!jobs[p.job]) {
      jobs = { ...jobs, [p.job]: p };
      changed = true;
    }
  }
  if (changed) notify();
}

function subscribe(l: Listener) {
  connect();
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Re-renders whenever any server event arrives. */
export function useLive() {
  useSyncExternalStore(subscribe, () => tick);
  return { jobs, logs };
}

/** The progress of one job; `finished` flips each time it completes so views can reload. */
export function useJob(job: string) {
  const { jobs } = useLive();
  const p = jobs[job];
  const running = !!p && !p.done;
  return { progress: p, running, finishedKey: p?.done ? `${job}:${p.message}` : '' };
}

export function useData<T>(url: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true;
    api
      .get<T>(url)
      .then((d) => live && (setData(d), setError(null)))
      .catch((e) => live && setError(e.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, n, ...deps]);
  return { data, error, reload: () => setN((x) => x + 1), setData };
}

export function pct(p?: Progress) {
  if (!p || !p.total) return null;
  return Math.max(0, Math.min(100, Math.round((p.current / p.total) * 100)));
}
