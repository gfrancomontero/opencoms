import { Icon, type IconName } from './Icon';

// ---------- file badges ----------

const FAMILIES: Array<{ exts: string[]; hue: string; label?: string }> = [
  { exts: ['.pdf'], hue: 'var(--file-red)' },
  { exts: ['.jpg', '.jpeg', '.png', '.heic', '.gif', '.webp', '.tiff', '.raw', '.svg'], hue: 'var(--file-violet)' },
  { exts: ['.doc', '.docx', '.pages', '.rtf', '.odt'], hue: 'var(--file-blue)' },
  { exts: ['.xls', '.xlsx', '.numbers', '.csv', '.ods'], hue: 'var(--file-green)' },
  { exts: ['.ppt', '.pptx', '.key'], hue: 'var(--file-orange)' },
  { exts: ['.zip', '.dmg', '.rar', '.7z', '.tar', '.gz', '.pkg'], hue: 'var(--file-gray)' },
  { exts: ['.mp3', '.m4a', '.wav', '.aiff', '.flac'], hue: 'var(--file-pink)' },
  { exts: ['.mov', '.mp4', '.m4v', '.avi', '.mkv'], hue: 'var(--file-magenta)' },
  { exts: ['.md', '.txt', '.rtfd'], hue: 'var(--file-slate)' },
];

export function FileBadge({ ext, kind, size = 44 }: { ext: string; kind: string; size?: number }) {
  if (kind === 'folder' || kind === 'bundle' || kind === 'project') {
    return (
      <div className="file-badge folder" style={{ width: size, height: size }}>
        <Icon name="folder" size={size * 0.62} strokeWidth={1.5} />
      </div>
    );
  }
  const e = ext.toLowerCase();
  const fam = FAMILIES.find((f) => f.exts.includes(e));
  const label = (e.replace('.', '') || 'file').slice(0, 4).toUpperCase();
  return (
    <div className="file-badge" style={{ width: size * 0.8, height: size, ['--hue' as string]: fam?.hue ?? 'var(--file-slate)' }}>
      <svg viewBox="0 0 32 40" width="100%" height="100%" aria-hidden="true">
        <path className="sheet" d="M4 2.5h16.5L29.5 11.5v24a3 3 0 01-3 3h-22a3 3 0 01-3-3v-30a3 3 0 013-3z" />
        <path className="fold" d="M20.5 2.5v6a3 3 0 003 3h6" />
      </svg>
      <span>{label}</span>
    </div>
  );
}

// ---------- places as breadcrumbs ----------

function placeIcon(first: string): IconName {
  if (first === 'Desktop') return 'desktop';
  if (first === 'Downloads') return 'download';
  if (first === 'iCloud Drive') return 'cloud';
  if (first === 'Pictures') return 'photo';
  return 'folder';
}

/** ["Documents","Work","Clients"] as a compact path; long ones fold their middle. */
export function Crumbs({ parts, accent = false, max = 4 }: { parts: string[]; accent?: boolean; max?: number }) {
  const shown = parts.length > max ? [parts[0], '…', ...parts.slice(-(max - 2))] : parts;
  return (
    <span className={`crumbs ${accent ? 'accent' : ''}`} title={parts.join(' › ')}>
      <Icon name={placeIcon(parts[0] ?? '')} size={14} />
      {shown.map((p, i) => (
        <span key={i} className="crumb">
          {i > 0 && <Icon name="chevron" size={10} className="sep" />}
          <span className={p === '…' ? 'ellipsis' : ''}>{p}</span>
        </span>
      ))}
    </span>
  );
}

/** "on your Desktop" / "in Documents › Work" (plain text, for sentences). */
export function wherePhrase(parts: string[]): string {
  if (parts.length === 1 && parts[0] === 'Desktop') return 'on your Desktop';
  return `in ${parts.join(' › ')}`;
}

// ---------- small things ----------

export function Spinner({ size = 16 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}
