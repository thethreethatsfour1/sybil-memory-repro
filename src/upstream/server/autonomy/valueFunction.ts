/**
 * Value Function — Scores autonomous decisions.
 *
 * value = (expected_system_improvement × confidence) / cost
 *
 * Used by the governor and autonomy engine to prioritize actions.
 * Three budget categories: maintenance, improvement, exploration.
 */

import * as fs from 'fs';
import * as path from 'path';
import { TimerRegistry as _PhaseFourTimerRegistry } from '../ops/lifecycle/TimerRegistry.js';
import { uniqueTmpPath } from '../utils/uniqueTmpPath.js';
import { artifactsRoot } from '../ops/artifactPaths.js';

// artifactsRoot(), not cwd: a suite that runs the real engine from the checkout wrote a row into the
// live log and one execution into the live record on 2026-11-16T11:44:09Z.
const valueLogPath = () => process.env.ASE_VALUE_LOG_PATH || path.join(artifactsRoot(), 'autonomy', 'value_log.jsonl');

export type BudgetCategory = 'maintenance' | 'improvement' | 'exploration';

export interface ValueScore {
  action: string;
  category: BudgetCategory;
  expectedImprovement: number;
  confidence: number;
  cost: number;
  value: number;
  timestamp: string;
  /** Where expectedImprovement came from: a measured track record or the prior. */
  improvementBasis?: ResolutionBasis;
  /** Discounted executions behind expectedImprovement (0 when it is the prior). */
  improvementN?: number;
}

/* ───────────────────────────────────────────────────────────────────────────
 * Verb resolution rate: the measured first term of the value formula.
 *
 * Until 2026-11-16 the engine passed the OBSERVATION's confidence as both
 * expectedImprovement and confidence. Scored prequentially on 5,119 and 13,643
 * executed outcome rows (two disjoint periods of decision_log.jsonl) that
 * predicted "the action resolved its condition" with Brier 0.176 / 0.131; the
 * reliability belief's success/(success+failed) shape gave 0.222 / 0.087
 * (it is silent on `partial`); a per-verb resolution rate with forgetting 0.95
 * gave 0.066 / 0.023. Receipt: docs/receipts/VALUE_SCORE_CALIBRATION_2026-11-16.md.
 *
 * `success` resolves; `partial` (ran, condition still there) and `failed` do
 * not; `blocked` is a declined act and is not an execution.
 * ─────────────────────────────────────────────────────────────────────────── */

/**
 * WHO JUDGED THE OUTCOMES BEHIND A RATE (2026-12-15, Sybil's fourth choice, relay
 * sybil-consequential-75076e062ccdea41). Until then one scalar folded two kinds of evidence:
 * an independent postcondition probe's verdict (2 of 13 verbs have a contract) and the actor's
 * own status (every other verb: creditStatusForVerification falls through to it), and the
 * label said `verb_resolution_rate` for both. Measured that day: 7,754 of 11,734 credited
 * executions (66.1%) were self-report, and the four verbs at P(resolve) 0.955 had never been
 * contradicted by anything that could. A rate now says which it is, and a verb with no verified
 * execution has NO verified rate (not 0.955).
 */
export type ResolutionBasis =
  /** Every counted outcome was judged by an independent postcondition probe. */
  | 'verified_resolution_rate'
  /** The actor's own status: no postcondition contract, or the probe could not measure. */
  | 'self_reported_resolution_rate'
  /** A record written before tiers existed: it cannot say who judged it. */
  | 'untiered_legacy_rate'
  | 'prior';
/** The channel one outcome is credited to. */
export type CreditTier = 'verified' | 'self_reported';
/** One channel's discounted record (same forgetting as the verb's combined record). */
export interface TierRecord { n: number; resolved: number; total: number }
export type OutcomeStatus = 'success' | 'partial' | 'failed' | 'blocked';
/**
 * `recent` is the verb's own scorecard: the last CALIBRATION_WINDOW_MAX executed predictions as [p stated before the
 * outcome, 1 if it resolved]. `held` counts consecutive opportunities declined by the calibration gate since the last
 * execution. Both are optional so a state file written before 2026-11-21 reads as "no scorecard" (the gate then acts).
 */
