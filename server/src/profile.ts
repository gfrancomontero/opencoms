import { log } from './logger.ts';
import path from 'node:path';
import { getDb, tx, vecToBlob, blobToVec } from './db.ts';
import { enabledRoots, getSettings, updateSettings } from './config.ts';
import { progress } from './events.ts';
import { chatText } from './ollama.ts';
import { snippet, describe, embedKeyed, itemKey, meanVec, readableName } from './content.ts';
import { label } from './paths.ts';
import type { Item } from './scanner.ts';

export interface FolderCard {
  rel: string;
  exts: Array<[string, number]>;
  samples: string[];
  datePrefixShare: number;
  newest: number;
  oldest: number;
  projects: number;
}

export interface FolderRow {
  path: string;
  root: string;
  rel: string;
  depth: number;
  direct_files: number;
  total_files: number;
  subfolders: number;
  card: FolderCard;
  vector: Float32Array | null;
}

const DATE_PREFIX = /^(19|20)\d{2}([-_. ]?(0[1-9]|1[0-2]))?([-_. ]?\d{2})?[\s_\-.]/;
const YEAR_NAME = /^(19|20)\d{2}$/;
const NUMBERED = /^\d{1,3}[\s.\-_]/;

/** Deepest folder level we'll propose as a destination. */
const MAX_DEST_DEPTH = 7;
const FILES_PER_FOLDER = 10;
const CONTENT_PER_FOLDER = 3;
const MAX_CONTENT_READS = 1500;

export interface Conventions {
  libraryFiles: number;
  libraryFolders: number;
  datePrefixShare: number;
  yearFolders: number;
  numberedFolders: number;
  maxDepth: number;
  medianDepth: number;
  looseInRoot: number;
  topLevel: string[];
}

export function conventions(): Conventions {
  const d = getDb();
  const files = d.prepare("SELECT name, depth FROM items WHERE role='library' AND kind != 'folder'").all() as Array<{ name: string; depth: number }>;
  const folders = d.prepare("SELECT name, depth, root, parent FROM items WHERE role='library' AND kind = 'folder'").all() as Array<{ name: string; depth: number; root: string; parent: string }>;
  const depths = files.map((f) => f.depth).sort((a, b) => a - b);
  return {
    libraryFiles: files.length,
    libraryFolders: folders.length,
    datePrefixShare: files.length ? files.filter((f) => DATE_PREFIX.test(f.name)).length / files.length : 0,
    yearFolders: folders.filter((f) => YEAR_NAME.test(f.name)).length,
    numberedFolders: folders.filter((f) => NUMBERED.test(f.name)).length,
    maxDepth: depths.at(-1) ?? 0,
    medianDepth: depths[Math.floor(depths.length / 2)] ?? 0,
    looseInRoot: files.filter((f) => f.depth === 1).length,
    topLevel: folders.filter((f) => f.depth === 1).map((f) => f.name).slice(0, 60),
  };
}

