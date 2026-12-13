import { getDb, vecToBlob, blobToVec } from './db.ts';
import { cosine } from './content.ts';

/** A coarse, language-aware label for what kind of thing a file is, from its name. */
export function namePattern(name: string, ext: string): string {
  const n = name.toLowerCase();
  if (/^(screen ?shot|screenshot|captura de pantalla|screen recording|grabación de pantalla|cleanshot)/.test(n)) return 'screenshot';
  if (/(invoice|factura|receipt|recibo|ticket de compra)/.test(n)) return 'invoice';
  if (/(statement|extracto|bank|banco)/.test(n)) return 'statement';
  if (/(contract|contrato|agreement|acuerdo|addendum|lease|arrendamiento)/.test(n)) return 'contract';
  if (/(passport|pasaporte|dni|nie|license|licencia|visa|id card)/.test(n)) return 'identity';
  if (/(boarding|itinerary|flight|vuelo|booking|reserva|hotel)/.test(n)) return 'travel';
  if (/(resume|cv|curriculum)/.test(n)) return 'cv';
  if (/^img_\d+|^dsc_?\d+|^pxl_\d+|^photo/.test(n)) return 'photo';
  if (['.dmg', '.pkg', '.mpkg'].includes(ext)) return 'installer';
  if (['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz'].includes(ext)) return 'archive';
  return `ext:${ext || 'none'}`;
}

export interface Decision {
  name: string;
  proposed_dest: string | null;
  final_dest: string | null;
  decision: 'accepted' | 'edited' | 'rejected';
  score: number;
}

export function recordFeedback(f: {
  name: string;
  ext: string;
  whereFrom?: string;
  proposedDest: string | null;
  finalDest: string | null;
  decision: 'accepted' | 'edited' | 'rejected';
  vector?: Float32Array | null;
}): void {
  getDb()
    .prepare(
      `INSERT INTO feedback (name, ext, pattern, where_from, proposed_dest, final_dest, decision, vector)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      f.name, f.ext, namePattern(f.name, f.ext), f.whereFrom ?? null, f.proposedDest, f.finalDest, f.decision,
      f.vector ? vecToBlob(f.vector) : null,
    );
}

/** The user's past decisions on the most similar items. */
export function similarDecisions(vec: Float32Array, k = 5, minScore = 0.55): Decision[] {
  const rows = getDb()
    .prepare('SELECT name, proposed_dest, final_dest, decision, vector FROM feedback WHERE vector IS NOT NULL ORDER BY id DESC LIMIT 2000')
    .all() as any[];
  return rows
    .map((r) => ({ ...r, score: cosine(vec, blobToVec(r.vector)) }))
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, k)
    .map(({ vector: _v, ...rest }) => rest as Decision);
}

export interface LearnedRule {
  pattern: string;
  whereFrom: string | null;
  dest: string;
  support: number;
  share: number;
}

/**
 * Rules the user has taught by repetition: e.g. "screenshots always go to Archive/Screenshots".
 * Needs at least 3 decisions with 80% agreement.
 */
export function learnedRules(): LearnedRule[] {
  const rows = getDb()
    .prepare("SELECT pattern, where_from, final_dest FROM feedback WHERE decision != 'rejected' AND final_dest IS NOT NULL")
    .all() as Array<{ pattern: string; where_from: string | null; final_dest: string }>;
  const groups = new Map<string, Map<string, number>>();
  const bump = (key: string, dest: string) => {
    const g = groups.get(key) ?? new Map<string, number>();
    g.set(dest, (g.get(dest) ?? 0) + 1);
    groups.set(key, g);
  };
  for (const r of rows) {
    if (r.pattern.startsWith('ext:')) continue; // too generic on its own
    bump(`${r.pattern}|`, r.final_dest);
    if (r.where_from) bump(`${r.pattern}|${r.where_from}`, r.final_dest);
  }
  const rules: LearnedRule[] = [];
  for (const [key, dests] of groups) {
    const total = [...dests.values()].reduce((a, b) => a + b, 0);
    const [dest, n] = [...dests.entries()].sort((a, b) => b[1] - a[1])[0];
    if (n >= 3 && n / total >= 0.8) {
      const [pattern, wf] = key.split('|');
      rules.push({ pattern, whereFrom: wf || null, dest, support: n, share: n / total });
    }
  }
  // Most specific first.
  return rules.sort((a, b) => Number(!!b.whereFrom) - Number(!!a.whereFrom) || b.support - a.support);
}

export function matchRule(name: string, ext: string, whereFrom?: string): LearnedRule | undefined {
  const p = namePattern(name, ext);
  return learnedRules().find((r) => r.pattern === p && (!r.whereFrom || r.whereFrom === whereFrom));
}
