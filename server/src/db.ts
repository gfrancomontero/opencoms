import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDirs } from './config.ts';

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  ensureDirs();
  db = new DatabaseSync(process.env.OPENCOMS_DB || DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  migrate(db);
  return db;
}

export function closeDb(): void {
  db?.close();
  db = null;
}

function migrate(d: DatabaseSync): void {
  d.exec(`
    -- Everything the scanner found. Bundles and code projects are single rows.
    CREATE TABLE IF NOT EXISTS items (
      path TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      role TEXT NOT NULL,
      parent TEXT NOT NULL,
      name TEXT NOT NULL,
      ext TEXT NOT NULL,
      kind TEXT NOT NULL,            -- file | folder | bundle | project
      size INTEGER NOT NULL DEFAULT 0,
      mtime REAL NOT NULL,
      birthtime REAL NOT NULL,
      depth INTEGER NOT NULL,
      dataless INTEGER NOT NULL DEFAULT 0,
      scan_id INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_items_parent ON items(parent);
    CREATE INDEX IF NOT EXISTS idx_items_root ON items(root, depth);
    CREATE INDEX IF NOT EXISTS idx_items_size ON items(size);

    -- Content snippets and embeddings, keyed by file identity so unchanged files are reused.
    CREATE TABLE IF NOT EXISTS content_cache (
      path TEXT NOT NULL,
      mtime REAL NOT NULL,
      size INTEGER NOT NULL,
      snippet TEXT,
      source TEXT,
      PRIMARY KEY (path, mtime, size)
    );
    CREATE TABLE IF NOT EXISTS embeddings (
      key TEXT NOT NULL,
      model TEXT NOT NULL,
      vector BLOB NOT NULL,
      PRIMARY KEY (key, model)
    );
    CREATE TABLE IF NOT EXISTS hashes (
      path TEXT NOT NULL,
      mtime REAL NOT NULL,
      size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      PRIMARY KEY (path, mtime, size)
    );

    -- The learned picture of the library.
    CREATE TABLE IF NOT EXISTS folders (
      path TEXT PRIMARY KEY,
      root TEXT NOT NULL,
      rel TEXT NOT NULL,
      depth INTEGER NOT NULL,
      direct_files INTEGER NOT NULL,
      total_files INTEGER NOT NULL,
      subfolders INTEGER NOT NULL,
      card_json TEXT NOT NULL,
      vector BLOB
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,             -- cleanup | restructure | watch
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      status TEXT NOT NULL DEFAULT 'open',  -- open | closed
      summary TEXT
    );

    CREATE TABLE IF NOT EXISTS ops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
      type TEXT NOT NULL,             -- move | merge | flatten | trash | rmdir
      source TEXT NOT NULL,
      dest TEXT,                      -- destination folder (move/merge) or null
      new_name TEXT,                  -- optional rename on move
      reason TEXT,
      confidence REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'proposed', -- proposed | approved | rejected | applied | failed | undone | stale
      error TEXT,
      meta_json TEXT,
      batch_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ops_plan ON ops(plan_id);
    CREATE INDEX IF NOT EXISTS idx_ops_source ON ops(source);

    -- Every primitive filesystem change, written before it happens, so it can be undone.
    CREATE TABLE IF NOT EXISTS batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      undone_at TEXT,
      summary TEXT
    );
    CREATE TABLE IF NOT EXISTS journal (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL REFERENCES batches(id),
      op_id INTEGER,
      action TEXT NOT NULL,           -- rename | mkdir | rmdir | trash
      from_path TEXT,
      to_path TEXT,
      state TEXT NOT NULL DEFAULT 'pending' -- pending | done | undone | failed
    );
    CREATE INDEX IF NOT EXISTS idx_journal_batch ON journal(batch_id);

    -- What you approved, changed and rejected. Used as examples and rules.
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      name TEXT NOT NULL,
      ext TEXT NOT NULL,
      pattern TEXT NOT NULL,          -- coarse name pattern, e.g. "screenshot", "invoice"
      where_from TEXT,                -- download domain, if any
      proposed_dest TEXT,
      final_dest TEXT,                -- null when rejected
      decision TEXT NOT NULL,         -- accepted | edited | rejected
      vector BLOB
    );
  `);
}

export function vecToBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

export function blobToVec(b: Uint8Array): Float32Array {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

export function tx<T>(fn: () => T): T {
  const d = getDb();
  d.exec('BEGIN');
  try {
    const r = fn();
    d.exec('COMMIT');
    return r;
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
}
