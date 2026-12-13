import { useEffect, useState } from 'react';
import { api, markStarting, refreshLive, type Scope } from '../api';
import { pickFolder } from '../native';
import { Icon } from '../ui/Icon';
import { Spinner, plural } from '../ui/Parts';

const SAVED = 'opencoms.scope';

function savedScope(): Scope | null {
  try {
    return JSON.parse(localStorage.getItem(SAVED) || 'null');
  } catch {
    return null;
  }
}

function folderName(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? p;
}

/** "~/Documents/Work" for display. */
function prettyPath(p: string): string {
  return p.replace(/^\/Users\/[^/]+/, '~');
}

export default function Home({ waiting, onReview }: { waiting: number; onReview: () => void }) {
  const [scope, setScope] = useState<Scope | null>(savedScope);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (scope) localStorage.setItem(SAVED, JSON.stringify(scope));
  }, [scope]);

  useEffect(() => {
    document.title = 'OpenComs';
  }, []);

  const chooseFolder = async () => {
    setErr(null);
    const p = await pickFolder();
    if (p) setScope({ kind: 'folder', path: p });
  };

  const go = async () => {
    if (!scope || busy) return;
    setBusy(true);
    setErr(null);
    // Switch screens right away; the engine's first lines fill in as they arrive.
    markStarting(scope);
    try {
      await api.post('/api/sort', { scope });
    } catch (e: any) {
      await refreshLive();
      setErr(e.message);
      setBusy(false);
    }
  };

  // Return starts sorting, like a default button.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.metaKey && !(e.target instanceof HTMLInputElement)) void go();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const folder = scope?.kind === 'folder' ? scope.path : null;

  return (
    <main className="screen home">
      <header className="hero rise" style={{ ['--i' as string]: 0 }}>
        <div className="eyebrow">
          <Icon name="lock" size={13} />
          Private. Runs entirely on this Mac.
        </div>
        <h1>
          OpenComs understands the way you organize your files on your computer, and sorts whichever files are in the
          wrong place. <span className="gradient-text">Bye bye mess.</span>
        </h1>
      </header>

      {waiting > 0 && (
        <button className="resume rise" style={{ ['--i' as string]: 1 }} onClick={onReview}>
          <span className="resume-dot" />
          Last time I found {plural(waiting, 'file')} to move.
          <span className="resume-cta">
            Review <Icon name="arrowRight" size={14} />
          </span>
        </button>
      )}

      <section className="choose rise" style={{ ['--i' as string]: 2 }} aria-labelledby="choose-title">
        <h2 id="choose-title">Choose what you want to sort</h2>
        <div className="choices" role="radiogroup" aria-labelledby="choose-title">
          <button
            role="radio"
            aria-checked={scope?.kind === 'computer'}
            className={`choice ${scope?.kind === 'computer' ? 'on' : ''}`}
            onClick={() => setScope({ kind: 'computer' })}
          >
            <span className="choice-icon computer">
              <Icon name="computer" size={26} />
            </span>
            <span className="choice-text">
              <span className="choice-title">All of my computer</span>
              <span className="choice-desc">
                Everything except system files: just your documents, spreadsheets, photos and personal stuff.
              </span>
              <span className="places">
                {['Desktop', 'Downloads', 'Documents', 'Pictures', 'iCloud Drive'].map((p) => (
                  <span key={p}>{p}</span>
                ))}
              </span>
            </span>
            <span className="tick" aria-hidden="true">
              <Icon name="check" size={13} strokeWidth={2.6} />
            </span>
          </button>

          <button
            role="radio"
            aria-checked={scope?.kind === 'folder'}
            className={`choice ${scope?.kind === 'folder' ? 'on' : ''}`}
            onClick={() => (folder ? setScope({ kind: 'folder', path: folder }) : void chooseFolder())}
          >
            <span className="choice-icon folder">
              <Icon name="folderOpen" size={26} />
            </span>
            <span className="choice-text">
              <span className="choice-title">A folder I choose</span>
              <span className="choice-desc">Only what’s inside that folder gets sorted. Nothing outside it moves.</span>
              {folder ? (
                <span className="picked">
                  <Icon name="folder" size={14} />
                  <span className="picked-name">{folderName(folder)}</span>
                  <span className="picked-path">{'\u200E' + prettyPath(folder) + '\u200E'}</span>
                  <span
                    className="picked-change"
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      e.stopPropagation();
                      void chooseFolder();
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && (e.stopPropagation(), void chooseFolder())}
                  >
                    Change…
                  </span>
                </span>
              ) : (
                <span className="choose-link">
                  Choose a folder <Icon name="chevron" size={12} />
                </span>
              )}
            </span>
            <span className="tick" aria-hidden="true">
              <Icon name="check" size={13} strokeWidth={2.6} />
            </span>
          </button>
        </div>
      </section>

      <div className="go-row rise" style={{ ['--i' as string]: 3 }}>
        <button className="go" disabled={!scope || busy} onClick={go}>
          <span className="go-shine" aria-hidden="true" />
          {busy ? <Spinner size={18} /> : 'Go'}
          {!busy && <Icon name="arrowRight" size={20} strokeWidth={2.2} />}
        </button>
        <p className="go-note">{err ? <span className="error-text">{err}</span> : 'Nothing moves until you say so.'}</p>
      </div>
    </main>
  );
}
