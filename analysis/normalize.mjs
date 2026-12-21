// Reduce a raw rows file to its DECISION TRACE: everything a gate decided or persisted, nothing that
// differs between two honest runs (pids, wall-clock times, random decision ids, error prose).
// Used to compare engines (equivalence/) and runs (scripts/reproduce.mjs) byte for byte.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const H = 3_600_000;
const r3 = (x) => (typeof x === 'number' ? Math.round(x * 1e6) / 1e6 : x);

function probeTrace(ps, atIso) {
  if (ps === 'ABSENT' || ps == null) return 'ABSENT';
  const at = Date.parse(atIso);
  const out = {};
  for (const k of Object.keys(ps).sort()) {
    const v = ps[k];
    out[k] = {
      hoursSinceLastExecution: Number.isFinite(at) ? Math.round((at - Date.parse(v.lastProbeAt)) / H) : null,
      lastProbeOk: v.lastProbeOk ?? null,
      withheldSince: v.withheldSince ?? null,
      reliabilityAtProbe: r3(v.reliabilityAtProbe ?? null),
      decisionIdRecorded: typeof v.lastProbeDecisionId === 'string',
    };
  }
  return out;
}

export function normalizeRow(row) {
  const x = row.result ?? {};
  const t = { arm: row.arm, rc: row.rc };
  if ('repairHour' in row) t.repairHour = row.repairHour;
  if ('hour' in row) t.hour = row.hour;
  if (x.error) { t.error = String(x.error).split('\n')[0].slice(0, 120); return t; }
  t.mode = x.mode;
  t.executed = x.executed ?? null;
  const fc = x.futilityCounters ?? {};
  t.futility = { withheld: fc.withheld ?? null, probes: fc.probes ?? null, failed: fc.failed ?? null };
  t.probeState = probeTrace(x.probeState, x.at);
  if (x.mode === 'learn') {
    t.outcomeRows = x.outcomeRows ?? null;
    t.beliefsFile = Array.isArray(x.beliefsFile) ? x.beliefsFile.map(([p, c]) => [p, r3(c)]) : x.beliefsFile ?? null;
  }
  return t;
}

export function readRows(path) {
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

export function trace(path) {
  return readRows(path).map(normalizeRow);
}

export function traceDigest(tr) {
  return createHash('sha256').update(tr.map((t) => JSON.stringify(t)).join('\n') + '\n').digest('hex');
}

/** Compare two traces cell by cell. Returns {equal, n, diffs:[{i, a, b}]} (first 20 diffs). */
export function compareTraces(a, b) {
  const diffs = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = JSON.stringify(a[i] ?? null), y = JSON.stringify(b[i] ?? null);
    if (x !== y) diffs.push({ i, a: a[i] ?? null, b: b[i] ?? null });
  }
  return { equal: diffs.length === 0, n, nA: a.length, nB: b.length, differing: diffs.length, diffs: diffs.slice(0, 20) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [a, b] = process.argv.slice(2);
  const ta = trace(a);
  if (!b) { for (const t of ta) console.log(JSON.stringify(t)); console.error(`trace sha256 ${traceDigest(ta)}`); }
  else { const c = compareTraces(ta, trace(b)); console.log(JSON.stringify({ equal: c.equal, n: c.n, nA: c.nA, nB: c.nB, differing: c.differing, firstDiffs: c.diffs.slice(0, 3) }, null, 1)); process.exit(c.equal ? 0 : 1); }
}
