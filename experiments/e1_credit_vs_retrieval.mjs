// E1 -- learned outcome credit vs retrieval-only memory, on the VERBATIM memoryCredit module
// (src/upstream/server/autonomy/memoryCredit.ts, byte-identical to private commit 558102dc5556).
// Adapted from the private script (provenance in equivalence/README.md): module path, output dir and the
// tsx loader for the fresh child process are the only changes; worlds, arms, seeds and tests are unchanged.
//
// Question (Letta / OpenAI framing): when an agent must pick between two semantically tied tools
// whose payoff depends on the situation, does an outcome-folded memory (Sybil's route credit)
// buy anything that retrieving past trajectories does not?  And does the deployed credit learn at
// all when the agent never explores?
//
// Local analogue. NOT FrontierMemory, NOT CL-Bench. 8 situations in 4 lexically near-duplicate
// pairs; each situation has two tied tools, best p=0.8, other p=0.3, chosen per seed. At t=T/2
// half the situations SWAP their best tool (a correction the agent must follow). Common random
// numbers: every arm sees the same situation sequence, the same exploration draws and the same
// outcome uniforms, so arm differences are paired.  PRNG: mulberry32, seeded (no Math.random).
//
// Arms
//   ORACLE          always the current best tool (upper bound)
//   NOMEM           registry order (+ the shared exploration)            baseline
//   RETR_EXACT      trajectory search, same situation, k most recent, vote by observed success
//   RETR_LEXICAL    trajectory search, top-k by token Jaccard over ALL past episodes
//   CREDIT_GREEDY   deployed rankToolsByMemoryCredit, epsilon = 0 (positivity test)
//   CREDIT          deployed rankToolsByMemoryCredit + the shared exploration
//   CREDIT_ABLATED  same store written, memory withheld at decision time  (ablation)
//   CREDIT_NULL     credit folded with tool-independent outcomes          (negative control)
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const CAPSULE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TSX = import.meta.resolve('tsx');
import { execFileSync } from 'child_process';

const MOD = process.env.E1_MODULE || join(CAPSULE, 'src/upstream/server/autonomy/memoryCredit.ts');
const OUT = resolve(process.argv[2] ?? join(CAPSULE, 'results', 'e1'));
mkdirSync(OUT, { recursive: true });
const SEEDS = Number(process.env.E1_SEEDS || 20);
const T = Number(process.env.E1_T || 400);
const EPS = Number(process.env.E1_EPS || 0.1);
const K = Number(process.env.E1_K || 8);
const mc = await import(pathToFileURL(MOD).href);
const { rankToolsByMemoryCredit: rank, creditMemoriesForDecision: credit, __resetMemoryCreditForTest: reset } = mc;

function mulberry32(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const BASES = ['db locks under load at the', 'camera door times out at the', 'sms send fails from the', 'scanner frame drops at the'];
const SITES = ['house', 'office'];
const SITU = BASES.flatMap((b) => SITES.map((s) => `${b} ${s}`));
const slug = (s) => s.replace(/\s+/g, '-');
const TOOLS = ['alpha:tool', 'beta:tool'];
const P_BEST = 0.8, P_OTHER = 0.3;
const tok = (s) => new Set(s.split(/\s+/));
const jacc = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i); };

function makeWorld(seed) {
  const r = mulberry32(seed * 7919 + 13);
  // within each lexical pair the two sites get OPPOSITE best tools (the hard case for similarity search)
  const best0 = SITU.map((_, i) => (i % 2 === 0 ? (r() < 0.5 ? 0 : 1) : -1));
  for (let i = 1; i < SITU.length; i += 2) best0[i] = 1 - best0[i - 1];
  const drift = SITU.map(() => r() < 0.5);
  const seq = [], explore = [], exploreU = [], outU = [];
  for (let t = 0; t < T; t++) { seq.push(Math.floor(r() * SITU.length)); explore.push(r()); exploreU.push(r()); outU.push(r()); }
  const best = (c, t) => (t >= T / 2 && drift[c] ? 1 - best0[c] : best0[c]);
  return { best0, drift, seq, explore, exploreU, outU, best };
}

