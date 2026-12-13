import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from './db.ts';
import { getSettings, updateSettings, isInside, enabledRoots, WEB_DIR, HF_MIRRORS, HOME, type Settings, type Scope } from './config.ts';
import { bus, snapshot, exclusive, isRunning, cancel, progress } from './events.ts';
import { log } from './logger.ts';
import { Router, HttpError, sse } from './http.ts';
import { ensureOllama, ollamaVersion, ollamaLatestRelease, usingBuiltInOllama, installedModels, hasModel, pullModel, isNetworkBlock } from './ollama.ts';
import { helperAvailable } from './helper.ts';
import { accessReport } from './permissions.ts';
import { scanAll } from './scanner.ts';
import { buildProfile, conventions, getFolders } from './profile.ts';
import { planCleanup } from './classify.ts';
import { planRestructure } from './restructure.ts';
import { latestPlan, planOps, getOp, updateOp, pendingCount, type Op, type PlanKind } from './plans.ts';
import { applyOps, undoBatch, listBatches, batchDetails } from './executor.ts';
import { recordFeedback, learnedRules } from './learning.ts';
import { startWatching, stopWatching, isWatching } from './watcher.ts';
import { label, unlabel } from './paths.ts';
import { blobToVec } from './db.ts';
import { runSort, sortSnapshot, sortResults, isSorting } from './sort.ts';

/** Run a long job in the background; the UI follows it through /api/events. */
function background(job: string, fn: () => Promise<unknown>): { started: string } {
  if (isRunning(job)) throw new HttpError(409, `Already working on ${job}.`);
  void exclusive(job, fn).catch((e) => log.error(`${job} failed: ${e.message}`));
  return { started: job };
}

function opView(o: Op) {
  return { ...o, sourceLabel: label(o.source), destLabel: o.dest ? label(o.dest) : null };
}

function profileReady(): boolean {
  return (getDb().prepare('SELECT COUNT(*) AS n FROM folders').get() as { n: number }).n > 0;
}

