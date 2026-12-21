/**
 * EXTRACTED decision path (NOT verbatim).
 *
 * Source: `server/autonomy/autonomyEngine.ts` at private commit 558102dc5556
 * (`AutonomyEngine.processObservation`, :2877-3290, and the two gate methods it calls,
 * `consultActionPrecondition` :2231, `consultRememberedFutility` :2305, `recordFutilityExecution` :2422).
 * That file is 4,007 lines and imports 702 source files; this one keeps the parts that decide
 * whether an offered action RUNS, in the same order, calling the VERBATIM gate modules in
 * `src/upstream/`. Everything removed is listed in EXTRACTION.md together with why it cannot
 * change a decision in these experiments, and equivalence/ holds the decision-by-decision
 * comparison of this file against the full private engine on the same inputs.
 *
 * Order of the doors an offered action passes (each one can stop it):
 *   1. executor precondition       (verbatim actionPrecondition.ts)
 *   2. remembered futility          (verbatim rememberedFutility.ts; this file owns the probe bookkeeping)
 *   3. in-process cooldown          (RAM only: a fresh process starts with none)
 *   4. scope                        (fixed table for the four actions used here; see SCOPE below)
 *   5. calibration hold             (verbatim valueFunction.ts consultCalibration / noteCalibrationHold)
 *   6. budget                       (verbatim valueFunction.ts canAfford / spend)
 *   7. execute, then record: probe state (this file) and verb outcome record (verbatim valueFunction.ts
 *      recordActionOutcome), both synchronously; then commit the outcome, whose fan-out to the outcome
 *      stores is deferred exactly as in the private engine (outcomeRows.ts).
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { artifactsRoot } from "../upstream/server/ops/artifactPaths.ts";
import { activeFutilityConfig, futilityVerdict, loadProbeState, saveProbeState, type FutilityOutcome, type ProbeState } from "../upstream/server/autonomy/rememberedFutility.ts";
import { preconditionVerdict, preconditionVetoEnabled, SURFACING_ACTIONS } from "../upstream/server/autonomy/actionPrecondition.ts";
import { canAfford, spend, categorizeAction, expectedResolution, scoreAction, recordActionOutcome, consultCalibration, calibrationGateMode, noteCalibrationHold } from "../upstream/server/autonomy/valueFunction.ts";
import { getBeliefBoosts } from "./beliefStore.ts";
import { prepareConsequence, verifyConsequence, creditStatusForVerification, creditTierForVerification, digestCooldownRemainingMs } from "./consequence.ts";
import { commitOutcome } from "./outcomeRows.ts";

export type Category = "repair" | "optimize" | "explore" | "research" | "communicate" | "infrastructure" | "meta_coordination" | "external" | "irreversible";
export type Risk = "low" | "medium" | "high";
export interface Observation {
  observation: string;
  category: Category;
  confidence: number;
  risk: Risk;
  resolvedAction: string;
  alternativesConsidered?: string[];
  magnitude?: number;
}
export interface ExecutorResult { success: boolean; outcome: string; conditionPersists?: boolean; retryAfterMs?: number; notExecuted?: true }
export type Executor = (action: string, category: Category) => Promise<ExecutorResult>;

/**
 * SCOPE. The private engine resolves scope with `resolveScope(category, action, risk)` (:1307), a
 * policy table that is not part of the claim. All four actions these experiments offer resolve to
 * "autonomous" at the pinned commit; equivalence/scope_check.json records the private function's own
 * answer for each. An action not in this table is refused here rather than guessed.
 */
const SCOPE: Readonly<Record<string, "autonomous">> = {
  "repair:trim_remote_working_set": "autonomous",
  "repair:clear_cache": "autonomous",
  "optimize:advance_improvement_candidate": "autonomous",
  "meta_coordination:report_status": "autonomous",
};

/** :596 and :1590 at the pinned commit. */
const MIN_ACTION_COOLDOWN_MS = 60_000;
const ACTION_COOLDOWN_MS = 30 * 60_000;

