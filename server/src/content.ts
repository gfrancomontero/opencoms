import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDb, vecToBlob, blobToVec } from './db.ts';
import { getSettings } from './config.ts';
import { extract, helperAvailable } from './helper.ts';
import { embed } from './ollama.ts';
import type { Item } from './scanner.ts';

const READABLE = new Set([
  '.pdf', '.doc', '.docx', '.rtf', '.rtfd', '.odt', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json',
  '.html', '.htm', '.xlsx', '.xlsm', '.pptx', '.pages', '.numbers', '.key', '.png', '.jpg', '.jpeg',
  '.heic', '.tiff', '.tif', '.gif', '.webp', '.bmp', '.eml', '.xml', '.yaml', '.yml', '.log', '.webarchive',
]);
const IMAGES = new Set(['.png', '.jpg', '.jpeg', '.heic', '.tiff', '.tif', '.gif', '.webp', '.bmp']);

export interface SnippetOptions {
  /** Read text out of images (slower). On for loose files, off for bulk library sampling. */
  ocr: boolean;
  maxChars?: number;
}

/** First part of a file's text, cached by path+mtime+size. Never reads iCloud-only files. */
export async function snippet(item: Item, opts: SnippetOptions): Promise<string> {
  if (item.kind !== 'file' && item.kind !== 'bundle') return '';
  if (item.dataless) return '';
  if (!READABLE.has(item.ext)) return '';
  if (IMAGES.has(item.ext) && !opts.ocr) return '';
  if (!helperAvailable()) return '';
  const d = getDb();
  const hit = d
    .prepare('SELECT snippet FROM content_cache WHERE path = ? AND mtime = ? AND size = ?')
    .get(item.path, item.mtime, item.size) as { snippet: string } | undefined;
  if (hit) return hit.snippet ?? '';
  const r = await extract(item.path, opts.maxChars ?? 1500);
  d.prepare('INSERT OR REPLACE INTO content_cache (path, mtime, size, snippet, source) VALUES (?, ?, ?, ?, ?)').run(
    item.path, item.mtime, item.size, r.text, r.source,
  );
  return r.text;
}

export function typeLabel(item: Item): string {
  if (item.kind === 'project') return 'code project folder';
  if (item.kind === 'folder') return 'folder';
  if (item.kind === 'bundle') return `${item.ext.slice(1)} package`;
  return item.ext ? `${item.ext.slice(1)} file` : 'file';
}

/** Turn "2026-12-08_Contrato-vivienda.v5.pdf" into words a model can use. */
export function readableName(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The text that represents a file for similarity search. Its folder is deliberately left out. */
export function describe(item: Item, text: string, extra = ''): string {
  return [`${readableName(item.name)}`, `Type: ${typeLabel(item)}`, extra, text.slice(0, 1200)]
    .filter(Boolean)
    .join('\n');
}

/** Embed many texts, reusing cached vectors for keys we've seen with the same model. */
export async function embedKeyed(entries: Array<{ key: string; text: string }>, batchSize = 32): Promise<Map<string, Float32Array>> {
  const d = getDb();
  const model = getSettings().embedModel;
  const out = new Map<string, Float32Array>();
  const missing: Array<{ key: string; text: string }> = [];
  const get = d.prepare('SELECT vector FROM embeddings WHERE key = ? AND model = ?');
  for (const e of entries) {
    const row = get.get(e.key, model) as { vector: Uint8Array } | undefined;
    if (row) out.set(e.key, blobToVec(row.vector));
    else missing.push(e);
  }
  const put = d.prepare('INSERT OR REPLACE INTO embeddings (key, model, vector) VALUES (?, ?, ?)');
  for (let i = 0; i < missing.length; i += batchSize) {
    const slice = missing.slice(i, i + batchSize);
    const vecs = await embed(slice.map((s) => s.text));
    slice.forEach((s, j) => {
      out.set(s.key, vecs[j]);
      put.run(s.key, model, vecToBlob(vecs[j]));
    });
  }
  return out;
}

export function itemKey(item: Item): string {
  return `item:${item.path}:${item.mtime}:${item.size}`;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s;
}

export function meanVec(vs: Float32Array[]): Float32Array | null {
  if (vs.length === 0) return null;
  const out = new Float32Array(vs[0].length);
  for (const v of vs) for (let i = 0; i < out.length; i++) out[i] += v[i];
  let n = 0;
  for (const x of out) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= n;
  return out;
}

/** Content hash for duplicate detection, cached. Skips iCloud-only files. */
export async function sha256(item: Item): Promise<string | null> {
  if (item.kind !== 'file' || item.dataless) return null;
  const d = getDb();
  const hit = d
    .prepare('SELECT sha256 FROM hashes WHERE path = ? AND mtime = ? AND size = ?')
    .get(item.path, item.mtime, item.size) as { sha256: string } | undefined;
  if (hit) return hit.sha256;
  const hash = crypto.createHash('sha256');
  try {
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(item.path).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject);
    });
  } catch {
    return null;
  }
  const hex = hash.digest('hex');
  d.prepare('INSERT OR REPLACE INTO hashes (path, mtime, size, sha256) VALUES (?, ?, ?, ?)').run(item.path, item.mtime, item.size, hex);
  return hex;
}

/** Library files that are byte-for-byte identical to `item`. */
export async function findDuplicates(item: Item): Promise<string[]> {
  if (item.kind !== 'file' || item.size < 1024 || item.dataless) return [];
  const same = getDb()
    .prepare("SELECT * FROM items WHERE role = 'library' AND kind = 'file' AND size = ? AND path != ? AND dataless = 0 LIMIT 20")
    .all(item.size, item.path) as unknown as Item[];
  if (same.length === 0) return [];
  const mine = await sha256(item);
  if (!mine) return [];
  const dups: string[] = [];
  for (const other of same) {
    if ((await sha256(other)) === mine) dups.push(other.path);
  }
  return dups;
}

export function relToRoot(p: string, root: string): string {
  return path.relative(path.dirname(root), p);
}
