// Generate results/RESULTS.md and results/e2_timeline.svg from the SCORED raw outputs.
// No number in either file is typed by hand: every cell is read from the scorer JSON passed in.
// Usage: node analysis/render.mjs <results dir>   (expects e2/e2_summary.json, e3/e3_summary.json, e1/e1_summary*.json)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { trace, traceDigest } from './normalize.mjs';

const R = resolve(process.argv[2] ?? 'results');
const j = (p) => JSON.parse(readFileSync(p, 'utf8'));
const e2 = j(join(R, 'e2/e2_summary.json'));
const e3 = j(join(R, 'e3/e3_summary.json'));
const e2b = existsSync(join(R, 'e2b/e2b_summary.json')) ? j(join(R, 'e2b/e2b_summary.json')) : null;
const e1 = j(join(R, 'e1/e1_summary.json'));
const variants = ['LASTAT', 'NOGUARD', 'DECAY', 'DECAY_NOGUARD'].map((v) => [v, join(R, `e1/e1_summary_${v}.json`)]).filter(([, p]) => existsSync(p)).map(([v, p]) => [v, j(p)]);
const check = existsSync(join(R, 'CHECKS.json')) ? j(join(R, 'CHECKS.json')) : null;
// The figure cites the DECISION-TRACE digest (stable across honest runs), not the raw-rows digest (which
// changes with every run's pids and clock), so a regenerated figure is byte-identical to the published one.
const e2Trace = traceDigest(trace(join(R, 'e2/e2_rows.jsonl')));

const ARMS = ['NO_LEARNING', 'FUTILITY_ONLY', 'CALIBRATION_ONLY', 'BOTH_PERSISTENT', 'RESTART_NAIVE', 'MEMORY_ABLATED', 'HEALTHY_STALE_MEMORY'];
const ARM_DOC = {
  NO_LEARNING: 'both gates off',
  FUTILITY_ONLY: 'remembered-futility gate only',
  CALIBRATION_ONLY: 'calibration gate only',
  BOTH_PERSISTENT: 'both gates, state persisted (as deployed)',
  RESTART_NAIVE: 'belief kept; gate control state lost at every restart',
  MEMORY_ABLATED: 'learned records deleted; gates on, relearn online',
  HEALTHY_STALE_MEMORY: 'memory says failing; action actually healthy',
};
const f3 = (x) => (x === null || x === undefined ? '–' : Number(x).toFixed(3));
const sgn = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const pfmt = (p) => p.toPrecision(2);

