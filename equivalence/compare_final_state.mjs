// What an E2 run LEFT ON DISK, per arm: the verb scorecards the calibration gate reads (value_outcomes.json),
// the probe records the futility gate reads, and the reliability beliefs. Wall-clock fields (lastAt,
// lastProbeAt) and random ids are dropped; everything else is kept, including the discounted counts and every
// [p_before, outcome] pair in each verb's scorecard.
//   node equivalence/compare_final_state.mjs --dump <scratchRoot> <out.json>    write one run's final state
//   node equivalence/compare_final_state.mjs <A.json|scratchRootA> <B.json|scratchRootB> [report.json]
// The private engine's final state is published as equivalence/private_engine/e2_final_state.json, and
// scripts/reproduce.mjs compares every fresh run with it.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ARMS = ['base', 'NO_LEARNING', 'FUTILITY_ONLY', 'CALIBRATION_ONLY', 'BOTH_PERSISTENT', 'RESTART_NAIVE', 'MEMORY_ABLATED', 'HEALTHY_STALE_MEMORY'];
const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : 'ABSENT');
const round = (x) => (typeof x === 'number' ? Math.round(x * 1e9) / 1e9 : x);
const deep = (v) => (Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, deep(v[k])])) : round(v));

function armState(root, arm) {
  const d = join(root, arm);
  const vo = read(join(d, 'artifacts/autonomy/value_outcomes.json'));
  if (vo !== 'ABSENT') for (const r of Object.values(vo)) delete r.lastAt;
  const ps = read(join(d, 'artifacts/autonomy/futility_probe_state.json'));
  if (ps !== 'ABSENT') for (const r of Object.values(ps)) { delete r.lastProbeAt; r.lastProbeDecisionId = typeof r.lastProbeDecisionId === 'string'; }
  const b = read(join(d, 'artifacts/living_memory/beliefs.json'));
  const rel = b === 'ABSENT' ? 'ABSENT' : b.filter((x) => String(x.proposition).startsWith('capability:reliability:')).map((x) => [x.proposition, x.confidence]).sort();
  return deep({ value_outcomes: vo, probe_state: ps, reliability_beliefs: rel });
}

/** Normalised final state of every arm under one E2 scratch root. */
export function finalState(root) {
  return Object.fromEntries(ARMS.map((a) => [a, armState(root, a)]));
}

const load = (x) => (statSync(x).isDirectory() ? finalState(x) : JSON.parse(readFileSync(x, 'utf8')).arms);

/** Compare two final states arm by arm. */
export function compareFinalStates(a, b) {
  const arms = {};
  for (const arm of ARMS) {
    const x = JSON.stringify(a[arm] ?? null), y = JSON.stringify(b[arm] ?? null);
    arms[arm] = x === y ? { equal: true } : { equal: false, a: a[arm] ?? null, b: b[arm] ?? null };
  }
  return { all_equal: Object.values(arms).every((v) => v.equal), arms };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === '--dump') {
    writeFileSync(process.argv[4], JSON.stringify({ what: 'normalised final on-disk gate state of every E2 arm (see equivalence/compare_final_state.mjs)', arms: finalState(process.argv[3]) }, null, 1) + '\n');
  } else {
    const r = compareFinalStates(load(process.argv[2]), load(process.argv[3]));
    if (process.argv[4]) writeFileSync(process.argv[4], JSON.stringify(r, null, 2) + '\n');
    console.log(JSON.stringify(Object.fromEntries(Object.entries(r.arms).map(([k, v]) => [k, v.equal]))), 'all_equal=', r.all_equal);
    process.exitCode = r.all_equal ? 0 : 1;
  }
}
