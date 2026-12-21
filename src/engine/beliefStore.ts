/**
 * EXTRACTED belief store reader + reliability writer (NOT verbatim).
 *
 * Reader: `getBeliefData` / `getBeliefBoosts` from `server/autonomy/autonomyEngine.ts` :93-155 at private
 * commit 558102dc5556 — same path, same parse, same lower-cased proposition -> confidence map, same
 * mtime cache, same "absent store returns null (not an empty map)" behaviour.
 *
 * Writer: the private engine writes reliability beliefs through `livingMemory.setReliabilityBelief`
 * (`server/memory/livingMemory.ts` :2965, a 5,811-line module with a WAL, snapshots and an owner
 * lock). The ONE property the gate depends on is kept: the belief's confidence is OVERWRITTEN with the
 * measured value, clamped to [0, 1] (livingMemory.ts :2975, :2990). Everything else that module does
 * (WAL, evidence history, decay projection, other belief kinds) is not reproduced; the only reader of
 * beliefs on the decision path (remembered futility) reads `proposition` and `confidence` alone.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { promises as fsp } from "node:fs";
import { dirname, resolve } from "node:path";

export const beliefsPath = (): string => resolve(process.cwd(), "artifacts/living_memory/beliefs.json");

let lastMtime: number | null = null;
let lastData: Map<string, number> | null = null;

/** proposition (lower-cased) -> confidence; null when the store is absent or unreadable ("cannot see"), never {}. */
export async function getBeliefBoosts(): Promise<Map<string, number> | null> {
  try {
    const p = beliefsPath();
    const stats = await fsp.stat(p).catch(() => null);
    if (!stats) return lastData;
    if (lastMtime === stats.mtimeMs && lastData) return lastData;
    const beliefs = JSON.parse(await fsp.readFile(p, "utf-8")) as Array<{ confidence?: number; proposition?: string }>;
    const map = new Map<string, number>();
    for (const b of beliefs) if (b.proposition && typeof b.confidence === "number") map.set(b.proposition.toLowerCase(), b.confidence);
    lastMtime = stats.mtimeMs;
    lastData = map;
    return map;
  } catch {
    return lastData;
  }
}

export interface StoredBelief { id: string; proposition: string; confidence: number; source: string; lastValidated: string }

/** Overwrite (or create) each belief's confidence with the measured value; atomic replace of the file. */
export function setReliabilityBeliefs(updates: Array<{ proposition: string; reliability: number; source: string }>): void {
  const p = beliefsPath();
  let beliefs: StoredBelief[] = [];
  if (existsSync(p)) {
    try { const v = JSON.parse(readFileSync(p, "utf-8")); if (Array.isArray(v)) beliefs = v; } catch { /* unreadable: rebuilt below */ }
  }
  const now = new Date().toISOString();
  for (const u of updates) {
    const value = Math.max(0, Math.min(1, u.reliability));
    const existing = beliefs.find((b) => b.proposition === u.proposition);
    if (existing) { existing.confidence = value; existing.source = u.source; existing.lastValidated = now; }
    else beliefs.push({ id: `bel_${beliefs.length + 1}`, proposition: u.proposition, confidence: value, source: u.source, lastValidated: now });
  }
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(beliefs, null, 1));
  renameSync(tmp, p);
}
