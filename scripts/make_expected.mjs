// Writes expected/expected.json. Each expected digest names the run it was taken from.
// E2/E3/E1-as-deployed come from the FULL PRIVATE ENGINE runs kept in equivalence/private_engine/;
// the four E1 variants (scratch modifications that exist nowhere else) come from the capsule's own reference run.
// Usage: node scripts/make_expected.mjs <dir holding the reference e1_rows_<VARIANT>.jsonl files>
import { writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { trace, traceDigest } from '../analysis/normalize.mjs';
import { e1Digest } from '../analysis/e1_digest.mjs';
const C = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const P = join(C, 'equivalence/private_engine');
const ref = resolve(process.argv[2]);
const out = {
  note: 'Digests of normalized decision traces (analysis/normalize.mjs) and of E1 rows minus scratch path and child pid (analysis/e1_digest.mjs).',
  e2_trace_sha256: traceDigest(trace(join(P, 'e2_rows.bash_runner.jsonl'))),
  e2_source: 'equivalence/private_engine/e2_rows.bash_runner.jsonl (full private engine, original bash runner)',
  e3_trace_sha256: traceDigest(trace(join(P, 'e3_rows.node_runner.jsonl'))),
  e2b_trace_sha256: traceDigest(trace(join(P, 'e2b_rows.node_runner.jsonl'))),
  e2b_source: 'equivalence/private_engine/e2b_rows.node_runner.jsonl (full private engine, this repo\'s runner)',
  e3_source: 'equivalence/private_engine/e3_rows.node_runner.jsonl (full private engine, this repo\'s runner)',
  e1_rows_sha256: {
    DEPLOYED: e1Digest(join(P, 'e1_rows.deployed_dist.jsonl')),
    LASTAT: e1Digest(join(ref, 'e1_rows_LASTAT.jsonl')),
    NOGUARD: e1Digest(join(ref, 'e1_rows_NOGUARD.jsonl')),
    DECAY: e1Digest(join(ref, 'e1_rows_DECAY.jsonl')),
    DECAY_NOGUARD: e1Digest(join(ref, 'e1_rows_DECAY_NOGUARD.jsonl')),
  },
  e1_sources: { DEPLOYED: 'equivalence/private_engine/e1_rows.deployed_dist.jsonl (deployed compiled module, run inside the production container)', variants: 'capsule reference run on the publishing host (results/e1/)' },
};
writeFileSync(join(C, 'expected/expected.json'), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));
