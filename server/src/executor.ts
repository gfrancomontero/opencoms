import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getDb } from './db.ts';
import { enabledRoots, isInside } from './config.ts';
import { progress, emit } from './events.ts';
import { log } from './logger.ts';
import { trash as helperTrash } from './helper.ts';
import { getOp, updateOp, type Op } from './plans.ts';
import { label } from './paths.ts';
import { recordFeedback } from './learning.ts';
import { blobToVec } from './db.ts';

const execFileP = promisify(execFile);

class Stale extends Error {}

// ---------- journal ----------

function journalStart(batchId: number, opId: number | null, action: string, from: string | null, to: string | null): number {
  return Number(
    getDb()
      .prepare('INSERT INTO journal (batch_id, op_id, action, from_path, to_path) VALUES (?, ?, ?, ?, ?)')
      .run(batchId, opId, action, from, to).lastInsertRowid,
  );
}

function journalSet(id: number, state: string, to?: string): void {
  if (to !== undefined) getDb().prepare('UPDATE journal SET state = ?, to_path = ? WHERE id = ?').run(state, to, id);
  else getDb().prepare('UPDATE journal SET state = ? WHERE id = ?').run(state, id);
}

/** After a crash: settle any change that was started but not confirmed. */
export function recoverJournal(): void {
  const rows = getDb().prepare("SELECT * FROM journal WHERE state = 'pending'").all() as any[];
  for (const r of rows) {
    let done = false;
    if (r.action === 'rename') done = !fs.existsSync(r.from_path) && fs.existsSync(r.to_path);
    else if (r.action === 'mkdir') done = fs.existsSync(r.to_path);
    else if (r.action === 'rmdir') done = !fs.existsSync(r.from_path);
    else if (r.action === 'trash') done = !fs.existsSync(r.from_path);
    journalSet(r.id, done ? 'done' : 'failed');
  }
  if (rows.length) log.warn(`Recovered ${rows.length} unfinished file changes from the last session.`);
}

// ---------- primitives (each journaled before it runs) ----------

function uniqueTarget(target: string): string {
  if (!fs.existsSync(target)) return target;
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let n = 2; n < 1000; n++) {
    const t = path.join(dir, `${base} ${n}${ext}`);
    if (!fs.existsSync(t)) return t;
  }
  throw new Error(`Too many files named ${base} in ${label(dir)}`);
}

function mkdirp(batchId: number, opId: number, dir: string): void {
  const missing: string[] = [];
  let p = dir;
  while (!fs.existsSync(p)) {
    missing.unshift(p);
    p = path.dirname(p);
  }
  for (const m of missing) {
    const j = journalStart(batchId, opId, 'mkdir', null, m);
    fs.mkdirSync(m);
    journalSet(j, 'done');
  }
}

function rename(batchId: number, opId: number, from: string, to: string): string {
  const target = uniqueTarget(to);
  const j = journalStart(batchId, opId, 'rename', from, target);
  try {
    fs.renameSync(from, target);
  } catch (e) {
    journalSet(j, 'failed');
    throw e;
  }
  journalSet(j, 'done');
  return target;
}

function removeEmptyDir(batchId: number, opId: number, dir: string): boolean {
  const left = fs.readdirSync(dir).filter((n) => n !== '.DS_Store' && n !== '.localized');
  if (left.length) return false;
  const j = journalStart(batchId, opId, 'rmdir', dir, null);
  for (const n of ['.DS_Store', '.localized']) fs.rmSync(path.join(dir, n), { force: true });
  fs.rmdirSync(dir);
  journalSet(j, 'done');
  return true;
}

async function toTrash(batchId: number, opId: number, p: string): Promise<void> {
  const j = journalStart(batchId, opId, 'trash', p, null);
  try {
    const landed = await helperTrash(p);
    journalSet(j, 'done', landed);
  } catch (e) {
    journalSet(j, 'failed');
    throw e;
  }
}

// ---------- safety checks ----------

function nearestExisting(p: string): string {
  while (!fs.existsSync(p)) p = path.dirname(p);
  return p;
}

async function openFiles(paths: string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  try {
    const { stdout } = await execFileP('/usr/sbin/lsof', ['-F', 'n', '--', ...paths], { timeout: 20000 });
    return new Set(stdout.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)));
  } catch (e: any) {
    // lsof exits 1 when none of the files are open.
    const out: string = e.stdout ?? '';
    return new Set(out.split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)));
  }
}

