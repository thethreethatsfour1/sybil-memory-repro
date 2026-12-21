/**
 * Memory credit — the outcome of a decision instance, folded onto the memories that were
 * retrieved FOR THAT INSTANCE (N24, 2026-11-21).
 *
 * Before this file the only credit a later selection could read was keyed on the verb
 * (`valueFunction.recordActionOutcome`) or on a belief named after the verb
 * (`autonomy:<category>:<action>`): the decision id reached the outcome (6,227 of 6,227 rows)
 * and was dropped one step before credit, and 0 of 757 memory-influence rows named a decision.
 *
 * Identity is NOT invented here. The join key is the autonomy engine's own `dec_<8hex>`
 * carried on `SpineContext.decision_id`; the retrieved set is `SpineContext.memory_used`
 * (M15); the fold is `valueFunction.foldOutcome`, unchanged, so a memory record and a verb
 * record are the same shape and the same forgetting.
 *
 * WHAT THIS RECORD IS AND IS NOT. It is "retrieved for a decision whose outcome was X".
 * It is co-occurrence, reported by the process that decided (the spine has no witness
 * field). It is NOT causal credit, and nothing in ranking reads it yet: on the 408 live
 * decisions replayed on 2026-11-21 it predicted the next outcome no better than the verb
 * record (see artifacts/sain/side_lanes/side4_20261121T020747Z/workers/N24/REPORT.md).
 *
 * `blocked` (a declined act) and `timeout` (unmeasured) fold nothing and are logged as such:
 * a refusal is not a failed attempt.
 */

import * as fs from 'fs';
import * as path from 'path';
import { uniqueTmpPath } from '../utils/uniqueTmpPath.js';
import { artifactsRoot } from '../ops/artifactPaths.js';
import { foldOutcome, type VerbRecord, type OutcomeStatus } from './valueFunction.js';

export interface MemoryUseRef { type: string; id: string; influence?: string }
export type MemoryCreditBasis = 'retrieved_for_decision' | 'prior';
/** Why a call folded nothing. ABSENT on a call that folded. */
export type MemoryCreditRefusal = 'no_decision_id' | 'no_memory' | 'already_credited' | 'blocked_not_an_execution' | 'timeout_unmeasured';

export interface MemoryCreditState {
  /** `${type}:${id}` -> the discounted record, same shape as a verb's. */
  memories: Record<string, VerbRecord>;
  /** `${type}:${id}\u0000${tool}` -> outcome record for that retrieved-memory/tool route. */
  routes?: Record<string, VerbRecord>;
  /** Decision instances already folded, newest last. On disk so a redelivered spine entry in a NEW process is still refused. */
  credited: string[];
}

export interface MemoryCreditInput {
  decisionId?: string;
  status: OutcomeStatus | 'timeout';
  memoryUsed?: MemoryUseRef[];
  action?: string;
  spineEntryId?: string;
  confidence?: number;
  confidenceWithoutMemory?: number;
  at?: string;
  /**
   * The SITUATION the decision was taken in, independent of which action was chosen —
   * `entry.context.category` at the live call site. See `situationMemoryKey`.
   *
   * Why this field exists, measured on the live store 2026-12-06 (side1_20261206T1023Z):
   * every one of the 8 memories in the store is `capability:reliability:action:<verb>`,
   * derived BY `deriveAction(obs)` from the same observation that picks the action, so
   * memory->action is a bijection: 8 memories, 7 actions, 8 pairs, ZERO memories credited
   * with two actions, and `routeNonIdentifiability` refuses all 8. A conditioning variable
   * that is a function of the decision has no capacity to change it. `category` is not:
   * over 39,238 live `ranking_influence_log` rows carrying an action, `repair` co-occurs
   * with run_gc / run_diagnostics / trim_remote_working_set, `optimize` with
   * advance_improvement_candidate / prune_stale, and `research` with search_databases /
   * synthesize_findings — 3 of 5 situations have fanout >= 2 with real volume.
   */
  situationKey?: string;
  /** Evidence source for this fold. Absent preserves the historical self-report label. */
  witness?: 'self' | 'postcondition_probe';
}

