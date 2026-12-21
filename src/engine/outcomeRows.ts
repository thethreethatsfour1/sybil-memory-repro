/**
 * EXTRACTED outcome commit + reliability reconciler (NOT verbatim).
 *
 * In the private engine an executed act is committed once to the "convergence spine", and its fan-out to
 * the outcome stores runs ASYNCHRONOUSLY (`server/convergence/spineOutbox.ts`, consumers in
 * `server/convergence/spineConsumers.ts` at commit 558102dc5556). Two of those stores matter here:
 *   - `reports/sain/actuator_outcomes.jsonl`  (spineConsumers.ts :400-440), read by the reliability reconciler;
 *   - spine rows in `artifacts/autonomy/decision_log.jsonl`, read by the VERBATIM valueFunction.ts
 *     `seedOutcomeState` whenever value_outcomes.json is ABSENT (it rebuilds the verb record from them).
 * The private harness waits for the fan-out in `learn` mode (a 3 s sleep) and exits without waiting in
 * `act` mode, so in these experiments only learn-phase executions ever reach those two stores. That is
 * measured, not assumed: in the private E2 scratch the NO_LEARNING arm executed 72 times in act mode and
 * its actuator_outcomes.jsonl still held the 12 learn-phase rows. `commitOutcome` below queues the fan-out
 * and `drainOutcomeFanOut` runs it; the capsule harness drains in learn mode only, exactly as above.
 * (The gates' own state - probe record and verb outcome record - is written synchronously in both engines.)
 *
 * `reconcileCapabilityReliability` is `AutonomyEngine.reconcileCapabilityReliability`
 * (`server/autonomy/autonomyEngine.ts` :2576-2725) with its two input streams, its noise filter, its
 * exclusions and its precedence kept as written there. The belief it produces is Laplace's rule of
 * succession, (successes + 1) / (n + 2), asserted only at n >= 3. Six failures give 1/8 = 0.125.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, promises as fsp } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { Verification } from "./consequence.ts";
import { setReliabilityBeliefs } from "./beliefStore.ts";
import { artifactsRoot } from "../upstream/server/ops/artifactPaths.ts";

const outcomesPath = (): string => resolve(process.cwd(), "reports/sain/actuator_outcomes.jsonl");
const decisionLogPath = (): string => join(artifactsRoot(), "autonomy", "decision_log.jsonl");

export interface CommittedOutcome { category: string; action: string; status: string; result: string; decisionId: string; verification: Verification | undefined; wallMs: number; confidence: number }

const fanOut: Array<() => void> = [];

/** Commit one executed act; its fan-out to the outcome stores is queued, as in the private spine. */
export function commitOutcome(r: CommittedOutcome): void {
  const spineEntryId = randomUUID();
  const ts = new Date().toISOString();
  fanOut.push(() => {
    mkdirSync(dirname(outcomesPath()), { recursive: true });
    appendFileSync(outcomesPath(), JSON.stringify({
      signature: `autonomy:${r.category}:${r.action}`,
      actuator: "autonomyEngine",
      outcomeStatus: r.status,
      result: { success: r.status === "success", outcome: r.result.slice(0, 200) },
      timestamp: ts,
      decisionId: r.decisionId,
      spine_entry_id: spineEntryId,
      ...(r.verification ? { verifiedOutcome: r.verification.verdict, evidenceTier: r.verification.evidenceTier } : {}),
    }) + "\n");
    mkdirSync(dirname(decisionLogPath()), { recursive: true });
    appendFileSync(decisionLogPath(), JSON.stringify({
      timestamp: ts, decisionId: r.decisionId, action: r.action, category: r.category, outcome: r.status,
      result: r.result.slice(0, 500), wall_ms: r.wallMs, confidence: r.confidence, spine_entry_id: spineEntryId,
    }) + "\n");
  });
}

/** Run the queued fan-out (the private harness's learn-mode wait). Returns how many acts were fanned out. */
export function drainOutcomeFanOut(): number {
  let n = 0;
  while (fanOut.length) { fanOut.shift()!(); n++; }
  return n;
}

export function countOutcomeRows(): number | "ABSENT" {
  const p = outcomesPath();
  if (!existsSync(p)) return "ABSENT";
  return readFileSync(p, "utf-8").split("\n").filter(Boolean).length;
}

const RECONCILE_TAIL_BYTES = 8_000_000;
const NOISE = /spawn lock|cooldown|not on .* network|insufficient_quota|429|rate.?limit|credit balance|claude_400|model=none|unavailable|no model|ollama|fetch failed|ECONN|not responding/i;
const NOISE_CAP = new Set(["unknown", "spawn", "alert", "autonomyengine"]);

async function readTailLines(path: string, maxBytes: number): Promise<string[]> {
  const fh = await fsp.open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const start = size > maxBytes ? size - maxBytes : 0;
    const len = size - start;
    if (len <= 0) return [];
    const buf = Buffer.allocUnsafe(len);
    await fh.read(buf, 0, len, start);
    let text = buf.toString("utf-8");
    if (start > 0) { const nl = text.indexOf("\n"); text = nl >= 0 ? text.slice(nl + 1) : ""; }
    return text.split("\n");
  } finally { await fh.close(); }
}

