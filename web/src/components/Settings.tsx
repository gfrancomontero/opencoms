import { useState } from 'react';
import { api, type RootConfig, type Status } from '../api';

export default function SettingsView({ status, reload }: { status: Status; reload: () => void }) {
  const s = status.settings;
  const [roots, setRoots] = useState<RootConfig[]>(s.roots);
  const [chatModel, setChat] = useState(s.chatModel);
  const [embedModel, setEmbed] = useState(s.embedModel);
  const [toSort, setToSort] = useState(s.toSortFolder);
  const [newRoot, setNewRoot] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  const save = (patch: object) =>
    api
      .post('/api/settings', patch)
      .then(() => (setMsg('Saved.'), reload()))
      .catch((e) => setMsg(e.message));

  return (
    <div className="page narrow">
      <h1>Settings</h1>
      {msg && <div className="note">{msg}</div>}

      <section className="card">
        <h2>Folders</h2>
        <p className="muted">
          <b>To tidy</b> folders are cleaned up (only their top level). <b>Library</b> folders are your filing system and
          where things get filed.
        </p>
        <ul className="roots edit">
          {roots.map((r, i) => (
            <li key={r.path}>
              <input
                type="checkbox"
                checked={r.enabled}
                onChange={(e) => setRoots(roots.map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x)))}
              />
              <code>{r.path.replace(/^\/Users\/[^/]+/, '~')}</code>
              <select value={r.role} onChange={(e) => setRoots(roots.map((x, j) => (j === i ? { ...x, role: e.target.value as RootConfig['role'] } : x)))}>
                <option value="inbox">To tidy</option>
                <option value="library">Library</option>
              </select>
              <button className="link" onClick={() => setRoots(roots.filter((_, j) => j !== i))}>
                remove
              </button>
            </li>
          ))}
        </ul>
        <div className="row">
          <input placeholder="/Users/you/Some Folder" value={newRoot} onChange={(e) => setNewRoot(e.target.value)} />
          <button
            disabled={!newRoot.startsWith('/')}
            onClick={() => (setRoots([...roots, { path: newRoot.replace(/\/+$/, ''), role: 'library', enabled: true }]), setNewRoot(''))}
          >
            Add folder
          </button>
        </div>
        <label>
          Unsure items go to <code>{roots.find((r) => r.role === 'library' && r.enabled)?.path.split('/').pop()}/</code>
          <input value={toSort} onChange={(e) => setToSort(e.target.value)} />
        </label>
        <button className="primary" onClick={() => save({ roots, toSortFolder: toSort })}>
          Save folders
        </button>
      </section>

      <section className="card">
        <h2>Models</h2>
        <p className="muted">Any Ollama model works. Larger models file more accurately but run slower.</p>
        <label>
          Filing model
          <input list="chat-models" value={chatModel} onChange={(e) => setChat(e.target.value)} />
          <datalist id="chat-models">
            <option value="gemma4:12b">Balanced (default, 7.7 GB)</option>
            <option value="gemma4:e4b">Fast (6.6 GB)</option>
            <option value="gemma4:26b-a4b">Most accurate (16 GB)</option>
          </datalist>
        </label>
        <label>
          Embedding model
          <input list="embed-models" value={embedModel} onChange={(e) => setEmbed(e.target.value)} />
          <datalist id="embed-models">
            <option value="qwen3-embedding:0.6b">Multilingual (default)</option>
            <option value="embeddinggemma-2:270m">Multilingual, smaller</option>
            <option value="bge-m3">Multilingual, classic</option>
          </datalist>
        </label>
        <button className="primary" onClick={() => save({ chatModel, embedModel })}>
          Save models
        </button>
        {embedModel !== s.embedModel && <p className="muted small">Changing the embedding model means learning your filing style again.</p>}
      </section>

      <section className="card">
        <h2>Automation</h2>
        <label className="switch">
          <input type="checkbox" checked={s.autoApply} onChange={(e) => save({ autoApply: e.target.checked })} />
          <span>
            File new items automatically when they match a rule you've confirmed at least 3 times (92%+ confidence). Everything
            else still waits for you. Automatic moves appear in History and can be undone.
          </span>
        </label>
      </section>
    </div>
  );
}
