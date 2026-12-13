import { useEffect, useMemo, useState } from 'react';
import { api, pct, useData, useJob, type Op, type Plan } from '../api';

const TITLES = {
  cleanup: {
    title: 'Tidy Desktop & Downloads',
    lead: 'Suggestions for every loose item, based on how you already file. Approve what looks right, then apply. You can undo it all later.',
    button: 'Make a cleanup plan',
  },
  watch: {
    title: 'New files',
    lead: 'While watching is on, new files on your Desktop and in Downloads get a suggestion about a minute after they arrive.',
    button: '',
  },
  restructure: {
    title: 'Tidy Documents',
    lead: 'Suggestions for your library itself: empty folders, folders nested in themselves, duplicate folders, inconsistent names, loose and misfiled documents.',
    button: 'Review my Documents',
  },
} as const;

const CATEGORY: Record<string, string> = {
  file: 'File it',
  refile: 'Misfiled',
  unsure: 'Not sure',
  duplicate: 'Duplicates',
  trash: 'Leftovers',
  empty: 'Empty folders',
  flatten: 'Nested folders',
  merge: 'Duplicate folders',
  rename: 'Folder names',
};

function size(n?: number) {
  if (!n) return '';
  if (n < 1024 ** 2) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

function icon(op: Op) {
  if (op.type === 'trash') return '🗑';
  if (op.type === 'rmdir') return '⌫';
  if (op.type === 'merge' || op.type === 'flatten') return '⇲';
  if (op.meta.kind === 'folder') return '📁';
  if (op.meta.kind === 'project') return '⌘';
  if (/png|jpe?g|heic|gif|webp/.test(op.meta.ext ?? '')) return '🖼';
  if (op.meta.ext === '.pdf') return '📕';
  return '📄';
}

function Confidence({ v }: { v: number }) {
  const cls = v >= 0.8 ? 'hi' : v >= 0.55 ? 'mid' : 'lo';
  return <span className={`conf ${cls}`} title="How sure the model is">{Math.round(v * 100)}%</span>;
}

function DestEditor({ op, onDone }: { op: Op; onDone: () => void }) {
  const [q, setQ] = useState(op.destLabel ?? '');
  const { data } = useData<string[]>(`/api/folders?q=${encodeURIComponent(q)}`, [q]);
  const save = (dest: string) => api.post(`/api/ops/${op.id}`, { dest }).then(onDone);
  return (
    <div className="dest-editor">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save(q)} />
      <div className="dest-options">
        {op.meta.candidates?.map((c) => (
          <button key={c.path} onClick={() => save(c.label)}>
            {c.label}
          </button>
        ))}
        {data?.filter((d) => !op.meta.candidates?.some((c) => c.label === d)).slice(0, 8).map((d) => (
          <button key={d} onClick={() => save(d)}>
            {d}
          </button>
        ))}
      </div>
      <small className="muted">Type a path to create a new folder, e.g. Documents/Travel/2026 Dubai, then press Enter.</small>
    </div>
  );
}

