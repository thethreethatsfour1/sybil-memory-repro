/**
 * Canonical artifact path construction for logs shared between a writer and a
 * reader in different modules. One basename resolved from two different roots
 * is how an honesty log goes silently empty: the writer appends where nobody
 * reads (defect class ARTIFACT_ROOT_DIVERGENCE_READER_VS_WRITER, RT4-A3).
 *
 * The repo-majority root convention is ASE_ARTIFACTS_DIR || <cwd>/artifacts;
 * both sides of a shared artifact must construct its path here.
 */
import * as path from 'path';
import { existsSync, lstatSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { threadId } from 'worker_threads';

let vitestScratch: string | null = null;
const checkoutCache = new Map<string, boolean>();

/** A base dir that is a source checkout (or the merge gate's extract of one):
 *  the one place a suite must never append ledgers into. A suite that already
 *  redirected cwd to its own scratch dir (vi.spyOn(process, 'cwd') / chdir)
 *  keeps `<cwd>/artifacts` — isolated by construction, and existing suites
 *  read their fixtures back from there. */
function looksLikeCheckout(dir: string): boolean {
  const hit = checkoutCache.get(dir);
  if (hit !== undefined) return hit;
  const v = existsSync(path.join(dir, 'package.json')) && existsSync(path.join(dir, 'server'));
  checkoutCache.set(dir, v);
  return v;
}

/**
 * The ONE root for mutable runtime artifacts.
 *   1. ASE_ARTIFACTS_DIR, when set, wins everywhere.
 *   2. Otherwise, under the test runner (vitest sets VITEST in every worker)
 *      with the base dir still on a source checkout, a per-process scratch
 *      dir — never the repository. The merge gate re-hashes the tested tree
 *      after vitest and refuses a verdict whose bytes are not the candidate's;
 *      PR #2594 and #2503 were both refused because a real organ (SybilEars'
 *      turn record, the router's thread append, the attribution audit, the
 *      lattice's embed ledgers) appended to a committed ledger from a suite.
 *      Async tails that fire after a suite restored its env land here too.
 *   3. Otherwise the incumbent (APP_ROOT || cwd)/artifacts — byte-identical to
 *      the behaviour before this branch for production, scripts and the
 *      gate's build step.
 */
const baseDir = (): string => process.env.APP_ROOT || process.cwd();

export function artifactsRoot(): string {
  const override = process.env.ASE_ARTIFACTS_DIR?.trim();
  if (override) return override;
  const base = baseDir();
  if (process.env.VITEST && looksLikeCheckout(base)) {
    // Per WORKER, not per process: vitest's threads pool runs several suites
    // in one pid, and a shared scratch let one suite's ledger rows appear in
    // another's default-path reads (seen 2026-09-04 in the Alexa suites).
    if (!vitestScratch) vitestScratch = path.join(tmpdir(), 'ase-vitest-artifacts', `${process.pid}-${threadId}`);
    return vitestScratch;
  }
  return path.join(base, 'artifacts');
}

/** True when artifactsRoot() is pointing at the test-runner scratch default. */
export function artifactsRootIsScratch(): boolean {
  return !process.env.ASE_ARTIFACTS_DIR?.trim() && Boolean(process.env.VITEST) && looksLikeCheckout(baseDir());
}

/** True when a suite is running and artifactsRoot() is somewhere a suite may
 *  write: the scratch default, or an explicit ASE_ARTIFACTS_DIR. Files that
 *  live outside artifacts/ in production (reports/fix_registry.json) follow the
 *  root only in this state, so a suite that sets the override without also
 *  pinning FIX_REGISTRY_PATH still cannot reach the tracked blob. */
export function artifactsRootIsTestIsolated(): boolean {
  return Boolean(process.env.VITEST) && (Boolean(process.env.ASE_ARTIFACTS_DIR?.trim()) || looksLikeCheckout(baseDir()));
}

/**
 * The `reports/` sibling of the artifacts root. Production and scripts keep
 * the incumbent (APP_ROOT || cwd)/reports; while a suite is running the tree
 * follows the artifacts root (<root>/reports), so the Omega WAL, SAIN state
 * and the fix registry cannot land in the checkout either. Writers keep their
 * own env overrides (OMEGA_EVENTS_WAL_PATH, FIX_REGISTRY_PATH) ahead of this.
 */
export function reportsRoot(): string {
  if (artifactsRootIsTestIsolated()) return path.join(artifactsRoot(), 'reports');
  return path.join(baseDir(), 'reports');
}

export function memoryLossLog(root: string = artifactsRoot()): string {
  return path.join(root, 'memory_loss.jsonl');
}

export function knowledgeGapsLog(root: string = artifactsRoot()): string {
  return path.join(root, 'memory', 'knowledge_gaps.jsonl');
}

/** A ledger path resolves outside artifactsRoot() — lexically (an env
 *  override with `..` or an absolute path elsewhere) or physically (a symlink
 *  under the root whose target is not). */
export class LedgerPathOutsideRoot extends Error {
  constructor(readonly envVar: string, readonly attempted: string, readonly root: string, readonly via: 'lexical' | 'symlink' = 'lexical') {
    super(via === 'symlink'
      ? `${envVar || 'default ledger path'} ${attempted} passes through a symlink that leaves the artifacts root ${root}; refusing to write a ledger there`
      : `${envVar}=${attempted} resolves outside the artifacts root ${root}; refusing to write a ledger there`);
    this.name = 'LedgerPathOutsideRoot';
  }
}

function insideLexically(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** lstat that answers "is there a directory entry here?" — ENOENT and ENOTDIR
 *  (a regular file sits where a directory component should be) are both "no";
 *  the writer's own open reports the ENOTDIR, which is not a containment
 *  question. Anything else (EACCES, ELOOP, EIO) propagates and fails closed. */
function entryExists(p: string): boolean {
  try {
    return Boolean(lstatSync(p, { throwIfNoEntry: false }));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return false;
    throw err;
  }
}

/** Deepest existing prefix of `target` (a dangling symlink counts as existing:
 *  a write through it lands wherever it points). null when nothing exists. */
function deepestExisting(target: string): string | null {
  let cur = target;
  for (;;) {
    if (entryExists(cur)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * Physical containment: every existing component of `target` is canonicalised
 * (realpath, so a symlink planted under the root is followed to where the
 * bytes would actually land) and the result must still sit under the
 * canonical root. Components that do not exist yet cannot be symlinks and are
 * re-appended lexically. Unresolvable (dangling) links fail closed. Returns
 * the canonical target when inside, null when not. The check runs before the
 * open and does not close the check-then-open window — a link swapped in
 * after this returns is not caught here (openat2 RESOLVE_BENEATH is not
 * reachable from Node).
 */
function insidePhysically(root: string, target: string): string | null {
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = existsSync(root) ? realpathSync(root) : root;
    const existing = deepestExisting(target);
    if (existing === null) return target;
    realTarget = path.join(realpathSync(existing), path.relative(existing, target));
  } catch {
    return null;
  }
  return insideLexically(realRoot, realTarget) ? realTarget : null;
}

/**
 * One env-overridable ledger path, contained within artifactsRoot(). The
 * override exists so tests exercise the real writer without appending to the
 * tracked file, and so a deployment can relocate a ledger — it is not a
 * licence to point a privileged writer at an arbitrary file. Anything that
 * resolves outside the root — lexically (an absolute path elsewhere, a `..`
 * escape) or physically (a symlink under the root pointing out of it, on the
 * override or on the default path) — is refused, not silently honoured.
 * Resolved per call so a test that sets the env after import still redirects
 * the writer. The path returned is the lexical one, so the writer's own
 * mkdir/append see the same string the reader constructs.
 */
export function containedLedgerPath(envVar: string, ...relative: string[]): string {
  const root = path.resolve(artifactsRoot());
  const override = process.env[envVar];
  const resolved = override ? path.resolve(override) : path.join(root, ...relative);
  if (override && !insideLexically(root, resolved)) throw new LedgerPathOutsideRoot(envVar, resolved, root);
  if (insidePhysically(root, resolved) === null) throw new LedgerPathOutsideRoot(override ? envVar : '', resolved, root, 'symlink');
  return resolved;
}

/** Sybil consult checkpoints: `<runId>.json` while a consult is in flight,
 *  `<runId>.result.json` once the runtime has durably recorded its ruling.
 *  Writer: providerAgnosticConsult. Readers that treat a run id as evidence of
 *  a ruling (falsifierRegistry exemptions) resolve it against these records.
 *  Both sides resolve here, contained: a `.result.json` is only a ruling if
 *  it sits inside the artifacts root, and the writer must not be pointable
 *  at a directory the reader would refuse. */
export function sybilConsultCheckpointDir(): string {
  return containedLedgerPath('SYBIL_CONSULT_CHECKPOINT_DIR', 'sybil', 'checkpoints');
}

/** Where retention moves stale consult records (archive-before-unlink). */
export function sybilConsultCheckpointArchiveDir(): string {
  return containedLedgerPath('SYBIL_CONSULT_CHECKPOINT_ARCHIVE_DIR', 'sybil', 'checkpoints_archive');
}

// The three ledgers scripts/ops/alexa_turn_receipts.mjs joins for a per-turn
// receipt. Writer (here) and reader (the script, which mirrors this resolver
// because it cannot import TypeScript) must agree byte-for-byte on defaults
// and on the env knob for each file, or the reader shows zero turns while the
// producer keeps writing (ARTIFACT_ROOT_DIVERGENCE_READER_VS_WRITER).
export function homeBridgeAuditLog(): string {
  return containedLedgerPath('HOME_BRIDGE_AUDIT_PATH', 'iot', 'home_bridge_audit.jsonl');
}
export function alexaSkillLedger(): string {
  return containedLedgerPath('ALEXA_SKILL_LEDGER_PATH', 'sybil', 'alexa_skill.jsonl');
}
export function unpromptedVoiceAuditLog(): string {
  return containedLedgerPath('UNPROMPTED_VOICE_AUDIT_PATH', 'iot', 'unprompted_voice_audit.jsonl');
}

// Durable episodic memory for speech: what she said, and what became of it.
// Must outlive the ase-node process — an utterance in flight across a restart
// is exactly the case the in-memory map could not survive.
export function speechEpisodeJournalPath(): string {
  return containedLedgerPath('SPEECH_EPISODE_JOURNAL_PATH', 'iot', 'speech_episodes.jsonl');
}

// Durable Home Bridge enrolment: identity, capabilities and consent that must
// outlive the ase-node process. Same containment as the audit ledger — this is
// the file that decides which bodies answer after a restart, so an override
// pointing it outside the root is refused at boot rather than honoured.
export function homeBridgeEnrolmentLedger(): string {
  return containedLedgerPath('HOME_BRIDGE_ENROLL_PATH', 'iot', 'enrolled_devices.jsonl');
}

// The bridge kill switch. Checked by the router (every /queue and /poll) and by
// the unprompted organ before it speaks; both must look where the ledgers live,
// or an operator who drops the file next to the audit ledger silences one
// mouth and not the other.
export function homeBridgeKillFile(): string {
  return path.join(artifactsRoot(), 'iot', 'home_bridge.DISABLED');
}

// The Alexa mouth's on-disk audio. The bank (fixed phrases, rendered once,
// TTL-exempt) and the per-turn clips (chat_media, reaped) are written by the
// bank/render path and read back by SybilVoice's /media handler: writer and
// server must resolve the same directory or every <audio> URL 404s. Same root
// as the ledgers so a suite that redirects the ledgers redirects the audio.
export function alexaVoicebankDir(): string {
  return path.join(artifactsRoot(), 'sybil', 'voicebank');
}
export function chatMediaDir(): string {
  return path.join(artifactsRoot(), 'chat_media');
}
