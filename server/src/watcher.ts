import fs from 'node:fs';
import path from 'node:path';
import { enabledRoots, getSettings } from './config.ts';
import { emit } from './events.ts';
import { log } from './logger.ts';
import { classifyItems } from './classify.ts';
import { watchPlanId, planOps, updateOp, pendingCount } from './plans.ts';
import { applyOps } from './executor.ts';
import { dirKind, PARTIAL_EXTS, type Item } from './scanner.ts';
import { getFolders } from './profile.ts';

/** Wait until a new file has been left alone this long before suggesting a place for it. */
const SETTLE_MS = 60_000;
const TICK_MS = 15_000;

const watchers: fs.FSWatcher[] = [];
const seen = new Map<string, { size: number; since: number }>();
let timer: NodeJS.Timeout | null = null;
let busy = false;

function toItem(p: string, root: string): Item | null {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return null;
  }
  if (st.isSymbolicLink()) return null;
  const name = path.basename(p);
  let kind: Item['kind'] = 'file';
  if (st.isDirectory()) {
    let kids: string[] = [];
    try {
      kids = fs.readdirSync(p);
    } catch {
      // unreadable
    }
    kind = dirKind(name, kids);
  }
  return {
    path: p, root, role: 'inbox', parent: path.dirname(p), name,
    ext: kind === 'file' || kind === 'bundle' ? path.extname(name).toLowerCase() : '',
    kind, size: kind === 'file' ? st.size : 0, mtime: st.mtimeMs, birthtime: st.birthtimeMs,
    depth: 1, dataless: kind === 'file' && st.size > 0 && st.blocks === 0 ? 1 : 0,
  };
}

async function tick(): Promise<void> {
  if (busy || seen.size === 0) return;
  busy = true;
  try {
    const ready: Item[] = [];
    for (const [p, s] of seen) {
      const root = enabledRoots('inbox').find((r) => r.path === path.dirname(p));
      const it = root && toItem(p, root.path);
      if (!it) {
        seen.delete(p);
        continue;
      }
      if (it.size !== s.size) {
        seen.set(p, { size: it.size, since: Date.now() });
        continue;
      }
      if (Date.now() - Math.max(s.since, it.mtime) >= SETTLE_MS) {
        ready.push(it);
        seen.delete(p);
      }
    }
    if (ready.length === 0 || getFolders().length === 0) return;
    const planId = watchPlanId();
    const before = new Set(planOps(planId).map((o) => o.id));
    const added = await classifyItems(ready, { planId, job: 'watch', minAgeMs: SETTLE_MS / 2 });
    if (added === 0) return;
    const fresh = planOps(planId).filter((o) => !before.has(o.id));
    log.info(`${added} new ${added === 1 ? 'file is' : 'files are'} ready to file.`);

    if (getSettings().autoApply) {
      const auto = fresh.filter((o) => o.type === 'move' && o.meta.rule && o.confidence >= 0.92);
      for (const o of auto) updateOp(o.id, { status: 'approved' });
      if (auto.length) await applyOps(auto.map((o) => o.id));
    }
    emit('suggestions', { pending: pendingCount('watch'), names: fresh.map((o) => o.meta.name) });
  } catch (e: any) {
    log.warn(`Watching: ${e.message}`);
  } finally {
    busy = false;
  }
}

export function startWatching(): void {
  stopWatching();
  for (const r of enabledRoots('inbox')) {
    try {
      const w = fs.watch(r.path, { persistent: false }, (_event, name) => {
        if (!name) return;
        const n = name.toString();
        if (n.startsWith('.') || PARTIAL_EXTS.has(path.extname(n).toLowerCase())) return;
        const p = path.join(r.path, n);
        if (fs.existsSync(p) && !seen.has(p)) seen.set(p, { size: -1, since: Date.now() });
      });
      watchers.push(w);
    } catch (e: any) {
      log.warn(`Can't watch ${r.path}: ${e.message}`);
    }
  }
  timer = setInterval(() => void tick(), TICK_MS);
  log.info(`Watching ${enabledRoots('inbox').map((r) => path.basename(r.path)).join(' and ')} for new files.`);
}

export function stopWatching(): void {
  for (const w of watchers.splice(0)) w.close();
  if (timer) clearInterval(timer);
  timer = null;
  seen.clear();
}

export function isWatching(): boolean {
  return timer !== null;
}