export interface VerbRecord {
  n: number; resolved: number; total: number; lastAt: string; recent?: Array<[number, 0 | 1]>; held?: number;
  /** Outcomes an independent postcondition probe judged (VERIFIED_SUCCESS / VERIFIED_FAILURE). */
  verified?: TierRecord;
  /** Outcomes only the actor reported. */
  selfReported?: TierRecord;
}
export type OutcomeState = Record<string, VerbRecord>;

/** Forgetting per execution. Swept over {1, .999, .995, .99, .98, .95, .9, .8}; .95 was best in both periods. */
export const RESOLUTION_FORGETTING = 0.95;

const outcomeStatePath = () =>
  process.env.ASE_VALUE_OUTCOMES_PATH || path.join(artifactsRoot(), 'autonomy', 'value_outcomes.json');
const outcomeSeedPath = () =>
  process.env.ASE_VALUE_OUTCOMES_SEED || path.join(artifactsRoot(), 'autonomy', 'decision_log.jsonl');

let outcomeState: OutcomeState | null = null;
let outcomeStateFrom: string | null = null;

/** Pure: fold one executed outcome into a verb's discounted record. */
export function foldOutcome(rec: VerbRecord | undefined, status: OutcomeStatus, at: string, g = RESOLUTION_FORGETTING): VerbRecord | undefined {
  if (status === 'blocked') return rec;
  const prev = rec ?? { n: 0, resolved: 0, total: 0, lastAt: at };
  return {
    n: prev.n * g + 1,
    resolved: prev.resolved * g + (status === 'success' ? 1 : 0),
    total: prev.total + 1,
    lastAt: at,
  };
}

/** Pure: fold one executed outcome into one channel's discounted record. */
export function foldTier(rec: TierRecord | undefined, status: OutcomeStatus, g = RESOLUTION_FORGETTING): TierRecord | undefined {
  if (status === 'blocked') return rec;
  const prev = rec ?? { n: 0, resolved: 0, total: 0 };
  return { n: prev.n * g + 1, resolved: prev.resolved * g + (status === 'success' ? 1 : 0), total: prev.total + 1 };
}

/** Pure: fold one outcome into the combined record AND its channel, keeping the scorecard fields. */
export function foldTieredOutcome(rec: VerbRecord | undefined, status: OutcomeStatus, at: string, tier: CreditTier, g = RESOLUTION_FORGETTING): VerbRecord | undefined {
  const next = foldOutcome(rec, status, at, g);
  if (!next) return rec;
  const out: VerbRecord = { ...next };
  if (rec?.recent) out.recent = rec.recent;
  if (rec?.held !== undefined) out.held = rec.held;
  const verified = tier === 'verified' ? foldTier(rec?.verified, status, g) : rec?.verified;
  const selfReported = tier === 'self_reported' ? foldTier(rec?.selfReported, status, g) : rec?.selfReported;
  if (verified) out.verified = verified;
  if (selfReported) out.selfReported = selfReported;
  return out;
}

/**
 * Rebuild the state from the spine's outcome rows in the decision log. Order is file order, which is append order.
 * Those rows carry the ACTOR's status only (the verifier's verdict is not on them), so every outcome seeded here is
 * credited to the self-reported channel: a rebuild must not promote a self-report to a verified rate.
 */
