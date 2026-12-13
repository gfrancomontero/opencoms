import fs from 'node:fs';
import path from 'node:path';
import { enabledRoots, type RootConfig } from './config.ts';
import { getDb, tx } from './db.ts';
import { progress } from './events.ts';
import { log } from './logger.ts';

/** Directories macOS treats as a single document. Never look inside or split them. */
export const BUNDLE_EXTS = new Set([
  '.app', '.photoslibrary', '.musiclibrary', '.tvlibrary', '.imovielibrary', '.fcpbundle', '.lrlibrary',
  '.lrdata', '.theater', '.band', '.logicx', '.pages', '.numbers', '.key', '.rtfd', '.bundle',
  '.framework', '.plugin', '.xcodeproj', '.xcworkspace', '.playground', '.sparsebundle', '.pkg',
  '.mpkg', '.kext', '.prefpane', '.qlgenerator', '.docset', '.scptd', '.workflow', '.aplibrary',
  '.photolibrary', '.migratedphotolibrary', '.dvdmedia', '.vmwarevm', '.pvm', '.utm', '.sketch',
]);

/** Files that mark a folder as a code project. Projects move only as a whole. */
export const PROJECT_MARKERS = new Set([
  '.git', 'package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'setup.py', 'requirements.txt',
  'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'Package.swift', 'composer.json',
  'CMakeLists.txt', 'Makefile', 'deno.json', 'pubspec.yaml', 'mix.exs', '.hg', '.svn',
]);

const SKIP_NAMES = new Set(['node_modules', '__pycache__', '$RECYCLE.BIN', 'System Volume Information', 'Icon\r']);

/** Downloads in progress. Never touch these. */
export const PARTIAL_EXTS = new Set(['.crdownload', '.download', '.part', '.partial', '.tmp', '.opdownload']);

const MAX_DEPTH = 14;
const MAX_ENTRIES = 200_000;

export interface Item {
  path: string;
  root: string;
  role: string;
  parent: string;
  name: string;
  ext: string;
  kind: 'file' | 'folder' | 'bundle' | 'project';
  size: number;
  mtime: number;
  birthtime: number;
  depth: number;
  dataless: number;
}

export interface RootAccess {
  path: string;
  role: string;
  exists: boolean;
  readable: boolean;
  error?: string;
}

const inFlight = new Map<string, Promise<RootAccess>>();

/**
 * Can we list this folder? Asynchronous on purpose: the first time the app touches Desktop,
 * Documents or Downloads, macOS shows a permission prompt and the call waits for the answer.
 */
export async function checkRoot(r: RootConfig, waitMs = 1500): Promise<RootAccess> {
  if (!fs.existsSync(r.path)) return { path: r.path, role: r.role, exists: false, readable: false };
  // Reuse a check that is still waiting on a prompt, so polling can't pile up blocked threads.
  const attempt = inFlight.get(r.path) ?? fs.promises.readdir(r.path).then(
    () => ({ path: r.path, role: r.role, exists: true, readable: true }) as RootAccess,
    (e: any) => ({ path: r.path, role: r.role, exists: true, readable: false, error: e.code || e.message }) as RootAccess,
  );
  if (!inFlight.has(r.path)) {
    inFlight.set(r.path, attempt);
    void attempt.finally(() => inFlight.delete(r.path));
  }
  const waiting = new Promise<RootAccess>((resolve) =>
    setTimeout(() => resolve({ path: r.path, role: r.role, exists: true, readable: false, error: 'WAITING' }), waitMs),
  );
  return Promise.race([attempt, waiting]);
}

function hidden(name: string): boolean {
  return name.startsWith('.') || SKIP_NAMES.has(name);
}

/** Classify a directory from its own name and its children's names. */
export function dirKind(name: string, children: string[]): 'bundle' | 'project' | 'folder' {
  if (BUNDLE_EXTS.has(path.extname(name).toLowerCase())) return 'bundle';
  if (children.some((c) => PROJECT_MARKERS.has(c) || c.endsWith('.xcodeproj'))) return 'project';
  return 'folder';
}

function statItem(full: string, root: RootConfig, depth: number, kind: Item['kind'], st: fs.Stats): Item {
  return {
    path: full,
    root: root.path,
    role: root.role,
    parent: path.dirname(full),
    name: path.basename(full),
    ext: kind === 'folder' || kind === 'project' ? '' : path.extname(full).toLowerCase(),
    kind,
    size: kind === 'file' ? st.size : 0,
    mtime: st.mtimeMs,
    birthtime: st.birthtimeMs,
    depth,
    // iCloud "optimised storage": the file exists but its bytes aren't on this Mac.
    dataless: kind === 'file' && st.size > 0 && st.blocks === 0 ? 1 : 0,
  };
}

