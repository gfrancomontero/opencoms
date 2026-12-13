import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const HOME = os.homedir();
// Where a Mac app keeps its data (and where the App Store sandbox will put it later).
export const DATA_DIR = process.env.OPENCOMS_DATA_DIR || path.join(HOME, 'Library', 'Application Support', 'OpenComs');
export const DB_PATH = path.join(DATA_DIR, 'organizer.sqlite');
export const SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
export const LOG_DIR = path.join(DATA_DIR, 'logs');

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..');

/** Built web UI. The Mac app passes its bundled copy; dev uses web/dist. */
export const WEB_DIR = process.env.OPENCOMS_WEB_DIR || path.join(REPO_ROOT, 'web', 'dist');

/** The Swift helper (PDF text, OCR, Trash, iCloud flags). */
export const HELPER_PATH =
  process.env.OPENCOMS_HELPER || path.join(REPO_ROOT, 'native', '.build', 'release', 'opencoms-helper');

export const DEFAULT_PORT = 4545;
export const OLLAMA_URL = process.env.OLLAMA_HOST?.startsWith('http')
  ? process.env.OLLAMA_HOST
  : 'http://127.0.0.1:11434';

export const DEFAULT_CHAT_MODEL = 'gemma4:12b';
export const DEFAULT_EMBED_MODEL = 'qwen3-embedding:0.6b';

/**
 * The same models as published by Google and Qwen on Hugging Face. Ollama can pull these
 * directly; used when Ollama's own download servers are unreachable on the user's network.
 */
export const HF_MIRRORS: Record<string, string> = {
  'gemma4:12b': 'hf.co/google/gemma-4-12B-it-qat-q4_0-gguf',
  'gemma4:e4b': 'hf.co/google/gemma-4-E4B-it-qat-q4_0-gguf',
  'gemma4:26b-a4b': 'hf.co/google/gemma-4-26B-A4B-it-qat-q4_0-gguf',
  'qwen3-embedding:0.6b': 'hf.co/Qwen/Qwen3-Embedding-0.6B-GGUF:Q8_0',
};

export type RootRole = 'inbox' | 'library';
export interface RootConfig {
  path: string;
  role: RootRole;
  enabled: boolean;
}

/** What the person asked to sort: their whole computer (personal folders only) or one folder. */
export type Scope = { kind: 'computer' } | { kind: 'folder'; path: string };

export interface Settings {
  scope: Scope | null;
  chatModel: string;
  embedModel: string;
  roots: RootConfig[];
  /** Where low-confidence items are proposed to go. Relative to the first library root. */
  toSortFolder: string;
  watchEnabled: boolean;
  /** Auto-apply watch suggestions that match a learned rule with high confidence. */
  autoApply: boolean;
  filingRules: string;
  /** True while the rules are the model's own write-up (not edited by you). */
  filingRulesAuto: boolean;
  firstRunComplete: boolean;
}

/**
 * "All of my computer": the folders people keep their own things in. Desktop and Downloads are
 * where loose files land; the rest is the filing system. System and app folders are never included.
 */
export function computerRoots(): RootConfig[] {
  const roots = defaultRoots();
  const pictures = path.join(HOME, 'Pictures');
  if (fs.existsSync(pictures)) roots.splice(3, 0, { path: pictures, role: 'library', enabled: true });
  return roots;
}

/** One chosen folder: its own subfolders are the filing system, and only things inside it move. */
export function folderRoots(dir: string): RootConfig[] {
  return [{ path: dir, role: 'library', enabled: true }];
}

function defaultRoots(): RootConfig[] {
  const roots: RootConfig[] = [
    { path: path.join(HOME, 'Desktop'), role: 'inbox', enabled: true },
    { path: path.join(HOME, 'Downloads'), role: 'inbox', enabled: true },
    { path: path.join(HOME, 'Documents'), role: 'library', enabled: true },
  ];
  const icloud = path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  if (fs.existsSync(icloud)) roots.push({ path: icloud, role: 'library', enabled: true });
  return roots;
}

function defaults(): Settings {
  return {
    scope: null,
    chatModel: DEFAULT_CHAT_MODEL,
    embedModel: DEFAULT_EMBED_MODEL,
    roots: defaultRoots(),
    toSortFolder: 'To Sort',
    watchEnabled: false,
    autoApply: false,
    filingRules: '',
    filingRulesAuto: true,
    firstRunComplete: false,
  };
}

export function ensureDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

let cached: Settings | null = null;

export function getSettings(): Settings {
  if (cached) return cached;
  let stored: Partial<Settings> = {};
  try {
    stored = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
  } catch {
    // first run or unreadable file: use defaults
  }
  cached = { ...defaults(), ...stored };
  return cached;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const next = { ...getSettings(), ...patch };
  ensureDirs();
  fs.writeFileSync(SETTINGS_PATH, JSON.stringify(next, null, 2));
  cached = next;
  return next;
}

export function enabledRoots(role?: RootRole): RootConfig[] {
  return getSettings().roots.filter((r) => r.enabled && (!role || r.role === role));
}

export function primaryLibrary(): string | undefined {
  return enabledRoots('library')[0]?.path;
}

/** True when `p` is `root` or inside it. */
export function isInside(p: string, root: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function rootFor(p: string): RootConfig | undefined {
  return enabledRoots()
    .filter((r) => isInside(p, r.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
}