export function buildRouter(): Router {
  const r = new Router(WEB_DIR);

  r.get('/api/status', async () => {
    const s = getSettings();
    const version = await ollamaVersion();
    const models = version ? await installedModels() : [];
    const counts = getDb()
      .prepare("SELECT SUM(role='inbox' AND depth=1) AS inbox, SUM(role='library' AND kind!='folder') AS libraryFiles, SUM(role='library' AND kind='folder') AS libraryFolders FROM items")
      .get() as Record<string, number | null>;
    return {
      ollama: {
        running: !!version,
        version,
        builtIn: usingBuiltInOllama(),
        chatModel: { name: s.chatModel, installed: hasModel(models, s.chatModel) },
        embedModel: { name: s.embedModel, installed: hasModel(models, s.embedModel) },
      },
      helper: helperAvailable(),
      access: await accessReport(),
      counts: { inbox: counts.inbox ?? 0, libraryFiles: counts.libraryFiles ?? 0, libraryFolders: counts.libraryFolders ?? 0 },
      profileReady: profileReady(),
      watching: isWatching(),
      pending: { cleanup: pendingCount('cleanup'), restructure: pendingCount('restructure'), watch: pendingCount('watch') },
      jobs: snapshot(),
      settings: { ...s, filingRules: undefined },
    };
  });

  r.get('/api/events', (req) => {
    const send = sse(req.res);
    const listener = (e: unknown) => send(e);
    bus.on('event', listener);
    const ping = setInterval(() => req.res.write(': ping\n\n'), 25000);
    req.raw.on('close', () => {
      bus.off('event', listener);
      clearInterval(ping);
    });
    return new Promise(() => {}); // keep open
  });

  r.post('/api/jobs/:job/cancel', (req) => {
    cancel(req.params.job);
    progress({ job: req.params.job, phase: 'cancel', current: 0, total: 0, message: 'Stopping after the current item…' });
    return { ok: true };
  });

  // ---- setup ----
  r.get('/api/setup/ollama-latest', async () => ({ installed: await ollamaVersion(), latest: await ollamaLatestRelease() }));
  r.post('/api/setup/start-ollama', async () => ({ version: await ensureOllama() }));
  r.post('/api/setup/pull', (req) => {
    const model = String(req.body?.model || '');
    const s = getSettings();
    if (![s.chatModel, s.embedModel].includes(model)) throw new HttpError(400, 'Unknown model');
    return background('pull', async () => {
      await ensureOllama();
      try {
        await pullModel(model);
      } catch (err) {
        const mirror = HF_MIRRORS[model];
        if (!mirror || !isNetworkBlock(err)) throw err;
        // Some networks block Ollama's download servers; get the same weights from Hugging Face.
        log.warn(`Ollama's download servers are unreachable (${(err as Error).message.slice(0, 120)}); trying Hugging Face.`);
        progress({ job: 'pull', phase: 'mirror', current: 0, total: 1,
          message: `Ollama's servers can't be reached on this network. Downloading ${model} from Hugging Face instead…` });
        await pullModel(mirror);
        updateSettings(model === s.chatModel ? { chatModel: mirror } : { embedModel: mirror });
      }
    });
  });
  r.post('/api/open-privacy-settings', () => {
    execFile('/usr/bin/open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles']);
    return { ok: true };
  });
  r.post('/api/first-run-complete', () => {
    updateSettings({ firstRunComplete: true });
    return { ok: true };
  });

  // ---- settings ----
  r.post('/api/settings', (req) => {
    const allowed: Array<keyof Settings> = ['chatModel', 'embedModel', 'roots', 'toSortFolder', 'autoApply'];
    const patch: Partial<Settings> = {};
    for (const k of allowed) if (req.body?.[k] !== undefined) (patch as any)[k] = req.body[k];
    const s = updateSettings(patch);
    return { ...s, filingRules: undefined };
  });
  r.post('/api/watch', (req) => {
    const enabled = !!req.body?.enabled;
    updateSettings({ watchEnabled: enabled });
    enabled ? startWatching() : stopWatching();
    return { watching: isWatching() };
  });

  // ---- learn ----
  r.post('/api/scan', () => background('scan', scanAll));
  r.post('/api/profile', () =>
    background('profile', async () => {
      await ensureOllama();
      await scanAll();
      await buildProfile();
    }),
  );
  r.get('/api/profile', () => ({
    rules: getSettings().filingRules,
    auto: getSettings().filingRulesAuto,
    conventions: profileReady() ? conventions() : null,
    learned: learnedRules().map((x) => ({ ...x, destLabel: label(x.dest) })),
    folders: getFolders()
      .filter((f) => f.depth <= 3)
      .map((f) => ({ path: f.path, label: label(f.path), depth: f.depth, total: f.total_files, direct: f.direct_files, exts: f.card.exts, samples: f.card.samples.slice(0, 4) })),
  }));
  r.post('/api/profile/rules', (req) => {
    const rules = String(req.body?.rules ?? '');
    updateSettings({ filingRules: rules, filingRulesAuto: rules.trim() === '' });
    return { ok: true };
  });
  r.get('/api/folders', (req) => {
    const q = (req.query.get('q') || '').toLowerCase();
    return getFolders()
      .map((f) => label(f.path))
      .filter((l) => !q || l.toLowerCase().includes(q))
      .slice(0, 50);
  });

  // ---- plans ----
  r.post('/api/plans/cleanup', () =>
    background('cleanup', async () => {
      if (!profileReady()) throw new Error('Learn your filing style first.');
      await ensureOllama();
      await scanAll();
      await planCleanup();
    }),
  );
  r.post('/api/plans/restructure', () =>
    background('restructure', async () => {
      if (!profileReady()) throw new Error('Learn your filing style first.');
      await ensureOllama();
      await scanAll();
      await planRestructure();
    }),
  );
  r.get('/api/plans/:kind', (req) => {
    const kind = req.params.kind as PlanKind;
    if (!['cleanup', 'restructure', 'watch'].includes(kind)) throw new HttpError(404, 'Unknown plan');
    const plan = latestPlan(kind);
    return { plan: plan ?? null, ops: plan ? planOps(plan.id).map(opView) : [] };
  });

  r.post('/api/ops/:id', (req) => {
    const op = getOp(Number(req.params.id));
    if (!op) throw new HttpError(404, 'No such suggestion');
    if (!['proposed', 'approved', 'rejected', 'stale', 'failed'].includes(op.status)) throw new HttpError(409, 'Already applied');
    const patch: Parameters<typeof updateOp>[1] = {};
    if (req.body?.dest !== undefined) {
      const abs = unlabel(String(req.body.dest));
      if (!enabledRoots('library').some((x) => isInside(abs, x.path))) throw new HttpError(400, 'Pick a folder inside your library.');
      if (abs !== op.dest) {
        const meta = { ...op.meta, originalDest: (op.meta as any).originalDest ?? op.dest, newFolder: !getFolders().some((f) => f.path === abs) };
        getDb().prepare('UPDATE ops SET meta_json = ? WHERE id = ?').run(JSON.stringify(meta), op.id);
        patch.dest = abs;
        patch.status = 'approved';
      }
    }
    if (req.body?.new_name !== undefined) patch.new_name = req.body.new_name || null;
    if (req.body?.status) {
      const st = String(req.body.status);
      if (!['proposed', 'approved', 'rejected'].includes(st)) throw new HttpError(400, 'Bad status');
      patch.status = st as Op['status'];
      if (st === 'rejected') rememberRejection(op);
    }
    updateOp(op.id, patch);
    return opView(getOp(op.id)!);
  });

  r.post('/api/ops/bulk', (req) => {
    const ids: number[] = req.body?.ids ?? [];
    const status = String(req.body?.status);
    if (!['proposed', 'approved', 'rejected'].includes(status)) throw new HttpError(400, 'Bad status');
    for (const id of ids) {
      const op = getOp(id);
      if (!op || !['proposed', 'approved', 'rejected'].includes(op.status)) continue;
      if (status === 'rejected' && op.status !== 'rejected') rememberRejection(op);
      updateOp(id, { status: status as Op['status'] });
    }
    return { ok: true };
  });

  r.post('/api/apply', (req) => {
    const ids: number[] = req.body?.ids ?? [];
    return background('apply', () => applyOps(ids));
  });

  // ---- history ----
  r.get('/api/history', () => listBatches());
  r.get('/api/history/:id', (req) => batchDetails(Number(req.params.id)).map((o) => ({ ...o, sourceLabel: label(o.source), destLabel: o.dest ? label(o.dest) : null })));
  r.post('/api/history/:id/undo', (req) => background('undo', () => undoBatch(Number(req.params.id))));

  // ---- the sort flow (what the app's single screen uses) ----
  r.get('/api/sort', () => {
    const last = sortResults();
    const waiting = last ? last.recommendations.filter((x) => x.status === 'proposed').length : 0;
    return { ...sortSnapshot(), last: last ? { planId: last.planId, waiting, scope: last.scope } : null };
  });
  r.post('/api/sort', (req) => {
    const scope = parseScope(req.body?.scope);
    if (isSorting() || isRunning('sort')) throw new HttpError(409, 'Already sorting.');
    void exclusive('sort', () => runSort(scope)).catch((e) => log.error(`Sort failed: ${e.message}`));
    return { started: true };
  });
  r.post('/api/sort/stop', () => {
    cancel('sort');
    return { ok: true };
  });
  r.get('/api/sort/results', () => sortResults() ?? { recommendations: [], unsure: [], checked: 0 });
  r.post('/api/sort/move', async (req) => {
    const ids: number[] = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
    const results = sortResults();
    if (!results) throw new HttpError(400, 'Nothing to move yet.');
    const movable = new Set(results.recommendations.filter((x) => x.status === 'proposed' || x.status === 'undone').map((x) => x.id));
    const chosen = ids.filter((id) => movable.has(id));
    if (!chosen.length) throw new HttpError(400, 'Those files were already moved.');
    const out = await serially(async () => {
      for (const id of chosen) updateOp(id, { status: 'approved', error: null });
      return applyOps(chosen);
    });
    return { ...out, results: sortResults(results.planId) };
  });
  r.post('/api/sort/undo', async (req) => {
    const batchId = Number(req.body?.batchId);
    if (!batchId) throw new HttpError(400, 'Which move should be undone?');
    const out = await serially(() => undoBatch(batchId));
    // Undone suggestions become suggestions again, so they can be moved later.
    getDb().prepare("UPDATE ops SET status = 'proposed', batch_id = NULL WHERE batch_id = ? AND status = 'undone'").run(batchId);
    return { ...out, results: sortResults() };
  });

  r.post('/api/reveal', (req) => {
    const p = String(req.body?.path || '');
    if (!enabledRoots().some((x) => isInside(p, x.path))) throw new HttpError(400, 'Not in a managed folder');
    execFile('/usr/bin/open', ['-R', p]);
    return { ok: true };
  });

  return r;
}

