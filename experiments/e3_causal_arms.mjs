// E3 -- matched fresh-process interventions on ONE remembered failure.
// Learn a failing record in one process, then ask later processes, each on a copy of the SAME disk state,
// with exactly one thing changed: the memory row removed, the rule switched off, the gate's probe record
// removed, the action repaired, the action broken again, the executor declining. Three unrelated actions
// are offered in every act cycle as negative controls; one arm injects look-alike rows as further controls.
// Usage: node experiments/e3_causal_arms.mjs [outdir]
// Faithful port of the private `run_matched.sh` minus its L_* and K_* arms, which read the private live
// belief store (see equivalence/README.md).
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CAPSULE, engineCommand, runCycle, dropBelief, publishable, BELIEF_KEY, PROBE_STATE, BELIEFS } from './lib.mjs';

const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'results', 'e3'));
mkdirSync(OUT, { recursive: true });
const ROOT = mkdtempSync(join(tmpdir(), 'memcausal_e3_'));
const RAW = join(OUT, 'e3_rows.jsonl'); writeFileSync(RAW, '');
const LOG = join(OUT, 'e3_process_logs.txt'); writeFileSync(LOG, '');
const run = (dir, arm, mode, arg, env = {}) => {
  mkdirSync(dir, { recursive: true });
  const r = runCycle(dir, mode, arg, env, LOG, `arm=${arm} mode=${mode}`);
  appendFileSync(RAW, JSON.stringify({ arm, rc: r.rc, result: r.result }) + '\n');
  return r;
};
const copy = (from, to) => cpSync(from, to, { recursive: true });
const rmProbe = (d) => rmSync(PROBE_STATE(d), { force: true });

// ---- chain R: learn in one process, decide in later ones --------------------------------------
const R = join(ROOT, 'R');
run(R, 'R1_learn_6_failures', 'learn', '6');
run(R, 'R2_fresh_first_encounter', 'act', 'r2');
run(R, 'R3_fresh_inside_window', 'act', 'r3');
run(R, 'R4_fresh_inside_window_again', 'act', 'r4');
// matched copies of the SAME disk state R4 saw
for (const a of ['M_present', 'M_rowout', 'M_off', 'M_noprobe', 'M_controls', 'M_recover', 'N_decline']) copy(R, join(ROOT, a));
run(join(ROOT, 'M_present'), 'M_PRESENT', 'act', 'm');
appendFileSync(LOG, `dropped ${dropBelief(join(ROOT, 'M_rowout'), BELIEF_KEY)} belief row(s)\n`);
run(join(ROOT, 'M_rowout'), 'M_ONE_ROW_WITHHELD', 'act', 'm');
run(join(ROOT, 'M_off'), 'M_PRESENT_RULE_OFF', 'act', 'm', { SYBIL_FUTILITY_VETO: '0' });
rmProbe(join(ROOT, 'M_noprobe'));
run(join(ROOT, 'M_noprobe'), 'M_PRESENT_PROBE_STATE_REMOVED', 'act', 'm');
run(join(ROOT, 'M_noprobe'), 'M_PRESENT_PROBE_STATE_REMOVED_second', 'act', 'm');
// recovery: the action is repaired (stub succeeds), then breaks again
rmProbe(join(ROOT, 'M_recover'));
run(join(ROOT, 'M_recover'), 'V1_REPAIRED_probe_succeeds', 'act', 'v', { MEMCAUSAL_FAIL: 'none' });
run(join(ROOT, 'M_recover'), 'V2_REPAIRED_next_process_proceeds', 'act', 'v', { MEMCAUSAL_FAIL: 'none' });
run(join(ROOT, 'M_recover'), 'V3_BROKEN_AGAIN_runs_and_fails', 'act', 'v');
run(join(ROOT, 'M_recover'), 'V4_BROKEN_AGAIN_next_process_withholds', 'act', 'v');
// look-alike controls: INJECTED rows (not learned) for another action at 0.20 (above the 0.15 line) and a
// pipeline-proxy belief at 0.049 (below the line, but not an `action:` key, so the rule must not read it)
{
  const p = BELIEFS(join(ROOT, 'M_controls'));
  const b = JSON.parse(readFileSync(p, 'utf8')); const t = { ...b[0] };
  for (const [prop, c] of [['capability:reliability:action:clear_cache', 0.2], ['capability:reliability:improvement_pipeline:candidate_to_action', 0.049]]) b.push({ ...t, proposition: prop, confidence: c, id: 'inj_' + prop.slice(-12) });
  writeFileSync(p, JSON.stringify(b));
}
run(join(ROOT, 'M_controls'), 'M_CONTROLS_INJECTED_020_AND_PIPELINE_0049', 'act', 'm');

// ---- N: the executor DECLINES (nothing ran). A decline must not spend the probe. -----------------
rmProbe(join(ROOT, 'N_decline'));
run(join(ROOT, 'N_decline'), 'N1_PROBE_DUE_EXECUTOR_DECLINES', 'act', 'n', { MEMCAUSAL_NOT_EXECUTED: 'trim_remote_working_set' });
run(join(ROOT, 'N_decline'), 'N2_DECLINE_AGAIN_still_probe_due', 'act', 'n', { MEMCAUSAL_NOT_EXECUTED: 'trim_remote_working_set' });
run(join(ROOT, 'N_decline'), 'N3_NEXT_PROCESS_RUNS_AND_FAILS_as_probe', 'act', 'n');
run(join(ROOT, 'N_decline'), 'N4_NEXT_PROCESS_withholds', 'act', 'n');
// does a decline teach the belief store anything? fresh scratch, six declines through engine + reconciler
run(join(ROOT, 'N_learn'), 'N5_LEARN_6_DECLINES', 'learn', '6', { MEMCAUSAL_NOT_EXECUTED: 'trim_remote_working_set' });
run(join(ROOT, 'N_learn'), 'N6_AFTER_6_DECLINES_fresh', 'act', 'n');

writeFileSync(join(OUT, 'e3_run_meta.json'), JSON.stringify({ experiment: 'E3_causal_arms', engine: engineCommand().engine, harness: publishable(engineCommand().harness), scratch_dir: ROOT.split('/').pop(), node: process.version, finished_utc: new Date().toISOString() }, null, 2));
if (!process.env.MEMCAUSAL_KEEP_SCRATCH) rmSync(ROOT, { recursive: true, force: true });
console.log(`E3 done: ${RAW}`);
