import { useEffect, useState } from 'react';
import { seedJobs, useData, useLive, type Status } from './api';
import Setup from './components/Setup';
import Profile from './components/Profile';
import PlanView from './components/PlanView';
import History from './components/History';
import SettingsView from './components/Settings';
import ActivityBar from './components/ActivityBar';

type Route = 'setup' | 'profile' | 'cleanup' | 'watch' | 'restructure' | 'history' | 'settings';

function currentRoute(): Route {
  const r = window.location.hash.replace(/^#\/?/, '') as Route;
  return (['setup', 'profile', 'cleanup', 'watch', 'restructure', 'history', 'settings'] as Route[]).includes(r) ? r : 'cleanup';
}

export default function App() {
  const [route, setRoute] = useState<Route>(currentRoute());
  const live = useLive();
  const { data: status, reload } = useData<Status>('/api/status');

  useEffect(() => {
    const on = () => setRoute(currentRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  // Refresh status whenever something finishes.
  const doneKeys = Object.values(live.jobs).filter((j) => j.done).map((j) => j.job + j.message).join('|');
  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneKeys]);
  useEffect(() => {
    const t = setInterval(reload, 15000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (status?.jobs) seedJobs(status.jobs);
  }, [status]);

  if (!status) return <div className="boot">Starting OpenComs…</div>;

  const needsSetup =
    !status.settings.firstRunComplete ||
    !status.ollama.running ||
    !status.ollama.chatModel.installed ||
    !status.ollama.embedModel.installed ||
    !status.helper ||
    !status.profileReady;
  const view: Route = needsSetup && route !== 'settings' ? 'setup' : route;
  const go = (r: Route) => (window.location.hash = `/${r}`);

  const nav: Array<{ id: Route; label: string; badge?: number; hint: string }> = [
    { id: 'cleanup', label: 'Tidy Desktop & Downloads', badge: status.pending.cleanup, hint: 'Phase 1–2' },
    { id: 'watch', label: 'New files', badge: status.pending.watch, hint: status.watching ? 'Watching' : 'Off' },
    { id: 'restructure', label: 'Tidy Documents', badge: status.pending.restructure, hint: 'Phase 4' },
    { id: 'profile', label: 'How you file', hint: `${status.counts.libraryFolders} folders` },
    { id: 'history', label: 'History & undo', hint: '' },
    { id: 'settings', label: 'Settings', hint: '' },
  ];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo">◧</span> OpenComs
        </div>
        <div className="private-pill" title="Models run on this Mac. Nothing is uploaded.">● Private · offline</div>
        <nav>
          {needsSetup && (
            <button className={view === 'setup' ? 'active' : ''} onClick={() => go('setup')}>
              <span>Set up</span>
            </button>
          )}
          {nav.map((n) => (
            <button key={n.id} className={view === n.id ? 'active' : ''} disabled={needsSetup && n.id !== 'settings'} onClick={() => go(n.id)}>
              <span>{n.label}</span>
              {n.badge ? <span className="badge">{n.badge}</span> : <small>{n.hint}</small>}
            </button>
          ))}
        </nav>
        {status.access.blocked.length > 0 && !needsSetup && (
          <button className="warn-box" onClick={() => go('setup')}>
            macOS is blocking {status.access.blocked.map((b) => b.split('/').pop()).join(', ')}. Fix it →
          </button>
        )}
      </aside>
      <main>
        {view === 'setup' && <Setup status={status} reload={reload} />}
        {view === 'profile' && <Profile />}
        {view === 'cleanup' && <PlanView kind="cleanup" />}
        {view === 'watch' && <PlanView kind="watch" watching={status.watching} reloadStatus={reload} />}
        {view === 'restructure' && <PlanView kind="restructure" />}
        {view === 'history' && <History />}
        {view === 'settings' && <SettingsView status={status} reload={reload} />}
      </main>
      <ActivityBar />
    </div>
  );
}
