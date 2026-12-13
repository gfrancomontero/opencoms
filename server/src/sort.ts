// The one thing the app does: look at what the person chose, learn how they file things there,
// and find the files that are in the wrong place. It tells the story as it goes, in plain words.
import path from 'node:path';
import { getDb } from './db.ts';
import { HOME, getSettings, updateSettings, computerRoots, folderRoots, enabledRoots, isInside, type Scope, type RootConfig } from './config.ts';
import { bus, emit, isCancelled } from './events.ts';
import { log } from './logger.ts';
import { ensureModels, chatJson } from './ollama.ts';
import { checkRoot, scanAll, inboxItems, type Item } from './scanner.ts';
import { buildProfile, getFolders, outline } from './profile.ts';
import { classifyItems, type ClassifyResult } from './classify.ts';
import { findMisfiled } from './restructure.ts';
import { createPlan, setPlanSummary, latestPlan, planOps, getPlan, type Op } from './plans.ts';

const ICLOUD = path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
/** Suggestions below this confidence are guesses: shown as "not sure", never as a recommendation. */
export const MIN_CONFIDENCE = 0.5;

export type Tone = 'info' | 'look' | 'learn' | 'think' | 'move' | 'keep' | 'unsure' | 'warn' | 'done';
export type Stage = 'prepare' | 'look' | 'learn' | 'check' | 'done';

export interface StoryLine {
  id: number;
  at: number;
  tone: Tone;
  text: string;
  /** Second line, quieter: usually the reason. */
  detail?: string;
}

