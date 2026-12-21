/**
 * EXTRACTED outcome judge (NOT verbatim), for the four actions these experiments offer.
 *
 * Sources at private commit 558102dc5556:
 *  - `server/autonomy/autonomyConsequenceVerifier.ts` (prepare / verify / creditTier / creditStatus; the last
 *    two are copied verbatim below),
 *  - `server/ops/sybil/actionSpecRegistry.ts` :361 (the `autonomy:report_status` postcondition: a NEW
 *    `SENT` digest row with a messageId in `artifacts/email_proof_log.jsonl` after the pre-act byte offset),
 *  - `server/ops/sybil/postExecutionObserver.ts` :64 (verified = observed && confidence >= minConfidence 0.9),
 *  - `server/ops/sybil/outputSurfacer.ts` :513 (digest cooldown read by the precondition gate).
 *
 * Of the four actions only `report_status` has a postcondition contract at that commit; the other three
 * are UNMEASURED, so their outcomes are credited to the actor's own word ("self_reported"). Nothing in
 * this capsule ever sends an email, so a `report_status` execution is always judged VERIFIED_FAILURE —
 * which is also what the private engine records in a scratch directory (see equivalence/).
 */
import { openSync, readSync, closeSync, statSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { artifactsRoot } from "../upstream/server/ops/artifactPaths.ts";
import type { OutcomeStatus } from "../upstream/server/autonomy/valueFunction.ts";

export interface Verification {
  verdict: "VERIFIED_SUCCESS" | "VERIFIED_FAILURE" | "UNMEASURED";
  evidenceTier: "postcondition_probe" | "unmeasured";
  source: string;
  evidence: string;
  confidence: number;
}
export interface PreparedConsequence { action: string; emailProofLogOffset: number | null }

const HAS_CONTRACT = new Set(["report_status"]); // of the four actions offered here
const MIN_CONFIDENCE = 0.9;
const proofLog = (): string => resolve(process.cwd(), "artifacts", "email_proof_log.jsonl");

export function prepareConsequence(action: string): PreparedConsequence {
  if (action !== "report_status") return { action, emailProofLogOffset: null };
  let offset = 0;
  try { offset = statSync(proofLog()).size; } catch { /* no proof log yet: everything after byte zero is new */ }
  return { action, emailProofLogOffset: offset };
}

function reportStatusJudge(offset: number): { observed: boolean; confidence: number; evidence: string } {
  let size = 0;
  try { size = statSync(proofLog()).size; } catch { size = 0; }
  if (size <= offset) return { observed: false, confidence: 0.95, evidence: `no transport proof row after byte ${offset}` };
  const fd = openSync(proofLog(), "r");
  const bytes = Buffer.alloc(size - offset);
  try { readSync(fd, bytes, 0, bytes.length, offset); } finally { closeSync(fd); }
  const rows = bytes.toString("utf8").split("\n").filter((l) => l.trim()).flatMap((l) => { try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; } });
  const sent = rows.filter((r) => r.status === "SENT" && typeof r.messageId === "string" && r.messageId.length > 0
    && typeof r.subject === "string" && r.subject.startsWith("[ASE machine, automated] digest"));
  return sent.length > 0
    ? { observed: true, confidence: 0.95, evidence: `${sent.length} SENT digest row(s) after byte ${offset}` }
    : { observed: false, confidence: 0.95, evidence: `${rows.length} new proof row(s), none a SENT digest` };
}

export function verifyConsequence(p: PreparedConsequence, actor: { success: boolean; outcome: string }, opts: { executed?: boolean } = {}): Verification {
  const unmeasured = (evidence: string): Verification => ({ verdict: "UNMEASURED", evidenceTier: "unmeasured", source: "autonomy_consequence_verifier", evidence, confidence: 0 });
  if (opts.executed === false) return unmeasured(`autonomy:${p.action} did not execute; no postcondition claimed`);
  if (!HAS_CONTRACT.has(p.action) || p.emailProofLogOffset === null) return unmeasured(`no postcondition contract for autonomy:${p.action}`);
  const o = reportStatusJudge(p.emailProofLogOffset);
  const passed = actor.success && o.observed && o.confidence >= MIN_CONFIDENCE;
  return { verdict: passed ? "VERIFIED_SUCCESS" : "VERIFIED_FAILURE", evidenceTier: "postcondition_probe", source: `postExecutionObserver:autonomy:${p.action}`, evidence: o.evidence, confidence: o.confidence };
}

/** autonomyConsequenceVerifier.ts verbatim: WHO judged this outcome. */
export function creditTierForVerification(v: Verification | undefined): "verified" | "self_reported" {
  return v?.verdict === "VERIFIED_SUCCESS" || v?.verdict === "VERIFIED_FAILURE" ? "verified" : "self_reported";
}

/** autonomyConsequenceVerifier.ts verbatim: an independent verdict overrides the actor's word, for learning only. */
export function creditStatusForVerification<T extends OutcomeStatus>(actorStatus: T, v: Verification | undefined): T | "success" | "failed" {
  if (v?.verdict === "VERIFIED_SUCCESS") return "success";
  if (v?.verdict === "VERIFIED_FAILURE") return "failed";
  return actorStatus;
}

/** outputSurfacer.ts :513. lastDigestTs from the surfacer's state file; absent or future reads as 0 remaining. */
const DIGEST_COOLDOWN_MS = 6 * 60 * 60_000;
export function digestCooldownRemainingMs(now: number = Date.now()): number {
  let lastDigestTs = 0;
  try { lastDigestTs = Number(JSON.parse(readFileSync(join(artifactsRoot(), "surfaced_state.json"), "utf-8")).lastDigestTs ?? 0); } catch { lastDigestTs = 0; }
  if (!Number.isFinite(lastDigestTs) || lastDigestTs > now) return 0;
  return Math.max(0, DIGEST_COOLDOWN_MS - (now - lastDigestTs));
}
