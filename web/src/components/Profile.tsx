import { useEffect, useState } from 'react';
import { api, useData, useJob } from '../api';

interface ProfileData {
  rules: string;
  auto: boolean;
  conventions: null | {
    libraryFiles: number;
    libraryFolders: number;
    datePrefixShare: number;
    yearFolders: number;
    numberedFolders: number;
    maxDepth: number;
    medianDepth: number;
    looseInRoot: number;
  };
  learned: Array<{ pattern: string; whereFrom: string | null; destLabel: string; support: number }>;
  folders: Array<{ path: string; label: string; depth: number; total: number; direct: number; exts: Array<[string, number]>; samples: string[] }>;
}

export default function Profile() {
  const job = useJob('profile');
  const { data, reload } = useData<ProfileData>('/api/profile', [job.finishedKey]);
  const [rules, setRules] = useState('');
  const [saved, setSaved] = useState(true);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (data) {
      setRules(data.rules);
      setSaved(true);
    }
  }, [data]);

  if (!data) return <div className="page">Loading…</div>;
  const c = data.conventions;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>How you file</h1>
          <p className="lead">What OpenComs learned from your library. Edit the rules in your own words; every suggestion follows them.</p>
        </div>
        <button disabled={job.running} onClick={() => api.post('/api/profile')}>
          {job.running ? 'Learning…' : 'Learn again'}
        </button>
      </header>

      {c && (
        <div className="stats">
          <div><b>{c.libraryFiles.toLocaleString()}</b><span>files</span></div>
          <div><b>{c.libraryFolders.toLocaleString()}</b><span>folders</span></div>
          <div><b>{c.medianDepth}</b><span>typical depth (max {c.maxDepth})</span></div>
          <div><b>{Math.round(c.datePrefixShare * 100)}%</b><span>names start with a date</span></div>
          <div><b>{c.yearFolders}</b><span>year folders</span></div>
          <div><b>{c.looseInRoot}</b><span>loose at the top</span></div>
        </div>
      )}

      <div className="two-col">
        <section className="card">
          <h2>
            Your filing rules {data.auto ? <span className="tag">written by the model</span> : <span className="tag ok">edited by you</span>}
          </h2>
          <textarea
            className="rules"
            value={rules}
            onChange={(e) => {
              setRules(e.target.value);
              setSaved(false);
            }}
            placeholder="Learn your filing style first, or write your own rules here."
          />
          <div className="row">
            <button className="primary" disabled={saved} onClick={() => api.post('/api/profile/rules', { rules }).then(() => (setSaved(true), reload()))}>
              Save rules
            </button>
            {!data.auto && (
              <button onClick={() => api.post('/api/profile/rules', { rules: '' }).then(() => api.post('/api/profile'))}>
                Let the model rewrite them
              </button>
            )}
          </div>
          {data.learned.length > 0 && (
            <>
              <h3>Learned from your decisions</h3>
              <ul className="learned">
                {data.learned.map((l, i) => (
                  <li key={i}>
                    <b>{l.pattern}</b>
                    {l.whereFrom ? ` from ${l.whereFrom}` : ''} → {l.destLabel} <small>({l.support}×)</small>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="card">
          <h2>Folders</h2>
          <input className="search" placeholder="Filter folders…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <ul className="tree">
            {data.folders
              .filter((f) => !filter || f.label.toLowerCase().includes(filter.toLowerCase()))
              .slice(0, 400)
              .map((f) => (
                <li key={f.path} style={{ paddingLeft: `${f.depth * 14}px` }} title={f.samples.join('\n')}>
                  <span>📁 {f.label.split('/').pop() || f.label}</span>
                  <small>
                    {f.total} {f.exts.slice(0, 3).map(([e]) => e).join(' ')}
                  </small>
                </li>
              ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
