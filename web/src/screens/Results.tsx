import { useEffect, useState } from 'react';
import { api, type Recommendation, type Results as ResultsData } from '../api';
import { notify, revealInFinder } from '../native';
import { Icon } from '../ui/Icon';
import { Crumbs, FileBadge, Spinner, plural, wherePhrase } from '../ui/Parts';

type Busy = Record<number, 'moving' | 'undoing'>;

interface MoveResponse {
  applied: number;
  failed: number;
  stale: number;
  results: ResultsData;
}

export default function Results({ initial, onRestart }: { initial: ResultsData; onRestart: () => void }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<Busy>({});
  const [bulk, setBulk] = useState<'moving' | 'undoing' | null>(null);
  const [showUnsure, setShowUnsure] = useState(false);

  useEffect(() => setData(initial), [initial]);

  const recs = data.recommendations;
  const pending = recs.filter((r) => r.status === 'proposed' || r.status === 'undone' || r.status === 'failed' || r.status === 'stale');
  const moved = recs.filter((r) => r.status === 'applied');
  const fine = Math.max(0, (data.found?.files ?? data.checked) - recs.length - data.unsure.length);
  const allDone = recs.length > 0 && pending.length === 0;

  useEffect(() => {
    document.title = pending.length ? `${plural(pending.length, 'file')} to move · OpenComs` : 'OpenComs';
  }, [pending.length]);

  const mark = (id: number, v: Busy[number] | null) =>
    setBusy((b) => {
      const n = { ...b };
      if (v) n[id] = v;
      else delete n[id];
      return n;
    });

  async function moveOne(id: number) {
    mark(id, 'moving');
    try {
      const r = await api.post<MoveResponse>('/api/sort/move', { ids: [id] });
      setData(r.results);
    } catch (e: any) {
      setData((d) => ({ ...d, recommendations: d.recommendations.map((x) => (x.id === id ? { ...x, status: 'failed', error: e.message } : x)) }));
    } finally {
      mark(id, null);
    }
  }

  async function undoOne(rec: Recommendation) {
    if (!rec.batchId) return;
    mark(rec.id, 'undoing');
    try {
      const r = await api.post<{ results: ResultsData }>('/api/sort/undo', { batchId: rec.batchId });
      setData(r.results);
    } finally {
      mark(rec.id, null);
    }
  }

  // One file at a time: every move stays individually undoable, and the list settles in order.
  async function moveAll() {
    setBulk('moving');
    for (const r of pending) await moveOne(r.id);
    setBulk(null);
    notify('All tidy', `Moved ${plural(pending.length, 'file')}.`);
  }

  async function undoAll() {
    setBulk('undoing');
    for (const r of [...moved].reverse()) await undoOne(r);
    setBulk(null);
  }

  const heading = recs.length === 0
    ? 'Everything is already where it belongs.'
    : allDone
      ? 'All tidy.'
      : 'So, I think we need to move files around.';
  const lead = recs.length === 0
    ? `I checked ${plural(data.checked, 'file')} and none of them are in the wrong place.`
    : allDone
      ? `Moved ${plural(moved.length, 'file')}. Changed your mind? Undo any of them.`
      : 'Mostly it looks good, but we need to change:';

  return (
    <main className="screen results">
      <header className="results-head rise" style={{ ['--i' as string]: 0 }}>
        {recs.length === 0 || allDone ? (
          <div className="done-mark">
            <Icon name="check" size={30} strokeWidth={2.4} />
          </div>
        ) : null}
        <h1>{heading}</h1>
        <p className="lead">{lead}</p>
        <div className="stats">
          {pending.length > 0 && <span className="stat accent">{plural(pending.length, 'file')} to move</span>}
          {moved.length > 0 && <span className="stat good">{plural(moved.length, 'file')} moved</span>}
          {fine > 0 && <span className="stat">{fine.toLocaleString('en-US')} already in the right place</span>}
          {data.unsure.length > 0 && (
            <button className="stat warn" onClick={() => setShowUnsure((v) => !v)} aria-expanded={showUnsure}>
              {data.unsure.length} I wasn’t sure about
              <Icon name="chevronDown" size={12} className={showUnsure ? 'flip' : ''} />
            </button>
          )}
        </div>
      </header>

      {showUnsure && (
        <section className="unsure glass">
          <p>I wasn’t sure about these, so I left them where they are:</p>
          <ul>
            {data.unsure.map((u, i) => (
              <li key={i}>
                <b>{u.name}</b> <span>{wherePhrase(u.from)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ol className="recs">
        {recs.map((r, i) => (
          <RecCard
            key={r.id}
            rec={r}
            index={i}
            busy={busy[r.id]}
            locked={bulk != null}
            onMove={() => moveOne(r.id)}
            onUndo={() => undoOne(r)}
          />
        ))}
      </ol>

      <div className="dock-spacer" />
      <div className="dock glass-strong" role="toolbar" aria-label="Actions">
        {pending.length > 0 ? (
          <>
            <span className="dock-text">
              <b>{pending.length}</b> {pending.length === 1 ? 'file' : 'files'} to move
            </span>
            <button className="ghost" onClick={onRestart} disabled={bulk != null}>
              Start over
            </button>
            <button className="primary" onClick={moveAll} disabled={bulk != null}>
              {bulk === 'moving' ? <Spinner size={15} /> : <Icon name="sparkle" size={16} />}
              {bulk === 'moving' ? 'Moving…' : pending.length === 1 ? 'Move it' : `Move all ${pending.length}`}
            </button>
          </>
        ) : (
          <>
            <span className="dock-text">{moved.length ? <><b>{moved.length}</b> moved</> : 'Nothing to move'}</span>
            {moved.length > 0 && (
              <button className="ghost" onClick={undoAll} disabled={bulk != null}>
                {bulk === 'undoing' ? <Spinner size={14} /> : <Icon name="undo" size={15} />}
                Undo all
              </button>
            )}
            <button className="primary" onClick={onRestart} disabled={bulk != null}>
              Sort something else
            </button>
          </>
        )}
      </div>
    </main>
  );
}

function RecCard({
  rec, index, busy, locked, onMove, onUndo,
}: {
  rec: Recommendation;
  index: number;
  busy?: 'moving' | 'undoing';
  locked: boolean;
  onMove: () => void;
  onUndo: () => void;
}) {
  const moved = rec.status === 'applied';
  const failed = rec.status === 'failed' || rec.status === 'stale';
  return (
    <li className={`rec glass rise ${moved ? 'moved' : ''} ${failed ? 'failed' : ''}`} style={{ ['--i' as string]: Math.min(index + 1, 12) }}>
      <FileBadge ext={rec.ext} kind={rec.kind} />
      <div className="rec-body">
        <div className="rec-name" title={rec.name}>
          {moved && rec.newName ? rec.newName : rec.name}
        </div>

        {moved ? (
          <div className="rec-route">
            <span className="moved-label">
              <Icon name="check" size={13} strokeWidth={2.6} /> Moved to
            </span>
            <Crumbs parts={rec.to} accent />
          </div>
        ) : (
          <div className="rec-route">
            <span className="route-label">Now</span>
            <Crumbs parts={rec.from} />
            <Icon name="arrowRight" size={15} className="route-arrow" />
            <span className="route-label">Move to</span>
            <Crumbs parts={rec.to} accent />
            {rec.newFolder && <span className="badge">New folder</span>}
          </div>
        )}

        {!moved && rec.newName && (
          <div className="rec-rename">
            <Icon name="rename" size={13} /> and rename it <b>{rec.newName}</b>
          </div>
        )}
        {!moved && (
          <p className="rec-reason">
            <span>The reason:</span> {rec.reason}
          </p>
        )}
        {failed && (
          <p className="rec-error">
            <Icon name="warning" size={13} />
            {rec.status === 'stale' ? 'This file changed or moved since I looked at it, so I left it alone.' : rec.error || 'Couldn’t move this file.'}
          </p>
        )}
      </div>

      <div className="rec-actions">
        {moved ? (
          <>
            <button className="link" onClick={() => revealInFinder(rec)}>
              <Icon name="finder" size={14} /> Show in Finder
            </button>
            <button className="link" onClick={onUndo} disabled={!!busy || locked}>
              {busy === 'undoing' ? <Spinner size={12} /> : <Icon name="undo" size={14} />} Undo
            </button>
          </>
        ) : (
          <button className="move" onClick={onMove} disabled={!!busy || locked}>
            {busy === 'moving' ? <Spinner size={14} /> : null}
            {busy === 'moving' ? 'Moving…' : failed ? 'Try again' : 'Move now'}
            {!busy && <Icon name="arrowRight" size={15} strokeWidth={2.2} />}
          </button>
        )}
      </div>
    </li>
  );
}
