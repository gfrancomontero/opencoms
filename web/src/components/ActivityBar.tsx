import { useState } from 'react';
import { pct, useLive } from '../api';

export default function ActivityBar() {
  const { jobs, logs } = useLive();
  const [open, setOpen] = useState(false);
  const active = Object.values(jobs).filter((j) => !j.done);
  const last = Object.values(jobs).sort((a, b) => Number(!!a.done) - Number(!!b.done))[0];
  const shown = active[0] ?? last;

  return (
    <div className={`activity ${open ? 'open' : ''}`}>
      <button className="activity-line" onClick={() => setOpen(!open)}>
        {shown && !shown.done && <span className="spinner" />}
        <span className={shown?.error ? 'err' : ''}>{shown ? shown.message : 'Idle. Nothing leaves this Mac.'}</span>
        {shown && !shown.done && pct(shown) !== null && (
          <span className="bar">
            <span style={{ width: `${pct(shown)}%` }} />
          </span>
        )}
        <span className="toggle">{open ? 'Hide log ▾' : 'Show log ▴'}</span>
      </button>
      {open && (
        <div className="log">
          {logs.length === 0 && <div className="muted">No activity yet.</div>}
          {[...logs].reverse().map((l, i) => (
            <div key={i} className={`log-${l.level}`}>
              <time>{new Date(l.at).toLocaleTimeString()}</time> {l.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