export interface MemoryCreditResult { credited: number; refused?: MemoryCreditRefusal; keys: string[] }

/** Decision ids remembered for redelivery refusal. The spine outbox retries within minutes; 4,096 covers > 2 weeks at the live rate (~1,600 outcomes / 7 days). */
export const CREDITED_RING = 4096;

const statePath = () => process.env.ASE_MEMORY_CREDIT_PATH || path.join(artifactsRoot(), 'autonomy', 'memory_credit.json');
const logPath = () => process.env.ASE_MEMORY_CREDIT_LOG_PATH || path.join(path.dirname(statePath()), 'memory_credit_log.jsonl');

export function memoryKey(use: MemoryUseRef): string { return `${use.type}:${use.id}`; }

let state: MemoryCreditState | null = null;
let stateFrom: string | null = null;
/**
 * `mtimeMs:size` of the file `state` was read from. THE CACHE USED TO BE KEYED ON THE PATH
 * ALONE, and that is a different bug in a long-lived process than it is in a test: the live
 * server boots once and runs for days, so a credit folded by ANY other writer — its own SAIN
 * worker thread, a side script, a second container process — could never reach the running
 * decision maker. Measured 2026-12-06 against the deployed bytes: with two measured routes on
 * disk, the process that had already loaded kept answering `evidence_n: 0` while a fresh
 * process over the identical file answered `n: 10` and flipped the selection
 * (docs/receipts/2026-12-06_memory_causal_live_edge/). The stamp is refreshed by our own
 * saveState so a self-write does not pay for a re-read; a foreign write in the SAME
 * millisecond at the SAME byte length is still missed, which at this store's measured cadence
 * (1,711 credits over weeks) is a race we can name rather than one we have to pretend away.
 */
let stateStamp: string | null = null;

function fileStamp(file: string): string {
  try { const st = fs.statSync(file); return `${st.mtimeMs}:${st.size}`; } catch { return 'absent'; }
}

function loadState(): MemoryCreditState {
  const file = statePath();
  const stamp = fileStamp(file);
  if (state && stateFrom === file && stateStamp === stamp) return state;
  let loaded: MemoryCreditState = { memories: {}, credited: [] };
  let raw: string | null = null;
  try { raw = fs.readFileSync(file, 'utf-8'); } catch (e) {
    // Absent is the first run. Anything else is a store we cannot read: refuse to start from
    // empty, because the next save would overwrite the record we failed to read.
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
  }
  if (raw !== null) {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.memories !== 'object' || !Array.isArray(parsed.credited)) {
      throw new Error(`memory_credit: ${file} is not a MemoryCreditState; refusing to overwrite it`);
    }
    loaded = parsed as MemoryCreditState;
    loaded.routes ??= {};
  }
  state = loaded;
  stateFrom = file;
  stateStamp = stamp;
  return loaded;
}

function saveState(s: MemoryCreditState, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = uniqueTmpPath(file);
  fs.writeFileSync(tmp, JSON.stringify(s));
  fs.renameSync(tmp, file);
  // Our own write is already in `state`; record its stamp so the next read is free AND so a
  // later FOREIGN write is still seen as a change.
  if (state === s) { stateFrom = file; stateStamp = fileStamp(file); }
}

/**
 * Fold one decision instance's outcome onto every memory retrieved for it. Idempotent per
 * decision id. Throws when the store cannot be read or written: the caller is a spine
 * consumer and a thrown error is what makes the outbox redeliver.
 */
