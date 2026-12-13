import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.OPENCOMS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'opencoms-logic-'));

const { safeFileName, label, unlabel } = await import('../src/paths.ts');
const { namePattern } = await import('../src/learning.ts');
const { normName } = await import('../src/restructure.ts');
const { resolveFolder } = await import('../src/classify.ts');
const { dirKind } = await import('../src/scanner.ts');
const { HOME } = await import('../src/config.ts');

test('rename suggestions keep the extension and ignore look-alike names', () => {
  assert.equal(safeFileName('2026-12-01 Lease', 'scan.pdf'), '2026-12-01 Lease.pdf');
  assert.equal(safeFileName('a/b:c', 'x.txt'), 'a b c.txt');
  // macOS screenshots use a narrow no-break space before AM/PM.
  assert.equal(safeFileName('Screenshot 2026-12-09 at 9.39.05 AM.png', 'Screenshot 2026-12-09 at 9.39.05 AM.png'), null);
});

test('labels round-trip', () => {
  const p = path.join(HOME, 'Documents', 'Finance');
  assert.equal(label(p), 'Documents/Finance');
  assert.equal(unlabel('Documents/Finance'), p);
  const ic = path.join(HOME, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Archive');
  assert.equal(label(ic), 'iCloud Drive/Archive');
  assert.equal(unlabel('iCloud Drive/Archive'), ic);
});

test('name patterns', () => {
  assert.equal(namePattern('Screenshot 2026-12-09 at 9.39.05 AM.png', '.png'), 'screenshot');
  assert.equal(namePattern('Captura de pantalla 2026-01-01.png', '.png'), 'screenshot');
  assert.equal(namePattern('2026-04 Factura Iberdrola.pdf', '.pdf'), 'invoice');
  assert.equal(namePattern('Contrato vivienda.pdf', '.pdf'), 'contract');
  assert.equal(namePattern('Docker.dmg', '.dmg'), 'installer');
  assert.equal(namePattern('random.xyz', '.xyz'), 'ext:.xyz');
});

test('folder names that mean the same thing', () => {
  assert.equal(normName('Facturas'), normName('factura'));
  assert.equal(normName('Taxes '), normName('Tax'));
  assert.notEqual(normName('Taxes 2024'), normName('Taxes 2025'));
  assert.equal(normName('Médico'), normName('medico'));
});

test('bundles and code projects are recognised', () => {
  assert.equal(dirKind('Photos Library.photoslibrary', []), 'bundle');
  assert.equal(dirKind('site', ['package.json', 'src']), 'project');
  assert.equal(dirKind('repo', ['.git']), 'project');
  assert.equal(dirKind('Taxes', ['2024', 'notes.pdf']), 'folder');
});

test('model answers resolve to real folders', () => {
  const mk = (rel: string) => ({ path: path.join(HOME, rel), rel, root: path.join(HOME, 'Documents'), depth: 2, direct_files: 1, total_files: 1, subfolders: 0, card: {} as any, vector: null });
  const all = [mk('Documents/Housing/Marbella - Club Sierra'), mk('Documents/Finance/Receipts'), mk('Documents/Finance')];
  assert.equal(resolveFolder('Documents/Finance/Receipts', [], all), all[1].path);
  assert.equal(resolveFolder('housing/marbella - club sierra/', [], all), all[0].path);
  assert.equal(resolveFolder('Finance', [], all), all[2].path);
  assert.equal(resolveFolder('Somewhere/Else', [], all), undefined);
});
