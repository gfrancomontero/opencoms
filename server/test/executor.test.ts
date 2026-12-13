// Apply/undo on throwaway folders. Never touches real files.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opencoms-test-'));
const inbox = path.join(tmp, 'Desktop');
const lib = path.join(tmp, 'Documents');
const data = path.join(tmp, 'data');
process.env.OPENCOMS_DATA_DIR = data;
fs.mkdirSync(data, { recursive: true });
fs.writeFileSync(
  path.join(data, 'settings.json'),
  JSON.stringify({
    roots: [
      { path: inbox, role: 'inbox', enabled: true },
      { path: lib, role: 'library', enabled: true },
    ],
  }),
);

const { createPlan, addOp, getOp, updateOp } = await import('../src/plans.ts');
const { applyOps, undoBatch } = await import('../src/executor.ts');
const { helperAvailable } = await import('../src/helper.ts');

function write(p: string, text = 'hello'): string {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

function fileMeta(p: string) {
  const st = fs.statSync(p);
  return { kind: 'file', name: path.basename(p), ext: path.extname(p), size: st.size, mtime: st.mtimeMs };
}

function approvedOp(planId: number, op: Parameters<typeof addOp>[1]): number {
  return addOp(planId, { ...op, status: 'approved' });
}

before(() => {
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(path.join(lib, 'Finance'), { recursive: true });
});

test('moves, renames, merges and removes empty folders, then undoes all of it', async () => {
  const a = write(path.join(inbox, 'receipt.pdf'), 'receipt');
  const b = write(path.join(inbox, 'Screenshot 1.png'), 'png');
  write(path.join(lib, 'Facturas', 'f1.txt'), 'f1');
  write(path.join(lib, 'Factura', 'f2.txt'), 'f2');
  fs.mkdirSync(path.join(lib, 'Empty'));
  const plan = createPlan('cleanup');
  const ids = [
    approvedOp(plan, { type: 'move', source: a, dest: path.join(lib, 'Finance', 'Receipts'), new_name: '2026-12-01 Receipt.pdf', reason: '', confidence: 0.9, meta: { ...fileMeta(a), newFolder: true } }),
    approvedOp(plan, { type: 'move', source: b, dest: path.join(lib, 'Finance'), new_name: null, reason: '', confidence: 0.9, meta: fileMeta(b) }),
    approvedOp(plan, { type: 'merge', source: path.join(lib, 'Factura'), dest: path.join(lib, 'Facturas'), new_name: null, reason: '', confidence: 0.9, meta: { kind: 'folder' } }),
    approvedOp(plan, { type: 'rmdir', source: path.join(lib, 'Empty'), dest: null, new_name: null, reason: '', confidence: 0.9, meta: { kind: 'folder' } }),
  ];
  const r = await applyOps(ids);
  assert.equal(r.applied, 4, JSON.stringify(ids.map((i) => getOp(i)?.error)));
  assert.ok(fs.existsSync(path.join(lib, 'Finance', 'Receipts', '2026-12-01 Receipt.pdf')));
  assert.ok(fs.existsSync(path.join(lib, 'Finance', 'Screenshot 1.png')));
  assert.ok(fs.existsSync(path.join(lib, 'Facturas', 'f2.txt')));
  assert.ok(!fs.existsSync(path.join(lib, 'Factura')));
  assert.ok(!fs.existsSync(path.join(lib, 'Empty')));
  assert.ok(!fs.existsSync(a));

  const u = await undoBatch(r.batchId);
  assert.deepEqual(u.problems, []);
  assert.equal(fs.readFileSync(a, 'utf8'), 'receipt');
  assert.ok(fs.existsSync(b));
  assert.ok(fs.existsSync(path.join(lib, 'Factura', 'f2.txt')));
  assert.ok(fs.existsSync(path.join(lib, 'Empty')));
  assert.ok(!fs.existsSync(path.join(lib, 'Finance', 'Receipts')), 'folders created by the batch are removed again');
  assert.equal(getOp(ids[0])?.status, 'undone');
});

test('never overwrites: a name clash gets a numbered name', async () => {
  const src = write(path.join(inbox, 'notes.txt'), 'new');
  write(path.join(lib, 'Finance', 'notes.txt'), 'old');
  const plan = createPlan('cleanup');
  const id = approvedOp(plan, { type: 'move', source: src, dest: path.join(lib, 'Finance'), new_name: null, reason: '', confidence: 1, meta: fileMeta(src) });
  await applyOps([id]);
  assert.equal(fs.readFileSync(path.join(lib, 'Finance', 'notes.txt'), 'utf8'), 'old');
  assert.equal(fs.readFileSync(path.join(lib, 'Finance', 'notes 2.txt'), 'utf8'), 'new');
});

test('skips a file that changed after the plan was made', async () => {
  const src = write(path.join(inbox, 'draft.txt'), 'v1');
  const plan = createPlan('cleanup');
  const id = approvedOp(plan, { type: 'move', source: src, dest: path.join(lib, 'Finance'), new_name: null, reason: '', confidence: 1, meta: fileMeta(src) });
  fs.writeFileSync(src, 'v2 is longer');
  const r = await applyOps([id]);
  assert.equal(r.stale, 1);
  assert.equal(getOp(id)?.status, 'stale');
  assert.ok(fs.existsSync(src));
});

test('refuses destinations outside the library and moving a folder into itself', async () => {
  const src = write(path.join(inbox, 'x.txt'));
  const folder = path.join(inbox, 'Proj');
  write(path.join(folder, 'a.txt'));
  const plan = createPlan('cleanup');
  const outside = approvedOp(plan, { type: 'move', source: src, dest: path.join(tmp, 'elsewhere'), new_name: null, reason: '', confidence: 1, meta: { ...fileMeta(src), newFolder: true } });
  const r = await applyOps([outside]);
  assert.equal(r.failed, 1);
  assert.match(getOp(outside)!.error!, /outside your library/);
  assert.ok(fs.existsSync(src));

  const selfPlan = createPlan('restructure');
  const into = approvedOp(selfPlan, { type: 'move', source: path.join(lib, 'Finance'), dest: path.join(lib, 'Finance', 'Sub'), new_name: null, reason: '', confidence: 1, meta: { kind: 'folder', newFolder: true } });
  await applyOps([into]);
  assert.equal(getOp(into)?.status, 'failed');
  assert.ok(fs.existsSync(path.join(lib, 'Finance')));
});

test('does not recreate a destination that disappeared', async () => {
  const src = write(path.join(inbox, 'y.txt'));
  const plan = createPlan('cleanup');
  const id = approvedOp(plan, { type: 'move', source: src, dest: path.join(lib, 'Gone'), new_name: null, reason: '', confidence: 1, meta: fileMeta(src) });
  await applyOps([id]);
  assert.equal(getOp(id)?.status, 'stale');
  assert.ok(!fs.existsSync(path.join(lib, 'Gone')));
});

test('only approved suggestions are applied', async () => {
  const src = write(path.join(inbox, 'z.txt'));
  const plan = createPlan('cleanup');
  const id = addOp(plan, { type: 'move', source: src, dest: path.join(lib, 'Finance'), new_name: null, reason: '', confidence: 1, meta: fileMeta(src) });
  await assert.rejects(applyOps([id]), /Nothing approved/);
  updateOp(id, { status: 'rejected' });
  await assert.rejects(applyOps([id]), /Nothing approved/);
  assert.ok(fs.existsSync(src));
});

test('Trash goes through Finder and can be put back', { skip: !helperAvailable() && 'helper not built' }, async () => {
  const src = write(path.join(inbox, `opencoms-trash-test-${Date.now()}.txt`), 'bye');
  const plan = createPlan('cleanup');
  const id = approvedOp(plan, { type: 'trash', source: src, dest: null, new_name: null, reason: '', confidence: 1, meta: fileMeta(src) });
  const r = await applyOps([id]);
  assert.equal(r.applied, 1);
  assert.ok(!fs.existsSync(src));
  await undoBatch(r.batchId);
  assert.equal(fs.readFileSync(src, 'utf8'), 'bye');
});