/** :630 verbatim. A refusal that named its own expiry gets that expiry (floored), anything else the full window. */
export function effectiveCooldownMs(result: { success: boolean; retryAfterMs?: number }, fallbackMs: number, floorMs: number = MIN_ACTION_COOLDOWN_MS): number {
  if (result.success) return fallbackMs;
  const r = result.retryAfterMs;
  if (typeof r !== "number" || !Number.isFinite(r) || r <= 0) return fallbackMs;
  return Math.min(fallbackMs, Math.max(floorMs, Math.round(r)));
}

/** :652 verbatim. A declined act is `blocked`, not `failed`: nothing ran. */
export function spineStatusForResult(result: { success: boolean; conditionPersists?: boolean; notExecuted?: true }): "success" | "partial" | "failed" | "blocked" {
  if (result.notExecuted === true) return "blocked";
  if (!result.success) return "failed";
  return result.conditionPersists === true ? "partial" : "success";
}

/** Decision rows, for a human reading the scratch directory. Not read by any gate. */
function appendDecision(row: Record<string, unknown>): void {
  try {
    const p = resolve(artifactsRoot(), "autonomy", "decision_log.jsonl");
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(row) + "\n");
  } catch { /* accounting must never break the act it accounts for */ }
}

export class MemoryGateEngine {
  private executor: Executor | null = null;
  /** In-process only, exactly as in the private engine: a fresh process starts with an empty map. */
  readonly actionCooldowns = new Map<string, number>();
  private readonly actionCooldownWindows = new Map<string, number>();
  readonly futilityCounters = { withheld: 0, probes: 0, recorded: 0, failed: 0, lastError: "" };
  readonly preconditionCounters = { withheld: 0, proceeded: 0, unreadable: 0, failed: 0, lastError: "" };
  /** Probes admitted and not yet executed: belief key -> reliability at admission (:2302). */
  private readonly futilityPendingProbe = new Map<string, number>();

  setExecutor(fn: Executor): void { this.executor = fn; }

  /** :2231. Only surfacing actions (report_status here) carry a precondition: the digest cooldown. */
  private async consultActionPrecondition(action: string): Promise<"proceed" | "withhold"> {
    try {
      if (!SURFACING_ACTIONS.has(action.toLowerCase())) return "proceed";
      let remainingMs: number | null = null;
      try { remainingMs = digestCooldownRemainingMs(); } catch (e) {
        this.preconditionCounters.unreadable++;
        this.preconditionCounters.lastError = String((e as Error)?.message ?? e).slice(0, 160);
      }
      const v = preconditionVerdict(action, remainingMs, preconditionVetoEnabled());
      if (v.outcome === "proceed") { this.preconditionCounters.proceeded++; return "proceed"; }
      this.preconditionCounters.withheld++;
      appendDecision({ timestamp: new Date().toISOString(), action: `withhold:${action}`, reason: `${v.key}: ${v.reason}` });
      return "withhold";
    } catch (e) {
      this.preconditionCounters.failed++;
      this.preconditionCounters.lastError = String((e as Error)?.message ?? e).slice(0, 200);
      return "proceed";
    }
  }

