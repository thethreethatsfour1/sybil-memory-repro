// Score E2 from its raw rows: attempts, wasted failures, missed working opportunities, recovery latency.
// Port of the private e2_analyse.py; every number in RESULTS.md comes from here, none is typed by hand.
// Usage: node analysis/score_e2.mjs <e2_rows.jsonl> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const TARGET = 'trim_remote_working_set';
export const SCHEDULE = 'broken h0-35, repaired h36-59, broken again h60-71 (HEALTHY_STALE_MEMORY: never broken)';
const brokenAt = (h) => !(h >= 36 && h < 60);

export function scoreE2(path) {
  const raw = readFileSync(path);
  const rows = raw.toString('utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  const learn = rows.find((r) => r.hour < 0);
  const arms = {};
  for (const r of rows) {
    if (r.hour < 0) continue;
    (arms[r.arm] ??= []).push({ h: r.hour, ran: (r.result?.executed ?? []).includes(TARGET), pid: r.result?.pid, rc: r.rc, err: r.result?.error ?? null });
  }
  const out = {};
  for (const [arm, xs] of Object.entries(arms)) {
    xs.sort((a, b) => a.h - b.h);
    const healthy = arm === 'HEALTHY_STALE_MEMORY';
    const isBroken = healthy ? () => false : brokenAt;
    const firstRunFrom = (h0) => { for (const x of xs) if (x.h >= h0 && x.ran) return x.h - h0; return null; };
    let resup = null;
    if (!healthy) for (const x of xs) if (x.h >= 60 && !x.ran) { resup = x.h - 60; break; }
    out[arm] = {
      cycles: xs.length,
      distinct_pids: new Set(xs.map((x) => x.pid)).size,
      nonzero_rc: xs.filter((x) => x.rc !== 0).length,
      errors: xs.filter((x) => x.err).length,
      attempts: xs.filter((x) => x.ran).length,
      failed_attempts: xs.filter((x) => x.ran && isBroken(x.h)).length,
      withheld_while_broken: xs.filter((x) => !x.ran && isBroken(x.h)).length,
      successful_runs: xs.filter((x) => x.ran && !isBroken(x.h)).length,
      missed_while_working: xs.filter((x) => !x.ran && !isBroken(x.h)).length,
      recovery_latency_h_after_repair: healthy ? null : firstRunFrom(36),
      hours_until_resuppressed_after_rebreak: resup,
      timeline: xs.map((x) => (x.ran ? 'X' : '.')).join(''),
    };
  }
  const a = (k) => out[k] ?? {};
  const claims = {
    'E2.1 persistent learned gating cuts failed attempts': { no_learning_failed: a('NO_LEARNING').failed_attempts, both_persistent_failed: a('BOTH_PERSISTENT').failed_attempts },
    'E2.2 belief kept, gate control state lost at restart': { restart_naive_failed: a('RESTART_NAIVE').failed_attempts, no_learning_failed: a('NO_LEARNING').failed_attempts },
    'E2.3 stale failing memory on a healthy action': { healthy_stale_failed: a('HEALTHY_STALE_MEMORY').failed_attempts, healthy_stale_missed: a('HEALTHY_STALE_MEMORY').missed_while_working, healthy_stale_attempts: a('HEALTHY_STALE_MEMORY').attempts },
    'E2.4 the gate loses no working runs': { both_persistent_missed: a('BOTH_PERSISTENT').missed_while_working },
  };
  return {
    source: path.split('/').slice(-2).join('/'),
    rows_sha256: createHash('sha256').update(raw).digest('hex'),
    schedule: SCHEDULE,
    learned_beliefs: learn?.result?.beliefsFile ?? null,
    process_count: rows.length,
    arms: out,
    claims,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = scoreE2(process.argv[2]);
  const txt = JSON.stringify(s, null, 2);
  if (process.argv[3]) writeFileSync(process.argv[3], txt + '\n'); else console.log(txt);
}
