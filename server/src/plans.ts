import { getDb } from './db.ts';

export type PlanKind = 'cleanup' | 'restructure' | 'watch' | 'sort';
export type OpType = 'move' | 'merge' | 'flatten' | 'trash' | 'rmdir';
export type OpStatus = 'proposed' | 'approved' | 'rejected' | 'applied' | 'failed' | 'undone' | 'stale';

export interface OpMeta {
  kind?: string;
  name?: string;
  ext?: string;
  size?: number;
  mtime?: number;
  excerpt?: string;
  whereFrom?: string;
  duplicateOf?: string[];
  candidates?: Array<{ path: string; label: string; score: number }>;
  newFolder?: boolean;
  rule?: string;
  vectorKey?: string;
  /** Merge/flatten: what will move. */
  children?: string[];
  category?: string;
}

export interface Op {
  id: number;
  plan_id: number;
  type: OpType;
  source: string;
  dest: string | null;
  new_name: string | null;
  reason: string | null;
  confidence: number;
  status: OpStatus;
  error: string | null;
  meta: OpMeta;
  batch_id: number | null;
  created_at: string;
}

export interface Plan {
  id: number;
  kind: PlanKind;
  created_at: string;
  status: 'open' | 'closed';
  summary: string | null;
}

function rowToOp(r: any): Op {
  return { ...r, meta: r.meta_json ? JSON.parse(r.meta_json) : {} };
}

/** Start a new plan of this kind. The previous open one is closed (its applied ops stay in history). */
export function createPlan(kind: PlanKind, summary = ''): number {
  const d = getDb();
  d.prepare("UPDATE plans SET status = 'closed' WHERE kind = ? AND status = 'open'").run(kind);
  return Number(d.prepare('INSERT INTO plans (kind, summary) VALUES (?, ?)').run(kind, summary).lastInsertRowid);
}

/** The rolling plan that collects suggestions for new files. */
export function watchPlanId(): number {
  const row = getDb().prepare("SELECT id FROM plans WHERE kind = 'watch' AND status = 'open' ORDER BY id DESC LIMIT 1").get() as { id: number } | undefined;
  return row?.id ?? createPlan('watch', 'New files on your Desktop and in Downloads');
}

export function setPlanSummary(id: number, summary: string): void {
  getDb().prepare('UPDATE plans SET summary = ? WHERE id = ?').run(summary, id);
}

export function addOp(planId: number, op: Omit<Op, 'id' | 'plan_id' | 'status' | 'error' | 'batch_id' | 'created_at'> & { status?: OpStatus }): number {
  return Number(
    getDb()
      .prepare(
        `INSERT INTO ops (plan_id, type, source, dest, new_name, reason, confidence, status, meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(planId, op.type, op.source, op.dest, op.new_name, op.reason, op.confidence, op.status ?? 'proposed', JSON.stringify(op.meta))
      .lastInsertRowid,
  );
}

export function latestPlan(kind: PlanKind): Plan | undefined {
  return getDb().prepare('SELECT * FROM plans WHERE kind = ? ORDER BY id DESC LIMIT 1').get(kind) as unknown as Plan | undefined;
}

export function getPlan(id: number): Plan | undefined {
  return getDb().prepare('SELECT * FROM plans WHERE id = ?').get(id) as unknown as Plan | undefined;
}

export function planOps(planId: number): Op[] {
  return (getDb().prepare('SELECT * FROM ops WHERE plan_id = ? ORDER BY confidence DESC, id').all(planId) as any[]).map(rowToOp);
}

export function getOp(id: number): Op | undefined {
  const r = getDb().prepare('SELECT * FROM ops WHERE id = ?').get(id);
  return r ? rowToOp(r) : undefined;
}

export function updateOp(id: number, patch: Partial<Pick<Op, 'status' | 'dest' | 'new_name' | 'error' | 'batch_id'>>): void {
  const sets: string[] = [];
  const vals: any[] = [];
  for (const [k, v] of Object.entries(patch)) {
    sets.push(`${k} = ?`);
    vals.push(v ?? null);
  }
  if (!sets.length) return;
  getDb().prepare(`UPDATE ops SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

/** Sources already waiting in an open plan, so the watcher doesn't suggest them twice. */
export function pendingSources(): Set<string> {
  const rows = getDb()
    .prepare("SELECT o.source FROM ops o JOIN plans p ON p.id = o.plan_id WHERE p.status = 'open' AND o.status IN ('proposed','approved')")
    .all() as Array<{ source: string }>;
  return new Set(rows.map((r) => r.source));
}

export function pendingCount(kind: PlanKind): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM ops o JOIN plans p ON p.id = o.plan_id WHERE p.kind = ? AND p.status = 'open' AND o.status = 'proposed'")
    .get(kind) as { n: number };
  return row.n;
}