function preflight(op: Op, inUse: Set<string>): void {
  const roots = enabledRoots();
  const library = enabledRoots('library');
  let st: fs.Stats;
  try {
    st = fs.lstatSync(op.source);
  } catch {
    throw new Stale(`${label(op.source)} is no longer there.`);
  }
  if (!roots.some((r) => isInside(op.source, r.path) && op.source !== r.path)) {
    throw new Error(`${label(op.source)} is outside the folders OpenComs manages.`);
  }
  if (op.meta.kind === 'file' && op.meta.size !== undefined) {
    if (st.size !== op.meta.size || Math.abs(st.mtimeMs - (op.meta.mtime ?? st.mtimeMs)) > 1) {
      throw new Stale(`${op.meta.name} changed after the plan was made. Make a new plan to include it.`);
    }
  }
  if (inUse.has(op.source)) throw new Stale(`${op.meta.name ?? label(op.source)} is open in an app right now.`);
  if (op.type === 'move' || op.type === 'merge' || op.type === 'flatten') {
    if (!op.dest) throw new Error('No destination.');
    if (!library.some((r) => isInside(op.dest!, r.path))) {
      throw new Error(`${label(op.dest)} is outside your library folders.`);
    }
    if (isInside(op.dest, op.source)) throw new Error('A folder cannot be moved into itself.');
    if (!fs.existsSync(op.dest) && !op.meta.newFolder) {
      throw new Stale(`${label(op.dest)} no longer exists (it may have been renamed or merged).`);
    }
    const destDev = fs.statSync(nearestExisting(op.dest)).dev;
    if (destDev !== st.dev) throw new Error('Source and destination are on different disks; OpenComs only moves within one disk.');
  }
}

// ---------- ops ----------

async function applyOne(batchId: number, op: Op): Promise<void> {
  switch (op.type) {
    case 'move': {
      mkdirp(batchId, op.id, op.dest!);
      const target = path.join(op.dest!, op.new_name || path.basename(op.source));
      rename(batchId, op.id, op.source, target);
      break;
    }
    case 'merge':
    case 'flatten': {
      // Move everything inside `source` into `dest`, then remove the empty `source`.
      mkdirp(batchId, op.id, op.dest!);
      for (const name of fs.readdirSync(op.source)) {
        if (name === '.DS_Store' || name === '.localized') continue;
        rename(batchId, op.id, path.join(op.source, name), path.join(op.dest!, name));
      }
      removeEmptyDir(batchId, op.id, op.source);
      break;
    }
    case 'rmdir': {
      if (!removeEmptyDir(batchId, op.id, op.source)) throw new Stale(`${label(op.source)} is not empty any more.`);
      break;
    }
    case 'trash':
      await toTrash(batchId, op.id, op.source);
      break;
  }
}

function learnFrom(op: Op): void {
  if (op.type !== 'move' || !op.meta.name) return;
  const row = op.meta.vectorKey
    ? (getDb().prepare('SELECT vector FROM embeddings WHERE key = ? LIMIT 1').get(op.meta.vectorKey) as { vector: Uint8Array } | undefined)
    : undefined;
  const original = (op.meta as any).originalDest as string | undefined;
  recordFeedback({
    name: op.meta.name,
    ext: op.meta.ext ?? '',
    whereFrom: op.meta.whereFrom,
    proposedDest: original ?? op.dest,
    finalDest: op.dest,
    decision: original && original !== op.dest ? 'edited' : 'accepted',
    vector: row ? blobToVec(row.vector) : null,
  });
}

