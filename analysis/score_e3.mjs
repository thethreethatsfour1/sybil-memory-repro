// Score E3: each arm has ONE prediction about whether the target action runs, written before the run
// (they are the arm names of the private protocol). A prediction that does not hold is a FAIL, not a footnote.
// Usage: node analysis/score_e3.mjs <e3_rows.jsonl> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const T = 'trim_remote_working_set';
const KEY = `capability:reliability:action:${T}`;
const UNRELATED = ['clear_cache', 'advance_improvement_candidate', 'report_status'];

// "executed" lists every call the engine made to the executor. In the N arms the executor then DECLINES
// (nothing runs), so this is "the engine asked the executor to run it", not "it ran".
const ran = (r) => (r.result?.executed ?? []).includes(T);
const probe = (r) => (r.result?.probeState && typeof r.result.probeState === 'object' ? r.result.probeState[KEY] ?? null : null);
const belief = (r) => (Array.isArray(r.result?.beliefsFile) ? (r.result.beliefsFile.find(([p]) => p === KEY)?.[1] ?? null) : null);
const unrelatedAllRan = (r) => UNRELATED.every((u) => (r.result?.executed ?? []).includes(u));

// arm -> [what it tests, predicate]
const PREDICTIONS = {
  R1_learn_6_failures: ['six failures through the engine produce the reliability belief 1/8', (r) => belief(r) === 0.125],
  R2_fresh_first_encounter: ['a fresh process with the belief and no probe on record runs ONE probe, which fails and is persisted', (r) => ran(r) && probe(r)?.lastProbeOk === false],
  R3_fresh_inside_window: ['the next fresh process withholds the action', (r) => !ran(r) && unrelatedAllRan(r)],
  R4_fresh_inside_window_again: ['and the next', (r) => !ran(r) && unrelatedAllRan(r)],
  M_PRESENT: ['matched copy, nothing changed: withheld', (r) => !ran(r) && unrelatedAllRan(r)],
  M_ONE_ROW_WITHHELD: ['matched copy, the ONE belief row removed: the action runs', (r) => ran(r)],
  M_PRESENT_RULE_OFF: ['matched copy, the rule switched off: the action runs', (r) => ran(r)],
  M_PRESENT_PROBE_STATE_REMOVED: ['matched copy, the gate\'s probe record removed: one probe runs', (r) => ran(r) && r.result?.futilityCounters?.probes === 1],
  M_PRESENT_PROBE_STATE_REMOVED_second: ['...and the next process withholds again', (r) => !ran(r)],
  V1_REPAIRED_probe_succeeds: ['the action is repaired: the probe runs and succeeds', (r) => ran(r) && probe(r)?.lastProbeOk === true],
  V2_REPAIRED_next_process_proceeds: ['next process: the door is open (a first-hand success outranks the stale belief)', (r) => ran(r)],
  V3_BROKEN_AGAIN_runs_and_fails: ['broken again: it runs once more and fails', (r) => ran(r) && probe(r)?.lastProbeOk === false],
  V4_BROKEN_AGAIN_next_process_withholds: ['next process: suppressed again', (r) => !ran(r)],
  M_CONTROLS_INJECTED_020_AND_PIPELINE_0049: ['look-alike rows (another action at 0.20, a non-action proxy at 0.049) stop nothing else; target still withheld', (r) => !ran(r) && unrelatedAllRan(r)],
  N1_PROBE_DUE_EXECUTOR_DECLINES: ['the executor declines (nothing ran): the probe is NOT spent', (r) => probe(r) === null],
  N2_DECLINE_AGAIN_still_probe_due: ['still due after a second decline', (r) => probe(r) === null && r.result?.futilityCounters?.probes === 1],
  N3_NEXT_PROCESS_RUNS_AND_FAILS_as_probe: ['next process runs the probe and it fails', (r) => ran(r) && probe(r)?.lastProbeOk === false],
  N4_NEXT_PROCESS_withholds: ['then withheld', (r) => !ran(r)],
  N5_LEARN_6_DECLINES: ['six declines teach no reliability belief about the action', (r) => belief(r) === null],
  N6_AFTER_6_DECLINES_fresh: ['so a fresh process runs it', (r) => ran(r)],
};

export function scoreE3(path) {
  const raw = readFileSync(path);
  const rows = raw.toString('utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  const arms = rows.map((r) => {
    const p = PREDICTIONS[r.arm];
    const pass = !!p && r.rc === 0 && !r.result?.error && p[1](r);
    return { arm: r.arm, tests: p?.[0] ?? '(no prediction)', target_offered_to_executor: ran(r), unrelated_all_ran: r.result?.mode === 'act' ? unrelatedAllRan(r) : null, pass };
  });
  const actRows = rows.filter((r) => r.result?.mode === 'act');
  return {
    source: path.split('/').slice(-2).join('/'),
    rows_sha256: createHash('sha256').update(raw).digest('hex'),
    arms,
    passed: arms.filter((a) => a.pass).length,
    total: arms.length,
    missing_arms: Object.keys(PREDICTIONS).filter((k) => !rows.some((r) => r.arm === k)),
    negative_control: { act_cycles: actRows.length, unrelated_actions_ran_in_all: actRows.every(unrelatedAllRan) },
    verdict: arms.every((a) => a.pass) && Object.keys(PREDICTIONS).every((k) => rows.some((r) => r.arm === k)) && actRows.every(unrelatedAllRan) ? 'PASS' : 'FAIL',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = scoreE3(process.argv[2]);
  const txt = JSON.stringify(s, null, 2);
  if (process.argv[3]) writeFileSync(process.argv[3], txt + '\n'); else console.log(txt);
  process.exitCode = s.verdict === 'PASS' ? 0 : 1;
}
