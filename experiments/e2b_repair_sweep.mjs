// E2b -- REPAIR-HOUR SWEEP. Added after an independent re-run moved the repair hour and found that the
// recovery bound this repository first published ("at most one 6 h probe window") does NOT hold for the
// deployed configuration (both gates on). Schedule per row: the target action is broken from h0 until the
// repair hour R, then healthy to h71 (no re-break). One fresh process per hour, as in E2.
// Arms: FUTILITY_ONLY, CALIBRATION_ONLY, BOTH_PERSISTENT (as deployed). R in {36, 39, 42, 48, 54}.
// Usage: node experiments/e2b_repair_sweep.mjs [outdir]
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CAPSULE, engineCommand, runCycle, shiftClock, publishable, TARGET, PROBE_STATE } from './lib.mjs';

const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'results', 'e2b'));
mkdirSync(OUT, { recursive: true });
const ROOT = mkdtempSync(join(tmpdir(), 'memcausal_e2b_'));
const H = 72;
const REPAIR_HOURS = (process.env.E2B_REPAIR_HOURS || '36,39,42,48,54').split(',').map(Number);
const RAW = join(OUT, 'e2b_rows.jsonl'); writeFileSync(RAW, '');
const LOG = join(OUT, 'e2b_process_logs.txt'); writeFileSync(LOG, '');
const run = (dir, arm, R, hour, mode, arg, env) => {
  const r = runCycle(dir, mode, arg, env, LOG, `R=${R} arm=${arm} hour=${hour} mode=${mode}`);
  appendFileSync(RAW, JSON.stringify({ repairHour: R, arm, hour, rc: r.rc, result: r.result }) + '\n');
  return r;
};

// one learn phase (6 measured failures -> belief 0.125), copied into every arm of every R
const BASE = join(ROOT, 'base'); mkdirSync(BASE);
const learned = run(BASE, 'LEARN', null, -1, 'learn', '6', {});
if (learned.rc !== 0) { console.error('learn phase failed'); process.exit(2); }

const ARMS = { FUTILITY_ONLY: { ASE_VALUE_CALIBRATION_GATE: 'off' }, CALIBRATION_ONLY: { SYBIL_FUTILITY_VETO: '0' }, BOTH_PERSISTENT: {} };
for (const R of REPAIR_HOURS) {
  for (const a of Object.keys(ARMS)) { const d = join(ROOT, `R${R}_${a}`); cpSync(BASE, d, { recursive: true }); rmSync(PROBE_STATE(d), { force: true }); }
  for (let h = 0; h < H; h++) {
    const F = h >= R ? 'none' : TARGET;
    for (const [a, gates] of Object.entries(ARMS)) run(join(ROOT, `R${R}_${a}`), a, R, h, 'act', 'e2b', { MEMCAUSAL_OBS: 'trim', MEMCAUSAL_FAIL: F, ...gates });
    for (const a of Object.keys(ARMS)) shiftClock(PROBE_STATE(join(ROOT, `R${R}_${a}`)));
  }
}
writeFileSync(join(OUT, 'e2b_run_meta.json'), JSON.stringify({ experiment: 'E2b_repair_hour_sweep', repair_hours: REPAIR_HOURS, hours: H, engine: engineCommand().engine, harness: publishable(engineCommand().harness), scratch_dir: ROOT.split('/').pop(), node: process.version, finished_utc: new Date().toISOString() }, null, 2));
if (!process.env.MEMCAUSAL_KEEP_SCRATCH) rmSync(ROOT, { recursive: true, force: true });
console.log(`E2b done: ${RAW}`);