function resolveCapabilityKey(o: Record<string, unknown>): string | null {
  const sig = String(o.signature ?? "");
  const actuator = String(o.actuator ?? "").trim();
  if (actuator === "autonomyEngine" && sig.startsWith("autonomy:")) {
    const m = sig.match(/^autonomy:[^:]+:(.+)$/);
    const action = m?.[1]?.trim();
    return action ? `action:${action}` : null;
  }
  const capId = String(o.capabilityId ?? "").trim();
  const rawAction = String(o.action ?? "").trim();
  let cap = "";
  if (capId) cap = capId;
  else if (rawAction && !NOISE_CAP.has(rawAction.toLowerCase())) cap = rawAction;
  else if (actuator) cap = actuator;
  if (!cap || NOISE_CAP.has(cap.toLowerCase())) return null;
  return `actuator:${cap}`;
}

/** Returns the beliefs it asserted, for the harness to print. */
export async function reconcileCapabilityReliability(): Promise<Array<{ proposition: string; reliability: number; n: number }>> {
  const stats = new Map<string, { success: number; failure: number }>();
  const bump = (cap: string, ok: boolean) => { const s = stats.get(cap) ?? { success: 0, failure: 0 }; if (ok) s.success++; else s.failure++; stats.set(cap, s); };

  // Stream 1: actuator outcomes (both sides).
  const ao = outcomesPath();
  if ((await fsp.stat(ao).catch(() => null))?.isFile()) {
    for (const line of await readTailLines(ao, RECONCILE_TAIL_BYTES)) {
      if (!line.trim()) continue;
      let o: Record<string, unknown>;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.source === "sain:watchdog") continue;
      const resObj = o.result && typeof o.result === "object" ? (o.result as { success?: boolean; outcome?: unknown }) : null;
      const resStr = typeof o.result === "string" ? o.result : "";
      if (NOISE.test(`${o.signature ?? ""} ${o.reason ?? ""} ${o.description ?? ""} ${o.actuator ?? ""} ${o.source ?? ""} ${resStr}`)) continue;
      const vo = String(o.verifiedOutcome ?? "").toUpperCase();
      const domainOutcome = String(resObj?.outcome ?? "").toLowerCase();
      if (vo === "UNCLASSIFIED_RETURN" || domainOutcome === "unclassified") continue;
      const spineStatus = String(o.outcomeStatus ?? "");
      if (spineStatus === "partial" || spineStatus === "timeout" || spineStatus === "blocked") continue;
      // NOTE the precedence, kept from the original: a row whose actor said success AND whose judge said
      // VERIFIED_FAILURE counts as a success here (ok is tested first). report_status rows are such rows.
      const ok = vo === "VERIFIED_SUCCESS" || vo === "HEALTHY" || resObj?.success === true;
      const fail = vo === "VERIFIED_FAILURE" || vo === "STILL_BROKEN" || resObj?.success === false;
      if (!ok && !fail) continue;
      const cap = resolveCapabilityKey(o);
      if (!cap) continue;
      bump(cap, ok);
    }
  }
  // Stream 2: improvement pipeline verdicts (absent in every experiment here; kept for completeness).
  const ia = resolve(process.cwd(), "artifacts/audit/improvement_actions.jsonl");
  if ((await fsp.stat(ia).catch(() => null))?.isFile()) {
    for (const line of await readTailLines(ia, RECONCILE_TAIL_BYTES)) {
      if (!line.trim()) continue;
      let o: Record<string, unknown>;
      try { o = JSON.parse(line); } catch { continue; }
      const st = String(o.toStatus ?? ""), er = String(o.executionResult ?? "");
      let ok: boolean | null = null;
      if (st === "IMPLEMENTED_VERIFIED") ok = true;
      else if (st === "FAILED_VERIFY" || st === "FAILED_NO_ACTION" || st === "ORPHAN_NO_TARGET") ok = false;
      else if (st === "FAILED") { if (NOISE.test(er)) continue; ok = false; }
      else continue;
      bump("improvement_pipeline:candidate_to_action", ok);
    }
  }
  const asserted: Array<{ proposition: string; reliability: number; n: number }> = [];
  for (const [cap, s] of stats) {
    const n = s.success + s.failure;
    if (n < 3) continue; // a minimum sample before asserting reliability
    asserted.push({ proposition: `capability:reliability:${cap}`, reliability: (s.success + 1) / (n + 2), n });
  }
  if (asserted.length) {
    setReliabilityBeliefs(asserted.map((a) => ({ proposition: a.proposition, reliability: a.reliability, source: `actuator_outcomes_reconcile(n=${a.n})` })));
    const log = resolve(process.cwd(), "artifacts/learning/belief_update_log.jsonl");
    mkdirSync(dirname(log), { recursive: true });
    for (const a of asserted) appendFileSync(log, JSON.stringify({ timestamp: new Date().toISOString(), source: "c1_capability_reliability_reconcile", proposition: a.proposition, sampleSize: a.n, reliability: Number(a.reliability.toFixed(3)), reliabilityMethod: "laplace_rule_of_succession" }) + "\n");
  }
  return asserted;
}
