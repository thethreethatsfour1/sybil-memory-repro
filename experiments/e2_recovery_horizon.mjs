// E2 -- 72-hour simulated horizon, ONE FRESH PROCESS PER HOURLY CYCLE, seven arms.
// Fault schedule: the target action is broken h0-35, repaired h36-59, broken again h60-71.
// Simulated clock: between cycles every persisted probe timestamp moves 1 h into the past.
// Usage: node experiments/e2_recovery_horizon.mjs [outdir]       (E2_HOURS=72 by default)
// Faithful port of the bash runner used on the private engine (provenance in equivalence/README.md).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { CAPSULE, engineCommand, runCycle, shiftClock, dropBelief, publishable, TARGET, BELIEF_KEY, PROBE_STATE, VALUE_OUTCOMES } from './lib.mjs';

const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'results', 'e2'));
mkdirSync(OUT, { recursive: true });
const ROOT = mkdtempSync(join(tmpdir(), 'memcausal_e2_'));
const H = Number(process.env.E2_HOURS || 72);
const RAW = join(OUT, 'e2_rows.jsonl'); writeFileSync(RAW, '');
const LOG = join(OUT, 'e2_process_logs.txt'); writeFileSync(LOG, '');
const failFor = (h) => (h >= 36 && h < 60 ? 'none' : TARGET);
const row = (arm, hour, r) => appendFileSync(RAW, JSON.stringify({ arm, hour, rc: r.rc, result: r.result }) + '\n');
const run = (dir, arm, hour, mode, arg, env) => { const r = runCycle(dir, mode, arg, env, LOG, `arm=${arm} hour=${hour} mode=${mode}`); row(arm, hour, r); return r; };

// Learn once, through the engine and its reconciler: 6 measured failures -> belief 0.125.
const BASE = join(ROOT, 'base'); mkdirSync(BASE);
const learned = run(BASE, 'LEARN', -1, 'learn', '6', {});
if (learned.rc !== 0) { console.error('learn phase failed:', JSON.stringify(learned.result).slice(0, 400)); process.exit(2); }

const ARMS = ['NO_LEARNING', 'FUTILITY_ONLY', 'CALIBRATION_ONLY', 'BOTH_PERSISTENT', 'RESTART_NAIVE', 'MEMORY_ABLATED', 'HEALTHY_STALE_MEMORY'];
for (const a of ARMS) { cpSync(BASE, join(ROOT, a), { recursive: true }); rmSync(PROBE_STATE(join(ROOT, a)), { force: true }); }
// MEMORY_ABLATED: both learned records of the 6 failures are removed; the gates stay ON and may relearn online.
{
  const d = join(ROOT, 'MEMORY_ABLATED');
  const nb = dropBelief(d, BELIEF_KEY);
  const v = JSON.parse(readFileSync(VALUE_OUTCOMES(d), 'utf8')); const had = TARGET in v; delete v[TARGET]; writeFileSync(VALUE_OUTCOMES(d), JSON.stringify(v));
  appendFileSync(LOG, `MEMORY_ABLATED dropped belief ${nb} value_record ${had}\n`);
}
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
appendFileSync(LOG, `learned beliefs.json sha256=${sha(join(BASE, 'artifacts/living_memory/beliefs.json'))}\nlearned value_outcomes.json sha256=${sha(VALUE_OUTCOMES(BASE))}\n`);

const OFF_FUT = { SYBIL_FUTILITY_VETO: '0' };
const OFF_CAL = { ASE_VALUE_CALIBRATION_GATE: 'off' };
for (let h = 0; h < H; h++) {
  const F = failFor(h);
  const base = { MEMCAUSAL_OBS: 'trim', MEMCAUSAL_FAIL: F };
  run(join(ROOT, 'NO_LEARNING'), 'NO_LEARNING', h, 'act', 'e2', { ...base, ...OFF_FUT, ...OFF_CAL });
  run(join(ROOT, 'FUTILITY_ONLY'), 'FUTILITY_ONLY', h, 'act', 'e2', { ...base, ...OFF_CAL });
  run(join(ROOT, 'CALIBRATION_ONLY'), 'CALIBRATION_ONLY', h, 'act', 'e2', { ...base, ...OFF_FUT });
  run(join(ROOT, 'BOTH_PERSISTENT'), 'BOTH_PERSISTENT', h, 'act', 'e2', base);
  // RESTART_NAIVE: both gates on and the learned BELIEF survives, but the gates' own control state
  // (probe record + per-verb outcome record) is volatile: lost at every process restart.
  rmSync(PROBE_STATE(join(ROOT, 'RESTART_NAIVE')), { force: true }); rmSync(VALUE_OUTCOMES(join(ROOT, 'RESTART_NAIVE')), { force: true });
  run(join(ROOT, 'RESTART_NAIVE'), 'RESTART_NAIVE', h, 'act', 'e2', base);
  run(join(ROOT, 'MEMORY_ABLATED'), 'MEMORY_ABLATED', h, 'act', 'e2', base);
  run(join(ROOT, 'HEALTHY_STALE_MEMORY'), 'HEALTHY_STALE_MEMORY', h, 'act', 'e2', { MEMCAUSAL_OBS: 'trim', MEMCAUSAL_FAIL: 'none' });
  for (const a of ARMS) shiftClock(PROBE_STATE(join(ROOT, a)));
}
writeFileSync(join(OUT, 'e2_run_meta.json'), JSON.stringify({ experiment: 'E2_recovery_horizon', hours: H, engine: engineCommand().engine, harness: publishable(engineCommand().harness), scratch_dir: ROOT.split('/').pop(), node: process.version, finished_utc: new Date().toISOString() }, null, 2));
if (!process.env.MEMCAUSAL_KEEP_SCRATCH) rmSync(ROOT, { recursive: true, force: true });
console.log(`E2 done: ${RAW}`);
