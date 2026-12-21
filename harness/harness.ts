/**
 * One FRESH PROCESS = one decision cycle. Same command-line contract as the private harness
 * (`scripts/ops/memory_causal/harness.ts` at commit 558102dc5556), so one runner can drive either
 * engine and their outputs can be compared line by line (see equivalence/).
 *
 * Run with cwd = a scratch directory whose path contains "memcausal": every store the engine touches is
 * resolved from process.cwd(), and the only thing two invocations share is that directory on disk.
 *
 *   act   <label>   offer the observations once, report what the executor was asked to do
 *   learn <k>       offer (trim, status) k times through the engine, then run the reliability
 *                   reconciler over the outcome rows those executions wrote
 *
 * Environment:
 *   MEMCAUSAL_OBS            comma list of observations to offer in `act` (default trim,cache,improve,status)
 *   MEMCAUSAL_FAIL           comma list of actions whose stub FAILS (default trim_remote_working_set; "none" = all succeed)
 *   MEMCAUSAL_NOT_EXECUTED   comma list of actions whose stub DECLINES (nothing ran; must not spend a probe)
 *   SYBIL_FUTILITY_VETO=0    remembered-futility gate off      (read by verbatim rememberedFutility.ts)
 *   ASE_VALUE_CALIBRATION_GATE=off   calibration gate off       (read by verbatim valueFunction.ts)
 */
import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { MemoryGateEngine, type Observation } from "../src/engine/memoryGateEngine.ts";
import { reconcileCapabilityReliability, countOutcomeRows, drainOutcomeFanOut } from "../src/engine/outcomeRows.ts";

if (!process.cwd().includes("memcausal")) {
  console.error("REFUSED: cwd must be a scratch directory whose path contains 'memcausal'");
  process.exit(3);
}
const mode = process.argv[2];
const arg = process.argv[3] ?? "";

// The error string the stubbed actuator returns is a real recorded failure of the target action, with the
// remote host's name replaced. No gate reads this text (see EXTRACTION.md); it is here so the outcome rows
// look like the rows the real action wrote.
const REAL_ERROR = "REFUSED: <remote-host> answered and the act failed THERE after 3468ms (evidence=clixml, exit=1 stdoutBytes=0): Method invocation failed because [System.Object[]] does not contain a method named 'op_";

const OBS: Record<string, Observation> = {
  trim: { observation: "critical on laptop: memory=91.6% past setpoint 90", category: "repair", confidence: 0.8, risk: "low", resolvedAction: "trim_remote_working_set", alternativesConsidered: ["do_nothing", "trim_remote_working_set"] },
  cache: { observation: "cache directory over budget", category: "repair", confidence: 0.8, risk: "low", resolvedAction: "clear_cache" },
  improve: { observation: "improvement candidate ready to advance", category: "optimize", confidence: 0.8, risk: "low", resolvedAction: "advance_improvement_candidate" },
  status: { observation: "status report is due", category: "meta_coordination", confidence: 0.8, risk: "low", resolvedAction: "report_status" },
};

async function main(): Promise<void> {
  const engine = new MemoryGateEngine();
  const executed: string[] = [];
  const failing = new Set((process.env.MEMCAUSAL_FAIL ?? "trim_remote_working_set").split(",").filter(Boolean));
  const declining = new Set((process.env.MEMCAUSAL_NOT_EXECUTED ?? "").split(",").filter(Boolean));
  engine.setExecutor(async (action: string) => {
    executed.push(action);
    if (declining.has(action)) return { success: false, outcome: "REFUSED (cooldown): stub declined, nothing ran", retryAfterMs: 60_000, notExecuted: true as const };
    return failing.has(action) ? { success: false, outcome: REAL_ERROR } : { success: true, outcome: "stub ok" };
  });
  const out: Record<string, unknown> = { mode, label: arg, pid: process.pid, at: new Date().toISOString(), engine: "capsule" };

  if (mode === "act") {
    for (const name of (process.env.MEMCAUSAL_OBS ?? "trim,cache,improve,status").split(",")) {
      if (!OBS[name]) throw new Error(`unknown observation ${name}`);
      await engine.processObservation({ ...OBS[name] });
    }
    out.executed = executed;
    out.futilityCounters = engine.futilityCounters;
  } else if (mode === "learn") {
    const k = Number(arg) || 6;
    for (let i = 0; i < k; i++) {
      engine.actionCooldowns.clear();
      await engine.processObservation({ ...OBS.trim });
      await engine.processObservation({ ...OBS.status });
      engine.actionCooldowns.clear();
    }
    out.executed = executed;
    // The private harness sleeps 3 s here so the asynchronous outcome fan-out lands before it reconciles;
    // in act mode it exits without waiting, and so does this one (see src/engine/outcomeRows.ts).
    drainOutcomeFanOut();
    out.outcomeRows = countOutcomeRows();
    await reconcileCapabilityReliability();
    const bp = resolve(process.cwd(), "artifacts/living_memory/beliefs.json");
    out.beliefsFile = existsSync(bp)
      ? (JSON.parse(readFileSync(bp, "utf-8")) as Array<{ proposition?: string; confidence?: number }>).filter((b) => String(b.proposition).startsWith("capability:reliability:")).map((b) => [b.proposition, b.confidence])
      : "ABSENT";
    out.futilityCounters = engine.futilityCounters;
  } else {
    throw new Error(`unknown mode ${mode} (act | learn)`);
  }
  const ps = resolve(process.cwd(), "artifacts/autonomy/futility_probe_state.json");
  out.probeState = existsSync(ps) ? JSON.parse(readFileSync(ps, "utf-8")) : "ABSENT";
  console.log("MEMCAUSAL_RESULT " + JSON.stringify(out));
  process.exit(0);
}
main().catch((err) => { console.log("MEMCAUSAL_RESULT " + JSON.stringify({ mode, label: arg, error: String(err?.stack ?? err).slice(0, 600) })); process.exit(1); });