export function seedOutcomeState(seedPath: string): OutcomeState {
  const state: OutcomeState = {};
  let raw: string;
  try { raw = fs.readFileSync(seedPath, 'utf-8'); } catch { return state; }
  const seen = new Set<string>();
  for (const line of raw.split('\n')) {
    if (!line.includes('"spine_entry_id"')) continue;
    try {
      const r = JSON.parse(line) as { spine_entry_id?: string; action?: string; outcome?: string; timestamp?: string };
      if (!r.spine_entry_id || seen.has(r.spine_entry_id) || typeof r.action !== 'string') continue;
      if (r.outcome !== 'success' && r.outcome !== 'partial' && r.outcome !== 'failed') continue;
      seen.add(r.spine_entry_id);
      const key = r.action.toLowerCase();
      const next = foldTieredOutcome(state[key], r.outcome, r.timestamp ?? '', 'self_reported');
      if (next) state[key] = next;
    } catch { /* a torn line is skipped, not fatal */ }
  }
  return state;
}

function loadOutcomeState(): OutcomeState {
  const file = outcomeStatePath();
  if (outcomeState && outcomeStateFrom === file) return outcomeState;
  let loaded: OutcomeState | null = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) loaded = parsed as OutcomeState;
  } catch { /* absent or unreadable: rebuilt from the decision log below */ }
  if (!loaded) {
    loaded = seedOutcomeState(outcomeSeedPath());
    saveOutcomeState(loaded, file);
  }
  outcomeState = loaded;
  outcomeStateFrom = file;
  return loaded;
}

function saveOutcomeState(state: OutcomeState, file: string): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = uniqueTmpPath(file);
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } catch { /* the in-memory record still holds for this process */ }
}

/** One channel of a verb's record as a Laplace-smoothed rate; null when the channel has no executions. */
export interface ChannelReading { p: number; n: number; total: number }
export interface ResolutionReading {
  p: number;
  n: number;
  basis: ResolutionBasis;
  /** Present when the record carries tiers: the independently judged channel, null when it has none. */
  verified?: ChannelReading | null;
  /** Present when the record carries tiers: the actor's own word, null when it has none. */
  selfReported?: ChannelReading | null;
}

function channelReading(t: TierRecord | undefined): ChannelReading | null {
  return t && t.n > 0 ? { p: (t.resolved + 1) / (t.n + 2), n: t.n, total: t.total } : null;
}

/**
 * P(this verb resolves its condition), Laplace-smoothed over its discounted record. 0.5 with basis 'prior' when it
 * has none. Read from the VERIFIED channel whenever the verb has a verified execution, otherwise from the
 * self-reported channel, and only a record that predates tiers is read whole (and labelled as such).
 */
export function expectedResolution(action: string): ResolutionReading {
  const rec = loadOutcomeState()[action.toLowerCase()];
  if (!rec || !(rec.n > 0)) return { p: 0.5, n: 0, basis: 'prior' };
  const verified = channelReading(rec.verified);
  const selfReported = channelReading(rec.selfReported);
  if (verified) return { p: verified.p, n: verified.n, basis: 'verified_resolution_rate', verified, selfReported };
  if (selfReported) return { p: selfReported.p, n: selfReported.n, basis: 'self_reported_resolution_rate', verified: null, selfReported };
  return { p: (rec.resolved + 1) / (rec.n + 2), n: rec.n, basis: 'untiered_legacy_rate' };
}

/**
 * How much of the store an independent judge has seen. `hasJudge`, when given, names the verbs that HAVE a
 * postcondition contract (declared coverage); the tier totals say how many outcomes a judge actually ruled on
 * (measured coverage). Untiered history is counted apart, never folded into either side.
 */