function runArm(arm, w, seed, dir) {
  const store = join(dir, `${arm}_s${seed}.json`);
  process.env.ASE_MEMORY_CREDIT_PATH = store;
  process.env.ASE_MEMORY_CREDIT_LOG_PATH = join(dir, `${arm}_s${seed}.log.jsonl`);
  writeFileSync(store, JSON.stringify({ memories: {}, routes: {}, credited: [] })); reset();
  const hist = []; // {c, tool, ok}
  let succ = 0, bestPicks = 0, greedyBest = 0, greedyN = 0;
  const refusals = {};
  const phase = { pre: { best: 0, n: 0 }, post: { best: 0, n: 0 }, postDrifted: { best: 0, n: 0 } };
  for (let t = 0; t < T; t++) {
    const c = w.seq[t];
    const mem = { type: 'belief', id: `observed:${slug(SITU[c])}` };
    let greedy;
    if (arm === 'ORACLE') greedy = w.best(c, t);
    else if (arm === 'NOMEM') greedy = 0;
    else if (arm === 'RETR_EXACT' || arm === 'RETR_LEXICAL') {
      let pool;
      if (arm === 'RETR_EXACT') pool = hist.filter((h) => h.c === c).slice(-K);
      else { const q = tok(SITU[c]); pool = hist.map((h, i) => ({ h, s: jacc(q, tok(SITU[h.c])), i })).sort((a, b) => b.s - a.s || b.i - a.i).slice(0, K).map((x) => x.h); }
      const rate = TOOLS.map((_, k) => { const xs = pool.filter((h) => h.tool === k); return (xs.filter((h) => h.ok).length + 1) / (xs.length + 2); });
      greedy = rate[1] > rate[0] ? 1 : 0;
    } else {
      const cands = TOOLS.map((cap) => ({ capability: cap, score: 3 }));
      const r = rank(cands, arm === 'CREDIT_ABLATED' ? [] : [mem]);
      for (const x of r) for (const why of x.evidenceRefused ?? []) refusals[why] = (refusals[why] || 0) + 1;
      greedy = TOOLS.indexOf(r[0].candidate.capability);
    }
    const eps = arm === 'CREDIT_GREEDY' || arm === 'ORACLE' ? 0 : EPS;
    const tool = w.explore[t] < eps ? (w.exploreU[t] < 0.5 ? 0 : 1) : greedy;
    const p = tool === w.best(c, t) ? P_BEST : P_OTHER;
    const ok = w.outU[t] < p;
    // CREDIT_NULL: the folded outcome carries no information about the tool (p = mean of the two)
    const okFolded = arm === 'CREDIT_NULL' ? w.outU[t] < (P_BEST + P_OTHER) / 2 : ok;
    if (arm.startsWith('CREDIT')) credit({ decisionId: `${arm}-${seed}-${t}`, status: okFolded ? 'success' : 'failed', memoryUsed: [mem], action: TOOLS[tool], at: new Date(Date.UTC(2026, 11, 7) + t * 1000).toISOString() });
    hist.push({ c, tool, ok });
    succ += ok ? 1 : 0;
    const isBest = tool === w.best(c, t); bestPicks += isBest ? 1 : 0;
    if (greedy === w.best(c, t)) greedyBest++; greedyN++;
    const ph = t < T / 2 ? phase.pre : phase.post; ph.n++; ph.best += greedy === w.best(c, t) ? 1 : 0;
    if (t >= T / 2 && w.drift[c]) { phase.postDrifted.n++; phase.postDrifted.best += greedy === w.best(c, t) ? 1 : 0; }
  }
  // final greedy policy per situation, in THIS process
  let finalPolicy = null;
  if (arm.startsWith('CREDIT')) finalPolicy = SITU.map((s) => TOOLS.indexOf(rank(TOOLS.map((cap) => ({ capability: cap, score: 3 })), arm === 'CREDIT_ABLATED' ? [] : [{ type: 'belief', id: `observed:${slug(s)}` }])[0].candidate.capability));
  return { arm, seed, successRate: succ / T, chosenBestRate: bestPicks / T, greedyBestRate: greedyBest / greedyN,
    preGreedyBest: phase.pre.best / phase.pre.n, postGreedyBest: phase.post.best / phase.post.n,
    postDriftedGreedyBest: phase.postDrifted.n ? phase.postDrifted.best / phase.postDrifted.n : null,
    refusals, store, finalPolicy, truthEnd: SITU.map((_, c) => w.best(c, T - 1)) };
}

