/**
 * Unique temp path for atomic write-then-rename persistence.
 *
 * A fixed `${target}.tmp` shared by concurrent writers is a last-writer-wins /
 * torn-file race: writer A writes the tmp, writer B overwrites it, A renames
 * B's bytes (or renames a missing file → ENOENT). A per-call unique suffix
 * gives every writer its own tmp so the final rename is the only shared step.
 *
 * The suffix always ends in `.tmp` so existing "skip *.tmp" scanners keep
 * ignoring in-flight files.
 */
import { readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

let tmpCounter = 0;

export function uniqueTmpPath(target: string, suffix = '.tmp'): string {
  return `${target}.${process.pid}.${++tmpCounter}${suffix}`;
}

/** A temp sibling untouched for this long has no writer still filling it. */
export const UNIQUE_TMP_ORPHAN_MIN_AGE_MS = 15 * 60_000;
const OWN_PID_PRIOR_BOOT_MARGIN_MS = 5_000;

/**
 * Remove `${target}.<pid>.<n>${suffix}` siblings left by a writer that died
 * between write and rename (a deploy killed a 202 MB vectors.bin snapshot
 * mid-write on 2026-11-10; three such files held 259 MB on 2026-11-16).
 *
 * The rule is the file's own mtime, never pid liveness: container pids repeat
 * across boots and a host-side writer lives in another pid namespace, so a pid
 * that answers proves nothing about who wrote the file. mtime is the last
 * write, so an in-flight file is always young.
 *
 * A file carrying OUR pid is spared unless it was last written before this
 * process started: a living process's own leak is the writer's to clean up.
 *
 * Returns the paths removed. Never throws.
 */
export function reapUniqueTmpOrphans(
  target: string,
  minAgeMs: number = UNIQUE_TMP_ORPHAN_MIN_AGE_MS,
  suffix = '.tmp',
): string[] {
  const removed: string[] = [];
  const dir = dirname(target);
  const prefix = `${basename(target)}.`;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return removed;
  }
  const now = Date.now();
  const startedAt = now - process.uptime() * 1000;
  for (const entry of entries) {
    if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) continue;
    const m = /^(\d+)\.(\d+)$/.exec(entry.slice(prefix.length, entry.length - suffix.length));
    if (!m) continue;
    const full = join(dir, entry);
    try {
      const st = statSync(full);
      if (now - st.mtimeMs <= minAgeMs) continue;
      if (Number(m[1]) === process.pid && st.mtimeMs >= startedAt - OWN_PID_PRIOR_BOOT_MARGIN_MS) continue;
      unlinkSync(full);
      removed.push(full);
    } catch { /* raced away or unreadable: leave it */ }
  }
  return removed;
}