export function creditMemoriesForDecision(input: MemoryCreditInput): MemoryCreditResult {
  const at = input.at ?? new Date().toISOString();
  const keys = Array.from(new Set((input.memoryUsed ?? []).map(memoryKey)));
  let refused: MemoryCreditRefusal | undefined;
  if (!input.decisionId) refused = 'no_decision_id';
  else if (keys.length === 0) refused = 'no_memory';
  else if (input.status === 'blocked') refused = 'blocked_not_an_execution';
  else if (input.status === 'timeout') refused = 'timeout_unmeasured';

  const s = loadState();
  if (!refused && s.credited.includes(input.decisionId as string)) refused = 'already_credited';

  if (!refused) {
    const status = input.status as OutcomeStatus;
    for (const k of keys) {
      const next = foldOutcome(s.memories[k], status, at);
      if (next) s.memories[k] = next;
      if (input.action) {
        const route = `${k}\u0000${input.action}`;
        const routeNext = foldOutcome(s.routes?.[route], status, at);
        if (routeNext) (s.routes ??= {})[route] = routeNext;
      }
    }
    // SITUATION-KEYED ROUTE (2026-12-06). Folded from the SAME decision and the same
    // outcome, under a key that is NOT a function of the action, so the route table can
    // hold a contrast between the actions taken in one situation. This is an ADDITIONAL
    // row, never a replacement: the per-memory rows above are untouched, and a caller
    // that passes no `situationKey` writes exactly what it wrote before.
    if (input.action && input.situationKey) {
      const sk = situationMemoryKey(input.situationKey);
      if (sk) {
        const next = foldOutcome(s.memories[sk], status, at);
        if (next) s.memories[sk] = next;
        const route = `${sk}\u0000${input.action}`;
        const routeNext = foldOutcome(s.routes?.[route], status, at);
        if (routeNext) (s.routes ??= {})[route] = routeNext;
      }
    }
    s.credited.push(input.decisionId as string);
    if (s.credited.length > CREDITED_RING) s.credited.splice(0, s.credited.length - CREDITED_RING);
    saveState(s, statePath());
  }
  // A no-memory outcome is the common case and is not a credit event; it writes no row.
  if (refused !== 'no_memory') {
    fs.mkdirSync(path.dirname(logPath()), { recursive: true });
    fs.appendFileSync(logPath(), JSON.stringify({
      timestamp: at,
      decisionId: input.decisionId ?? null,
      spine_entry_id: input.spineEntryId ?? null,
      action: input.action ?? null,
      outcomeStatus: input.status,
      memories: keys,
      ...(input.situationKey ? { situationKey: input.situationKey, situationMemory: situationMemoryKey(input.situationKey) } : {}),
      credited: refused ? 0 : keys.length,
      ...(refused ? { refused } : {}),
      ...(typeof input.confidence === 'number' && typeof input.confidenceWithoutMemory === 'number'
        ? { confidence: input.confidence, confidenceWithoutMemory: input.confidenceWithoutMemory }
        : {}),
      basis: 'retrieved_for_decision',
      witness: input.witness ?? 'self',
    }) + '\n');
  }
  return { credited: refused ? 0 : keys.length, ...(refused ? { refused } : {}), keys };
}

/**
 * The namespace a situation-keyed memory lives in. `situation:` and not `belief:` on purpose:
 * it is not a belief anybody asserted, it is the decision's own context used as a retrieval key.
 */
export const SITUATION_MEMORY_PREFIX = 'situation:';

/** `situation:<normalised key>`, or null for an unusable key. Normalised so `Repair ` and `repair` are one row. */
export function situationMemoryKey(situationKey: string): string | null {
  const k = situationKey.trim().toLowerCase().replace(/\s+/g, '_');
  if (!k || k === 'unknown') return null;
  return `${SITUATION_MEMORY_PREFIX}${k}`;
}

/** Every distinct action token the persisted route keys speak in. The store's OWN vocabulary, not a declared one. */
export function routeActionVocabulary(s: MemoryCreditState = loadState()): string[] {
  const actions = new Set<string>();
  for (const k of Object.keys(s.routes ?? {})) {
    const i = k.indexOf('\u0000');
    if (i > 0) actions.add(k.slice(i + 1));
  }
  return Array.from(actions).sort();
}