/** Carry out approved ops. Every change is journaled first and can be undone as one batch. */
export async function applyOps(opIds: number[]): Promise<{ batchId: number; applied: number; failed: number; stale: number }> {
  // Files first, then folder merges, then renames, then cleanup of empty folders.
  const order: Record<string, number> = { trash: 0, move: 1, merge: 2, flatten: 2, rmdir: 4 };
  const rank = (o: Op) => (o.meta.category === 'rename' ? 3 : order[o.type]);
  const ops = opIds
    .map(getOp)
    .filter((o): o is Op => !!o && o.status === 'approved')
    .sort((a, b) => rank(a) - rank(b));
  if (ops.length === 0) throw new Error('Nothing approved to apply.');
  const d = getDb();
  const batchId = Number(d.prepare('INSERT INTO batches (summary) VALUES (?)').run(`${ops.length} changes`).lastInsertRowid);
  const fileSources = ops.filter((o) => o.meta.kind === 'file').map((o) => o.source).filter((p) => fs.existsSync(p));
  const inUse = await openFiles(fileSources);

  let applied = 0, failed = 0, stale = 0;
  for (const [i, op] of ops.entries()) {
    progress({ job: 'apply', phase: 'op', current: i, total: ops.length, message: `${verb(op)} ${op.meta.name ?? label(op.source)}…` });
    try {
      preflight(op, inUse);
      await applyOne(batchId, op);
      updateOp(op.id, { status: 'applied', batch_id: batchId, error: null });
      learnFrom(op);
      applied++;
    } catch (e: any) {
      const isStale = e instanceof Stale;
      updateOp(op.id, { status: isStale ? 'stale' : 'failed', error: e.message, batch_id: batchId });
      log.warn(e.message);
      isStale ? stale++ : failed++;
    }
  }
  d.prepare('UPDATE batches SET summary = ? WHERE id = ?').run(`${applied} applied${failed ? `, ${failed} failed` : ''}${stale ? `, ${stale} skipped` : ''}`, batchId);
  progress({
    job: 'apply', phase: 'done', current: ops.length, total: ops.length, done: true,
    message: `Done: ${applied} changes made${stale ? `, ${stale} skipped` : ''}${failed ? `, ${failed} failed` : ''}. You can undo this from History.`,
  });
  emit('changed');
  return { batchId, applied, failed, stale };
}

function verb(op: Op): string {
  return { move: 'Moving', merge: 'Merging', flatten: 'Flattening', trash: 'Moving to Trash', rmdir: 'Removing empty folder' }[op.type];
}

/** Reverse a batch, newest change first. Stops short of overwriting anything. */
export async function undoBatch(batchId: number): Promise<{ undone: number; problems: string[] }> {
  const d = getDb();
  const rows = d.prepare("SELECT * FROM journal WHERE batch_id = ? AND state = 'done' ORDER BY id DESC").all(batchId) as any[];
  const problems: string[] = [];
  let undone = 0;
  for (const [i, r] of rows.entries()) {
    progress({ job: 'undo', phase: 'step', current: i, total: rows.length, message: `Undoing ${rows.length - i} changes…` });
    try {
      if (r.action === 'rename' || r.action === 'trash') {
        if (!r.to_path || !fs.existsSync(r.to_path)) throw new Error(`${label(r.to_path ?? r.from_path)} is gone; can't put it back.`);
        if (fs.existsSync(r.from_path)) throw new Error(`Something new is already at ${label(r.from_path)}; left both in place.`);
        fs.mkdirSync(path.dirname(r.from_path), { recursive: true });
        fs.renameSync(r.to_path, r.from_path);
      } else if (r.action === 'mkdir') {
        if (fs.existsSync(r.to_path)) {
          const left = fs.readdirSync(r.to_path).filter((n: string) => n !== '.DS_Store');
          if (left.length === 0) {
            fs.rmSync(path.join(r.to_path, '.DS_Store'), { force: true });
            fs.rmdirSync(r.to_path);
          }
        }
      } else if (r.action === 'rmdir') {
        fs.mkdirSync(r.from_path, { recursive: true });
      }
      d.prepare("UPDATE journal SET state = 'undone' WHERE id = ?").run(r.id);
      undone++;
    } catch (e: any) {
      problems.push(e.message);
    }
  }
  d.prepare("UPDATE ops SET status = 'undone' WHERE batch_id = ? AND status = 'applied'").run(batchId);
  d.prepare("UPDATE batches SET undone_at = datetime('now') WHERE id = ?").run(batchId);
  progress({
    job: 'undo', phase: 'done', current: rows.length, total: rows.length, done: true,
    message: problems.length ? `Undone with ${problems.length} problems: ${problems[0]}` : `Undone: everything is back where it was.`,
  });
  emit('changed');
  return { undone, problems };
}

export function listBatches(): any[] {
  return getDb()
    .prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM ops o WHERE o.batch_id = b.id AND o.status IN ('applied','undone')) AS ops
       FROM batches b ORDER BY b.id DESC LIMIT 100`,
    )
    .all();
}

export function batchDetails(batchId: number): any[] {
  return (getDb().prepare('SELECT * FROM ops WHERE batch_id = ? ORDER BY id').all(batchId) as any[]).map((r) => ({
    ...r,
    meta: JSON.parse(r.meta_json || '{}'),
  }));
}