export interface JudgeCoverage {
  verbs: number;
  verbsWithVerifiedOutcomes: number;
  verbsWithContract: number | null;
  executions: number;
  executionsOfVerbsWithContract: number | null;
  verifiedOutcomes: number;
  selfReportedOutcomes: number;
  untieredOutcomes: number;
  /** verifiedOutcomes / (verifiedOutcomes + selfReportedOutcomes); null before any tiered outcome. */
  verifiedShareOfTiered: number | null;
}
export function judgeCoverage(hasJudge?: (verb: string) => boolean): JudgeCoverage {
  const state = loadOutcomeState();
  let verbs = 0, withVerified = 0, withContract = 0, executions = 0, contractExecutions = 0;
  let verifiedOutcomes = 0, selfReportedOutcomes = 0, untiered = 0;
  for (const [verb, rec] of Object.entries(state)) {
    if (!rec || !(rec.total > 0)) continue;
    verbs++;
    executions += rec.total;
    const v = rec.verified?.total ?? 0;
    const s = rec.selfReported?.total ?? 0;
    verifiedOutcomes += v;
    selfReportedOutcomes += s;
    untiered += Math.max(0, rec.total - v - s);
    if (v > 0) withVerified++;
    if (hasJudge && hasJudge(verb)) { withContract++; contractExecutions += rec.total; }
  }
  const tiered = verifiedOutcomes + selfReportedOutcomes;
  return {
    verbs,
    verbsWithVerifiedOutcomes: withVerified,
    verbsWithContract: hasJudge ? withContract : null,
    executions,
    executionsOfVerbsWithContract: hasJudge ? contractExecutions : null,
    verifiedOutcomes,
    selfReportedOutcomes,
    untieredOutcomes: untiered,
    verifiedShareOfTiered: tiered > 0 ? verifiedOutcomes / tiered : null,
  };
}

/**
 * The engine reports what an executed action did, and WHO judged it: `verified` when an independent postcondition
 * probe ruled (autonomyConsequenceVerifier.creditTierForVerification), `self_reported` otherwise (the default, so a
 * caller that cannot say is never promoted). A declined act (`blocked`) changes nothing.
 */
export function recordActionOutcome(action: string, status: OutcomeStatus, tier: CreditTier = 'self_reported'): void {
  if (status === 'blocked') return;
  const state = loadOutcomeState();
  const key = action.toLowerCase();
  const prev = state[key];
  // The prediction this outcome scores is the p the record gave BEFORE the outcome is folded in.
  const pBefore = prev && prev.n > 0 ? (prev.resolved + 1) / (prev.n + 2) : 0.5;
  const next = foldTieredOutcome(prev, status, new Date().toISOString(), tier);
  if (!next) return;
  const recent = [...(prev?.recent ?? []), [pBefore, status === 'success' ? 1 : 0] as [number, 0 | 1]];
  next.recent = recent.slice(-CALIBRATION_WINDOW_MAX);
  next.held = 0; // an execution ends the hold streak
  state[key] = next;
  saveOutcomeState(state, outcomeStatePath());
}

/* ───────────────────────────────────────────────────────────────────────────
 * Calibration gate: the reader of the verb's own scorecard (2026-11-21, N31).
 *
 * Until this, scoreAction()'s result was discarded by its one caller, so a verb
 * whose measured P(resolve) was 0.06 was executed at every cooldown expiry
 * exactly like one at 0.99. The gate declines (HOLD) an execution only when
 * BOTH hold: the verb's P(resolve) is below CALIBRATION_HOLD_BELOW, AND that
 * forecast has earned trust, i.e. none of its last CALIBRATION_WINDOW executed
 * predictions was a miss (|p - outcome| > 0.5). One surprising outcome
 * releases the hold at once ("my recent predictions here were wrong, so I act
 * and re-measure") instead of waiting for the discounted mean to climb back.
 * A held verb is still probed every `stretch` opportunities, so a hold is
 * never a permanent veto and the estimate cannot freeze. A hold is NOT folded
 * into the record: not-tried is not tried-and-failed.
 * ─────────────────────────────────────────────────────────────────────────── */

export const CALIBRATION_WINDOW_MAX = 10;
export const CALIBRATION_HOLD_BELOW = 0.2;
export const CALIBRATION_WINDOW = 5;
export const CALIBRATION_MAX_STRETCH = 8;
export const CALIBRATION_MIN_N = 10;

export type CalibrationReason =
  | 'gate_off' | 'no_scorecard' | 'expected_to_resolve' | 'recent_predictions_wrong' | 'probe' | 'low_p_and_calibrated';
export interface CalibrationVerdict {
  verdict: 'act' | 'hold';
  reason: CalibrationReason;
  p: number;
  n: number;
  misses: number;
  stretch: number;
  held: number;
}
export interface CalibrationOpts { holdBelow?: number; window?: number; maxStretch?: number; minN?: number }

