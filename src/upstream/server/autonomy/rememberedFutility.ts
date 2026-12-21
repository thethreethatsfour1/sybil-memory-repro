/**
 * Remembered futility: a verified track record changes the chosen option
 * (2026-11-15, request mat-emergency-memory-causal-decisions-20261115).
 *
 * Measured before this existed: the belief
 * `capability:reliability:action:trim_remote_working_set` stood at 0.025
 * (0 successes in 38, the same remote error each time) and the engine chose
 * that action 727 times in seven days. The belief only scaled a ranking
 * confidence, the body-observation path does not pass through the ranking, and
 * every logged ranking cycle had <= 2 candidates for 3 slots. So the evidence
 * was remembered and no decision could read it.
 *
 * Rule: an action whose OWN reliability belief (`...:action:<verb>`, reconciled
 * from verified outcomes) is at or below FUTILE_MAX is withheld. One probe
 * execution is allowed per window, and its time and result are kept on disk,
 * because a RAM-held window is one free repeat per restart. A probe that
 * succeeds reopens the action at once; the probe is recorded only when the
 * executor actually ran, so a cooldown or budget refusal does not spend it. The pipeline proxy belief is deliberately NOT read here: 0.049
 * there is a yield rate, not a broken action.
 *
 * Prior art: circuit breaker with a half-open probe. Pure except for the two
 * small state-file functions at the bottom.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { artifactsRoot } from "../ops/artifactPaths.js";

export const RELIABILITY_ACTION_PREFIX = "capability:reliability:action:";
export const FUTILE_MAX_DEFAULT = 0.15;
export const PROBE_WINDOW_MS_DEFAULT = 6 * 60 * 60_000;

export interface FutilityConfig {
  enabled: boolean;
  futileMax: number;
  probeWindowMs: number;
}

export function activeFutilityConfig(env: NodeJS.ProcessEnv = process.env): FutilityConfig {
  const max = Number(env.SYBIL_FUTILITY_MAX);
  const win = Number(env.SYBIL_FUTILITY_PROBE_MS);
  return {
    enabled: env.SYBIL_FUTILITY_VETO?.trim() !== "0",
    futileMax: Number.isFinite(max) && max > 0 && max < 1 ? max : FUTILE_MAX_DEFAULT,
    probeWindowMs: Number.isFinite(win) && win >= 60_000 ? win : PROBE_WINDOW_MS_DEFAULT,
  };
}

export type FutilityOutcome =
  /** No belief, belief above the line, or the rule is off: act as before. */
  | "proceed"
  /** Belief at or below the line and a probe is due: act once, as a probe. */
  | "probe"
  /** Belief at or below the line and the last probe is inside the window. */
  | "withhold";

export interface FutilityVerdict {
  outcome: FutilityOutcome;
  key: string;
  /** The remembered reliability, or null when no belief exists for the action. */
  reliability: number | null;
  /** When the next probe may run (ms epoch); null unless withheld. */
  nextProbeAtMs: number | null;
  reason: string;
}

export function futilityVerdict(
  action: string,
  beliefs: ReadonlyMap<string, number> | null,
  lastProbeAtMs: number | null,
  nowMs: number,
  cfg: FutilityConfig,
  /** Result of the last recorded execution of this action, when one is on record. */
  lastProbeOk: boolean | null = null,
): FutilityVerdict {
  const key = `${RELIABILITY_ACTION_PREFIX}${action.toLowerCase()}`;
  if (!cfg.enabled) return { outcome: "proceed", key, reliability: null, nextProbeAtMs: null, reason: "rule_off" };
  // An unreadable store is not a clean record: it is no record. Proceed, and say which.
  if (!beliefs) return { outcome: "proceed", key, reliability: null, nextProbeAtMs: null, reason: "belief_store_unreadable" };
  const r = beliefs.get(key);
  if (typeof r !== "number" || !Number.isFinite(r)) {
    return { outcome: "proceed", key, reliability: null, nextProbeAtMs: null, reason: "no_track_record" };
  }
  // LATCH (M18, 2026-11-21). The belief is rebuilt from an 8 MB TAIL of the outcome
  // log, so old failures scroll out and it drifts up with NO new success: measured
  // 0.0455 (n=42) -> 0.25 (n=6) over 2026-11-17..20, crossing the line at 12:15Z on
  // the 20th; the act then ran and failed twice. A door this rule closed stays
  // closed until a first-hand execution succeeds; attrition is not evidence.
  // lastProbeOk is false only when this rule has a failed execution on record,
  // so an action that was never at or below the line is untouched.
  if (r > cfg.futileMax && lastProbeOk !== false) return { outcome: "proceed", key, reliability: r, nextProbeAtMs: null, reason: "above_line" };
  // The last execution worked. The belief is rebuilt from a tail of the outcome
  // log and needs n >= 3, so it can lag a repair by days or never catch up
  // (Codex review, 2026-11-15). A newer first-hand success outranks it; the
  // next failure is recorded by the engine and closes the door again.
  if (lastProbeOk === true) return { outcome: "proceed", key, reliability: r, nextProbeAtMs: null, reason: "last_execution_succeeded" };
  // A probe time in the future is a clock fault or a corrupt row, not a reason
  // to withhold for ever.
  const last = typeof lastProbeAtMs === "number" && Number.isFinite(lastProbeAtMs) && lastProbeAtMs <= nowMs ? lastProbeAtMs : null;
  if (last === null || nowMs - last >= cfg.probeWindowMs) {
    return { outcome: "probe", key, reliability: r, nextProbeAtMs: null, reason: last === null ? "no_probe_on_record" : "probe_window_elapsed" };
  }
  return { outcome: "withhold", key, reliability: r, nextProbeAtMs: last + cfg.probeWindowMs, reason: "remembered_failure" };
}

// Through the one artifacts root: a suite that imports the engine without a cwd
// spy lands in the per-worker scratch, not on the live probe state.
const PROBE_STATE = () => join(artifactsRoot(), "autonomy/futility_probe_state.json");

/**
 * `lastProbeDecisionId` is the decision whose execution `lastProbeAt`/`lastProbeOk` describe. Until
 * 2026-11-21 a withheld decision named that execution only as a timestamp inside its prose
 * (`its last execution at <iso> failed`), 1 ms off the outcome row's own stamp, so the join from a
 * refusal back to the outcome that caused it was a regex over a sentence. OPTIONAL: a row written by
 * an older process has none, and absent means "not recorded", never "no execution".
 */
export type ProbeState = Record<string, { lastProbeAt: string; reliabilityAtProbe: number; withheldSince: number; lastProbeOk?: boolean; lastProbeDecisionId?: string }>;

/** Returns {} for an absent file and null for an unreadable one; they are not the same fact. */
export function loadProbeState(path = PROBE_STATE()): ProbeState | null {
  if (!existsSync(path)) return {};
  try {
    const v = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as ProbeState) : null;
  } catch {
    return null;
  }
}

export function saveProbeState(state: ProbeState, path = PROBE_STATE()): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 1));
  renameSync(tmp, path);
}
