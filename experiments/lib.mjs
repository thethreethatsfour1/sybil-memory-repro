// Shared runner plumbing: start ONE fresh process per decision cycle, read its one result line back.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAPSULE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Paths written into published outputs: relative to the repository when inside it, else only the file name. */
export const publishable = (p) => (resolve(p).startsWith(CAPSULE + '/') ? resolve(p).slice(CAPSULE.length + 1) : `<outside-repo>/${p.split('/').pop()}`);

/**
 * Which engine answers. Default: this capsule's harness, run by Node with the pinned tsx loader.
 * MEMCAUSAL_HARNESS=<harness.ts> and MEMCAUSAL_TSX=<tsx binary> point the SAME runner at another engine
 * with the same command-line contract; that is how equivalence/ drove the full private engine.
 */
export function engineCommand() {
  const harness = process.env.MEMCAUSAL_HARNESS || join(CAPSULE, 'harness', 'harness.ts');
  if (process.env.MEMCAUSAL_TSX) return { cmd: process.env.MEMCAUSAL_TSX, pre: [harness], harness, engine: 'external' };
  return { cmd: process.execPath, pre: ['--import', import.meta.resolve('tsx'), harness], harness, engine: 'capsule' };
}

/** Nothing from the caller's shell may switch a gate: every SYBIL_/ASE_ variable is dropped, then the arm's own are set. */
export function armEnv(dir, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(SYBIL_|ASE_)/.test(k) || ['APP_ROOT', 'VITEST', 'NODE_OPTIONS', 'MEMCAUSAL_OBS', 'MEMCAUSAL_FAIL', 'MEMCAUSAL_NOT_EXECUTED'].includes(k)) continue;
    env[k] = v;
  }
  return { ...env, TZ: 'UTC', OMEGA_EVENTS_WAL_PATH: join(dir, 'omega.jsonl'), PROVENANCE_CHAIN_PATH: join(dir, 'prov.jsonl'), ...extra };
}

/** One fresh process. Returns {rc, result}; result is the parsed MEMCAUSAL_RESULT object or {error}. */
export function runCycle(dir, mode, arg, extraEnv, logFile, header) {
  const { cmd, pre } = engineCommand();
  const p = spawnSync(cmd, [...pre, mode, arg], { cwd: dir, env: armEnv(dir, extraEnv), encoding: 'utf8', timeout: 120_000, maxBuffer: 64 << 20 });
  const text = `${p.stdout ?? ''}\n${p.stderr ?? ''}`;
  const line = text.split('\n').filter((l) => l.startsWith('MEMCAUSAL_RESULT ')).pop();
  let result;
  try { result = line ? JSON.parse(line.slice('MEMCAUSAL_RESULT '.length)) : { error: 'NO_RESULT_LINE' }; } catch { result = { error: 'UNPARSEABLE_RESULT_LINE' }; }
  const rc = p.status ?? (p.signal ? 128 : -1);
  if (logFile) appendFileSync(logFile, `=== ${header} rc=${rc}\n${line ?? '(no result line)'}\n`);
  return { rc, result };
}

/** The simulated clock: every persisted probe timestamp moves 1 h into the past (== the clock advancing 1 h). */
export function shiftClock(probeStatePath, ms = 3_600_000) {
  if (!existsSync(probeStatePath)) return;
  const s = JSON.parse(readFileSync(probeStatePath, 'utf8'));
  for (const v of Object.values(s)) {
    if (v && typeof v.lastProbeAt === 'string') v.lastProbeAt = new Date(Date.parse(v.lastProbeAt) - ms).toISOString();
    if (v && typeof v.withheldSince === 'number' && v.withheldSince > 1e12) v.withheldSince -= ms;
  }
  writeFileSync(probeStatePath, JSON.stringify(s));
}

export const TARGET = 'trim_remote_working_set';
export const BELIEF_KEY = `capability:reliability:action:${TARGET}`;
export const PROBE_STATE = (d) => join(d, 'artifacts/autonomy/futility_probe_state.json');
export const BELIEFS = (d) => join(d, 'artifacts/living_memory/beliefs.json');
export const VALUE_OUTCOMES = (d) => join(d, 'artifacts/autonomy/value_outcomes.json');

/** Remove one belief row by proposition. Returns how many were removed. */
export function dropBelief(dir, proposition) {
  const p = BELIEFS(dir);
  const b = JSON.parse(readFileSync(p, 'utf8'));
  const kept = b.filter((x) => String(x.proposition ?? '').toLowerCase() !== proposition);
  writeFileSync(p, JSON.stringify(kept));
  return b.length - kept.length;
}