/** Pure: what the verb's own scorecard says about executing it once more. window 0 = trust p without checking it. */
export function calibrationVerdictFor(rec: VerbRecord | undefined, opts: CalibrationOpts = {}): CalibrationVerdict {
  const holdBelow = opts.holdBelow ?? CALIBRATION_HOLD_BELOW;
  const window = opts.window ?? CALIBRATION_WINDOW;
  const maxStretch = opts.maxStretch ?? CALIBRATION_MAX_STRETCH;
  const minN = opts.minN ?? CALIBRATION_MIN_N;
  const held = rec?.held ?? 0;
  const recent = rec?.recent ?? [];
  const n = rec?.n ?? 0;
  const p = rec && n > 0 ? (rec.resolved + 1) / (n + 2) : 0.5;
  const base = { p, n, held, misses: 0, stretch: 1 };
  if (!rec || n < minN || recent.length < window) return { ...base, verdict: 'act', reason: 'no_scorecard' };
  if (p >= holdBelow) return { ...base, verdict: 'act', reason: 'expected_to_resolve' };
  const misses = window > 0 ? recent.slice(-window).filter(([q, y]) => Math.abs(q - y) > 0.5).length : 0;
  if (misses > 0) return { ...base, misses, verdict: 'act', reason: 'recent_predictions_wrong' };
  const stretch = Math.max(2, Math.min(maxStretch, Math.round(1 / (2 * Math.max(p, 1e-6)))));
  if (held >= stretch - 1) return { ...base, stretch, verdict: 'act', reason: 'probe' };
  return { ...base, stretch, verdict: 'hold', reason: 'low_p_and_calibrated' };
}

/** off | shadow | enforce (default). shadow computes and reports the verdict but never declines an act. */
export function calibrationGateMode(): 'off' | 'shadow' | 'enforce' {
  const v = (process.env.ASE_VALUE_CALIBRATION_GATE || '').toLowerCase();
  return v === 'off' || v === '0' ? 'off' : v === 'shadow' ? 'shadow' : 'enforce';
}

/** The engine asks before executing. Reads only; noteCalibrationHold records a declined opportunity. */
export function consultCalibration(action: string, opts?: CalibrationOpts): CalibrationVerdict {
  if (calibrationGateMode() === 'off') return { verdict: 'act', reason: 'gate_off', p: 0.5, n: 0, misses: 0, stretch: 1, held: 0 };
  return calibrationVerdictFor(loadOutcomeState()[action.toLowerCase()], opts);
}

/** One opportunity declined. Counts toward the next probe; changes neither n nor resolved. */
export function noteCalibrationHold(action: string): void {
  const state = loadOutcomeState();
  const rec = state[action.toLowerCase()];
  if (!rec) return;
  rec.held = (rec.held ?? 0) + 1;
  saveOutcomeState(state, outcomeStatePath());
}

/** A deep copy of the in-process record (loading it first), for the tier rebuild to read without mutating. */
export function getOutcomeStateSnapshot(): OutcomeState {
  return JSON.parse(JSON.stringify(loadOutcomeState())) as OutcomeState;
}

/**
 * Replace the whole record in-process AND on disk, atomically. Used only by the governed tier rebuild
 * (valueStoreTierRebuild.ts), which writes a backup and a correction row first: the live process holds this
 * record in memory and overwrites the file on every outcome, so a rebuild applied to the file from outside would
 * be undone by the next act.
 */
export function replaceOutcomeState(next: OutcomeState): void {
  loadOutcomeState();
  outcomeState = next;
  outcomeStateFrom = outcomeStatePath();
  saveOutcomeState(next, outcomeStatePath());
}

/** Test hook: drop the in-process copy so the next call re-reads the file. */
export function __resetOutcomeStateForTest(): void { outcomeState = null; outcomeStateFrom = null; }

