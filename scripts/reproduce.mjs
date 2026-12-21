#!/usr/bin/env node
// ONE COMMAND. Runs E2, E2b, E3 and E1 from scratch, scores them, compares every decision (and E2's final
// on-disk gate state) with the traces the publisher recorded from the full private engine (equivalence/),
// renders RESULTS.md and the figure from the raw rows, and exits non-zero if anything does not reproduce.
//   npm ci && npm run reproduce            (or: node scripts/reproduce.mjs [outdir])
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir, platform, arch, cpus } from 'node:os';
import { join, resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { trace, traceDigest, compareTraces } from '../analysis/normalize.mjs';
import { scoreE2 } from '../analysis/score_e2.mjs';
import { scoreE3 } from '../analysis/score_e3.mjs';
import { e1Digest } from '../analysis/e1_digest.mjs';
import { scoreE2b } from '../analysis/score_e2b.mjs';
import { finalState, compareFinalStates } from '../equivalence/compare_final_state.mjs';

const CAPSULE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'results'));
const EXPECTED = JSON.parse(readFileSync(join(CAPSULE, 'expected/expected.json'), 'utf8'));
const t0 = Date.now();
const say = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${s}`);

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) { console.error(`Node ${process.versions.node}: this capsule needs Node >= 22 (tested on 22 and 24).`); process.exit(2); }
let TSX;
try { TSX = import.meta.resolve('tsx'); } catch { console.error('tsx is not installed: run `npm ci` first (it installs exactly one pinned dependency, tsx 4.21.0).'); process.exit(2); }

const node = (args, env = {}) => {
  const p = spawnSync(process.execPath, args, { cwd: CAPSULE, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 256 << 20 });
  if (p.status !== 0) { console.error(p.stdout?.slice(-2000), p.stderr?.slice(-4000)); throw new Error(`failed: node ${args.join(' ')}`); }
  return p.stdout;
};
for (const d of ['e1', 'e2', 'e2b', 'e3']) rmSync(join(OUT, d), { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

say('E2: 1 learn process + 7 arms x 72 hourly fresh processes ...');
node(['experiments/e2_recovery_horizon.mjs', join(OUT, 'e2')], { MEMCAUSAL_KEEP_SCRATCH: '1' });
writeFileSync(join(OUT, 'e2/e2_summary.json'), JSON.stringify(scoreE2(join(OUT, 'e2/e2_rows.jsonl')), null, 2) + '\n');
// what the run left on disk, compared below with what the private engine left on disk
const e2Scratch = join(tmpdir(), JSON.parse(readFileSync(join(OUT, 'e2/e2_run_meta.json'), 'utf8')).scratch_dir);
const e2Final = finalState(e2Scratch);
writeFileSync(join(OUT, 'e2/e2_final_state.json'), JSON.stringify({ what: 'normalised final on-disk gate state of every E2 arm', arms: e2Final }, null, 1) + '\n');
rmSync(e2Scratch, { recursive: true, force: true });
say('E2b: repair-hour sweep, 5 repair hours x 3 arms x 72 hourly fresh processes ...');
node(['experiments/e2b_repair_sweep.mjs', join(OUT, 'e2b')]);
writeFileSync(join(OUT, 'e2b/e2b_summary.json'), JSON.stringify(scoreE2b(join(OUT, 'e2b/e2b_rows.jsonl')), null, 2) + '\n');
say('E3: 20 matched fresh-process arms ...');
node(['experiments/e3_causal_arms.mjs', join(OUT, 'e3')]);
writeFileSync(join(OUT, 'e3/e3_summary.json'), JSON.stringify(scoreE3(join(OUT, 'e3/e3_rows.jsonl')), null, 2) + '\n');
say('E1: 8 arms x 20 seeds on the verbatim module, then 4 one-change variants ...');
const vdir = mkdtempSync(join(tmpdir(), 'e1_variants_'));
const variants = JSON.parse(node(['experiments/e1_variants.mjs', vdir]));
node(['--import', TSX, 'experiments/e1_credit_vs_retrieval.mjs', join(OUT, 'e1')]);
for (const [v, info] of Object.entries(variants.variants)) node(['--import', TSX, 'experiments/e1_credit_vs_retrieval.mjs', join(OUT, 'e1')], { E1_MODULE: info.path, E1_TAG: v });
rmSync(vdir, { recursive: true, force: true });
// the variant files lived in a temp dir; record their content hashes, not their paths
writeFileSync(join(OUT, 'e1/variants.json'), JSON.stringify({ source_sha256: variants.source_sha256, variants: Object.fromEntries(Object.entries(variants.variants).map(([k, v]) => [k, { sha256_before_import_rewrite: v.sha256_before_import_rewrite }])) }, null, 2) + '\n');

say('checking ...');
const checks = [];
const add = (name, expected, observed, pass) => checks.push({ name, expected: String(expected), observed: String(observed), pass: !!pass });
const e2tr = trace(join(OUT, 'e2/e2_rows.jsonl')), e3tr = trace(join(OUT, 'e3/e3_rows.jsonl'));
const e2d = traceDigest(e2tr), e3d = traceDigest(e3tr);
add('E2 decision trace == the published private-engine trace (expected/)', EXPECTED.e2_trace_sha256.slice(0, 16), e2d.slice(0, 16), e2d === EXPECTED.e2_trace_sha256);
const privE2 = join(CAPSULE, 'equivalence/private_engine/e2_rows.bash_runner.jsonl');
if (existsSync(privE2)) { const c = compareTraces(trace(privE2), e2tr); add('E2 rows differing from the published private-engine rows', 0, c.differing, c.equal); }
const privFinal = join(CAPSULE, 'equivalence/private_engine/e2_final_state.json');
if (existsSync(privFinal)) { const c = compareFinalStates(JSON.parse(readFileSync(privFinal, 'utf8')).arms, e2Final); add('E2 final on-disk gate state == the published private-engine state (8 dirs)', '8/8', `${Object.values(c.arms).filter((v) => v.equal).length}/8`, c.all_equal); }
const e2btr = trace(join(OUT, 'e2b/e2b_rows.jsonl')), e2bd = traceDigest(e2btr);
add('E2b decision trace == the published private-engine trace (expected/)', EXPECTED.e2b_trace_sha256.slice(0, 16), e2bd.slice(0, 16), e2bd === EXPECTED.e2b_trace_sha256);
add('E3 decision trace == the published private-engine trace (expected/)', EXPECTED.e3_trace_sha256.slice(0, 16), e3d.slice(0, 16), e3d === EXPECTED.e3_trace_sha256);
const privE3 = join(CAPSULE, 'equivalence/private_engine/e3_rows.node_runner.jsonl');
if (existsSync(privE3)) { const c = compareTraces(trace(privE3), e3tr); add('E3 rows differing from the published private-engine rows', 0, c.differing, c.equal); }
const s2 = JSON.parse(readFileSync(join(OUT, 'e2/e2_summary.json'), 'utf8'));
const A = (k) => s2.arms[k];
add('E2 failed attempts, NO_LEARNING', 48, A('NO_LEARNING').failed_attempts, A('NO_LEARNING').failed_attempts === 48);
add('E2 failed attempts, BOTH_PERSISTENT', 8, A('BOTH_PERSISTENT').failed_attempts, A('BOTH_PERSISTENT').failed_attempts === 8);
add('E2 failed attempts, RESTART_NAIVE (belief kept, gate state lost)', 48, A('RESTART_NAIVE').failed_attempts, A('RESTART_NAIVE').failed_attempts === 48);
add('E2 HEALTHY_STALE_MEMORY failed / missed', '0 / 0', `${A('HEALTHY_STALE_MEMORY').failed_attempts} / ${A('HEALTHY_STALE_MEMORY').missed_while_working}`, A('HEALTHY_STALE_MEMORY').failed_attempts === 0 && A('HEALTHY_STALE_MEMORY').missed_while_working === 0);
add('E2 processes: distinct pids, non-zero exits', '504, 0', `${Object.values(s2.arms).reduce((n, a) => n + a.distinct_pids, 0)}, ${Object.values(s2.arms).reduce((n, a) => n + a.nonzero_rc, 0)}`, Object.values(s2.arms).reduce((n, a) => n + a.distinct_pids, 0) === 504 && Object.values(s2.arms).every((a) => a.nonzero_rc === 0));
const s2b = JSON.parse(readFileSync(join(OUT, 'e2b/e2b_summary.json'), 'utf8')).findings;
add('E2b futility gate alone: slowest recovery after a repair (bound: under one 6 h window)', '<= 5 h', `${s2b.futility_only_max_recovery_h} h`, s2b.futility_only_max_recovery_h <= 5);
add('E2b both gates (as deployed): slowest recovery after a repair (the 6 h bound does NOT hold)', '10 h', `${s2b.both_persistent_max_recovery_h} h`, s2b.both_persistent_max_recovery_h === 10);
const s3 = JSON.parse(readFileSync(join(OUT, 'e3/e3_summary.json'), 'utf8'));
add('E3 predictions held', '20/20', `${s3.passed}/${s3.total}`, s3.verdict === 'PASS' && s3.passed === 20);
const e1 = JSON.parse(readFileSync(join(OUT, 'e1/e1_summary.json'), 'utf8'));
const tR = e1.tests.CREDIT_vs_RETR_EXACT_success, tN = e1.tests.CREDIT_vs_NOMEM_success, tA = e1.tests.CREDIT_ABLATED_vs_NOMEM_success;
add('E1 learned credit LOSES to exact retrieval (diff < 0, p < 0.001)', '< 0', tR.meanDiff.toFixed(4) + ` (p ${tR.p_two_sided.toPrecision(2)})`, tR.meanDiff < 0 && tR.p_two_sided < 1e-3);
add('E1 learned credit beats no memory (diff > 0, p < 0.001)', '> 0', tN.meanDiff.toFixed(4) + ` (p ${tN.p_two_sided.toPrecision(2)})`, tN.meanDiff > 0 && tN.p_two_sided < 1e-3);
add('E1 ablation is exact (memory withheld == no memory)', 0, tA.meanDiff, tA.meanDiff === 0);
add('E1 fresh-process persistence', '160/160', `${e1.freshProcess.agree}/${e1.freshProcess.total}`, e1.freshProcess.agree === 160 && e1.freshProcess.total === 160);
for (const tag of ['', 'LASTAT', 'NOGUARD', 'DECAY', 'DECAY_NOGUARD']) {
  const f = join(OUT, `e1/e1_rows${tag ? '_' + tag : ''}.jsonl`);
  const d = e1Digest(f), exp = EXPECTED.e1_rows_sha256[tag || 'DEPLOYED'];
  add(`E1 rows ${tag || '(as deployed)'} == expected`, exp.slice(0, 16), d.slice(0, 16), d === exp);
}
const all_pass = checks.every((c) => c.pass);
writeFileSync(join(OUT, 'CHECKS.json'), JSON.stringify({ all_pass, node: process.version, platform: `${platform()}-${arch()}`, cpus: cpus().length, finished_utc: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), e2_trace_sha256: e2d, e2b_trace_sha256: e2bd, e3_trace_sha256: e3d, checks }, null, 2) + '\n');
// The README's headline block is regenerated only for the repository's own results/ directory.
node(['analysis/render.mjs', OUT, ...(OUT === join(CAPSULE, 'results') ? ['--readme', join(CAPSULE, 'README.md')] : [])]);

// hashes of everything produced
const files = [];
const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n !== 'SHA256SUMS.txt') files.push(p); } };
walk(OUT);
writeFileSync(join(OUT, 'SHA256SUMS.txt'), files.map((p) => `${createHash('sha256').update(readFileSync(p)).digest('hex')}  ${relative(OUT, p)}`).join('\n') + '\n');

console.log('');
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FAIL'}  ${c.name}: expected ${c.expected}, observed ${c.observed}`);
console.log(`\n${all_pass ? 'ALL CHECKS PASS' : 'SOME CHECKS FAILED'} in ${Math.round((Date.now() - t0) / 1000)} s. Report: ${relative(process.cwd(), join(OUT, 'RESULTS.md'))}`);
process.exit(all_pass ? 0 : 1);