function OpRow({ op, reload }: { op: Op; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const done = ['applied', 'undone'].includes(op.status);
  const set = (status: string) => api.post(`/api/ops/${op.id}`, { status }).then(reload);
  const name = op.meta.name ?? op.sourceLabel.split('/').pop();

  return (
    <li className={`op ${op.status}`}>
      <div className="op-main">
        <span className="op-icon">{icon(op)}</span>
        <div className="op-text">
          <div className="op-title">
            <button className="link" onClick={() => api.post('/api/reveal', { path: op.source })} title="Show in Finder">
              {name}
            </button>
            {op.new_name && <span className="rename"> → renamed “{op.new_name}”</span>}
            <small className="muted"> {op.sourceLabel.split('/').slice(0, -1).join('/')} {size(op.meta.size)}</small>
          </div>
          <div className="op-dest">
            {op.type === 'move' && (
              <>
                <span className="arrow">→</span>
                {editing ? (
                  <DestEditor op={op} onDone={() => (setEditing(false), reload())} />
                ) : (
                  <button className="dest" disabled={done} onClick={() => setEditing(true)} title="Change destination">
                    {op.destLabel}
                    {op.meta.newFolder && <span className="tag">new folder</span>}
                  </button>
                )}
              </>
            )}
            {(op.type === 'merge' || op.type === 'flatten') && (
              <>
                <span className="arrow">→</span> contents into <b>{op.destLabel}</b>
              </>
            )}
            {op.type === 'trash' && <span className="arrow">→ Trash</span>}
            {op.type === 'rmdir' && <span className="arrow">→ remove empty folder</span>}
          </div>
          <div className="op-reason">
            {op.reason}
            {(op.meta.excerpt || op.meta.children?.length || op.meta.whereFrom) && (
              <button className="link small" onClick={() => setMore(!more)}>
                {more ? 'less' : 'why?'}
              </button>
            )}
          </div>
          {more && (
            <div className="op-more">
              {op.meta.whereFrom && <div>Downloaded from {op.meta.whereFrom}</div>}
              {op.meta.rule && <div>Learned rule: {op.meta.rule}</div>}
              {op.meta.children && <div>Contains: {op.meta.children.join(', ')}</div>}
              {op.meta.excerpt && <blockquote>{op.meta.excerpt}</blockquote>}
              {op.meta.candidates && (
                <div>
                  Other matches: {op.meta.candidates.map((c) => `${c.label} (${Math.round(c.score * 100)})`).join(' · ')}
                </div>
              )}
            </div>
          )}
          {op.error && <div className="op-error">{op.error}</div>}
        </div>
        <Confidence v={op.confidence} />
        <div className="op-actions">
          {done || op.status === 'failed' ? (
            <span className={`status ${op.status}`}>{op.status}</span>
          ) : op.status === 'stale' ? (
            <span className="status stale" title={op.error ?? ''}>skipped</span>
          ) : (
            <>
              <button className={`approve ${op.status === 'approved' ? 'on' : ''}`} onClick={() => set(op.status === 'approved' ? 'proposed' : 'approved')} title="Approve">
                ✓
              </button>
              <button className={`reject ${op.status === 'rejected' ? 'on' : ''}`} onClick={() => set(op.status === 'rejected' ? 'proposed' : 'rejected')} title="Leave it where it is">
                ✕
              </button>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

export default function PlanView({ kind, watching, reloadStatus }: { kind: 'cleanup' | 'watch' | 'restructure'; watching?: boolean; reloadStatus?: () => void }) {
  const job = useJob(kind);
  const apply = useJob('apply');
  const watchJob = useJob('watch');
  const { data, reload } = useData<{ plan: Plan | null; ops: Op[] }>(`/api/plans/${kind}`, [job.finishedKey, apply.finishedKey, watchJob.finishedKey]);
  const [cat, setCat] = useState<string>('all');
  const [showDone, setShowDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const t = TITLES[kind];

  // Show suggestions as they arrive while a plan is being made.
  useEffect(() => {
    if (!job.running) return;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.running]);

  const ops = data?.ops ?? [];
  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const o of ops) if (!['applied', 'undone'].includes(o.status)) m.set(o.meta.category ?? 'file', (m.get(o.meta.category ?? 'file') ?? 0) + 1);
    return [...m.entries()];
  }, [ops]);
  const visible = ops.filter((o) => (cat === 'all' || (o.meta.category ?? 'file') === cat) && (showDone || !['applied', 'undone'].includes(o.status)));
  const approved = ops.filter((o) => o.status === 'approved');
  const open = visible.filter((o) => o.status === 'proposed');
  const doneCount = ops.filter((o) => ['applied', 'undone'].includes(o.status)).length;

  // Group moves by destination so it reads like "these 6 go to Finance/Receipts".
  const groups = useMemo(() => {
    const m = new Map<string, Op[]>();
    for (const o of visible) {
      const key = o.type === 'move' ? o.destLabel ?? '' : CATEGORY[o.meta.category ?? ''] ?? o.type;
      m.set(key, [...(m.get(key) ?? []), o]);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [visible]);

  const bulk = (ids: number[], status: string) => api.post('/api/ops/bulk', { ids, status }).then(reload).catch((e) => setErr(e.message));
  const start = () => api.post(`/api/plans/${kind}`).catch((e) => setErr(e.message));

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{t.title}</h1>
          <p className="lead">{t.lead}</p>
        </div>
        <div className="row">
          {kind === 'watch' ? (
            <label className="switch">
              <input type="checkbox" checked={!!watching} onChange={(e) => api.post('/api/watch', { enabled: e.target.checked }).then(reloadStatus)} />
              <span>Watch for new files</span>
            </label>
          ) : (
            <button className="primary" disabled={job.running} onClick={start}>
              {job.running ? 'Working…' : data?.plan ? 'Make a fresh plan' : t.button}
            </button>
          )}
        </div>
      </header>

      {err && <div className="error">{err}</div>}
      {job.running && job.progress && (
        <div className="progress card">
          <div>{job.progress.message}</div>
          {pct(job.progress) !== null && (
            <div className="bar">
              <span style={{ width: `${pct(job.progress)}%` }} />
            </div>
          )}
          <div className="row">
            <small className="muted">The model looks at each item in turn; this can take a few minutes.</small>
            <button className="link small" onClick={() => api.post(`/api/jobs/${kind}/cancel`)}>
              Stop
            </button>
          </div>
        </div>
      )}

      {data?.plan && (
        <div className="toolbar">
          <div className="chips">
            <button className={cat === 'all' ? 'chip on' : 'chip'} onClick={() => setCat('all')}>
              All {ops.length - doneCount}
            </button>
            {cats.map(([c, n]) => (
              <button key={c} className={cat === c ? 'chip on' : 'chip'} onClick={() => setCat(c)}>
                {CATEGORY[c] ?? c} {n}
              </button>
            ))}
          </div>
          <div className="row">
            <button disabled={!open.length} onClick={() => bulk(open.filter((o) => o.confidence >= 0.8).map((o) => o.id), 'approved')}>
              Approve confident ones
            </button>
            <button disabled={!open.length} onClick={() => bulk(open.map((o) => o.id), 'approved')}>
              Approve all shown
            </button>
            <button
              className="primary"
              disabled={!approved.length || apply.running}
              onClick={() => api.post('/api/apply', { ids: approved.map((o) => o.id) }).catch((e) => setErr(e.message))}
            >
              {apply.running ? 'Applying…' : `Apply ${approved.length} approved`}
            </button>
          </div>
        </div>
      )}

      {!data?.plan && !job.running && (
        <div className="empty">
          {kind === 'watch' ? 'Nothing new yet. Turn on watching and new files will show up here.' : 'No plan yet.'}
        </div>
      )}
      {data?.plan && visible.length === 0 && !job.running && (
        <div className="empty">{doneCount ? 'All done here. ✨' : 'Nothing to suggest. Your files already look tidy.'}</div>
      )}

      {groups.map(([g, list]) => (
        <section key={g} className="group">
          <h3>
            {g} <small className="muted">{list.length}</small>
          </h3>
          <ul className="ops">
            {list.map((o) => (
              <OpRow key={o.id} op={o} reload={reload} />
            ))}
          </ul>
        </section>
      ))}

      {doneCount > 0 && (
        <button className="link" onClick={() => setShowDone(!showDone)}>
          {showDone ? 'Hide' : 'Show'} {doneCount} already applied
        </button>
      )}
    </div>
  );
}