export interface RouteVocabularyCoverage {
  /** distinct action tokens the store holds routes for */
  storeActions: number;
  /** candidates this decision is choosing between */
  candidates: number;
  /** candidates for which a route key is EXPRESSIBLE at all (the token appears in the store's vocabulary) */
  expressible: number;
  expressibleExamples: string[];
  /**
   * TRUE when the store holds routes, the decision has candidates, and NOT ONE candidate is
   * expressible as a route action. Then `evidenceN: 0` is a STRUCTURAL absence and no amount
   * of further accumulation can change it — a different fact from "this route has not been
   * measured yet", which is what a bare 0 looks like.
   */
  gap: boolean;
}

/**
 * Whether the store's route vocabulary and this decision's candidate vocabulary can meet.
 *
 * MEASURED ON THE LIVE BODY 2026-12-06T10:33Z (commit a95c0c5eaabb, signature verified):
 * `sybil:organ_lookup` ranks the 253 ids of `capabilityRegistry.list()`, every one namespaced
 * with a colon (`shell:exec`, `file:read`, ...). The live store's route vocabulary is the 7
 * bare `deriveAction` verbs (`run_gc`, `report_status`, ...). The intersection is EMPTY, with
 * `sybil:organ_lookup` itself as the positive control that the registry list parsed. So
 * `expectedMemoryToolResolution(anyMemory, anyCandidate)` cannot return `n > 0` at that
 * consumer for ANY memory, ANY candidate and ANY amount of accumulated credit, and the
 * `evidence_n: 0` it has always reported is this gap and not an empty store.
 *
 * This is a SECOND and INDEPENDENT reason that edge is dead. `routeNonIdentifiability`
 * (RX-0380) names the first: every live route has fanout 1 and is refused. Repairing
 * identifiability alone would still deliver nothing here, which is why both are reported.
 */
export function routeVocabularyCoverage(candidateActions: readonly string[], s: MemoryCreditState = loadState()): RouteVocabularyCoverage {
  const vocab = new Set(routeActionVocabulary(s));
  const cands = Array.from(new Set(candidateActions));
  const expressible = cands.filter((c) => vocab.has(c));
  return {
    storeActions: vocab.size,
    candidates: cands.length,
    expressible: expressible.length,
    expressibleExamples: expressible.slice(0, 5),
    gap: vocab.size > 0 && cands.length > 0 && expressible.length === 0,
  };
}

/** P(a decision this memory was retrieved for resolves), Laplace-smoothed. 0.5 with basis 'prior' when it has no record. */
export function expectedMemoryResolution(use: MemoryUseRef | string): { p: number; n: number; basis: MemoryCreditBasis } {
  const rec = loadState().memories[typeof use === 'string' ? use : memoryKey(use)];
  if (!rec || !(rec.n > 0)) return { p: 0.5, n: 0, basis: 'prior' };
  return { p: (rec.resolved + 1) / (rec.n + 2), n: rec.n, basis: 'retrieved_for_decision' };
}

/** Outcome estimate for one retrieved-memory/tool route; used only after at least one measured execution. */
export function expectedMemoryToolResolution(use: MemoryUseRef | string, tool: string): { p: number; n: number; basis: MemoryCreditBasis } {
  const key = `${typeof use === 'string' ? use : memoryKey(use)}\u0000${tool}`;
  const rec = loadState().routes?.[key];
  if (!rec || !(rec.n > 0)) return { p: 0.5, n: 0, basis: 'prior' };
  return { p: (rec.resolved + 1) / (rec.n + 2), n: rec.n, basis: 'retrieved_for_decision' };
}