function rememberRejection(op: Op): void {
  if (op.type !== 'move' || !op.meta.name) return;
  const row = op.meta.vectorKey
    ? (getDb().prepare('SELECT vector FROM embeddings WHERE key = ? LIMIT 1').get(op.meta.vectorKey) as { vector: Uint8Array } | undefined)
    : undefined;
  recordFeedback({
    name: op.meta.name, ext: op.meta.ext ?? '', whereFrom: op.meta.whereFrom,
    proposedDest: op.dest, finalDest: null, decision: 'rejected', vector: row ? blobToVec(row.vector) : null,
  });
}

/** Moves and undos run one at a time, in the order they were asked for. */
let queue: Promise<unknown> = Promise.resolve();
function serially<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

const NEVER_SORT = ['/', '/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/private', '/opt', '/Volumes'];

function parseScope(raw: any): Scope {
  if (raw?.kind === 'computer') return { kind: 'computer' };
  if (raw?.kind === 'folder' && typeof raw.path === 'string') {
    const p = path.resolve(raw.path);
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      throw new HttpError(400, 'That folder no longer exists.');
    }
    if (!st.isDirectory()) throw new HttpError(400, 'Please choose a folder, not a file.');
    if (NEVER_SORT.includes(p) || p === HOME || isInside(p, path.join(HOME, 'Library')) || /\.(app|photoslibrary|bundle)$/i.test(p)) {
      throw new HttpError(400, 'That’s a system folder. Choose one of your own folders, or sort your whole computer.');
    }
    return { kind: 'folder', path: p };
  }
  throw new HttpError(400, 'Choose what to sort first.');
}
