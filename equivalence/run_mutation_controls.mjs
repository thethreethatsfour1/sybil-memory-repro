// POSITIVE CONTROLS FOR THE COMPARATOR. "The capsule's trace equals the private engine's" is only worth
// something if the comparison can fail. Each mutant below is a copy of this capsule with ONE plausible
// defect. E2 AND E3 are run on it and each trace is compared with the private engine's. Every mutant must be
// DETECTED by at least one experiment; which one detects it is reported, because an experiment cannot see a
// defect in a path it never exercises (no E2 arm has the executor decline, so only E3 can catch that one).
// Usage: node equivalence/run_mutation_controls.mjs [outdir]
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { trace, compareTraces, traceDigest } from '../analysis/normalize.mjs';

const CAPSULE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REF2 = join(CAPSULE, 'equivalence/private_engine/e2_rows.bash_runner.jsonl');
const REF3 = join(CAPSULE, 'equivalence/private_engine/e3_rows.node_runner.jsonl');
const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'equivalence/mutation_controls'));
mkdirSync(OUT, { recursive: true });

const MUTANTS = {
  MUT_PROBE_NOT_PERSISTED: { why: 'the probe record is kept in RAM only (never written for the next process)', file: 'src/engine/memoryGateEngine.ts',
    a: '        ...(decisionId ? { lastProbeDecisionId: decisionId } : {}),\n      };\n      saveProbeState(state);', b: '        ...(decisionId ? { lastProbeDecisionId: decisionId } : {}),\n      };\n      void state;' },
  MUT_PROBE_WINDOW_5H: { why: 'probe window 5 h instead of 6 h', file: 'src/upstream/server/autonomy/rememberedFutility.ts',
    a: 'export const PROBE_WINDOW_MS_DEFAULT = 6 * 60 * 60_000;', b: 'export const PROBE_WINDOW_MS_DEFAULT = 5 * 60 * 60_000;' },
  MUT_RAW_PROPORTION: { why: 'reliability = raw success proportion instead of Laplace (s+1)/(n+2)', file: 'src/engine/outcomeRows.ts',
    a: 'reliability: (s.success + 1) / (n + 2), n });', b: 'reliability: s.success / n, n });' },
  MUT_DECLINE_SPENDS_PROBE: { why: 'an executor decline (nothing ran) is recorded as an execution', file: 'src/engine/memoryGateEngine.ts',
    a: "if (result.notExecuted === true) this.futilityPendingProbe.delete(`capability:reliability:action:${action.toLowerCase()}`);\n      else this.recordFutilityExecution(action, result.success === true, decisionId);",
    b: 'this.recordFutilityExecution(action, result.success === true, decisionId);' },
};

const ref2 = trace(REF2), ref3 = trace(REF3);
const report = {
  references: { e2: 'equivalence/private_engine/e2_rows.bash_runner.jsonl', e3: 'equivalence/private_engine/e3_rows.node_runner.jsonl' },
  reference_trace_sha256: { e2: traceDigest(ref2), e3: traceDigest(ref3) },
  mutants: {},
};
for (const [name, m] of Object.entries(MUTANTS)) {
  const dir = mkdtempSync(join(tmpdir(), `capsule_${name}_`));
  for (const d of ['src', 'harness', 'experiments', 'analysis']) cpSync(join(CAPSULE, d), join(dir, d), { recursive: true });
  cpSync(join(CAPSULE, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(CAPSULE, 'node_modules'), join(dir, 'node_modules'));
  const f = join(dir, m.file);
  const src = readFileSync(f, 'utf8');
  if (src.split(m.a).length !== 2) { console.error(`${name}: anchor not found exactly once in ${m.file}`); process.exit(2); }
  writeFileSync(f, src.replace(m.a, m.b));
  const res = {};
  for (const [exp, script, ref, rows] of [['e2', 'experiments/e2_recovery_horizon.mjs', ref2, 'e2_rows.jsonl'], ['e3', 'experiments/e3_causal_arms.mjs', ref3, 'e3_rows.jsonl']]) {
    const out = join(OUT, name, exp);
    const p = spawnSync(process.execPath, [join(dir, script), out], { encoding: 'utf8', timeout: 1_800_000 });
    const c = p.status === 0 ? compareTraces(ref, trace(join(out, rows))) : null;
    res[exp] = { run_rc: p.status, differing_rows: c?.differing ?? null, of_rows: ref.length, detected: c ? !c.equal : null, first_diff: c?.diffs?.[0] ?? null };
  }
  rmSync(dir, { recursive: true, force: true });
  const by = ['e2', 'e3'].filter((e) => res[e].detected);
  report.mutants[name] = { why: m.why, file: m.file, e2: res.e2, e3: res.e3, detected_by: by, verdict: by.length ? 'DETECTED' : 'NOT DETECTED' };
  console.log(`${name}: ${report.mutants[name].verdict} by [${by.join(', ')}] (E2 ${res.e2.differing_rows}/${res.e2.of_rows} rows differ, E3 ${res.e3.differing_rows}/${res.e3.of_rows})`);
}
report.all_detected = Object.values(report.mutants).every((m) => m.verdict === 'DETECTED');
writeFileSync(join(OUT, 'mutation_controls.json'), JSON.stringify(report, null, 2) + '\n');
process.exitCode = report.all_detected ? 0 : 1;