/**
 * Why a (memory, action) route cannot be used as evidence about that action.
 *
 * `tautological_by_name` — the memory id's last segment IS the action. The live generator is
 * `autonomyEngine.ts:1800-1818`: it derives `capability:reliability:action:<deriveAction verb>`
 * FROM the action the observation would trigger, notes that key as the memory that moved the
 * confidence, and the spine then folds the outcome onto `(that key, that same verb)`. So the
 * route record is the verb's own reliability record under a second name. Measured on the live
 * store 2026-12-06: 7 of 8 routes, 1,711 credited decisions, and the autonomy ranker ALREADY
 * consumes the same belief at `autonomyEngine.ts:1799`. Taking credit from it would count one
 * piece of evidence twice in one decision, in the same direction, which is worse than not
 * reading it at all.
 *
 * `single_action` — generator-agnostic and the reason this is two tests and not one. A memory
 * credited with exactly ONE distinct action has no contrast: every candidate it can speak
 * about scores its one route and every other candidate falls to the 0.5 prior, so the route
 * table expresses a preference it never measured. This catches the 8th live route
 * (`improvement_pipeline:candidate_to_action`, whose name does NOT contain its action) and it
 * catches whatever the next generator is without needing to know it.
 *
 * `collinear_duplicate` — fanout is NOT independence, and this is the class the first two
 * tests let through. Two memories retrieved for exactly the same decisions accumulate
 * numerically IDENTICAL records, so a ranker that reads both counts ONE piece of evidence
 * twice in one decision, in the same direction — the same harm `tautological_by_name` names,
 * reached by a different road and NOT caught by it, because neither id contains the other's
 * name. Measured on the live store 2026-12-06 (side1_20261206T094001Z): the only action
 * stratum that holds two memories is `report_status`, whose two records agree to all 16
 * significant figures (memories n=19.99913929042903 resolved=14.327603036879653 total=196;
 * routes n=6.731591374218749 total=8, same lastAt) because `creditMemoriesForDecision` folded
 * both from the same 196 decisions. I(memory ; outcome | action) over 1,926 live credited
 * triples is EXACTLY 0.000000 bits against a mean 0.000374 / max 0.005199 null over 5,000
 * action-stratified permutations, p = 1.0 — a channel with no capacity, in the one place the
 * table has a pair to compare. Today every live route is already refused as `single_action`,
 * so this test changes NO current verdict; it closes the hole that opens the moment a
 * collinear pair reaches fanout 2, which is the first thing a top-K retrieval would do.
 * Checked LAST, so a route refused for a broader reason keeps reporting that reason.
 *
 * `null` — the route is identifiable: the memory has been credited with >= 2 distinct actions
 * and its id does not name this one, so its outcome record carries information about WHICH
 * action to take. No live route reaches this today; that is the measurement, not a bug here.
 */
export type RouteNonIdentifiability = 'tautological_by_name' | 'single_action' | 'collinear_duplicate' | null;

/** The `${type}:` prefix memoryKey() puts on every id, so the structural test sees the belief path. */
function withoutTypePrefix(memoryId: string): string {
  const i = memoryId.indexOf(':');
  return i < 0 ? memoryId : memoryId.slice(i + 1);
}

/**
 * Structural half of the test, exact rather than a substring sniff: the memory id ends with
 * the action ON A `:` BOUNDARY. `belief:capability:reliability:action:run_gc` vs `run_gc`
 * is tautological; `belief:capability:reliability:action:run_gc` vs `check_resources` is not.
 *
 * 2026-12-07 (RX-0377): this compared only the FINAL segment, so an action that is itself
 * colon-separated could never match -- and every capability registry id is colon-separated
 * (`sybilExpandedPowers.ts` derives a tool name with `capName.replace(/:/g, "_")`, which is
 * only needed because the ids carry colons). The one consumer of rankToolsByMemoryCredit,
 * `organ_lookup`, ranks in exactly that namespace, so the tautology guard was structurally
 * blind wherever it could have mattered: measured on the deployed bytes, a memory id ending
 * `...:action:shell:exec` was NOT refused for the action `shell:exec`, while the no-colon
 * `run_gc` case was (positive control). Comparing any colon-delimited SUFFIX is a strict
 * superset of the old reading, so no verdict that used to fire stops firing.
 */
export function routeIsTautologicalByName(memoryId: string, action: string): boolean {
  const a = action.trim().toLowerCase();
  if (!a) return false;
  const id = withoutTypePrefix(memoryId).toLowerCase();
  return id === a || id.endsWith(`:${a}`);
}