export interface SortState {
  state: 'idle' | 'running' | 'done' | 'stopped' | 'error' | 'needs-access';
  scope: Scope | null;
  stage: Stage | null;
  checked: number;
  total: number;
  found: { files: number; folders: number } | null;
  /** 0–100 while something is downloading. */
  downloadPct: number | null;
  planId: number | null;
  blocked: string[];
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

const MAX_STORY = 400;
let story: StoryLine[] = [];
let lineId = 0;
let state: SortState = blank();

function blank(): SortState {
  return {
    state: 'idle', scope: null, stage: null, checked: 0, total: 0, found: null, downloadPct: null,
    planId: null, blocked: [], error: null, startedAt: null, finishedAt: null,
  };
}

function set(patch: Partial<SortState>): void {
  state = { ...state, ...patch };
  emit('sort', { state });
}

function say(tone: Tone, text: string, detail?: string): void {
  const line: StoryLine = { id: ++lineId, at: Date.now(), tone, text, ...(detail ? { detail } : {}) };
  story.push(line);
  if (story.length > MAX_STORY) story = story.slice(-MAX_STORY);
  emit('story', { line });
  log.info(detail ? `${text} (${detail})` : text);
}

export function sortSnapshot(): { state: SortState; story: StoryLine[] } {
  return { state, story };
}

export function isSorting(): boolean {
  return state.state === 'running';
}

// ---------- plain-language places ----------

/** A path as the steps a person would click through: ["Documents", "Work", "Clients"]. */
export function crumbs(p: string): string[] {
  // Inside a chosen folder, start from that folder's own name.
  const scope = getSettings().scope;
  if (scope?.kind === 'folder' && isInside(p, scope.path)) {
    return [path.basename(scope.path), ...path.relative(scope.path, p).split(path.sep).filter(Boolean)];
  }
  if (isInside(p, ICLOUD)) return ['iCloud Drive', ...path.relative(ICLOUD, p).split(path.sep).filter(Boolean)];
  if (isInside(p, HOME)) return path.relative(HOME, p).split(path.sep).filter(Boolean);
  return p.split(path.sep).filter(Boolean);
}

/** "on your Desktop", "in Documents › Work", "in Downloads". */
function where(p: string): string {
  const c = crumbs(p);
  if (c.length === 0) return 'in your home folder';
  if (c.length === 1 && c[0] === 'Desktop') return 'on your Desktop';
  return `in ${c.join(' › ')}`;
}

function placeList(roots: RootConfig[]): string {
  const names = roots.map((r) => (r.path === ICLOUD ? 'iCloud Drive' : crumbs(r.path).join(' › ') || r.path));
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function quote(name: string): string {
  return `“${name}”`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

// ---------- the run ----------

export async function runSort(scope: Scope): Promise<void> {
  story = [];
  state = { ...blank(), state: 'running', scope, stage: 'prepare', startedAt: Date.now() };
  emit('sort', { state });

  try {
    const roots = scope.kind === 'computer' ? computerRoots() : folderRoots(scope.path);
    updateSettings({ scope, roots });

    // Permission first: nothing else matters if macOS won't let us look.
    say('info', scope.kind === 'computer' ? 'Getting ready to look through your computer.' : `Getting ready to look through ${quote(path.basename(scope.path))}.`);
    const checks = await Promise.all(roots.map((r) => checkRoot(r)));
    if (checks.some((c) => c.error === 'WAITING')) {
      say('warn', 'macOS is asking whether OpenComs may look at your files. Click “Allow” and I’ll carry on.');
    }
    const final = await Promise.all(roots.map((r, i) => (checks[i].error === 'WAITING' ? checkRoot(r, 120_000) : checks[i])));
    const blocked = final.filter((c) => c.exists && !c.readable).map((c) => c.path);
    if (blocked.length === roots.length || (scope.kind === 'computer' && blocked.some((b) => b.endsWith('/Documents')))) {
      say('warn', 'macOS isn’t letting me see your files yet.');
      set({ state: 'needs-access', blocked, finishedAt: Date.now() });
      return;
    }
    for (const b of blocked) say('warn', `I can’t open ${crumbs(b).join(' › ')}, so I’ll skip it.`);

    // The AI itself (downloads once).
    await ensureModels((t) => say('info', t), (pct) => set({ downloadPct: pct }));
    if (stopped()) return;

    // 1. Look around.
    set({ stage: 'look' });
    const readable = roots.filter((r) => !blocked.includes(r.path));
    say('look', `Looking through ${placeList(readable)}…`);
    await scanAll();
    const counts = getDb()
      .prepare("SELECT SUM(kind != 'folder') AS files, SUM(kind = 'folder') AS folders FROM items")
      .get() as { files: number | null; folders: number | null };
    const found = { files: counts.files ?? 0, folders: counts.folders ?? 0 };
    set({ found });
    say('look', `Found ${plural(found.files, 'file')} in ${plural(found.folders, 'folder')}.`);
    if (stopped()) return;

    // 2. Learn how this person files.
    set({ stage: 'learn' });
    const library = enabledRoots('library');
    if (scope.kind === 'folder' && found.folders === 0) {
      say('learn', 'This folder has no subfolders yet, so I’ll suggest a few where they clearly help.');
    } else {
      say('learn', 'Learning how you organize things…');
    }
    // Narrate the slower parts of learning, so a big library never looks stuck.
    const LEARN_LINES: Record<string, (n: number) => string> = {
      read: (n) => `Reading a few files from each of your ${n.toLocaleString('en-US')} folders…`,
      embed: (n) => `Getting a feel for ${n.toLocaleString('en-US')} sample files${n > 300 ? '. This takes a few minutes the first time' : ''}…`,
      rules: () => 'Writing down your filing habits…',
    };
    const onProgress = (ev: { type: string; job?: string; phase?: string; total?: number }) => {
      if (ev.type !== 'progress' || ev.job !== 'profile') return;
      const line = LEARN_LINES[ev.phase ?? ''];
      if (line && (ev.total ?? 0) > 0) say('learn', line(ev.total ?? 0));
    };
    bus.on('event', onProgress);
    let folders: number;
    try {
      ({ folders } = await buildProfile());
    } finally {
      bus.off('event', onProgress);
    }
    say('learn', `Studied ${plural(folders, 'folder')} and the kinds of files you keep in each.`);
    const noticed = await observations();
    if (noticed.length) say('learn', 'Here’s what I noticed about how you file:');
    for (const n of noticed) say('learn', n);
    if (stopped()) return;

    // 3. Check what might be in the wrong place.
    set({ stage: 'check' });
    const candidates = await itemsToCheck(scope, library);
    const planId = createPlan('sort', JSON.stringify({ scope }));
    set({ planId, total: candidates.length, checked: 0 });
    if (candidates.length === 0) {
      say('keep', 'Nothing looks out of place.');
    } else {
      say('think', `Checking ${plural(candidates.length, 'file')} that might be in the wrong place…`);
    }
    const inbox = enabledRoots('inbox').map((r) => r.path);
    const unsure: Array<{ name: string; from: string[] }> = [];
    let checked = 0;
    await classifyItems(candidates, {
      planId,
      job: 'sort',
      allowTrash: false,
      unsureToSort: false,
      minAgeMs: 2 * 60_000,
      exclude: (f) => inbox.some((r) => isInside(f.path, r)),
      onResult: (it, r) => {
        set({ checked: ++checked });
        narrate(it, r);
        if (r.kind === 'unsure' || (r.kind === 'move' && r.confidence < MIN_CONFIDENCE)) {
          unsure.push({ name: it.name, from: crumbs(it.parent) });
        }
      },
    });
    const moves = planOps(planId).filter((o) => isRecommendation(o)).length;
    setPlanSummary(planId, JSON.stringify({ scope, checked, found, unsure }));
    if (stopped()) return;

    // 4. Wrap up.
    set({ stage: 'done' });
    if (moves === 0) say('done', 'All done. Everything is already where it belongs.');
    else say('done', `All done. ${plural(moves, 'file')} ${moves === 1 ? 'is' : 'are'} in the wrong place; everything else looks good.`);
    set({ state: 'done', finishedAt: Date.now() });
  } catch (e: any) {
    log.error(`Sorting failed: ${e.stack ?? e.message}`);
    const msg = friendlyError(e);
    say('warn', msg);
    set({ state: 'error', error: msg, finishedAt: Date.now() });
  }
}

function stopped(): boolean {
  if (!isCancelled('sort')) return false;
  say('info', 'Stopped. Nothing was moved.');
  set({ state: 'stopped', finishedAt: Date.now() });
  return true;
}

/** Three short, friendly things the app noticed about how this person files. */
async function observations(): Promise<string[]> {
  try {
    const ans = await chatJson<{ observations: string[] }>(
      `You look at the outline of someone's folders and tell them, warmly and briefly, what you noticed about how they organize files.
Write exactly 3 observations, in English, addressed to them as "you". Each is one short sentence under 90 characters and points to something concrete and specific to them: a naming habit (with a real example), how they group things (by year, trip, client, type) or a folder they clearly rely on. No advice, no rules, no folder paths with slashes, no quotes around whole sentences.
Good: "You start bill names with the month, like 2026-04 Factura Iberdrola." / "Trips get their own folder, named by year and place."`,
      `FOLDER OUTLINE:\n${outline(70)}`,
      { type: 'object', properties: { observations: { type: 'array', items: { type: 'string' } } }, required: ['observations'] },
      6144,
      260,
      90000,
    );
    return ans.observations.map((o) => o.trim()).filter((o) => o.length > 10 && o.length < 140).slice(0, 3);
  } catch (e: any) {
    log.warn(`Couldn't summarize filing habits: ${e.message}`);
    return [];
  }
}

async function itemsToCheck(scope: Scope, library: RootConfig[]): Promise<Item[]> {
  const d = getDb();
  const loose: Item[] = [];
  if (scope.kind === 'computer') {
    // Everything loose on the Desktop and in Downloads (code projects stay put).
    loose.push(...inboxItems().filter((i) => i.kind !== 'project'));
  }
  // Files lying at the top of the filing system itself.
  const libRoots = library.map((r) => r.path);
  const top = d
    .prepare(`SELECT * FROM items WHERE role = 'library' AND depth = 1 AND kind IN ('file','bundle') AND root IN (${libRoots.map(() => '?').join(',') || "''"})`)
    .all(...libRoots) as unknown as Item[];
  loose.push(...top);
  // Files deeper down that look like they belong in another folder.
  const folders = getFolders();
  const misfiled = await findMisfiled(folders, new Map(folders.map((f) => [f.path, f])), new Set());
  const seen = new Set(loose.map((i) => i.path));
  return [...loose, ...misfiled.filter((i) => !seen.has(i.path))];
}

function narrate(it: Item, r: ClassifyResult): void {
  const name = quote(it.name);
  switch (r.kind) {
    case 'move':
      if (r.confidence < MIN_CONFIDENCE) say('unsure', `Not sure about ${name}, so I’ll leave it ${where(it.parent)}.`);
      else say('move', `${name} belongs in ${crumbs(r.dest).join(' › ')}.`, r.reason);
      break;
    case 'keep':
      say('keep', `${name} is fine where it is.`);
      break;
    case 'duplicate':
      say('keep', `${name} is an exact copy of a file you’ve already filed, so I’ll leave it alone.`);
      break;
    case 'unsure':
      say('unsure', `Not sure where ${name} goes, so I’ll leave it ${where(it.parent)}.`);
      break;
    case 'skipped':
      say('keep', `Skipping ${name}: ${r.why === 'changed in the last few minutes' ? 'you changed it a moment ago' : r.why}.`);
      break;
    case 'error':
      say('warn', `Couldn’t read ${name}, so I’m skipping it.`);
      break;
  }
}

// ---------- results ----------

export function isRecommendation(o: Op): boolean {
  return o.type === 'move' && !!o.dest && o.confidence >= MIN_CONFIDENCE && o.meta.category !== 'unsure';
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
  status: Op['status'];
  batchId: number | null;
  error: string | null;
  path: string;
}

export function sortResults(planId?: number) {
  const plan = planId ? getPlan(planId) : latestPlan('sort');
  if (!plan) return null;
  let info: { scope?: Scope; checked?: number; found?: { files: number; folders: number }; unsure?: Array<{ name: string; from: string[] }> } = {};
  try {
    info = JSON.parse(plan.summary || '{}');
  } catch {
    // older summary text
  }
  const recommendations: Recommendation[] = planOps(plan.id)
    .filter(isRecommendation)
    .map((o) => ({
      id: o.id,
      name: o.meta.name ?? path.basename(o.source),
      kind: o.meta.kind ?? 'file',
      ext: o.meta.ext ?? path.extname(o.source),
      size: o.meta.size ?? 0,
      from: crumbs(path.dirname(o.source)),
      to: crumbs(o.dest!),
      newName: o.new_name,
      newFolder: !!o.meta.newFolder,
      reason: o.reason ?? '',
      confidence: o.confidence,
      status: o.status,
      batchId: o.batch_id,
      error: o.error,
      // Where the item is right now (for "Show in Finder").
      path: o.status === 'applied' && o.dest ? path.join(o.dest, o.new_name || path.basename(o.source)) : o.source,
    }));
  return {
    planId: plan.id,
    createdAt: plan.created_at,
    scope: info.scope ?? null,
    checked: info.checked ?? 0,
    found: info.found ?? null,
    unsure: info.unsure ?? [],
    recommendations,
  };
}

/** Errors as something a person can act on. */
function friendlyError(e: any): string {
  const m = String(e?.message ?? e);
  if (e?.name === 'TimeoutError' || /timed? ?out|aborted due to timeout/i.test(m)) {
    return 'The AI took too long to answer, so I stopped. Nothing was moved. Try again, or pick a smaller folder.';
  }
  if (/ECONNREFUSED|fetch failed|Ollama/i.test(m)) return 'The AI engine stopped responding. Quit OpenComs, open it again and retry. Nothing was moved.';
  if (/EACCES|EPERM|not permitted/i.test(m)) return 'macOS blocked access to some files. Nothing was moved.';
  return `Something went wrong: ${m}. Nothing was moved.`;
}
