import fs from 'node:fs';
import path from 'node:path';
import { getSettings, primaryLibrary, isInside, enabledRoots } from './config.ts';
import { progress, isCancelled } from './events.ts';
import { log } from './logger.ts';
import { chatJson } from './ollama.ts';
import { meta as helperMeta, whereFromDomain, type Meta } from './helper.ts';
import { snippet, describe, embedKeyed, itemKey, cosine, findDuplicates } from './content.ts';
import { getFolders, type FolderRow } from './profile.ts';
import { PARTIAL_EXTS, peekFolder, inboxItems, type Item } from './scanner.ts';
import { similarDecisions, matchRule } from './learning.ts';
import { addOp, createPlan, setPlanSummary, pendingSources } from './plans.ts';
import { label, unlabel, safeFileName, safeFolderName } from './paths.ts';

/** Files touched this recently may still be in use (downloading, being edited). */
const RECENT_MS = 2 * 60 * 1000;
const CANDIDATES = 8;
/** Items looked at in parallel. Ollama serves a few requests at once on Apple silicon. */
const CONCURRENCY = 2;

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

function norm(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[\s\u00a0\u202f]+/g, ' ').replace(/^\/+|\/+$/g, '').trim();
}

/**
 * Map the model's answer to a real folder. It may write the label exactly, a path relative to the
 * library root ("Housing/Club Sierra"), or include the root's own name.
 */
export function resolveFolder(answer: string, shortlist: FolderRow[], all: FolderRow[]): string | undefined {
  const a = norm(answer);
  if (!a) return undefined;
  for (const list of [shortlist, all]) {
    const exact = list.find((f) => norm(label(f.path)) === a || norm(f.path) === a);
    if (exact) return exact.path;
  }
  const abs = unlabel(answer);
  if (all.some((f) => f.path === abs)) return abs;
  // Suffix match: "Housing/Marbella - Club Sierra" ↔ "Documents/Housing/Marbella - Club Sierra".
  for (const list of [shortlist, all]) {
    const hits = list.filter((f) => {
      const l = norm(label(f.path));
      return l.endsWith('/' + a) || a.endsWith('/' + norm(f.rel.split('/').slice(1).join('/'))) && f.rel.includes('/');
    });
    if (hits.length === 1) return hits[0].path;
    if (hits.length > 1) return hits.sort((x, y) => x.path.length - y.path.length)[0].path;
  }
  return undefined;
}

interface ModelAnswer {
  action: 'move' | 'keep' | 'trash';
  folder: string;
  new_subfolder: string | null;
  rename_to: string | null;
  confidence: number;
  reason: string;
}

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['move', 'keep', 'trash'] },
    folder: { type: 'string', description: 'One of the candidate folder paths, exactly as written' },
    new_subfolder: { type: ['string', 'null'], description: 'Name of a new subfolder to create inside `folder`, or null' },
    rename_to: { type: ['string', 'null'], description: 'New file name following the destination naming convention, or null' },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    reason: { type: 'string', description: 'One short sentence (max 20 words) the user will read' },
  },
  required: ['action', 'folder', 'new_subfolder', 'rename_to', 'confidence', 'reason'],
};

const SYSTEM = `You help one person keep their Mac tidy by filing a single item into their existing folders, exactly the way they already file things.
Rules:
- Follow their filing rules and the examples of their past decisions above everything else.
- Choose "folder" from the candidate list, written exactly as shown. Prefer an existing folder.
- Set "new_subfolder" only when the rules show a clear pattern of per-year, per-project, per-trip or per-person subfolders and none exists yet for this item.
- Set "rename_to" only when files in the chosen folder follow a clear naming convention (for example a date prefix) and this name doesn't. Keep the language of the original name. Otherwise null.
- A date you put in a name must come from the content excerpt or the item's Created date. Never guess a date.
- "keep" means leave it where it is (for example an active work file or something the user clearly keeps on the Desktop on purpose).
- "trash" only for obvious leftovers such as installer disk images that were already used. Never for personal documents or photos.
- Confidence: 0.9+ only when the destination is obvious; 0.5 or less when you are guessing.
- The reason is one short, friendly sentence to the person, saying what the item is and why it belongs there, for example "It's an Iberdrola electricity bill, and your other bills live here." In English.`;

