import { useEffect, useState, useSyncExternalStore } from 'react';

// ---------- types shared with the engine ----------

export type Scope = { kind: 'computer' } | { kind: 'folder'; path: string };
export type Tone = 'info' | 'look' | 'learn' | 'think' | 'move' | 'keep' | 'unsure' | 'warn' | 'done';
export type Stage = 'prepare' | 'look' | 'learn' | 'check' | 'done';

export interface StoryLine {
  id: number;
  at: number;
  tone: Tone;
  text: string;
  detail?: string;
}

export interface SortState {
  state: 'idle' | 'running' | 'done' | 'stopped' | 'error' | 'needs-access';
  scope: Scope | null;
  stage: Stage | null;
  checked: number;
  total: number;
  found: { files: number; folders: number } | null;
  downloadPct: number | null;
  planId: number | null;
  blocked: string[];
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface Recommendation {
  id: number;
  name: string;
  kind: string;
  ext: string;
  size: number;
  from: string[];
  to: string[];
  newName: string | null;
  newFolder: boolean;
  reason: string;
  confidence: number;
  status: 'proposed' | 'approved' | 'rejected' | 'applied' | 'failed' | 'undone' | 'stale';
  batchId: number | null;
  error: string | null;
  path: string;
}

export interface Results {
  planId: number;
  scope: Scope | null;
  checked: number;
  found: { files: number; folders: number } | null;
  unsure: Array<{ name: string; from: string[] }>;
  recommendations: Recommendation[];
}

// ---------- HTTP ----------

async function call<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error || r.statusText);
  return data as T;
}

export const api = {
  get: <T,>(url: string) => call<T>('GET', url),
  post: <T,>(url: string, body?: unknown) => call<T>('POST', url, body ?? {}),
};

// ---------- live sort state (one shared stream) ----------

interface Live {
  connected: boolean;
  loaded: boolean;
  state: SortState | null;
  story: StoryLine[];
  last: { planId: number; waiting: number; scope: Scope | null } | null;
}

let live: Live = { connected: false, loaded: false, state: null, story: [], last: null };
const listeners = new Set<() => void>();
const publish = (patch: Partial<Live>) => {
  live = { ...live, ...patch };
  listeners.forEach((l) => l());
};

let source: EventSource | null = null;
async function load() {
  try {
    const s = await api.get<{ state: SortState; story: StoryLine[]; last: Live['last'] }>('/api/sort');
    publish({ state: s.state, story: s.story, last: s.last, loaded: true });
  } catch {
    // engine still starting; the stream's reconnect will retry
  }
}

function connect() {
  if (source) return;
  source = new EventSource('/api/events');
  source.onopen = () => {
    publish({ connected: true });
    void load();
  };
  source.onerror = () => publish({ connected: false });
  source.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'sort') publish({ state: e.state });
    else if (e.type === 'story') {
      if (live.story.some((l) => l.id === e.line.id)) return;
      publish({ story: e.line.id === 1 ? [e.line] : [...live.story, e.line].slice(-400) });
    }
  };
}

function subscribe(l: () => void) {
  connect();
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useLive(): Live {
  return useSyncExternalStore(subscribe, () => live);
}

export function refreshLive() {
  return load();
}

/** Optimistically show "running" right after Go, before the engine's first event arrives. */
export function markStarting(scope: Scope) {
  publish({
    story: [],
    state: {
      state: 'running', scope, stage: 'prepare', checked: 0, total: 0, found: null, downloadPct: null,
      planId: null, blocked: [], error: null, startedAt: Date.now(), finishedAt: null,
    },
  });
}

/** The current time, re-rendering every `ms` while `active`. */
export function useNow(ms = 1000, active = true): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms, active]);
  return now;
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