// ---------------------------------------------------------------- SVG: the E2 timelines
function svg() {
  const cell = 7, gap = 2, pitch = cell + gap, rowH = 14, rowGap = 6;
  const left = 176, top = 92, hours = 72;
  const gridW = hours * pitch - gap;
  const right = 150;
  const W = left + gridW + right, H = top + ARMS.length * (rowH + rowGap) + 40;
  const brokenAt = (arm, h) => arm !== 'HEALTHY_STALE_MEMORY' && !(h >= 36 && h < 60);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="t d" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">`);
  out.push(`<title id="t">E2: does the target action run in each of 72 fresh processes (one per simulated hour)?</title>`);
  out.push(`<desc id="d">Seven arms, one row each. Filled orange: ran and failed. Filled blue: ran and succeeded. Hollow grey: withheld while broken. Hollow blue: withheld while it would have worked. Numbers at right: failed attempts and missed working hours. Generated from results/e2/e2_summary.json.</desc>`);
  out.push(`<style>
    .surface{fill:#ffffff} .ink{fill:#191919} .ink2{fill:#666666} .base{stroke:#c2c2c2}
    .fail{fill:#f47230} .ok{fill:#257de0} .held{fill:#ffffff;stroke:#c2c2c2} .miss{fill:#ffffff;stroke:#257de0}
    .sched-broken{fill:#e7e7e7} .sched-ok{fill:#ffffff;stroke:#c2c2c2}
    @media (prefers-color-scheme: dark){
      .surface{fill:#191919} .ink{fill:#efefef} .ink2{fill:#9c9c9c} .base{stroke:#474747}
      .fail{fill:#e76624} .ok{fill:#338ced} .held{fill:#191919;stroke:#474747} .miss{fill:#191919;stroke:#338ced}
      .sched-broken{fill:#303030} .sched-ok{fill:#191919;stroke:#474747}
    }
  </style>`);
  out.push(`<rect class="surface" x="0" y="0" width="${W}" height="${H}" rx="6"/>`);
  out.push(`<text class="ink" x="16" y="24" font-size="14" font-weight="600">Target action, 72 fresh processes per arm (one per simulated hour)</text>`);
  // legend (always present: 4 states)
  const leg = [['fail', 'ran, failed', false], ['ok', 'ran, succeeded', false], ['held', 'withheld (broken)', true], ['miss', 'withheld (would have worked)', true]];
  let lx = 16;
  for (const [cls, label] of leg) {
    out.push(`<rect class="${cls}" x="${lx}" y="36" width="${cell + 3}" height="${cell + 3}" rx="1.5" stroke-width="1.5"/>`);
    out.push(`<text class="ink2" x="${lx + 16}" y="45" font-size="11">${label}</text>`);
    lx += 16 + label.length * 6.1 + 18;
  }
  // schedule band
  const sy = 62;
  out.push(`<text class="ink2" x="${left - 8}" y="${sy + 9}" font-size="11" text-anchor="end">fault schedule</text>`);
  for (const [a, b, cls, label] of [[0, 36, 'sched-broken', 'broken h0–35'], [36, 60, 'sched-ok', 'repaired h36–59'], [60, 72, 'sched-broken', 'broken again']]) {
    out.push(`<rect class="${cls}" x="${left + a * pitch}" y="${sy}" width="${(b - a) * pitch - gap}" height="12" rx="2" stroke-width="1"/>`);
    out.push(`<text class="ink2" x="${left + a * pitch + 4}" y="${sy + 9.5}" font-size="9.5">${label}</text>`);
  }
  // rows
  ARMS.forEach((arm, i) => {
    const s = e2.arms[arm];
    if (!s) return;
    const y = top + i * (rowH + rowGap);
    out.push(`<text class="ink2" x="${left - 8}" y="${y + 10.5}" font-size="11" text-anchor="end">${esc(arm)}</text>`);
    [...s.timeline].forEach((c, h) => {
      const ran = c === 'X', broken = brokenAt(arm, h);
      const cls = ran ? (broken ? 'fail' : 'ok') : broken ? 'held' : 'miss';
      const what = ran ? (broken ? 'ran, failed' : 'ran, succeeded') : broken ? 'withheld while broken' : 'withheld while it would have worked';
      const x = left + h * pitch;
      out.push(`<rect class="${cls}" x="${x}" y="${y + 2}" width="${cell}" height="${rowH - 4}" rx="1.5" stroke-width="1.2"><title>${arm}, hour ${h}: ${what}</title></rect>`);
    });
    out.push(`<text class="ink" x="${left + gridW + 10}" y="${y + 10.5}" font-size="11" style="font-variant-numeric:tabular-nums">failed ${String(s.failed_attempts).padStart(2, ' ')} · missed ${s.missed_while_working}</text>`);
  });
  // hour axis
  const ay = top + ARMS.length * (rowH + rowGap) + 4;
  out.push(`<line class="base" x1="${left}" x2="${left + gridW}" y1="${ay}" y2="${ay}" stroke-width="1"/>`);
  for (const h of [0, 12, 24, 36, 48, 60, 71]) out.push(`<text class="ink2" x="${left + h * pitch + cell / 2}" y="${ay + 14}" font-size="10" text-anchor="middle" style="font-variant-numeric:tabular-nums">h${h}</text>`);
  out.push(`<text class="ink2" x="${left + gridW}" y="${ay + 30}" font-size="9.5" text-anchor="end">generated from results/e2/e2_rows.jsonl · decision-trace sha256 ${e2Trace.slice(0, 16)}</text>`);
  out.push(`</svg>`);
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------- RESULTS.md
function md() {
  const L = [];
  const c = e2.claims;
  L.push('# Results (generated)', '');
  L.push('Every number below is produced by `analysis/render.mjs` from the scored raw rows in this directory.', 'Nothing here is typed by hand. Rows files and their SHA-256 are listed in `SHA256SUMS.txt`.', '');
  if (check) {
    L.push('## Reproduction checks', '', '| check | expected | observed | result |', '|---|---|---|---|');
    for (const k of check.checks) L.push(`| ${k.name} | ${k.expected} | ${k.observed} | **${k.pass ? 'PASS' : 'FAIL'}** |`);
    L.push('', `Overall: **${check.all_pass ? 'PASS' : 'FAIL'}** (Node ${check.node}, ${check.platform}, ${check.finished_utc}).`, '');
  }
  L.push('## E2: a learned action gate across 72 fresh processes', '');
  L.push(`Schedule: ${e2.schedule}. Learned beliefs before the run: ${JSON.stringify(e2.learned_beliefs)}. ${e2.process_count} processes in total (1 learn + 7 arms × 72).`, '');
  L.push('![E2 timelines](e2_timeline.svg)', '');
  L.push('| arm | what is different | attempts | failed | withheld while broken | ran OK | missed while working | first run after repair (h) | hours until re-suppressed | distinct pids | rc≠0 |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const arm of ARMS) {
    const s = e2.arms[arm]; if (!s) continue;
    L.push(`| ${arm} | ${ARM_DOC[arm]} | ${s.attempts} | **${s.failed_attempts}** | ${s.withheld_while_broken} | ${s.successful_runs} | ${s.missed_while_working} | ${s.recovery_latency_h_after_repair ?? 'n/a'} | ${s.hours_until_resuppressed_after_rebreak ?? (arm === 'HEALTHY_STALE_MEMORY' ? 'n/a' : 'not within 12 h')} | ${s.distinct_pids} | ${s.nonzero_rc} |`);
  }
  L.push('', '<details><summary>Timelines as text (X = the action ran in that hour\'s process)</summary>', '', '```');
  for (const arm of ARMS) if (e2.arms[arm]) L.push(`${arm.padEnd(21)} ${e2.arms[arm].timeline}`);
  L.push('```', '</details>', '');
  L.push(`Claims as measured: failed attempts NO_LEARNING ${c['E2.1 persistent learned gating cuts failed attempts'].no_learning_failed} → BOTH_PERSISTENT ${c['E2.1 persistent learned gating cuts failed attempts'].both_persistent_failed}; RESTART_NAIVE ${c['E2.2 belief kept, gate control state lost at restart'].restart_naive_failed}; HEALTHY_STALE_MEMORY failed ${c['E2.3 stale failing memory on a healthy action'].healthy_stale_failed}, missed ${c['E2.3 stale failing memory on a healthy action'].healthy_stale_missed} of ${c['E2.3 stale failing memory on a healthy action'].healthy_stale_attempts} runs.`, '');
  L.push('Recovery 0 h after the repair at h36 is a coincidence of this schedule: h36 falls on a probe hour. E2b below moves the repair hour.', '');
  if (e2b) {
    const f = e2b.findings;
    L.push('## E2b: repair-hour sweep (added after an independent re-run found an error in the first release)', '');
    L.push(`The first release said recovery after a repair is bounded by one 6 h probe window. That holds for the futility gate alone: slowest recovery **${f.futility_only_max_recovery_h} h** over repair hours ${e2b.repair_hours.join(', ')}. It does **not** hold with both gates on, as deployed: slowest recovery **${f.both_persistent_max_recovery_h} h**, and attempts up to **${f.both_persistent_longest_gap_h} h** apart while broken. Once the calibration gate's scorecard reaches its minimum n = 10, a calibration hold declines the futility gate's probe without spending it. The two waiting periods then add in series: 6 h of futility withholding, then calibration's stretch of opportunities.`, '');
    L.push('| repair hour | arm | first run after repair (h) | missed working hours | failed attempts before repair | longest gap between attempts while broken (h) | timeline |', '|---|---|---|---|---|---|---|');
    for (const Rh of e2b.repair_hours) for (const arm of ['FUTILITY_ONLY', 'CALIBRATION_ONLY', 'BOTH_PERSISTENT']) {
      const c = e2b.cells[Rh][arm];
      L.push(`| ${Rh} | ${arm} | ${c.recovery_h} | ${c.missed_while_working} | ${c.failed_attempts} | ${c.longest_gap_between_attempts_while_broken_h} | \`${c.timeline}\` |`);
    }
    L.push('');
  }

  L.push('## E3: one remembered failure, matched interventions in fresh processes', '');
  L.push(`Verdict **${e3.verdict}**: ${e3.passed}/${e3.total} predictions held.`, '');
  L.push("Each arm's prediction is its name in the private protocol. This repository cannot prove the predictions were written before the run, and several are near-certain given the code. They are interventions that show WHICH stored record causes the withholding, not surprising forecasts.", '');
  L.push(`Negative control: the three unrelated actions ran in ${e3.negative_control.unrelated_actions_ran_in_all ? 'every one' : 'NOT every one'} of the ${e3.negative_control.act_cycles} act cycles.`, '');
  L.push('| arm | prediction tested | engine asked the executor to run the target (a decline counts as asked) | unrelated actions all ran | held |', '|---|---|---|---|---|');
  for (const a of e3.arms) L.push(`| ${a.arm} | ${a.tests} | ${a.target_offered_to_executor ? (/DECLINE/.test(a.arm) ? 'yes, and it declined' : 'yes') : 'no'} | ${a.unrelated_all_ran === null ? '(learn)' : a.unrelated_all_ran ? 'yes' : 'NO'} | ${a.pass ? 'PASS' : '**FAIL**'} |`);
  L.push('');

  L.push('## E1 (negative result): learned outcome credit vs. exact trajectory retrieval', '');
  L.push(`Synthetic 2-tool bandit: ${e1.situations.length} situations in 4 lexically near-duplicate pairs, best tool p=${e1.pBest}, other p=${e1.pOther}, ${e1.T} episodes, the best tool swaps at t=${e1.T / 2} in about half the situations, ${e1.seeds} seeds with common random numbers, ε=${e1.eps}, retrieval k=${e1.k}. Module: the verbatim \`memoryCredit.ts\`.`, '');
  L.push('| arm | success (sd) | greedy picks best | before swap | after swap | after swap, swapped situations | guard refusals |', '|---|---|---|---|---|---|---|');
  for (const [arm, s] of Object.entries(e1.summary)) L.push(`| ${arm} | ${f3(s.successRate[0])} (${f3(s.successRate[1])}) | ${f3(s.greedyBestRate[0])} | ${f3(s.preGreedyBest)} | ${f3(s.postGreedyBest)} | ${f3(s.postDriftedGreedyBest)} | ${Object.keys(s.guardRefusals).length ? Object.entries(s.guardRefusals).map(([k, v]) => `${k} ${v}`).join(', ') : '–'} |`);
  L.push('', `Paired exact sign-flip permutation tests over per-seed means (${(e1.tests.CREDIT_vs_NOMEM_success.permutations).toLocaleString('en-US')} sign assignments):`, '', '| comparison | mean difference | two-sided p |', '|---|---|---|');
  for (const [k, t] of Object.entries(e1.tests)) L.push(`| ${k} | ${sgn(t.meanDiff)} | ${pfmt(t.p_two_sided)} |`);
  L.push('', `Fresh-process persistence: ${e1.freshProcess.agree}/${e1.freshProcess.total} per-situation policies identical when a new process reloads each credit store (${e1.freshProcess.distinctChildPids} child processes).`, '');
  if (variants.length) {
    L.push('### Diagnosed causes, each isolated by a one-change variant of the module (scratch copies; none is deployed)', '');
    L.push('| variant | change | CREDIT success | vs RETR_EXACT | p | before swap | after swap, swapped situations |', '|---|---|---|---|---|---|---|');
    const why = { LASTAT: 'collinear test also requires equal last-decision time', NOGUARD: 'identifiability guard removed', DECAY: 'sibling routes forget when a memory is credited', DECAY_NOGUARD: 'both' };
    const base = e1.summary.CREDIT; const bt = e1.tests.CREDIT_vs_RETR_EXACT_success;
    L.push(`| (as deployed) | – | ${f3(base.successRate[0])} | ${sgn(bt.meanDiff)} | ${pfmt(bt.p_two_sided)} | ${f3(base.preGreedyBest)} | ${f3(base.postDriftedGreedyBest)} |`);
    for (const [v, s] of variants) { const t = s.tests.CREDIT_vs_RETR_EXACT_success; const a = s.summary.CREDIT; L.push(`| ${v} | ${why[v]} | ${f3(a.successRate[0])} | ${sgn(t.meanDiff)} | ${pfmt(t.p_two_sided)} | ${f3(a.preGreedyBest)} | ${f3(a.postDriftedGreedyBest)} |`); }
    L.push('');
  }
  return L.join('\n') + '\n';
}

// ---------------------------------------------------------------- README headline block (deterministic: no clocks, no pids)
function readmeBlock(relResults) {
  const a = (k) => e2.arms[k];
  const t = e1.tests.CREDIT_vs_RETR_EXACT_success;
  const L = [];
  L.push(`**Result.** Over a 72-hour fault schedule run as 72 fresh OS processes, the learned gate with its state persisted cut failed attempts of a broken action from **${a('NO_LEARNING').failed_attempts} to ${a('BOTH_PERSISTENT').failed_attempts}** and missed **${a('BOTH_PERSISTENT').missed_while_working}** working hours. Keeping the learned belief but losing the gate's own state at each restart gave **${a('RESTART_NAIVE').failed_attempts}** failures, the same as having no gate. Deleting the one memory row, or switching the rule off, makes the action run again. A repair reopens it at the next probe, and a re-break suppresses it after one failure (E3: **${e3.passed}/${e3.total}** predictions held). The negative result is kept: exact trajectory retrieval beat the deployed learned credit ranker by **${(-t.meanDiff * 100).toFixed(1)} points** (E1, p = ${t.p_two_sided.toPrecision(2)}).`, '');
  if (e2b) L.push(`**Correction to the first release, found by an independent re-run.** With both gates on, as deployed, recovery after a repair is *not* bounded by the 6 h probe window. Moving the repair later (E2b) gave recoveries of up to **${e2b.findings.both_persistent_max_recovery_h} h** and attempts **${e2b.findings.both_persistent_longest_gap_h} h** apart, against at most ${e2b.findings.futility_only_max_recovery_h} h for the futility gate alone. The full private engine does the same. See [VERIFICATION.md](VERIFICATION.md).`, '');
  L.push('| arm (72 fresh processes each) | failed attempts | missed working hours |', '|---|---|---|');
  for (const [k, label] of [['NO_LEARNING', 'no gate'], ['BOTH_PERSISTENT', 'learned gate, state persisted (as deployed)'], ['RESTART_NAIVE', 'belief persisted, gate state lost at restart'], ['HEALTHY_STALE_MEMORY', 'memory says "failing", action actually healthy']]) L.push(`| \`${k}\`: ${label} | ${a(k).failed_attempts} | ${a(k).missed_while_working} |`);
  L.push('', `![E2: what each of the 504 fresh processes did](${relResults}/e2_timeline.svg)`, '');
  L.push(`Decision-trace SHA-256: E2 \`${traceDigest(trace(join(R, 'e2/e2_rows.jsonl')))}\`, E3 \`${traceDigest(trace(join(R, 'e3/e3_rows.jsonl')))}\`. The full private engine produced the same two digests (see [equivalence/](equivalence/)).`);
  return L.join('\n');
}

writeFileSync(join(R, 'e2_timeline.svg'), svg());
writeFileSync(join(R, 'RESULTS.md'), md());
console.log(`wrote ${join(R, 'RESULTS.md')} and ${join(R, 'e2_timeline.svg')}`);
const ri = process.argv.indexOf('--readme');
if (ri > 0) {
  const readme = resolve(process.argv[ri + 1]);
  const BEGIN = '<!-- BEGIN GENERATED by analysis/render.mjs from results/: do not edit by hand -->', END = '<!-- END GENERATED -->';
  const txt = readFileSync(readme, 'utf8');
  const i = txt.indexOf(BEGIN), k = txt.indexOf(END);
  if (i < 0 || k < i) { console.error('README markers not found'); process.exit(2); }
  const rel = (() => { const r = R.startsWith(resolve(readme, '..')) ? R.slice(resolve(readme, '..').length + 1) : R; return r || '.'; })();
  writeFileSync(readme, txt.slice(0, i + BEGIN.length) + '\n' + readmeBlock(rel) + '\n' + txt.slice(k));
  console.log(`updated the generated block in ${readme}`);
}
