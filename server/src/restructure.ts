import fs from 'node:fs';
import path from 'node:path';
import { getDb, blobToVec } from './db.ts';
import { enabledRoots, getSettings } from './config.ts';
import { progress } from './events.ts';
import { log } from './logger.ts';
import { chatJson } from './ollama.ts';
import { cosine, itemKey } from './content.ts';
import { getFolders, type FolderRow } from './profile.ts';
import { classifyItems } from './classify.ts';
import { addOp, createPlan, setPlanSummary } from './plans.ts';
import { label, safeFolderName } from './paths.ts';
import type { Item } from './scanner.ts';

const MAX_NAMING_REVIEWS = 15;
const MAX_MERGE_REVIEWS = 30;
const MAX_MISFILED = 30;

/** "Facturas", "facturas ", "Factura" → "factura". Numbers are kept so 2024 ≠ 2025. */
export function normName(n: string): string {
  return n
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .replace(/(es|s)$/, '');
}

function childrenOf(dir: string): Item[] {
  return getDb().prepare('SELECT * FROM items WHERE parent = ?').all(dir) as unknown as Item[];
}

function visibleEntries(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((n) => !n.startsWith('.') && n !== 'Icon\r');
  } catch {
    return ['?'];
  }
}

interface MergeVerdict {
  same: boolean;
  keep: 'first' | 'second';
  confidence: number;
  reason: string;
}

const MERGE_SCHEMA = {
  type: 'object',
  properties: {
    same: { type: 'boolean' },
    keep: { type: 'string', enum: ['first', 'second'] },
    confidence: { type: 'number' },
    reason: { type: 'string' },
  },
  required: ['same', 'keep', 'confidence', 'reason'],
};

interface RenameAnswer {
  renames: Array<{ from: string; to: string; reason: string }>;
}

const RENAME_SCHEMA = {
  type: 'object',
  properties: {
    renames: {
      type: 'array',
      items: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' }, reason: { type: 'string' } },
        required: ['from', 'to', 'reason'],
      },
    },
  },
  required: ['renames'],
};

function describeFolder(f: FolderRow): string {
  return `${label(f.path)} — ${f.total_files} files, e.g. ${f.card.samples.slice(0, 5).map((s) => `"${s}"`).join(', ') || '(no files directly inside)'}`;
}

