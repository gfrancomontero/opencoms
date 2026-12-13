import { useEffect, useLayoutEffect, useRef } from 'react';
import { api, useNow, type SortState, type Stage, type StoryLine, type Tone } from '../api';
import { Icon, type IconName } from '../ui/Icon';

const STAGES: Array<{ id: Stage; label: string }> = [
  { id: 'prepare', label: 'Getting ready' },
  { id: 'look', label: 'Looking around' },
  { id: 'learn', label: 'Learning your style' },
  { id: 'check', label: 'Checking files' },
];

const TONE_ICON: Record<Tone, IconName> = {
  info: 'dots',
  look: 'search',
  learn: 'sparkle',
  think: 'dots',
  move: 'arrowRight',
  keep: 'check',
  unsure: 'question',
  warn: 'warning',
  done: 'check',
};

function folderName(p: string) {
  return p.split('/').filter(Boolean).pop() ?? p;
}

function timeLeft(ms: number): string {
  const min = Math.round(ms / 60000);
  if (ms < 45_000) return 'Less than a minute left';
  if (min <= 1) return 'About a minute left';
  if (min < 60) return `About ${min} minutes left`;
  const h = Math.floor(min / 60);
  const m = Math.round((min % 60) / 5) * 5;
  return `About ${h} hour${h > 1 ? 's' : ''}${m ? ` ${m} minutes` : ''} left`;
}

export default function Working({ state, story, onBack }: { state: SortState; story: StoryLine[]; onBack: () => void }) {
  const now = useNow(1000, state.state === 'running');
  const feed = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  // Follow the newest line unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = feed.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [story.length]);

  const stageIndex = Math.max(0, STAGES.findIndex((s) => s.id === state.stage));
  const title = state.scope?.kind === 'folder' ? `Sorting “${folderName(state.scope.path)}”` : 'Sorting your computer';
  const failed = state.state === 'error';
  const stopped = state.state === 'stopped';

  // Estimate from how long each checked file has taken so far.
  const checkStart = story.find((l) => l.tone === 'think')?.at;
  const left =
    state.stage === 'check' && checkStart && state.checked >= 1 && state.total > state.checked
      ? ((now - checkStart) / state.checked) * (state.total - state.checked)
      : null;

  let big = '';
  let small = '';
  if (state.stage === 'prepare') {
    big = state.downloadPct != null ? `${state.downloadPct}%` : '';
    small = state.downloadPct != null ? 'Downloading the AI · one time only' : 'Getting ready';
  } else if (state.stage === 'look') {
    big = state.found ? state.found.files.toLocaleString('en-US') : '';
    small = state.found ? 'files found' : 'Looking around';
  } else if (state.stage === 'learn') {
    big = state.found ? state.found.folders.toLocaleString('en-US') : '';
    small = 'folders to learn from';
  } else if (state.stage === 'check' || state.stage === 'done') {
    big = `${state.checked}`;
    small = `of ${state.total.toLocaleString('en-US')} files checked`;
  }

  const stop = () => void api.post('/api/sort/stop');

  useEffect(() => {
    document.title = failed ? 'OpenComs' : `${title} · OpenComs`;
  }, [title, failed]);

  return (
    <main className="screen working">
      <header className="work-head rise" style={{ ['--i' as string]: 0 }}>
        <h1>{failed ? 'Something went wrong' : stopped ? 'Stopped' : title}</h1>
        <p className="lead">
          {failed
            ? state.error
            : stopped
              ? 'Nothing was moved.'
              : left != null
                ? timeLeft(left)
                : 'You can keep using your Mac. Nothing moves until you say so.'}
        </p>
      </header>

      {!failed && !stopped && (
        <ol className="stages rise" style={{ ['--i' as string]: 1 }} aria-label="Progress">
          {STAGES.map((s, i) => {
            const st = i < stageIndex || state.stage === 'done' ? 'done' : i === stageIndex ? 'now' : 'next';
            return (
              <li key={s.id} className={`stage ${st}`} aria-current={st === 'now' ? 'step' : undefined}>
                <span className="stage-dot">{st === 'done' ? <Icon name="check" size={11} strokeWidth={3} /> : null}</span>
                <span className="stage-label">{s.label}</span>
              </li>
            );
          })}
        </ol>
      )}

      {!failed && !stopped && (
        <div className="orb-wrap rise" style={{ ['--i' as string]: 2 }} aria-hidden="true">
          <div className={`orb stage-${state.stage}`}>
            <span className="ring r1" />
            <span className="ring r2" />
            <span className="ring r3" />
            <span className="core" />
            <span className="orbit o1" />
            <span className="orbit o2" />
            <span className="orbit o3" />
          </div>
          <div className="orb-count">
            <span className="big" key={big}>
              {big}
            </span>
            <span className="small">{small}</span>
          </div>
        </div>
      )}

      <section className="feed-wrap glass rise" style={{ ['--i' as string]: 3 }}>
        <ol
          className="feed"
          ref={feed}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {story.map((l) => (
            <li key={l.id} className={`line tone-${l.tone}`}>
              <span className="line-icon">
                <Icon name={TONE_ICON[l.tone]} size={13} strokeWidth={2.2} />
              </span>
              <span className="line-text">
                {l.text}
                {l.detail && <span className="line-detail">{l.detail}</span>}
              </span>
            </li>
          ))}
          {state.state === 'running' && (
            <li className="line typing" aria-hidden="true">
              <span className="line-icon">
                <span className="pulse-dot" />
              </span>
              <span className="line-text shimmer">Thinking…</span>
            </li>
          )}
        </ol>
      </section>

      <footer className="work-foot rise" style={{ ['--i' as string]: 4 }}>
        {state.state === 'running' ? (
          <button className="ghost" onClick={stop}>
            <Icon name="stop" size={14} /> Stop
          </button>
        ) : (
          <button className="ghost" onClick={onBack}>
            <Icon name="arrowLeft" size={14} /> Back to start
          </button>
        )}
      </footer>
    </main>
  );
}
