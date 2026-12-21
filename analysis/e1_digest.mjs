// Digest of an E1 rows file with the two fields that legitimately differ between honest runs removed:
// `store` (a scratch path) and `freshPid` (the child process id). Everything else is seeded and must match.
// Usage: node analysis/e1_digest.mjs <e1_rows*.jsonl>
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);

export function e1Digest(path) {
  const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    const r = JSON.parse(l);
    delete r.store; delete r.freshPid;
    return JSON.stringify(sortKeys(r));
  });
  return createHash('sha256').update(lines.join('\n') + '\n').digest('hex');
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(e1Digest(process.argv[2]));