/** Phase 4: suggestions to tidy the library itself. Every one needs your approval. */
export async function planRestructure(): Promise<number> {
  const planId = createPlan('restructure', 'Tidy up your Documents');
  const folders = getFolders();
  const byPath = new Map(folders.map((f) => [f.path, f]));
  const roots = enabledRoots('library').map((r) => r.path);
  const toSort = getSettings().toSortFolder;
  const rules = getSettings().filingRules;
  let count = 0;
  const step = (phase: string, message: string) =>
    progress({ job: 'restructure', phase, current: count, total: 0, message });

  // 1. Empty folders.
  step('empty', 'Looking for empty folders…');
  const allFolders = getDb().prepare("SELECT * FROM items WHERE role = 'library' AND kind = 'folder'").all() as unknown as Item[];
  const touched = new Set<string>();
  for (const f of allFolders) {
    if (f.name === toSort) continue;
    if (visibleEntries(f.path).length === 0) {
      addOp(planId, {
        type: 'rmdir', source: f.path, dest: null, new_name: null, confidence: 0.9,
        reason: 'This folder is empty.', meta: { kind: 'folder', name: f.name, category: 'empty' },
      });
      touched.add(f.path);
      count++;
    }
  }

  // 2. Folder-inside-a-folder with the same name ("Taxes/Taxes/…").
  step('flatten', 'Looking for folders nested inside themselves…');
  for (const f of allFolders) {
    if (touched.has(f.path)) continue;
    const kids = childrenOf(f.path);
    if (kids.length !== 1 || kids[0].kind !== 'folder') continue;
    const child = kids[0];
    if (normName(child.name) !== normName(f.name)) continue;
    addOp(planId, {
      type: 'flatten', source: child.path, dest: f.path, new_name: null, confidence: 0.85,
      reason: `"${f.name}" only contains another "${child.name}" folder; lift its contents up one level.`,
      meta: { kind: 'folder', name: child.name, children: visibleEntries(child.path).slice(0, 20), category: 'flatten' },
    });
    touched.add(child.path);
    touched.add(f.path);
    count++;
  }

  // 3. Sibling folders that are the same thing under two names.
  step('merge', 'Looking for duplicate folders…');
  const byParent = new Map<string, FolderRow[]>();
  for (const f of folders) {
    if (roots.includes(f.path)) continue;
    const p = path.dirname(f.path);
    byParent.set(p, [...(byParent.get(p) ?? []), f]);
  }
  const pairs: Array<[FolderRow, FolderRow, boolean]> = [];
  for (const sibs of byParent.values()) {
    for (let i = 0; i < sibs.length; i++) {
      for (let j = i + 1; j < sibs.length; j++) {
        const a = sibs[i], b = sibs[j];
        if (touched.has(a.path) || touched.has(b.path)) continue;
        const exact = normName(path.basename(a.path)) === normName(path.basename(b.path));
        const close = a.vector && b.vector && cosine(a.vector, b.vector) > 0.9;
        if (exact || close) pairs.push([a, b, exact]);
      }
    }
  }
  pairs.sort((x, y) => Number(y[2]) - Number(x[2]));
  for (const [a, b, exact] of pairs.slice(0, MAX_MERGE_REVIEWS)) {
    if (touched.has(a.path) || touched.has(b.path)) continue;
    try {
      const v = await chatJson<MergeVerdict>(
        'You decide whether two sibling folders in someone\'s Documents hold the same kind of thing and should be one folder. Folders whose names differ only in singular/plural, case, accents or language usually are the same. Different years, people or projects are NOT the same. Keep the name with more files or the more common form. Answer in JSON.',
        `Filing rules:\n${rules}\n\nFirst: ${describeFolder(a)}\nSecond: ${describeFolder(b)}\n\nShould they be merged? If so, which name should be kept?`,
        MERGE_SCHEMA,
      );
      // Names that differ only by plural, case or accents are the same folder; the model only picks the survivor.
      if (!v.same && !exact) continue;
      const [keep, drop] = v.keep === 'first' ? [a, b] : [b, a];
      const why = exact && !v.same
        ? `The names differ only in spelling or plural form, so they are probably meant to be one folder.`
        : v.reason;
      addOp(planId, {
        type: 'merge', source: drop.path, dest: keep.path, new_name: null,
        confidence: exact ? (v.same ? 0.9 : 0.65) : Math.min(0.75, v.confidence),
        reason: `Merge "${path.basename(drop.path)}" into "${path.basename(keep.path)}": ${why}`,
        meta: { kind: 'folder', name: path.basename(drop.path), children: visibleEntries(drop.path).slice(0, 20), category: 'merge' },
      });
      touched.add(a.path);
      touched.add(b.path);
      count++;
    } catch (e: any) {
      log.warn(`Merge check failed: ${e.message}`);
    }
  }

  // 4. Folder names that break the pattern their siblings follow.
  step('naming', 'Checking folder naming…');
  const parents = [...byParent.entries()]
    .filter(([, sibs]) => sibs.length >= 4)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, MAX_NAMING_REVIEWS);
  for (const [parent, sibs] of parents) {
    const names = sibs.map((s) => path.basename(s.path));
    try {
      const ans = await chatJson<RenameAnswer>(
        'You look at the names of sibling folders and spot the few that break the naming convention most of the others follow (date format, order of words, capitalisation, language). ' +
          'Only suggest a rename when a clear majority convention exists and the change is obviously an improvement. Never rename to merge folders. Usually the answer is an empty list. Answer in JSON.',
        `Folder: ${label(parent)}\nSubfolders:\n${names.map((n) => `- ${n}`).join('\n')}`,
        RENAME_SCHEMA,
      );
      for (const r of ans.renames.slice(0, 5)) {
        const from = sibs.find((s) => path.basename(s.path) === r.from);
        const to = safeFolderName(r.to);
        if (!from || !to || to === r.from || touched.has(from.path) || names.includes(to)) continue;
        addOp(planId, {
          type: 'move', source: from.path, dest: parent, new_name: to, confidence: 0.6,
          reason: `Rename to "${to}": ${r.reason}`,
          meta: { kind: 'folder', name: r.from, category: 'rename' },
        });
        touched.add(from.path);
        count++;
      }
    } catch (e: any) {
      log.warn(`Naming check failed for ${label(parent)}: ${e.message}`);
    }
  }

  // 5. Files loose at the top of Documents / iCloud Drive.
  step('loose', 'Filing loose files at the top of your library…');
  const loose = getDb()
    .prepare("SELECT * FROM items WHERE role = 'library' AND depth = 1 AND kind IN ('file','bundle','project')")
    .all() as unknown as Item[];
  count += await classifyItems(loose, { planId, job: 'restructure', exclude: (f) => roots.includes(f.path) });

  // 6. Files that look like they belong in a different folder.
  step('misfiled', 'Looking for misfiled documents…');
  const misfiled = await findMisfiled(folders, byPath, touched);
  count += await classifyItems(misfiled, { planId, job: 'restructure' });

  // Tag what classifyItems added.
  getDb()
    .prepare(`UPDATE ops SET meta_json = json_set(meta_json, '$.category', CASE WHEN json_extract(meta_json,'$.category') IN ('duplicate','unsure','trash') THEN json_extract(meta_json,'$.category') ELSE 'refile' END)
              WHERE plan_id = ? AND json_extract(meta_json, '$.category') IN ('file')`)
    .run(planId);

  setPlanSummary(planId, `${count} suggestions to tidy your library`);
  progress({ job: 'restructure', phase: 'done', current: count, total: count, message: `Restructure plan ready: ${count} suggestions.`, done: true });
  return planId;
}