const ARMS = (process.env.E1_ARMS || 'ORACLE,NOMEM,RETR_EXACT,RETR_LEXICAL,CREDIT_GREEDY,CREDIT,CREDIT_ABLATED,CREDIT_NULL').split(',');
const TAG = process.env.E1_TAG ? '_' + process.env.E1_TAG : '';
const dir = mkdtempSync(join(tmpdir(), 'e1-credit-vs-retrieval-'));
const rows = [];
for (let seed = 1; seed <= SEEDS; seed++) {
  const w = makeWorld(seed);
  for (const arm of ARMS) rows.push(runArm(arm, w, seed, dir));
}
// FRESH-PROCESS PERSISTENCE: a new node process loads each CREDIT store and recomputes the greedy policy
const child = join(dir, 'fresh_reader.mjs');
writeFileSync(child, `const mc = await import(${JSON.stringify(pathToFileURL(MOD).href)});
const SITU = ${JSON.stringify(SITU)}; const TOOLS = ${JSON.stringify(TOOLS)};
const out = SITU.map(s => TOOLS.indexOf(mc.rankToolsByMemoryCredit(TOOLS.map(c => ({capability:c, score:3})), [{type:'belief', id:'observed:'+s.replace(/\\s+/g,'-')}])[0].candidate.capability));
console.log(JSON.stringify({pid: process.pid, policy: out}));`);
let freshAgree = 0, freshTotal = 0, freshPids = new Set();
for (const r of rows.filter((x) => x.arm === 'CREDIT')) {
  const o = JSON.parse(execFileSync(process.execPath, ['--import', TSX, child], { env: { ...process.env, ASE_MEMORY_CREDIT_PATH: r.store, ASE_MEMORY_CREDIT_LOG_PATH: r.store + '.fresh.log' } }).toString().trim().split('\n').pop());
  freshPids.add(o.pid);
  r.freshPolicy = o.policy; r.freshPid = o.pid;
  for (let i = 0; i < o.policy.length; i++) { freshTotal++; if (o.policy[i] === r.finalPolicy[i]) freshAgree++; }
}
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => { const m = mean(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)); };
const summary = {};
for (const arm of ARMS) {
  const xs = rows.filter((r) => r.arm === arm);
  const ref = {}; for (const r of xs) for (const [k, v] of Object.entries(r.refusals)) ref[k] = (ref[k] || 0) + v;
  summary[arm] = { n_seeds: xs.length,
    successRate: [mean(xs.map((r) => r.successRate)), sd(xs.map((r) => r.successRate))],
    greedyBestRate: [mean(xs.map((r) => r.greedyBestRate)), sd(xs.map((r) => r.greedyBestRate))],
    preGreedyBest: mean(xs.map((r) => r.preGreedyBest)), postGreedyBest: mean(xs.map((r) => r.postGreedyBest)),
    postDriftedGreedyBest: mean(xs.filter((r) => r.postDriftedGreedyBest !== null).map((r) => r.postDriftedGreedyBest)),
    finalPolicyCorrect: xs[0].finalPolicy ? mean(xs.map((r) => r.finalPolicy.filter((p, i) => p === r.truthEnd[i]).length / 8)) : null,
    guardRefusals: ref };
}
// paired comparison CREDIT vs RETR_EXACT and vs NOMEM on successRate: exact sign-flip permutation (2^SEEDS)
function pairedPerm(a, b) {
  const d = a.map((x, i) => x - b[i]); const obs = Math.abs(mean(d)); let ge = 0; const N = 1 << d.length;
  for (let m = 0; m < N; m++) { let s = 0; for (let i = 0; i < d.length; i++) s += (m >> i) & 1 ? -d[i] : d[i]; if (Math.abs(s / d.length) >= obs - 1e-12) ge++; }
  return { meanDiff: mean(d), p_two_sided: ge / N, permutations: N };
}
const S = (arm) => rows.filter((r) => r.arm === arm).map((r) => r.successRate);
const G = (arm) => rows.filter((r) => r.arm === arm).map((r) => r.greedyBestRate);
const tests0 = {
  'CREDIT_vs_NOMEM_success': pairedPerm(S('CREDIT'), S('NOMEM')),
  'CREDIT_vs_RETR_EXACT_success': pairedPerm(S('CREDIT'), S('RETR_EXACT')),
  'CREDIT_vs_RETR_LEXICAL_success': pairedPerm(S('CREDIT'), S('RETR_LEXICAL')),
  'CREDIT_vs_RETR_EXACT_greedyBest': pairedPerm(G('CREDIT'), G('RETR_EXACT')),
  'CREDIT_NULL_vs_NOMEM_success': pairedPerm(S('CREDIT_NULL'), S('NOMEM')),
  'CREDIT_ABLATED_vs_NOMEM_success': pairedPerm(S('CREDIT_ABLATED'), S('NOMEM')),
};
const tests = {}; for (const [k,fn] of Object.entries(tests0)) tests[k]=fn;
const pub = (p) => (resolve(p).startsWith(CAPSULE + '/') ? resolve(p).slice(CAPSULE.length + 1) : `<outside-repo>/${p.split('/').pop()}`);
const result = { experiment: 'E1_credit_vs_retrieval', module: pub(MOD), utc: new Date().toISOString(), seeds: SEEDS, T, eps: EPS, k: K, pBest: P_BEST, pOther: P_OTHER,
  situations: SITU, scratch: dir.split('/').pop(), summary, tests,
  freshProcess: { agree: freshAgree, total: freshTotal, distinctChildPids: freshPids.size, parentPid: process.pid } };