export interface BudgetAllocation {
  maintenance: number;
  improvement: number;
  exploration: number;
}

const DEFAULT_BUDGET: BudgetAllocation = {
  maintenance: 0.15,
  improvement: 0.60,
  exploration: 0.25,
};

const spent: BudgetAllocation = {
  maintenance: 0,
  improvement: 0,
  exploration: 0,
};

let totalBudget = 100;
let resetInterval: symbol | null = null;

export function setBudget(total: number, allocation?: Partial<BudgetAllocation>): void {
  totalBudget = total;
  if (allocation) {
    if (allocation.maintenance !== undefined) DEFAULT_BUDGET.maintenance = allocation.maintenance;
    if (allocation.improvement !== undefined) DEFAULT_BUDGET.improvement = allocation.improvement;
    if (allocation.exploration !== undefined) DEFAULT_BUDGET.exploration = allocation.exploration;
  }
}

export function getRemainingBudget(): BudgetAllocation {
  return {
    maintenance: totalBudget * DEFAULT_BUDGET.maintenance - spent.maintenance,
    improvement: totalBudget * DEFAULT_BUDGET.improvement - spent.improvement,
    exploration: totalBudget * DEFAULT_BUDGET.exploration - spent.exploration,
  };
}

export function getBudgetAllocation(): BudgetAllocation {
  return { ...DEFAULT_BUDGET };
}

export function categorizeAction(actionType: string): BudgetCategory {
  const maintenanceActions = [
    'CLEANUP', 'MONITORING_ADJUST', 'CRAWLER_ADJUST_BACKOFF',
    'health_check', 'gc', 'prune_stale', 'reindex',
  ];
  const explorationActions = [
    'CRAWLER_ADD_TARGET', 'research', 'GOAL_PROPOSE',
    'CONTENT_DRAFT', 'CODE_MUTATE',
  ];

  const lower = actionType.toLowerCase();
  if (maintenanceActions.some(a => lower.includes(a.toLowerCase()))) return 'maintenance';
  if (explorationActions.some(a => lower.includes(a.toLowerCase()))) return 'exploration';
  return 'improvement';
}

export function scoreAction(
  action: string,
  expectedImprovement: number,
  confidence: number,
  cost: number,
  basis?: { improvementBasis: ResolutionBasis; improvementN: number },
): ValueScore {
  const category = categorizeAction(action);
  const value = cost > 0 ? (expectedImprovement * confidence) / cost : 0;

  const score: ValueScore = {
    action,
    category,
    expectedImprovement,
    confidence,
    cost,
    value,
    timestamp: new Date().toISOString(),
    ...(basis ? { improvementBasis: basis.improvementBasis, improvementN: Math.round(basis.improvementN * 100) / 100 } : {}),
  };

  try {
    const file = valueLogPath();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(file, JSON.stringify(score) + '\n');
  } catch {}

  return score;
}

export function canAfford(category: BudgetCategory, cost: number): boolean {
  const remaining = totalBudget * DEFAULT_BUDGET[category] - spent[category];
  return remaining >= cost;
}

export function spend(category: BudgetCategory, cost: number): boolean {
  if (!canAfford(category, cost)) return false;
  spent[category] += cost;
  return true;
}

export function resetSpent(): void {
  spent.maintenance = 0;
  spent.improvement = 0;
  spent.exploration = 0;
}

export function startBudgetResetCycle(intervalMs: number = 3600_000): void {
  if (resetInterval) _PhaseFourTimerRegistry.clear(resetInterval);
  resetInterval = _PhaseFourTimerRegistry.setInterval('autonomy.valueFunction', 'auto-1',resetSpent, intervalMs);
}

export function getValueStats(): {
  budgetAllocation: BudgetAllocation;
  spent: BudgetAllocation;
  remaining: BudgetAllocation;
  totalBudget: number;
} {
  return {
    budgetAllocation: { ...DEFAULT_BUDGET },
    spent: { ...spent },
    remaining: getRemainingBudget(),
    totalBudget,
  };
}