function fmtDate(ms: number): string {
  return ms ? new Date(ms).toISOString().slice(0, 10) : 'unknown';
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function folderLine(f: FolderRow): string {
  const exts = f.card.exts.map(([e, n]) => `${e}×${n}`).join(' ');
  const ex = f.card.samples.slice(0, 3).map((s) => `"${s}"`).join(', ');
  return `${label(f.path)} — ${f.total_files} files${exts ? ` (${exts})` : ''}${ex ? `; e.g. ${ex}` : ''}`;
}

/** What happened to one item, for the live story the app tells while it works. */
export type ClassifyResult =
  | { kind: 'move'; dest: string; newName: string | null; confidence: number; reason: string }
  | { kind: 'keep'; reason: string }
  | { kind: 'duplicate'; of: string }
  | { kind: 'unsure'; reason: string }
  | { kind: 'skipped'; why: string }
  | { kind: 'error'; why: string };

export interface ClassifyOptions {
  planId: number;
  /** Called once per item with the outcome. */
  onResult?: (item: Item, result: ClassifyResult) => void;
  /** Allow Trash suggestions (duplicates, used installers). Default true. */
  allowTrash?: boolean;
  /** Propose the To Sort folder for items the model can't place. Default true. */
  unsureToSort?: boolean;
  /** Folders this item must not be proposed into (usually where it already is). */
  exclude?: (f: FolderRow) => boolean;
  job: string;
  /** Skip items changed more recently than this (still downloading or being edited). */
  minAgeMs?: number;
}

function toSortFolder(): string | null {
  const lib = primaryLibrary();
  return lib ? path.join(lib, getSettings().toSortFolder) : null;
}

function shouldSkip(it: Item, pending: Set<string>, minAgeMs: number): string | null {
  if (pending.has(it.path)) return 'already suggested';
  if (PARTIAL_EXTS.has(it.ext)) return 'still downloading';
  if (Date.now() - it.mtime < minAgeMs) return 'changed in the last few minutes';
  if (it.name === toSortName()) return 'the To Sort folder';
  return null;
}

function toSortName(): string {
  return getSettings().toSortFolder;
}

/** Propose where each item should go and add the proposals to a plan. */
export async function classifyItems(items: Item[], opts: ClassifyOptions): Promise<number> {
  const folders = getFolders().filter((f) => f.vector && !(opts.exclude?.(f)));
  if (folders.length === 0) throw new Error('Learn your filing style first (no library folders are profiled yet).');
  const rules = getSettings().filingRules || '(none written yet)';
  const pending = pendingSources();
  const metas: Map<string, Meta> = await helperMeta(items.map((i) => i.path));
  const sortTo = toSortFolder();
  let added = 0;

  let seen = 0;
  const one = async (it: Item): Promise<void> => {
    if (isCancelled(opts.job)) return;
    const skip = shouldSkip(it, pending, opts.minAgeMs ?? RECENT_MS);
    if (skip) {
      log.verbose(`Skipping ${it.name}: ${skip}`);
      opts.onResult?.(it, { kind: 'skipped', why: skip });
      return;
    }
    progress({ job: opts.job, phase: 'item', current: seen++, total: items.length, message: `Looking at ${it.name}…` });
    try {
      const m = metas.get(it.path);
      const dataless = it.dataless || m?.dataless ? 1 : 0;
      const item = { ...it, dataless };
      const whereFrom = whereFromDomain(m);

      // Exact duplicates of something already filed: propose the Trash.
      if (item.kind === 'file') {
        const dups = await findDuplicates(item);
        if (dups.length && opts.allowTrash === false) {
          opts.onResult?.(it, { kind: 'duplicate', of: dups[0] });
          return;
        }
        if (dups.length) {
          opts.onResult?.(it, { kind: 'duplicate', of: dups[0] });
          addOp(opts.planId, {
            type: 'trash', source: item.path, dest: null, new_name: null, confidence: 0.97,
            reason: `Exact copy of ${label(dups[0])}, which is already filed.`,
            meta: { kind: item.kind, name: item.name, ext: item.ext, size: item.size, mtime: item.mtime, duplicateOf: dups, category: 'duplicate' },
          });
          added++;
          return;
        }
      }

      // What is it?
      let text = '';
      let extra = '';
      if (item.kind === 'folder') {
        const peek = peekFolder(item.path);
        extra = `Folder with ${peek.files} files, ${peek.folders} subfolders. Types: ${Object.entries(peek.exts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([e, n]) => `${e}×${n}`).join(' ')}`;
        text = `Contains: ${peek.sample.join('; ')}`;
      } else if (item.kind === 'project') {
        extra = 'A code project (has its own source control or build files). Must move as a whole.';
      } else {
        text = await snippet(item, { ocr: true, maxChars: 1500 });
      }
      if (whereFrom) extra += `${extra ? '\n' : ''}Downloaded from: ${whereFrom}`;
      const key = itemKey(item) + ':inbox';
      const vec = (await embedKeyed([{ key, text: describe(item, text, extra) }])).get(key)!;

      // Nearest folders by meaning, nudged by what the user did before.
      const past = similarDecisions(vec, 5);
      const boost = new Map<string, number>();
      for (const d of past) if (d.final_dest) boost.set(d.final_dest, (boost.get(d.final_dest) ?? 0) + 0.05 * d.score);
      const scored = folders
        .map((f) => ({ f, score: cosine(vec, f.vector!) + (boost.get(f.path) ?? 0) }))
        .sort((a, b) => b.score - a.score);
      const top = scored.slice(0, CANDIDATES);
      // Always let the model see folders the user has chosen before for similar things.
      for (const d of past) {
        if (d.final_dest && !top.some((t) => t.f.path === d.final_dest)) {
          const f = folders.find((x) => x.path === d.final_dest);
          if (f) top.push({ f, score: cosine(vec, f.vector!) });
        }
      }

      const rule = matchRule(item.name, item.ext, whereFrom);
      const prompt = [
        'FILING RULES:',
        rules,
        '',
        'ITEM:',
        `Name: ${item.name}`,
        `Kind: ${item.kind === 'file' ? `${item.ext || 'no extension'} file, ${fmtSize(item.size)}` : item.kind}`,
        `Created: ${fmtDate(item.birthtime)}   Modified: ${fmtDate(item.mtime)}`,
        `Currently in: ${label(item.parent)}`,
        extra,
        dataless ? 'Note: stored in iCloud only; content not read.' : '',
        text ? `Content excerpt:\n${text.slice(0, 1200)}` : 'Content: (not readable)',
        '',
        'CANDIDATE FOLDERS (closest match first):',
        ...top.map((t, n) => `${n + 1}. ${folderLine(t.f)}`),
        '',
        past.length ? 'PAST DECISIONS BY THE USER ON SIMILAR ITEMS:' : '',
        ...past.map((d) =>
          d.decision === 'rejected'
            ? `- "${d.name}": the user said leave it where it is`
            : `- "${d.name}" → ${label(d.final_dest!)}${d.decision === 'edited' ? ' (the user corrected the suggestion to this)' : ''}`,
        ),
        rule ? `LEARNED RULE: items like this go to ${label(rule.dest)} (${rule.support} times).` : '',
      ]
        .filter((l) => l !== '')
        .join('\n');

      const ans = await chatJson<ModelAnswer>(SYSTEM, prompt, SCHEMA);
      if (ans.action === 'keep' || (ans.action === 'trash' && opts.allowTrash === false)) {
        log.verbose(`${item.name}: keep (${ans.reason})`);
        opts.onResult?.(it, { kind: 'keep', reason: ans.reason });
        return;
      }

      let dest = resolveFolder(ans.folder, top.map((t) => t.f), folders);
      let confidence = Math.max(0, Math.min(1, ans.confidence));
      let reason = ans.reason;
      let newFolder = false;

      if (ans.action === 'trash') {
        addOp(opts.planId, {
          type: 'trash', source: item.path, dest: null, new_name: null, confidence: Math.min(confidence, 0.6), reason,
          meta: { kind: item.kind, name: item.name, ext: item.ext, size: item.size, mtime: item.mtime, whereFrom, excerpt: text.slice(0, 300), category: 'trash' },
        });
        added++;
        return;
      }

      if (!dest) {
        opts.onResult?.(it, { kind: 'unsure', reason });
        if (!sortTo || opts.unsureToSort === false) return;
        dest = sortTo;
        confidence = Math.min(confidence, 0.3);
        reason = `Not sure where this belongs, so it goes to ${label(sortTo)} for you to decide. (${reason})`;
      } else if (ans.new_subfolder) {
        const sub = safeFolderName(ans.new_subfolder);
        if (sub) {
          const p = path.join(dest, sub);
          newFolder = !fs.existsSync(p);
          dest = p;
        }
      }

      // Guardrails on confidence.
      const rank = top.findIndex((t) => t.f.path === dest || isInside(dest!, t.f.path));
      if (rank > 2 && !rule && !past.some((d) => d.final_dest === dest)) confidence = Math.min(confidence, 0.75);
      // New folders and whole Desktop folders always need an explicit look (below the 80% bulk-approve line).
      if (newFolder) confidence = Math.min(confidence, 0.75);
      if (item.kind === 'folder') {
        confidence = Math.min(confidence, 0.75);
        if (path.basename(dest!).toLowerCase() === item.name.toLowerCase()) {
          reason += ` (A folder named "${path.basename(dest!)}" already exists there; consider merging instead.)`;
        }
      }
      if (item.kind === 'project') {
        confidence = Math.min(confidence, 0.6);
        reason += ' (Code project: moving it can break editor shortcuts or virtual environments.)';
      }
      if (rule && rule.dest === dest) confidence = Math.max(confidence, 0.92);

      const newName = ans.rename_to && item.kind === 'file' ? safeFileName(ans.rename_to, item.name) : null;
      if (dest === item.parent && !newName) {
        opts.onResult?.(it, { kind: 'keep', reason });
        return;
      }

      addOp(opts.planId, {
        type: 'move', source: item.path, dest, new_name: newName, confidence, reason,
        meta: {
          kind: item.kind, name: item.name, ext: item.ext, size: item.size, mtime: item.mtime, whereFrom,
          excerpt: text.slice(0, 300), newFolder, vectorKey: key,
          candidates: top.slice(0, 5).map((t) => ({ path: t.f.path, label: label(t.f.path), score: Number(t.score.toFixed(3)) })),
          rule: rule ? `${rule.pattern} → ${label(rule.dest)}` : undefined,
          category: dest === sortTo ? 'unsure' : 'file',
        },
      });
      added++;
      opts.onResult?.(it, { kind: 'move', dest, newName, confidence, reason });
    } catch (e: any) {
      log.warn(`Couldn't work out where ${it.name} goes: ${e.message}`);
      opts.onResult?.(it, { kind: 'error', why: e.message });
    }
  };
  await pool(items, CONCURRENCY, one);
  return added;
}

/** Phase 1–2: a cleanup plan for everything loose on the Desktop and in Downloads. */
export async function planCleanup(): Promise<number> {
  const items = inboxItems();
  const planId = createPlan('cleanup', `Desktop & Downloads cleanup`);
  progress({ job: 'cleanup', phase: 'start', current: 0, total: items.length, message: `Working out where ${items.length} items belong…` });
  const inbox = enabledRoots('inbox').map((r) => r.path);
  const n = await classifyItems(items, {
    planId,
    job: 'cleanup',
    exclude: (f) => inbox.some((r) => isInside(f.path, r)),
  });
  setPlanSummary(planId, `${n} suggestions for ${items.length} items on your Desktop and in Downloads`);
  progress({ job: 'cleanup', phase: 'done', current: items.length, total: items.length, message: `Cleanup plan ready: ${n} suggestions.`, done: true });
  return planId;
}

