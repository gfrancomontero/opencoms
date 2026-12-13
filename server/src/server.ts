import { execFile } from 'node:child_process';
import { getDb } from './db.ts';
import { getSettings, updateSettings, isInside, enabledRoots, WEB_DIR, HF_MIRRORS, type Settings } from './config.ts';
import { bus, snapshot, exclusive, isRunning, cancel, progress } from './events.ts';
import { log } from './logger.ts';
import { Router, HttpError, sse } from './http.ts';
import { ensureOllama, ollamaVersion, ollamaLatestKnown, installedModels, hasModel, pullModel, upgradeOllama, isNetworkBlock } from './ollama.ts';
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
  r.get('/api/setup/ollama-latest', async () => ({ installed: await ollamaVersion(), latest: await ollamaLatestKnown() }));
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
  r.post('/api/setup/upgrade-ollama', () => background('pull', upgradeOllama));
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