/** Sampled files that resemble another folder clearly more than their own. */
export async function findMisfiled(folders: FolderRow[], byPath: Map<string, FolderRow>, touched: Set<string>): Promise<Item[]> {
  const rows = getDb()
    .prepare("SELECT * FROM items WHERE role = 'library' AND kind = 'file' AND depth >= 2 ORDER BY mtime DESC LIMIT 4000")
    .all() as unknown as Item[];
  const withVec: Array<{ it: Item; v: Float32Array }> = [];
  const get = getDb().prepare('SELECT vector FROM embeddings WHERE key IN (?, ?) LIMIT 1');
  for (const it of rows) {
    if (touched.has(it.parent)) continue;
    const r = get.get(itemKey(it) + ':c', itemKey(it) + ':n') as { vector: Uint8Array } | undefined;
    if (r) withVec.push({ it, v: blobToVec(r.vector) });
  }
  const scored: Array<{ it: Item; gap: number }> = [];
  for (const { it, v } of withVec) {
    const own = byPath.get(it.parent);
    if (!own?.vector || own.direct_files < 3) continue; // tiny folders have no clear identity
    const ownScore = cosine(v, own.vector);
    let best = -1;
    for (const f of folders) {
      if (f.path === it.parent || !f.vector || f.direct_files < 3) continue;
      const s = cosine(v, f.vector);
      if (s > best) best = s;
    }
    if (best > 0.6 && best - ownScore > 0.15) scored.push({ it, gap: best - ownScore });
  }
  return scored.sort((a, b) => b.gap - a.gap).slice(0, MAX_MISFILED).map((s) => s.it);
}