export async function buildProfile(): Promise<{ folders: number }> {
  const d = getDb();
  const roots = enabledRoots('library');
  const all = d.prepare("SELECT * FROM items WHERE role = 'library'").all() as unknown as Item[];
  const folders = new Map<string, { root: string; depth: number; files: Item[]; subfolders: number; total: number; projects: number }>();

  for (const r of roots) folders.set(r.path, { root: r.path, depth: 0, files: [], subfolders: 0, total: 0, projects: 0 });
  for (const it of all) if (it.kind === 'folder') folders.set(it.path, { root: it.root, depth: it.depth, files: [], subfolders: 0, total: 0, projects: 0 });
  for (const it of all) {
    const parent = folders.get(it.parent);
    if (!parent) continue;
    if (it.kind === 'folder') parent.subfolders++;
    else {
      parent.files.push(it);
      if (it.kind === 'project') parent.projects++;
      // Count toward every ancestor.
      let p = it.parent;
      while (folders.has(p)) {
        folders.get(p)!.total++;
        if (p === it.root) break;
        p = path.dirname(p);
      }
    }
  }

  const candidates = [...folders.entries()].filter(([, f]) => f.depth <= MAX_DEST_DEPTH);
  progress({ job: 'profile', phase: 'read', current: 0, total: candidates.length, message: `Learning from ${candidates.length} folders…` });

  // 1. Represent each folder by a sample of its files.
  let contentReads = 0;
  const folderSamples = new Map<string, Item[]>();
  const entries: Array<{ key: string; text: string }> = [];
  for (const [i, [p, f]] of candidates.entries()) {
    const sample = [...f.files].sort((a, b) => b.mtime - a.mtime).slice(0, FILES_PER_FOLDER);
    folderSamples.set(p, sample);
    for (const [j, it] of sample.entries()) {
      let text = '';
      if (j < CONTENT_PER_FOLDER && contentReads < MAX_CONTENT_READS && !it.dataless) {
        text = await snippet(it, { ocr: false, maxChars: 800 });
        if (text) contentReads++;
      }
      entries.push({ key: itemKey(it) + (text ? ':c' : ':n'), text: describe(it, text) });
    }
    if (i % 25 === 0) {
      progress({ job: 'profile', phase: 'tick', current: i, total: candidates.length, message: `Reading samples (${i}/${candidates.length} folders)…` });
    }
  }
  progress({ job: 'profile', phase: 'embed', current: 0, total: entries.length, message: `Understanding ${entries.length} sample files…` });
  const fileVecs = await embedKeyed(entries);

  // 2. Describe each folder in words, then combine with its files.
  const cards = new Map<string, FolderCard>();
  const folderTexts: Array<{ key: string; text: string }> = [];
  for (const [p, f] of candidates) {
    const rel = path.relative(path.dirname(f.root), p);
    const extCount: Record<string, number> = {};
    for (const it of f.files) if (it.ext) extCount[it.ext] = (extCount[it.ext] || 0) + 1;
    const mt = f.files.map((x) => x.mtime);
    const card: FolderCard = {
      rel,
      exts: Object.entries(extCount).sort((a, b) => b[1] - a[1]).slice(0, 5),
      samples: (folderSamples.get(p) ?? []).slice(0, 6).map((x) => x.name),
      datePrefixShare: f.files.length ? f.files.filter((x) => DATE_PREFIX.test(x.name)).length / f.files.length : 0,
      newest: mt.length ? Math.max(...mt) : 0,
      oldest: mt.length ? Math.min(...mt) : 0,
      projects: f.projects,
    };
    cards.set(p, card);
    const words = rel.split(path.sep).map(readableName).join(' / ');
    folderTexts.push({
      key: `folder:${p}:${card.samples.join('|')}`,
      text: `Folder: ${words}\nHolds: ${card.exts.map(([e]) => e).join(', ') || 'subfolders'}\nExamples: ${card.samples.map(readableName).join('; ')}`,
    });
  }
  const folderVecs = await embedKeyed(folderTexts);

  const upsert = d.prepare(`
    INSERT OR REPLACE INTO folders (path, root, rel, depth, direct_files, total_files, subfolders, card_json, vector)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  tx(() => {
    d.exec('DELETE FROM folders');
    for (const [i, [p, f]] of candidates.entries()) {
      const sample = folderSamples.get(p) ?? [];
      const centroid = meanVec(
        sample
          .map((it) => fileVecs.get(itemKey(it) + ':c') ?? fileVecs.get(itemKey(it) + ':n'))
          .filter((v): v is Float32Array => !!v),
      );
      const nameVec = folderVecs.get(folderTexts[i].key)!;
      const vec = centroid ? meanVec([centroid, nameVec]) : nameVec;
      upsert.run(p, f.root, cards.get(p)!.rel, f.depth, f.files.length, f.total, f.subfolders, JSON.stringify(cards.get(p)), vec ? vecToBlob(vec) : null);
    }
  });

  progress({ job: 'profile', phase: 'rules', current: 0, total: 1, message: 'Writing down how you file…' });
  // The written rules help but aren't essential: if the model is too slow, carry on with the folder map alone.
  try {
    const rules = await writeFilingRules();
    const s = getSettings();
    if (!s.filingRules || s.filingRulesAuto) updateSettings({ filingRules: rules, filingRulesAuto: true });
  } catch (e: any) {
    log.warn(`Skipped writing filing rules: ${e.message}`);
  }

  progress({ job: 'profile', phase: 'done', current: candidates.length, total: candidates.length, message: `Learned your filing style from ${candidates.length} folders.`, done: true });
  return { folders: candidates.length };
}

export function getFolders(): FolderRow[] {
  const rows = getDb().prepare('SELECT * FROM folders ORDER BY rel').all() as any[];
  return rows.map((r) => ({ ...r, card: JSON.parse(r.card_json), vector: r.vector ? blobToVec(r.vector) : null }));
}

/** A compact outline of the library for the model: biggest and shallowest folders first. */
export function outline(maxLines = 220): string {
  const rows = getDb()
    .prepare('SELECT path, rel, depth, direct_files, total_files, subfolders, card_json FROM folders ORDER BY depth, total_files DESC')
    .all() as any[];
  const picked = rows
    .filter((r) => r.depth <= 2 || r.total_files >= 3)
    .slice(0, maxLines)
    .sort((a, b) => (label(a.path) < label(b.path) ? -1 : 1));
  return picked
    .map((r) => {
      const c = JSON.parse(r.card_json) as FolderCard;
      const exts = c.exts.map(([e, n]: [string, number]) => `${e}×${n}`).join(' ');
      const ex = c.samples.slice(0, 3).map((s) => `"${s}"`).join(', ');
      return `${'  '.repeat(Math.max(0, r.depth))}${label(r.path)}/ — ${r.total_files} files${exts ? ` (${exts})` : ''}${ex ? ` e.g. ${ex}` : ''}`;
    })
    .join('\n');
}

async function writeFilingRules(): Promise<string> {
  const c = conventions();
  const system =
    'You study how one person organises their files and write their filing rules so another assistant can file new documents the same way. ' +
    'Be concrete: name real folders. Describe the hierarchy (what goes at each level), how files and folders are named (dates, languages, numbering), ' +
    'and where common things go (receipts, contracts, IDs, travel, work, photos, screenshots, installers). Note anything messy. ' +
    'Write 8–16 short markdown bullet points under a few headings. No preamble.';
  const user = [
    `Library: ${c.libraryFiles} files in ${c.libraryFolders} folders. Median depth ${c.medianDepth}, max ${c.maxDepth}.`,
    `${Math.round(c.datePrefixShare * 100)}% of file names start with a date. ${c.yearFolders} folders are named by year. ${c.numberedFolders} folders start with a number.`,
    `${c.looseInRoot} files sit loose at the top of a library folder.`,
    '',
    'Folder outline (path — file count, types, examples):',
    outline(110),
  ].join('\n');
  return chatText(system, user, 12288, 900, 240000);
}
