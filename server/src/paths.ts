import path from 'node:path';
import { HOME } from './config.ts';

const ICLOUD = path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');

/** Friendly path for people and for the model: "Documents/Finance", "iCloud Drive/Archive". */
export function label(p: string): string {
  if (p === ICLOUD || p.startsWith(ICLOUD + path.sep)) return 'iCloud Drive' + p.slice(ICLOUD.length);
  if (p === HOME) return '~';
  if (p.startsWith(HOME + path.sep)) return p.slice(HOME.length + 1);
  return p;
}

export function unlabel(l: string): string {
  const clean = l.trim().replace(/^\/+|\/+$/g, '');
  if (clean === 'iCloud Drive' || clean.startsWith('iCloud Drive/')) return ICLOUD + clean.slice('iCloud Drive'.length);
  if (clean.startsWith('~/')) return path.join(HOME, clean.slice(2));
  if (path.isAbsolute(l)) return path.normalize(l);
  return path.join(HOME, clean);
}

/** Make a model-suggested name safe for macOS and keep the original extension. */
export function safeFileName(suggested: string, original: string): string | null {
  const ext = path.extname(original);
  let base = suggested.replace(/[/:\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!base) return null;
  if (ext && !base.toLowerCase().endsWith(ext.toLowerCase())) base = base.replace(/\.[A-Za-z0-9]{1,5}$/, '') + ext;
  if (base.length > 200) return null;
  const same = (x: string) => x.normalize('NFKC').replace(/[\s\u00a0\u202f]+/g, ' ').toLowerCase();
  return same(base) === same(original) ? null : base;
}

export function safeFolderName(s: string): string | null {
  const n = s.replace(/[/:\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  return n && n !== '.' && n !== '..' && n.length <= 120 ? n : null;
}