  /**
   * :2305. The remembered-futility door. `futilityVerdict` (verbatim) decides; this method owns the
   * bookkeeping: a WITHHOLD is counted on disk at once, a PROBE is only remembered as pending and is
   * written by recordFutilityExecution when (and only if) the executor actually ran.
   */
  private async consultRememberedFutility(obs: Observation, action: string): Promise<FutilityOutcome> {
    try {
      const cfg = activeFutilityConfig();
      if (!cfg.enabled) return "proceed";
      const beliefs = await getBeliefBoosts();
      const now = Date.now();
      // An unreadable state file reads as "no probe on record": one probe runs and the file is rewritten.
      const state: ProbeState = loadProbeState() ?? {};
      const key = `capability:reliability:action:${action.toLowerCase()}`;
      const entry = state[key];
      const last = entry ? Date.parse(entry.lastProbeAt) : NaN;
      const v = futilityVerdict(action, beliefs, Number.isFinite(last) ? last : null, now, cfg, typeof entry?.lastProbeOk === "boolean" ? entry.lastProbeOk : null);
      if (v.outcome === "proceed") return "proceed";
      const rel = v.reliability ?? 0;
      if (v.outcome === "probe") {
        // NOT written here: cooldown, scope, budget and partition checks are still ahead, and a probe
        // that never ran must not start the window.
        this.futilityPendingProbe.set(v.key, rel);
        this.futilityCounters.probes++;
      } else {
        state[v.key] = { ...entry!, withheldSince: (entry!.withheldSince ?? 0) + 1 };
        saveProbeState(state);
        this.futilityCounters.withheld++;
        appendDecision({
          timestamp: new Date(now).toISOString(),
          decisionId: `dec_${randomUUID().slice(0, 8)}`,
          observation: obs.observation,
          action: "do_nothing",
          withheld: action,
          reasoning: `"${action}" would have been taken. Its remembered reliability is ${rel.toFixed(3)} (line ${cfg.futileMax}) and its last execution at ${state[v.key]?.lastProbeAt} failed, so it is withheld until ${v.nextProbeAtMs ? new Date(v.nextProbeAtMs).toISOString() : "the next probe"}.`,
          creditedFrom: { beliefKey: v.key, reliability: rel, executionDecisionId: state[v.key]?.lastProbeDecisionId ?? null, executionAt: state[v.key]?.lastProbeAt ?? null },
        });
      }
      return v.outcome;
    } catch (e) {
      // The rule must never stop an action it could not judge.
      this.futilityCounters.failed++;
      this.futilityCounters.lastError = String((e as Error)?.message ?? e).slice(0, 200);
      return "proceed";
    }
  }

  /** :2422. The executor ran: persist when and whether it worked, for the NEXT process to read. */
  private recordFutilityExecution(action: string, ok: boolean, decisionId?: string): void {
    try {
      const key = `capability:reliability:action:${action.toLowerCase()}`;
      const pendingRel = this.futilityPendingProbe.get(key);
      this.futilityPendingProbe.delete(key);
      const state: ProbeState = loadProbeState() ?? {};
      if (pendingRel === undefined && !state[key]) return; // a clean record never touches the file
      state[key] = {
        lastProbeAt: new Date().toISOString(),
        reliabilityAtProbe: pendingRel ?? state[key]?.reliabilityAtProbe ?? 0,
        withheldSince: 0,
        lastProbeOk: ok,
        ...(decisionId ? { lastProbeDecisionId: decisionId } : {}),
      };
      saveProbeState(state);
    } catch (e) {
      this.futilityCounters.failed++;
      this.futilityCounters.lastError = String((e as Error)?.message ?? e).slice(0, 200);
    }
  }