writeFileSync(join(OUT, `e1_rows${TAG}.jsonl`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
writeFileSync(join(OUT, `e1_summary${TAG}.json`), JSON.stringify(result, null, 2));
const f = (x) => (x === null || x === undefined ? '  -  ' : x.toFixed(3));
console.log(`module ${pub(MOD)}\nseeds ${SEEDS}  T ${T}  eps ${EPS}  k ${K}  drift at t=${T / 2} in ~half the situations\n`);
console.log('ARM              success(sd)       greedy-best  pre    post   post-drifted  final-policy  guard refusals');
for (const arm of ARMS) { const s = summary[arm]; console.log(`${arm.padEnd(16)} ${f(s.successRate[0])}(${f(s.successRate[1])})  ${f(s.greedyBestRate[0])}        ${f(s.preGreedyBest)}  ${f(s.postGreedyBest)}  ${f(s.postDriftedGreedyBest)}         ${f(s.finalPolicyCorrect)}         ${JSON.stringify(s.guardRefusals)}`); }
console.log('\npaired exact sign-flip permutation tests (per-seed means):');
for (const [k, v] of Object.entries(tests)) console.log(`  ${k.padEnd(34)} diff ${v.meanDiff >= 0 ? '+' : ''}${v.meanDiff.toFixed(4)}  p=${v.p_two_sided.toFixed(5)}  (${v.permutations} perms)`);
console.log(`\nfresh-process persistence: ${freshAgree}/${freshTotal} situation policies identical in ${freshPids.size} new node processes (parent pid ${process.pid})`);
