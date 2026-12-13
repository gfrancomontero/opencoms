import { useEffect, useRef, useState } from 'react';
import { api, refreshLive, useLive, type Results as ResultsData, type Scope } from './api';
import { notify, openPrivacySettings } from './native';
import Home from './screens/Home';
import Working from './screens/Working';
import Results from './screens/Results';
import { Icon } from './ui/Icon';
import { Spinner, plural } from './ui/Parts';

type View = 'home' | 'results';

export default function App() {
  const live = useLive();
  const [view, setView] = useState<View>('home');
  const [results, setResults] = useState<ResultsData | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const seenFinish = useRef<number | null>(null);
  const s = live.state;

  async function openResults() {
    const r = await api.get<ResultsData>('/api/sort/results');
    if (!('planId' in r)) return;
    setResults(r);
    setView('results');
  }

  // When a sort finishes, go straight to what it found.
  useEffect(() => {
    if (s?.state !== 'done' || !s.finishedAt || seenFinish.current === s.finishedAt) return;
    const first = seenFinish.current === null && Date.now() - s.finishedAt > 5000;
    seenFinish.current = s.finishedAt;
    if (first) return; // finished long ago (page reload): stay where we are
    void openResults().then(() => {
      void refreshLive();
    });
    notify('Done sorting', 'Have a look at what I found.');
  }, [s?.state, s?.finishedAt]);

  const restart = () => {
    setView('home');
    setResults(null);
    setDismissed(s?.startedAt ?? Date.now());
    void refreshLive();
  };

  let screen: React.ReactNode;
  let key: string;
  if (!live.loaded || !s) {
    key = 'boot';
    screen = (
      <main className="screen boot">
        <Spinner size={22} />
        <p>{live.connected ? 'Getting ready…' : 'Starting OpenComs…'}</p>
      </main>
    );
  } else if (s.state === 'running') {
    key = 'working';
    screen = <Working state={s} story={live.story} onBack={restart} />;
  } else if (s.state === 'needs-access' && dismissed !== s.startedAt) {
    key = 'access';
    screen = <Access scope={s.scope} blocked={s.blocked} onBack={restart} />;
  } else if ((s.state === 'error' || s.state === 'stopped') && dismissed !== s.startedAt) {
    key = 'working';
    screen = <Working state={s} story={live.story} onBack={restart} />;
  } else if (view === 'results' && results) {
    key = `results-${results.planId}`;
    screen = <Results initial={results} onRestart={restart} />;
  } else {
    key = 'home';
    screen = <Home waiting={live.last?.waiting ?? 0} onReview={openResults} />;
  }

  return (
    <div className="app">
      <Backdrop />
      <div className="titlebar" aria-hidden="true">
        <span className="wordmark">
          <Logo /> OpenComs
        </span>
      </div>
      <div className="stage-area" key={key}>
        {screen}
      </div>
    </div>
  );
}

/** macOS needs to let OpenComs in before it can look at your files. */
function Access({ scope, blocked, onBack }: { scope: Scope | null; blocked: string[]; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    if (!scope) return;
    setBusy(true);
    try {
      await api.post('/api/sort', { scope });
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="screen access">
      <div className="access-icon rise" style={{ ['--i' as string]: 0 }}>
        <Icon name="shield" size={34} strokeWidth={1.6} />
      </div>
      <h1 className="rise" style={{ ['--i' as string]: 1 }}>
        First, let OpenComs see your files
      </h1>
      <p className="lead rise" style={{ ['--i' as string]: 2 }}>
        macOS keeps your files private until you say otherwise. OpenComs only reads them on this Mac, and nothing ever leaves it.
        {blocked.length > 0 && <> Right now it can’t open {plural(blocked.length, 'folder')}: {blocked.map((b) => b.replace(/^\/Users\/[^/]+\//, '')).join(', ')}.</>}
      </p>
      <ol className="steps glass rise" style={{ ['--i' as string]: 3 }}>
        <li>
          <span className="step-n">1</span> Click <b>Open System Settings</b> below.
        </li>
        <li>
          <span className="step-n">2</span> Turn on <b>OpenComs</b> under Full Disk Access.
        </li>
        <li>
          <span className="step-n">3</span> When macOS asks, choose <b>Quit &amp; Reopen</b>. Then press Go again.
        </li>
      </ol>
      <div className="access-actions rise" style={{ ['--i' as string]: 4 }}>
        <button className="ghost" onClick={onBack}>
          <Icon name="arrowLeft" size={14} /> Back
        </button>
        <button className="ghost" onClick={retry} disabled={busy}>
          {busy ? <Spinner size={14} /> : null} Try again
        </button>
        <button className="primary" onClick={openPrivacySettings}>
          Open System Settings
        </button>
      </div>
    </main>
  );
}

function Logo() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="lg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--accent-a)" />
          <stop offset="1" stopColor="var(--accent-b)" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="22" height="22" rx="6.5" fill="url(#lg)" />
      <path d="M7 12.4l3.2 3.2L17.2 8.6" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Slow, soft color fields behind the glass. */
function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <span className="blob b1" />
      <span className="blob b2" />
      <span className="blob b3" />
      <span className="grain" />
    </div>
  );
}