  /** :2877. One offered observation through every door. Returns nothing, exactly like the original. */
  async processObservation(obs: Observation): Promise<void> {
    const action = obs.resolvedAction;
    if ((await this.consultActionPrecondition(action)) === "withhold") return;
    if ((await this.consultRememberedFutility(obs, action)) === "withhold") return;

    const cooldownKey = `${obs.category}:${action}`; // exploreCooldownKey (:499) for a non-explore category
    const lastFired = this.actionCooldowns.get(cooldownKey);
    const windowMs = this.actionCooldownWindows.get(cooldownKey) ?? ACTION_COOLDOWN_MS;
    // Escalation release (:2924-2960) is omitted: every observation here carries the same risk band.
    if (lastFired && Date.now() - lastFired < windowMs) {
      appendDecision({ timestamp: new Date().toISOString(), action: `cooldown:${action}`, cooldownKey });
      return;
    }

    const scope = SCOPE[`${obs.category}:${action}`];
    if (!scope) throw new Error(`no scope on record for ${obs.category}:${action}; this capsule only carries the four actions its experiments offer`);
    const decisionId = `dec_${randomUUID().slice(0, 8)}`;
    const decision: Record<string, unknown> = {
      timestamp: new Date().toISOString(), decisionId, category: obs.category, observation: obs.observation,
      action, scope, alternativesConsidered: obs.alternativesConsidered ?? ["do_nothing", action], actualOutcome: null,
    };
    appendDecision(decision);
    if (!this.executor) return;

    // Calibration hold (:3008): the verb's own scorecard is read before budget is spent.
    const calibration = consultCalibration(action);
    if (calibration.verdict === "hold" && obs.risk !== "high") {
      if (calibrationGateMode() === "enforce") {
        noteCalibrationHold(action);
        this.actionCooldowns.set(cooldownKey, Date.now());
        appendDecision({ ...decision, action: "do_nothing", actualOutcome: `Held by calibration ${calibration.reason}: P(resolve)=${calibration.p.toFixed(3)} n=${calibration.n.toFixed(1)} misses=${calibration.misses} probe every ${calibration.stretch} (held ${calibration.held}); "${action}" not executed` });
        return;
      }
    }
    // Budget (:3020).
    const budgetCat = categorizeAction(action);
    const actionCost = obs.risk === "high" ? 5 : obs.risk === "medium" ? 2 : 1;
    if (!canAfford(budgetCat, actionCost)) {
      appendDecision({ ...decision, actualOutcome: `Budget exhausted for ${budgetCat}` });
      return;
    }
    spend(budgetCat, actionCost);
    const expected = expectedResolution(action);
    scoreAction(action, expected.p, obs.confidence, actionCost, { improvementBasis: expected.basis, improvementN: expected.n });

    try {
      const started = Date.now();
      const probe = prepareConsequence(action);
      // The private engine dispatches through its partition policy here (:3104). For these actions and
      // this load the policy runs the executor in the main process; see EXTRACTION.md.
      const result = await this.executor(action, obs.category);
      const wallMs = Date.now() - started;
      if (result.notExecuted === true) this.futilityPendingProbe.delete(`capability:reliability:action:${action.toLowerCase()}`);
      else this.recordFutilityExecution(action, result.success === true, decisionId);
      const armedMs = effectiveCooldownMs(result, ACTION_COOLDOWN_MS);
      this.actionCooldowns.set(cooldownKey, Date.now());
      if (armedMs === ACTION_COOLDOWN_MS) this.actionCooldownWindows.delete(cooldownKey);
      else this.actionCooldownWindows.set(cooldownKey, armedMs);

      const actorStatus = spineStatusForResult(result);
      const verification = verifyConsequence(probe, result, { executed: result.notExecuted !== true });
      const learningStatus = creditStatusForVerification(actorStatus, verification);
      try { recordActionOutcome(action, learningStatus, creditTierForVerification(verification)); } catch { /* as in :3182 */ }
      commitOutcome({ category: obs.category, action, status: actorStatus, result: result.outcome, decisionId, verification, wallMs, confidence: obs.confidence });
      appendDecision({ ...decision, actualOutcome: result.outcome.slice(0, 200), success: result.success, completedAt: new Date().toISOString() });
    } catch (e) {
      // An executor that threw is an execution that failed (:3236).
      this.recordFutilityExecution(action, false, decisionId);
      this.actionCooldowns.set(cooldownKey, Date.now());
      this.actionCooldownWindows.delete(cooldownKey);
      try { recordActionOutcome(action, "failed", "self_reported"); } catch { /* as in :3241 */ }
      commitOutcome({ category: obs.category, action, status: "failed", result: `Error: ${String((e as Error)?.message ?? e).slice(0, 100)}`, decisionId, verification: undefined, wallMs: 0, confidence: obs.confidence });
    }
  }
}
