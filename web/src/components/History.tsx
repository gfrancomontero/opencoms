import { useState } from 'react';
import { api, useData, useJob, type Op } from '../api';

interface Batch {
  id: number;
  created_at: string;
  undone_at: string | null;
  summary: string;
  ops: number;
}

function Details({ id }: { id: number }) {
  const { data } = useData<Op[]>(`/api/history/${id}`);
  if (!data) return <div className="muted">Loading…</div>;
  return (
    <ul className="history-ops">
      {data.map((o) => (
        <li key={o.id} className={o.status}>
          <span className={`status ${o.status}`}>{o.status}</span> {o.meta.name ?? o.sourceLabel}
          {o.dest && <> → {o.destLabel}{o.new_name ? `/${o.new_name}` : ''}</>}
          {o.type === 'trash' && ' → Trash'}
          {o.error && <small className="op-error"> {o.error}</small>}
        </li>
      ))}
    </ul>
  );
}

export default function History() {
  const undo = useJob('undo');
  const apply = useJob('apply');
  const { data } = useData<Batch[]>('/api/history', [undo.finishedKey, apply.finishedKey]);
  const [open, setOpen] = useState<number | null>(null);

  return (
    <div className="page narrow">
      <h1>History & undo</h1>
      <p className="lead">Every change OpenComs made, newest first. Undo puts each file back exactly where it was.</p>
      {!data?.length && <div className="empty">Nothing has been changed yet.</div>}
      <ul className="batches">
        {data?.map((b) => (
          <li key={b.id} className={b.undone_at ? 'undone' : ''}>
            <div className="batch-head">
              <button className="link" onClick={() => setOpen(open === b.id ? null : b.id)}>
                {new Date(b.created_at + 'Z').toLocaleString()}
              </button>
              <span>{b.summary}</span>
              {b.undone_at ? (
                <span className="tag">undone</span>
              ) : (
                <button disabled={undo.running} onClick={() => confirm('Put everything in this batch back where it was?') && api.post(`/api/history/${b.id}/undo`)}>
                  Undo
                </button>
              )}
            </div>
            {open === b.id && <Details id={b.id} />}
          </li>
        ))}
      </ul>
    </div>
  );
}
