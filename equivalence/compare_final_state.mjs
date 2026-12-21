// Compare what two E2 runs LEFT ON DISK, per arm: the verb outcome records the calibration gate reads
// (value_outcomes.json), the probe record the futility gate reads, and the reliability beliefs.
// Wall-clock fields (lastAt, lastProbeAt) and random ids are dropped; everything else must match exactly,
// including the discounted counts and every [p_before, outcome] pair in each verb's scorecard.
// Usage: node equivalence/compare_final_state.mjs <scratchRootA> <scratchRootB> [out.json]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ARMS = ['base', 'NO_LEARNING', 'FUTILITY_ONLY', 'CALIBRATION_ONLY', 'BOTH_PERSISTENT', 'RESTART_NAIVE', 'MEMORY_ABLATED', 'HEALTHY_STALE_MEMORY'];
const read = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : 'ABSENT');
const round = (x) => (typeof x === 'number' ? Math.round(x * 1e9) / 1e9 : x);
const deep = (v) => (Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, deep(v[k])])) : round(v));

function state(root, arm) {
  const d = join(root, arm);
  const vo = read(join(d, 'artifacts/autonomy/value_outcomes.json'));
  if (vo !== 'ABSENT') for (const r of Object.values(vo)) delete r.lastAt;
  const ps = read(join(d, 'artifacts/autonomy/futility_probe_state.json'));
  if (ps !== 'ABSENT') for (const r of Object.values(ps)) { delete r.lastProbeAt; r.lastProbeDecisionId = typeof r.lastProbeDecisionId === 'string'; }
  const b = read(join(d, 'artifacts/living_memory/beliefs.json'));
  const rel = b === 'ABSENT' ? 'ABSENT' : b.filter((x) => String(x.proposition).startsWith('capability:reliability:')).map((x) => [x.proposition, x.confidence]).sort();
  return deep({ value_outcomes: vo, probe_state: ps, reliability_beliefs: rel });
}

const [A, B, out] = process.argv.slice(2);
const report = { arms: {} };
for (const arm of ARMS) {
  const a = JSON.stringify(state(A, arm)), b = JSON.stringify(state(B, arm));
  report.arms[arm] = { equal: a === b, ...(a === b ? {} : { a: JSON.parse(a), b: JSON.parse(b) }) };
}
report.all_equal = Object.values(report.arms).every((x) => x.equal);
const txt = JSON.stringify(report, null, 2);
if (out) writeFileSync(out, txt + '\n');
console.log(JSON.stringify(Object.fromEntries(Object.entries(report.arms).map(([k, v]) => [k, v.equal]))), 'all_equal=', report.all_equal);
process.exitCode = report.all_equal ? 0 : 1;
