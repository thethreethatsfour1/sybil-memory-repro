/**
 * Decision-time preconditions for autonomy actions (H350, 2026-11-30).
 *
 * WHAT THIS IS FOR. The engine learns, AFTER acting, whether an action failed
 * (`capability:reliability:action:<verb>`, reconciled in autonomyEngine.ts) and
 * rememberedFutility.ts withholds a verb whose record is at or below 0.15. It
 * has never been able to ask, BEFORE spending one of the three slots a cycle
 * has, whether an action can accomplish anything at this instant.
 *
 * THE MEASURED FAULT THIS ANSWERS. `report_status` executes
 * outputSurfacer.runSurfacingCycle(), whose FIRST branch refuses while a 6 h
 * delivery cooldown is running. Over 2026-11-14T21:51Z..2026-11-30T06:00Z
 * (15.34 days) the engine chose it 570 times; 526 (92.3%) returned
 * `{status:'cooldown', delivered:false}` and delivered nothing. The spine
 * records those as `partial` ("ran, condition persists"), and the C1 reconciler
 * EXCLUDES `partial` by design -- correctly, for a blame signal: a refusal is
 * not a failed attempt. The consequence nobody measured is that the same number
 * is the only thing the futility breaker reads, so the breaker sees
 * reliability 0.9231 (11 terminal rows in its 8 MB window, raw 1.0) for a verb
 * whose delivery yield is 44/570 = 0.0772 -- below its own 0.15 line -- and the
 * ranking multiplies that verb's confidence by 0.6 + 0.7*0.9231 = 1.246.
 *
 * WHY THE GATE CANNOT COST A DELIVERY. This is not a heuristic and not a
 * learned threshold. While the cooldown is running the executor's own first
 * branch makes delivery IMPOSSIBLE, so evaluating that same predicate one step
 * earlier -- before the slot is spent -- can only ever skip a choice that would
 * have returned `cooldown`. Replayed against the real shared clock (372
 * independent SMTP witnesses in artifacts/email_proof_log.jsonl): 525 slots
 * freed, 44 of 44 deliveries kept, 0 lost.
 *
 * DELIBERATELY NOT IN HERE. No IO, no clock, no constant of its own. The
 * remaining-cooldown number comes from outputSurfacer's OWN exported reader, so
 * the 6 h constant and the state file keep exactly one publisher; a copy here
 * would be the second publisher of a constant, which is how these disagreements
 * start. `remainingMs === null` means the caller could not read the surfacer
 * state and the verdict FAILS OPEN: an unreadable precondition must never
 * silence an action.
 *
 * PRIOR ART, NAMED. This is the precondition of a classical planning operator
 * (STRIPS, Fikes & Nilsson 1971) applied to an action whose precondition was
 * only ever checked inside the operator's own body; the sibling mechanism in
 * this repo is rememberedFutility.ts's circuit breaker with a half-open probe.
 * Nothing here is novel as a mechanism. What is new on this box is that a
 * chooser can read an executor's refusal condition BEFORE choosing, and the
 * measurement that says it was worth doing.
 */

/** Verbs whose executor is outputSurfacer.runSurfacingCycle (sybilAutonomyExecutor.ts). */
export const SURFACING_ACTIONS: ReadonlySet<string> = new Set([
  "report_status",
  "surface_findings",
  "inform_mat_naturally",
]);

export type PreconditionOutcome = "proceed" | "withhold";

export interface PreconditionVerdict {
  outcome: PreconditionOutcome;
  /** Stable name of the precondition, for the log row. null when none applies. */
  key: string | null;
  /** Milliseconds still to run on the blocking condition; null when unknown/none. */
  remainingMs: number | null;
  reason: string;
}

export const PRECONDITION_SURFACER_COOLDOWN = "precondition:surfacer_digest_cooldown";

/** SYBIL_PRECONDITION_VETO=0 restores the incumbent behaviour with no deploy of code. */
export function preconditionVetoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SYBIL_PRECONDITION_VETO?.trim() !== "0";
}

/**
 * Pure verdict. `remainingMs` is the surfacer's own
 * `digestCooldownRemainingMs()` for a surfacing verb, and null for anything
 * else (or when the read threw).
 */
export function preconditionVerdict(
  action: string,
  remainingMs: number | null,
  enabled: boolean = true,
): PreconditionVerdict {
  const key = SURFACING_ACTIONS.has(action.toLowerCase()) ? PRECONDITION_SURFACER_COOLDOWN : null;
  if (!enabled) return { outcome: "proceed", key, remainingMs, reason: "precondition veto disabled (SYBIL_PRECONDITION_VETO=0)" };
  if (key === null) return { outcome: "proceed", key: null, remainingMs: null, reason: "no declared precondition for this action" };
  if (remainingMs === null || !Number.isFinite(remainingMs)) {
    return { outcome: "proceed", key, remainingMs: null, reason: "precondition unreadable — failing open, which is NOT evidence the action is due" };
  }
  if (remainingMs > 0) {
    return {
      outcome: "withhold",
      key,
      remainingMs,
      reason: `digest delivery is impossible for another ${Math.round(remainingMs / 60_000)}m; the executor's own first branch would return cooldown`,
    };
  }
  return { outcome: "proceed", key, remainingMs, reason: "digest is due now" };
}
