// Build scratch copies of the VERBATIM memoryCredit.ts with exactly one diagnosed change each (or two for
// DECAY_NOGUARD). Nothing under src/ is modified. Prints each copy's path and sha256 as JSON.
// These are the private Dec-7 variants (written against compiled JS there), re-expressed on the TS source.
//   LASTAT        the collinear-duplicate test also requires equal last-decision time
//   NOGUARD       the identifiability guard is removed (routeNonIdentifiability always null)
//   DECAY         when memory k is credited down one route, its sibling routes are discounted by the same 0.95,
//                 so evidence about an alternative that stopped being tried relaxes toward the prior
//   DECAY_NOGUARD both of the above
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const CAPSULE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(CAPSULE, 'src/upstream/server/autonomy/memoryCredit.ts');
const src = readFileSync(SRC, 'utf8');
const dir = dirname(SRC);
// make relative imports absolute so the copy can live anywhere
const abs = (t) => t.replace(/(from\s*)(["'])(\.\.?\/[^"']+)\2/g, (_m, k, q, r) => `${k}${q}${resolve(dir, r)}${q}`);

const COL = ['if (theirs.n !== mine.n || theirs.resolved !== mine.resolved || theirs.total !== mine.total) continue;',
  'if (theirs.n !== mine.n || theirs.resolved !== mine.resolved || theirs.total !== mine.total || theirs.lastAt !== mine.lastAt) continue;'];
const GUARD = ['export function routeNonIdentifiability(memoryId: string, action: string, s: MemoryCreditState = loadState()): RouteNonIdentifiability {',
  'export function routeNonIdentifiability(memoryId: string, action: string, s: MemoryCreditState = loadState()): RouteNonIdentifiability {\n  return null;'];
const ROUTE_A = 'if (routeNext) (s.routes ??= {})[route] = routeNext;\n      }\n    }\n    // SITUATION-KEYED ROUTE';
const DECAY = [ROUTE_A,
  'if (routeNext) (s.routes ??= {})[route] = routeNext;\n        for (const rk of Object.keys(s.routes ?? {})) { if (rk !== route && rk.startsWith(`${k}\\u0000`)) { const r0 = s.routes![rk]; s.routes![rk] = { ...r0, n: r0.n * 0.95, resolved: r0.resolved * 0.95 }; } }\n      }\n    }\n    // SITUATION-KEYED ROUTE'];
const VARIANTS = { LASTAT: [COL], NOGUARD: [GUARD], DECAY: [DECAY], DECAY_NOGUARD: [DECAY, GUARD] };

const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), 'e1_variants_'));
mkdirSync(out, { recursive: true });
const h = (t) => createHash('sha256').update(t).digest('hex');
const report = { source: SRC, source_sha256: h(src), variants: {} };
for (const [name, edits] of Object.entries(VARIANTS)) {
  let t = src;
  for (const [a, b] of edits) {
    if (t.split(a).length !== 2) { console.error(`${name}: anchor not found exactly once:\n${a}`); process.exit(2); }
    t = t.replace(a, b);
  }
  const p = join(out, `memoryCredit.${name}.ts`);
  writeFileSync(p, abs(t));
  report.variants[name] = { path: p, sha256_before_import_rewrite: h(t) };
}
console.log(JSON.stringify(report, null, 2));