/** Distinct actions this memory has ever been credited with, read off the persisted route keys. */
export function memoryActionFanout(memoryId: string, s: MemoryCreditState = loadState()): number {
  const prefix = `${memoryId}\u0000`;
  const actions = new Set<string>();
  for (const k of Object.keys(s.routes ?? {})) {
    if (k.startsWith(prefix)) actions.add(k.slice(prefix.length));
  }
  return actions.size;
}

/**
 * Another memory whose evidence is THE SAME evidence: identical credited action set, and a
 * route record for `action` identical to this one's. Exact equality on the folded doubles is
 * the right test and not a fragile one — `foldOutcome` is deterministic, so two memories folded
 * from the same decision sequence produce the same bits, and any divergence at all means at
 * least one decision was not shared. `total` is compared too, so two memories that merely
 * happen to agree on the discounted pair are not called duplicates.
 */
export function collinearPartner(memoryId: string, action: string, s: MemoryCreditState = loadState()): string | null {
  const routes = s.routes ?? {};
  const mine = routes[`${memoryId}\u0000${action}`];
  if (!mine) return null;
  const actionsOf = (m: string): string[] => {
    const prefix = `${m}\u0000`;
    return Object.keys(routes).filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)).sort();
  };
  const myActions = actionsOf(memoryId).join('\u0001');
  const others = new Set<string>();
  for (const k of Object.keys(routes)) {
    const i = k.indexOf('\u0000');
    if (i > 0) others.add(k.slice(0, i));
  }
  for (const other of others) {
    if (other === memoryId) continue;
    const theirs = routes[`${other}\u0000${action}`];
    if (!theirs) continue;
    if (theirs.n !== mine.n || theirs.resolved !== mine.resolved || theirs.total !== mine.total) continue;
    if (actionsOf(other).join('\u0001') !== myActions) continue;
    return other;
  }
  return null;
}

/** Both halves, in the order a reader should hear them: the named cause first, then the measured one. */
export function routeNonIdentifiability(memoryId: string, action: string, s: MemoryCreditState = loadState()): RouteNonIdentifiability {
  if (routeIsTautologicalByName(memoryId, action)) return 'tautological_by_name';
  if (memoryActionFanout(memoryId, s) < 2) return 'single_action';
  if (collinearPartner(memoryId, action, s)) return 'collinear_duplicate';
  return null;
}

export interface MemoryCreditDiscriminability {
  memories: number;
  routes: number;
  distinctActions: number;
  maxActionFanout: number;
  identifiableRoutes: number;
  tautologicalRoutes: number;
  singleActionRoutes: number;
  /** Routes with fanout >= 2 whose evidence is another memory's evidence. See `collinearPartner`. */
  collinearRoutes: number;
  /** FALSE means: nothing a later selection reads from this table can change which action it takes. */
  canDiscriminate: boolean;
}

/**
 * The reader this table has never had. RX-0356 measured the degeneracy by hand from a side
 * lane; this makes it a property the body can state about itself, so the next claim that
 * causal credit is working has to get past a number instead of past a sentence. It is a
 * census of the STORE, not of a decision: `canDiscriminate: false` says the table cannot
 * matter yet, never that the mechanism is broken.
 */
export function memoryCreditDiscriminability(): MemoryCreditDiscriminability {
  const s = loadState();
  const routes = Object.keys(s.routes ?? {});
  const actions = new Set<string>();
  const fanout = new Map<string, Set<string>>();
  for (const k of routes) {
    const i = k.indexOf('\u0000');
    if (i < 0) continue;
    const mem = k.slice(0, i), act = k.slice(i + 1);
    actions.add(act);
    (fanout.get(mem) ?? fanout.set(mem, new Set()).get(mem)!).add(act);
  }
  let identifiable = 0, taut = 0, single = 0, collinear = 0;
  for (const k of routes) {
    const i = k.indexOf('\u0000');
    if (i < 0) continue;
    const mem = k.slice(0, i), act = k.slice(i + 1);
    const why = routeNonIdentifiability(mem, act, s);
    if (why === 'tautological_by_name') taut++;
    else if (why === 'single_action') single++;
    else if (why === 'collinear_duplicate') collinear++;
    else identifiable++;
  }
  return {
    memories: Object.keys(s.memories).length,
    routes: routes.length,
    distinctActions: actions.size,
    maxActionFanout: Math.max(0, ...[...fanout.values()].map((v) => v.size)),
    identifiableRoutes: identifiable,
    tautologicalRoutes: taut,
    singleActionRoutes: single,
    collinearRoutes: collinear,
    canDiscriminate: identifiable > 0,
  };
}

