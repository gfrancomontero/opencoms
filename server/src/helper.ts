import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { HELPER_PATH } from './config.ts';

const execFileP = promisify(execFile);

export function helperAvailable(): boolean {
  return fs.existsSync(HELPER_PATH);
}

function need(): void {
  if (!helperAvailable()) {
    throw new Error(`The OpenComs helper is missing (${HELPER_PATH}). Build it with: npm run build:helper`);
  }
}

export interface Extracted {
  text: string;
  source: 'pdf' | 'ocr' | 'rich' | 'plain' | 'office' | 'none';
}

export async function extract(path: string, maxChars = 1500): Promise<Extracted> {
  need();
  try {
    const { stdout } = await execFileP(HELPER_PATH, ['extract', path, String(maxChars)], {
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    return { text: '', source: 'none' };
  }
}

export interface Meta {
  path: string;
  dataless: boolean;
  whereFroms: string[];
  contentType: string;
}

/** Batch metadata lookup: iCloud "not downloaded" flag, download source, content type. */
export async function meta(paths: string[]): Promise<Map<string, Meta>> {
  const out = new Map<string, Meta>();
  if (paths.length === 0 || !helperAvailable()) return out;
  const child = spawn(HELPER_PATH, ['meta'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => (buf += d));
  child.stdin.end(paths.join('\n') + '\n');
  await new Promise<void>((resolve) => child.on('close', () => resolve()));
  for (const line of buf.split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line) as Meta;
      out.set(m.path, m);
    } catch {
      // ignore a malformed line
    }
  }
  return out;
}

/** Move to the Finder Trash (keeps "Put Back"). Returns where it landed. */
export async function trash(path: string): Promise<string> {
  need();
  const { stdout } = await execFileP(HELPER_PATH, ['trash', path], { timeout: 30000 });
  return JSON.parse(stdout).trashed as string;
}

/** Hostname of the first useful download source, e.g. "mail.google.com". */
export function whereFromDomain(m: Meta | undefined): string | undefined {
  if (!m) return undefined;
  for (const u of m.whereFroms) {
    try {
      const host = new URL(u).hostname;
      if (host) return host.replace(/^www\./, '');
    } catch {
      // not a URL
    }
  }
  return undefined;
}