async function walkRoot(root: RootConfig, otherRoots: Set<string>, onItem: (i: Item) => void): Promise<number> {
  let count = 0;
  const maxDepth = root.role === 'inbox' ? 1 : MAX_DEPTH;

  async function walk(dir: string, depth: number): Promise<void> {
    if (count >= MAX_ENTRIES) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable subfolder: skip quietly
    }
    for (const e of entries) {
      if (hidden(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (depth === 1 && otherRoots.has(full)) continue; // e.g. iCloud Drive's own "Documents"
      let st: fs.Stats;
      try {
        st = await fs.promises.lstat(full);
      } catch {
        continue;
      }
      if (e.isDirectory()) {
        let children: string[] = [];
        try {
          children = await fs.promises.readdir(full);
        } catch {
          // unreadable, still list it
        }
        const kind = dirKind(e.name, children);
        onItem(statItem(full, root, depth, kind, st));
        count++;
        if (kind === 'folder' && depth < maxDepth) await walk(full, depth + 1);
      } else if (e.isFile()) {
        if (e.name === 'Icon\r' || e.name === '.DS_Store') continue;
        onItem(statItem(full, root, depth, 'file', st));
        count++;
      }
    }
  }

  await walk(root.path, 1);
  return count;
}

export async function scanAll(): Promise<{ items: number; blocked: string[] }> {
  const d = getDb();
  const scanId = Date.now();
  const roots = enabledRoots();
  const blocked: string[] = [];
  const realRoots = new Set(roots.flatMap((r) => {
    try {
      return [fs.realpathSync(r.path), r.path];
    } catch {
      return [r.path];
    }
  }));

  const insert = d.prepare(`
    INSERT INTO items (path, root, role, parent, name, ext, kind, size, mtime, birthtime, depth, dataless, scan_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET root=excluded.root, role=excluded.role, parent=excluded.parent,
      name=excluded.name, ext=excluded.ext, kind=excluded.kind, size=excluded.size, mtime=excluded.mtime,
      birthtime=excluded.birthtime, depth=excluded.depth, dataless=excluded.dataless, scan_id=excluded.scan_id
  `);

  let total = 0;
  for (const [i, root] of roots.entries()) {
    const access = await checkRoot(root, 120_000);
    if (!access.readable) {
      if (access.exists) blocked.push(root.path);
      log.warn(`Can't read ${root.path}${access.error ? ` (${access.error})` : ''}. Skipping it.`);
      continue;
    }
    progress({ job: 'scan', phase: 'walk', current: i, total: roots.length, message: `Looking through ${root.path}…` });
    const others = new Set([...realRoots].filter((p) => p !== root.path && p !== safeReal(root.path)));
    const batch: Item[] = [];
    const flush = () => {
      tx(() => {
        for (const it of batch) {
          insert.run(it.path, it.root, it.role, it.parent, it.name, it.ext, it.kind, it.size, it.mtime, it.birthtime, it.depth, it.dataless, scanId);
        }
      });
      batch.length = 0;
    };
    const n = await walkRoot(root, others, (it) => {
      batch.push(it);
      if (batch.length >= 2000) {
        flush();
        progress({ job: 'scan', phase: 'tick', current: total + batch.length, total: 0, message: `Found ${total} items…` });
      }
      total++;
    });
    flush();
    d.prepare('DELETE FROM items WHERE root = ? AND scan_id != ?').run(root.path, scanId);
    log.info(`${root.path}: ${n} items`);
  }
  // Roots that were removed from settings.
  const keep = roots.map((r) => r.path);
  d.prepare(`DELETE FROM items WHERE root NOT IN (${keep.map(() => '?').join(',') || "''"})`).run(...keep);

  progress({ job: 'scan', phase: 'done', current: total, total, message: `Scan finished: ${total} items.`, done: true });
  return { items: total, blocked };
}

function safeReal(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

export function itemsUnder(parent: string): Item[] {
  return getDb().prepare('SELECT * FROM items WHERE parent = ? ORDER BY name').all(parent) as unknown as Item[];
}

export function getItem(p: string): Item | undefined {
  return getDb().prepare('SELECT * FROM items WHERE path = ?').get(p) as unknown as Item | undefined;
}

export function inboxItems(): Item[] {
  return getDb().prepare("SELECT * FROM items WHERE role = 'inbox' AND depth = 1 ORDER BY root, name").all() as unknown as Item[];
}

/** A cheap summary of a folder's contents (used for loose folders on the Desktop). */
export function peekFolder(dir: string, limit = 400): { files: number; folders: number; exts: Record<string, number>; sample: string[] } {
  const out = { files: 0, folders: 0, exts: {} as Record<string, number>, sample: [] as string[] };
  const stack = [dir];
  let seen = 0;
  while (stack.length && seen < limit) {
    const d = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (hidden(e.name)) continue;
      seen++;
      if (e.isDirectory()) {
        out.folders++;
        stack.push(path.join(d, e.name));
      } else if (e.isFile()) {
        out.files++;
        const ext = path.extname(e.name).toLowerCase() || '(none)';
        out.exts[ext] = (out.exts[ext] || 0) + 1;
        if (out.sample.length < 12) out.sample.push(path.relative(dir, path.join(d, e.name)));
      }
    }
  }
  return out;
}