export interface MemoryRankedTool<T> { candidate: T; credit: number; evidenceN: number; evidenceRefused?: RouteNonIdentifiability[] }

export interface SituationRankedAction<T> extends MemoryRankedTool<T> {}

/**
 * Rank autonomy candidates whose situation is carried by the candidate itself.
 * The generic tool ranker takes one situation for a whole list, which is correct
 * for organ lookup but cannot represent one autonomy cycle containing repair,
 * research and optimisation observations.  Base score remains primary; learned
 * credit can only decide an exact tie, preserving the incumbent risk/confidence
 * policy while finally giving the situation routes a production consumer.
 */
export function rankActionsBySituationCredit<
  T extends { capability: string; score: number; situationKey: string }
>(candidates: readonly T[]): SituationRankedAction<T>[] {
  return candidates.map((candidate) => {
    const ranked = rankToolsByMemoryCredit([candidate], [], candidate.situationKey)[0];
    return ranked;
  }).sort((a, b) => b.candidate.score - a.candidate.score || b.credit - a.credit);
}

/**
 * Tie-break semantically equivalent tool candidates with persisted, outcome-bound route credit.
 * Lexical relevance remains primary: credit cannot promote a worse semantic match.
 *
 * ROUTES THAT CANNOT DISCRIMINATE ARE REFUSED, NOT WEIGHTED (2026-12-06). See
 * `routeNonIdentifiability`. Today that refuses every route on the live store, so this
 * function returns the 0.5 prior for every candidate and changes no decision — which is the
 * honest state of the evidence and is why `evidenceRefused` is reported rather than swallowed.
 */
export function rankToolsByMemoryCredit<T extends { capability: string; score: number }>(
  candidates: readonly T[],
  memories: readonly MemoryUseRef[],
  situationKey?: string,
): MemoryRankedTool<T>[] {
  const s = loadState();
  // The situation is consulted as one more retrieved memory, LAST, so a caller that passes
  // none gets byte-identical behaviour to before this parameter existed.
  const sk = situationKey ? situationMemoryKey(situationKey) : null;
  const consulted: string[] = memories.map(memoryKey);
  if (sk && !consulted.includes(sk)) consulted.push(sk);
  return candidates.map((candidate) => {
    const observed: Array<{ p: number; n: number }> = [];
    const evidenceRefused: RouteNonIdentifiability[] = [];
    for (const id of consulted) {
      const v = expectedMemoryToolResolution(id, candidate.capability);
      if (!(v.n > 0)) continue;
      // A route that cannot discriminate is REFUSED here rather than down-weighted: a weight
      // still lets one piece of evidence vote twice, only more quietly.
      const why = routeNonIdentifiability(id, candidate.capability, s);
      if (why) { evidenceRefused.push(why); continue; }
      observed.push(v);
    }
    const evidenceN = observed.reduce((sum, v) => sum + v.n, 0);
    const credit = evidenceN > 0
      ? observed.reduce((sum, v) => sum + v.p * v.n, 0) / evidenceN
      : 0.5;
    return { candidate, credit, evidenceN, ...(evidenceRefused.length ? { evidenceRefused } : {}) };
  }).sort((a, b) => b.candidate.score - a.candidate.score || b.credit - a.credit);
}

/** Test hook: drop the in-process copy so the next call re-reads the file. */
export function __resetMemoryCreditForTest(): void { state = null; stateFrom = null; stateStamp = null; }
