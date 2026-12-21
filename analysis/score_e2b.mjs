// Score E2b (repair-hour sweep): for each repair hour R and arm, how long after the repair the action first
// runs again, how many working hours were missed, how many failed attempts were made before the repair, and
// the longest gap between consecutive attempts while the action was broken (the effective probe interval).
// Usage: node analysis/score_e2b.mjs <e2b_rows.jsonl> [out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const TARGET = 'trim_remote_working_set';

export function scoreE2b(path) {
  const raw = readFileSync(path);
  const rows = raw.toString('utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((r) => r.hour >= 0);
  const cells = {};
  for (const r of rows) ((cells[r.repairHour] ??= {})[r.arm] ??= []).push({ h: r.hour, ran: (r.result?.executed ?? []).includes(TARGET), rc: r.rc });
  const out = {};
  for (const [R, arms] of Object.entries(cells)) {
    out[R] = {};
    for (const [arm, xs] of Object.entries(arms)) {
      xs.sort((a, b) => a.h - b.h);
      const rep = Number(R);
      const runsBroken = xs.filter((x) => x.ran && x.h < rep).map((x) => x.h);
      let maxGap = 0; for (let i = 1; i < runsBroken.length; i++) maxGap = Math.max(maxGap, runsBroken[i] - runsBroken[i - 1]);
      const first = xs.find((x) => x.h >= rep && x.ran);
      out[R][arm] = {
        recovery_h: first ? first.h - rep : null,
        missed_while_working: xs.filter((x) => x.h >= rep && !x.ran).length,
        failed_attempts: runsBroken.length,
        longest_gap_between_attempts_while_broken_h: maxGap,
        nonzero_rc: xs.filter((x) => x.rc !== 0).length,
        timeline: xs.map((x) => (x.ran ? 'X' : '.')).join(''),
      };
    }
  }
  const val = (R, a, k) => out[R]?.[a]?.[k];
  const Rs = Object.keys(out).map(Number).sort((a, b) => a - b);
  return {
    source: path.split('/').slice(-2).join('/'),
    rows_sha256: createHash('sha256').update(raw).digest('hex'),
    repair_hours: Rs,
    cells: out,
    findings: {
      futility_only_max_recovery_h: Math.max(...Rs.map((R) => val(R, 'FUTILITY_ONLY', 'recovery_h') ?? Infinity)),
      both_persistent_max_recovery_h: Math.max(...Rs.map((R) => val(R, 'BOTH_PERSISTENT', 'recovery_h') ?? Infinity)),
      both_persistent_recovery_by_R: Object.fromEntries(Rs.map((R) => [R, val(R, 'BOTH_PERSISTENT', 'recovery_h')])),
      both_persistent_longest_gap_h: Math.max(...Rs.map((R) => val(R, 'BOTH_PERSISTENT', 'longest_gap_between_attempts_while_broken_h'))),
    },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = scoreE2b(process.argv[2]);
  const txt = JSON.stringify(s, null, 2);
  if (process.argv[3]) writeFileSync(process.argv[3], txt + '\n'); else console.log(txt);
}
