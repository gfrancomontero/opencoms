import { useState } from 'react';
import { api, pct, useJob, useData, type Status } from '../api';

function Step({ n, title, ok, children }: { n: number; title: string; ok: boolean; children: React.ReactNode }) {
  return (
    <section className={`step ${ok ? 'ok' : ''}`}>
      <div className="step-n">{ok ? '✓' : n}</div>
      <div className="step-body">
        <h3>{title}</h3>
        {children}
      </div>
    </section>
  );
}

export default function Setup({ status, reload }: { status: Status; reload: () => void }) {
  const pull = useJob('pull');
  const profile = useJob('profile');
  const [err, setErr] = useState<string | null>(null);
  const latest = useData<{ installed: string | null; latest: string | null }>('/api/setup/ollama-latest');
  const o = status.ollama;
  const modelsOk = o.running && o.chatModel.installed && o.embedModel.installed;
  const accessOk = status.access.blocked.length === 0 && (status.access.waiting ?? []).length === 0;
  const outdated = latest.data?.latest && o.version && latest.data.latest !== o.version;

  const run = (p: Promise<unknown>) => p.then(reload).catch((e) => setErr(e.message));

  return (
    <div className="page narrow">
      <h1>Set up OpenComs</h1>
      <p className="lead">
        OpenComs learns how you already file things, then suggests where every loose file on your Desktop and in
        Downloads belongs. Nothing moves until you approve it, and every change can be undone.
      </p>
      {err && <div className="error">{err}</div>}

      <Step n={1} title="Everything stays on this Mac" ok={!!status.settings.firstRunComplete}>
        <ul className="checks">
          <li>The AI models run locally through Ollama. No document text is sent anywhere.</li>
          <li>Your index and history live in <code>~/.opencoms</code>. No accounts, no tracking.</li>
          <li>Files are only moved after you approve them, never deleted. Duplicates go to the Trash, where you can put them back.</li>
          <li>The internet is used only to download or update the AI engine and models, and only when you click.</li>
        </ul>
        {!status.settings.firstRunComplete && (
          <button className="primary" onClick={() => run(api.post('/api/first-run-complete'))}>
            Sounds good
          </button>
        )}
      </Step>

      <Step n={2} title="Local AI engine" ok={modelsOk && !outdated}>
        <table className="kv">
          <tbody>
            <tr>
              <td>Ollama</td>
              <td>
                {o.running ? `Running, version ${o.version}` : 'Not running'}
                {outdated && <span className="tag warn">Update available: {latest.data?.latest}</span>}
              </td>
              <td>
                {!o.running && <button onClick={() => run(api.post('/api/setup/start-ollama'))}>Start</button>}
                {outdated && (
                  <button disabled={pull.running} onClick={() => run(api.post('/api/setup/upgrade-ollama'))}>
                    Update Ollama
                  </button>
                )}
              </td>
            </tr>
            {[
              { m: o.chatModel, what: 'decides where things go' },
              { m: o.embedModel, what: 'understands what files are about (multilingual)' },
            ].map(({ m, what }) => (
              <tr key={m.name}>
                <td>
                  <code>{m.name}</code>
                </td>
                <td>{m.installed ? `Installed · ${what}` : `Needed · ${what}`}</td>
                <td>
                  <button disabled={pull.running || !o.running} onClick={() => run(api.post('/api/setup/pull', { model: m.name }))}>
                    {m.installed ? 'Check for update' : 'Download'}
                  </button>
                </td>
              </tr>
            ))}
            <tr>
              <td>Helper</td>
              <td>{status.helper ? 'Ready (PDF text, OCR, Trash)' : 'Missing. Rebuild the app with scripts/build-app.sh.'}</td>
              <td />
            </tr>
          </tbody>
        </table>
        {pull.running && pull.progress && (
          <div className="progress">
            <div>{pull.progress.message}</div>
            {pct(pull.progress) !== null && (
              <div className="bar">
                <span style={{ width: `${pct(pull.progress)}%` }} />
              </div>
            )}
          </div>
        )}
      </Step>

      <Step n={3} title="Folder access" ok={accessOk}>
        <ul className="roots">
          {status.access.roots.map((r) => (
            <li key={r.path}>
              <span className={r.readable ? 'dot ok' : 'dot bad'} />
              <code>{r.path.replace(/^\/Users\/[^/]+/, '~')}</code>
              <small>{r.role === 'inbox' ? 'to tidy' : 'your filing system'}</small>
              {!r.readable && (
                <span className="tag warn">
                  {!r.exists ? 'Not found' : r.error === 'WAITING' ? 'Waiting for you to answer the macOS prompt' : 'Blocked by macOS'}
                </span>
              )}
            </li>
          ))}
        </ul>
        {(status.access.waiting ?? []).length > 0 && (
          <p className="note">macOS is asking whether OpenComs may open these folders. Click <b>Allow</b> in the dialog (it may be behind this window).</p>
        )}
        {!accessOk && (
          <div className="howto">
            <p>
              macOS protects Documents and Desktop. Give OpenComs <b>Full Disk Access</b> so it can read them:
            </p>
            <ol>
              <li>Click the button below to open System Settings › Privacy & Security › Full Disk Access.</li>
              <li>Turn on <b>OpenComs</b> (use + to add it from Applications if it isn't listed).</li>
              <li>Quit OpenComs from the menu bar and open it again.</li>
            </ol>
            <button className="primary" onClick={() => api.post('/api/open-privacy-settings')}>
              Open Privacy Settings
            </button>
            <p className="muted small">
              Running from a terminal during development? Grant access to your terminal app instead.
            </p>
          </div>
        )}
      </Step>

      <Step n={4} title="Learn how you file" ok={status.profileReady}>
        <p>
          OpenComs reads the folder structure of your library and a few files from each folder, then writes down your
          filing rules. You can edit them afterwards.
        </p>
        <button className="primary" disabled={profile.running || !modelsOk || !status.helper} onClick={() => run(api.post('/api/profile'))}>
          {status.profileReady ? 'Learn again' : 'Learn my filing style'}
        </button>
        {!accessOk && <span className="muted small"> Works with what it can read now; better with full access.</span>}
        {profile.running && profile.progress && (
          <div className="progress">
            <div>{profile.progress.message}</div>
            {pct(profile.progress) !== null && (
              <div className="bar">
                <span style={{ width: `${pct(profile.progress)}%` }} />
              </div>
            )}
          </div>
        )}
        {status.profileReady && (
          <p>
            <a href="#/cleanup" className="button primary">
              Continue to cleanup →
            </a>
          </p>
        )}
      </Step>
    </div>
  );
}
