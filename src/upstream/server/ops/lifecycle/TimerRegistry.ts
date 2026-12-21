/**
 * TimerRegistry — central setInterval / setTimeout and signal-handler fan-in.
 *
 * Motivation (FORENSICS.md §3 F3.2, F3.3):
 *   - 148 `setInterval` sites vs 87 `clearInterval` — 61 unpaired timers
 *     across the codebase that leak when the Node event loop tries to
 *     drain on SIGTERM. These are a primary contributor to the "why
 *     doesn't ase-node shut down cleanly in <10s?" harness observation.
 *   - 26 scattered signal-handler registrations (`process.on('SIGTERM')`)
 *     fight each other: last-registered-wins for some listeners, others
 *     never get a chance to run cleanup because an earlier listener calls
 *     `process.exit()` synchronously.
 *
 * Design:
 *   - Every `setInterval` / `setTimeout` in the codebase should go through
 *     `TimerRegistry.setInterval(name, handler, ms, opts?)`.
 *   - Registry tags each timer with a *subsystem* + *name* and stores the
 *     raw handle + an `unref()`-aware flag.
 *   - ONE process-wide SIGINT / SIGTERM / SIGHUP handler is installed on
 *     first registry use. On signal, the registry:
 *       1. Sets `shuttingDown = true`
 *       2. Calls `clearInterval` / `clearTimeout` on all registered handles
 *       3. Runs any registered async `onShutdown` hooks with a wall-clock
 *          deadline (default 5s)
 *       4. Emits an OMEGA event `lifecycle.shutdown.complete` (if bus
 *          provided) and resolves.
 *   - Replaces ad-hoc `process.on('SIGTERM', ...)` calls — those should
 *     call `TimerRegistry.onShutdown(name, handler)` instead.
 *
 * Additive, opt-in:
 *   - Existing timers are NOT migrated in this PR. Ship the registry +
 *     migrate one pilot subsystem (SAIN heartbeat ticker — see end of
 *     file) so the pattern is demonstrated with a real call site.
 *
 * Not a scheduler. Not a cron. Not a priority queue. Just accountancy
 * for timers + signals so they don't leak and don't race each other on
 * shutdown.
 *
 * 2026-09-26 — HALT CLASS. Measured that day with
 * scripts/ops/control_loop_closure.mjs: `selfHalt` declares a system-wide scope
 * in its own header ("halt is instant and unconditional", Sybil ruling
 * pa_1785639615172_jyxx3e) and its entire body is pause() + pauseHeavy(24h).
 * `isPaused()` was consulted by exactly ONE module in the estate
 * (brainAutopilotAdapter), while 163 modules register recurring work here and 40
 * of the interval-driven ones call an LLM. This registry owns 248 of 280
 * setInterval call sites, so it is the only place a halt can reach the
 * population in one move rather than in 163 patches.
 *
 * THE DEFAULT IS DELIBERATELY NOT 'acting', and this is the safety argument
 * rather than caution: autopilotRuntimeControls HYDRATES FAIL-CLOSED TO PAUSED
 * when its state file is torn or unreadable. If halt-awareness were the default,
 * one bad JSON write would silence every recurring loop in the process,
 * including the ones that produce the evidence needed to notice. So a timer is
 * unaffected unless its own call site declares `haltClass: 'acting'`, and the
 * gate itself is fail-open: an unwired gate never skips.
 */

type TimerKind = 'interval' | 'timeout';

interface TimerEntry {
  kind: TimerKind;
  subsystem: string;
  name: string;
  handle: NodeJS.Timeout;
  createdAt: number;
  unref: boolean;
  // 2026-05-15 (M-17 R10 — selfWatchdogDaemon D2 silent-timer detector):
  // track interval + last-fired so the watchdog can spot timers that
  // should have run but didn't. Both fields are populated for intervals;
  // for one-shot timeouts intervalMs is the original delay and
  // lastFiredAt is set when the handler actually runs (or 0 if never).
  intervalMs: number;
  lastFiredAt: number;
  // 2026-09-27: true when lastFiredAt was carried over from an immediately
  // preceding entry of the same subsystem/name (see REREGISTER_INHERIT_WINDOW_MS).
  // Exposed so the surface cannot mislead in the OTHER direction: a reader can
  // tell a fire this entry observed from one its predecessor observed.
  lastFiredAtInherited: boolean;
  // 2026-09-26 halt-class accounting. skippedTicks is process-lifetime only;
  // durability across a restart is NOT paid and is recorded as such.
  haltClass: HaltClass;
  haltExemptReason?: string;
  skippedTicks: number;
  lastSkipAt: number;
}

interface ShutdownHook {
  subsystem: string;
  name: string;
  handler: () => void | Promise<unknown>;
  timeoutMs: number;
}

/**
 * One registered timer as `list()` reports it.
 *
 * 2026-09-26: the four halt fields were added because they existed on the
 * private entry and on no row anyone could read. `stats()` counts halt classes
 * in aggregate, so a reader could learn that N timers are 'acting' and never
 * learn WHICH — and a 'vital' exemption is required to carry a written reason
 * precisely so the reason can be read back, which nothing could do.
 * Additive only: every field the previous shape had is unchanged.
 */
export interface TimerRegistryRow {
  id: symbol;
  kind: TimerKind;
  subsystem: string;
  name: string;
  intervalMs: number;
  createdAt: number;
  lastFiredAt: number;
  lastFiredAtInherited: boolean;
  unref: boolean;
  haltClass: HaltClass;
  haltExemptReason?: string;
  skippedTicks: number;
  lastSkipAt: number;
}

export interface TimerRegistryStats {
  timers: number;
  byKind: Record<TimerKind, number>;
  bySubsystem: Record<string, number>;
  shutdownHooks: number;
  shuttingDown: boolean;
  /** How many registered timers declare each halt class. */
  byHaltClass: Record<HaltClass, number>;
  /** True once a halt gate has been wired; false means no timer can ever skip. */
  haltGateWired: boolean;
  /** Total ticks withheld because the gate said halted, this process lifetime. */
  skippedTicks: number;
}

/**
 * What a halt means for this timer.
 *  'observing' (default) unaffected - measurement and reporting must survive a
 *              halt, otherwise the halt destroys the evidence for itself.
 *  'acting'    autonomous work; skipped while halted, and the skip is counted.
 *  'vital'     explicitly exempt despite acting. Requires `haltExemptReason`, so
 *              the exemption is a written claim rather than a silent default.
 */
export type HaltClass = 'observing' | 'acting' | 'vital';

export interface SetTimerOpts {
  /**
   * If true, the timer is unref()'d so it never holds the Node event
   * loop open by itself. Defaults to false (matches setInterval default).
   */
  unref?: boolean;
  /** See HaltClass. Omitted means 'observing' - a halt does not reach it. */
  haltClass?: HaltClass;
  /** Mandatory when haltClass is 'vital'; an unexplained exemption is refused. */
  haltExemptReason?: string;
}

export interface ShutdownHookOpts {
  /** Max ms to wait for this hook to resolve. Default 5000. */
  timeoutMs?: number;
}

type SignalName = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
const HANDLED_SIGNALS: readonly SignalName[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * How close a re-registration must be to the clear it follows for the new entry
 * to inherit the old entry's lastFiredAt. A self-rescheduling handler re-registers
 * in the same synchronous block (microseconds); 2s is generous enough to survive an
 * `await` between the two and far too short to catch a deliberate stop/start.
 */
const REREGISTER_INHERIT_WINDOW_MS = 2_000;
/** Bound on the identity->last-fire memo; names can be generated, so cap it. */
const MAX_LAST_FIRED_MEMO = 512;

class TimerRegistryImpl {
  private readonly timers = new Map<symbol, TimerEntry>();
  /**
   * 2026-09-27 — MEASURED, on the running process, not inferred.
   *
   * lastFiredAt is keyed to a Symbol, and a SELF-RESCHEDULING handler destroys
   * its own entry on every fire: dreamScheduler's `tick` calls
   * `clear(dreamIntervalId)` and then re-registers, so the entry that recorded
   * the fire is deleted microseconds after recording it and replaced by a virgin
   * one at lastFiredAt=0. The field is therefore UNCONDITIONALLY null for that
   * shape — not "never ran", not "never succeeded", but structurally incapable of
   * reading anything else, from any observer, at any time, forever.
   *
   * It was read three times across 738s of uptime and reported null every time,
   * and the loop was alive: the live registry carried a row named
   * `dream-tick-affect-rebound`, a name ONLY `tick` registers, and carried NO row
   * named `dream-tick`, the name boot registers. The re-registration was the
   * proof, and it was sitting in the same JSON as the field denying it.
   *
   * (Historical as of later the same day: dreamScheduler now registers ONE name,
   * because the rename cost it the first interval's carry. The measurement above
   * is kept verbatim as the record of how this was found; do not read the two
   * names as current.)
   *
   * Worse, `selfWatchdogDaemon.detectSilentTimer` skips `lastFiredAt === 0` to
   * avoid flagging a fresh boot — so the one loop shape whose chain dies
   * permanently if the handler throws before re-registering was PERMANENTLY
   * EXEMPT from the detector built to catch dead loops.
   *
   * So identity, for this field, is subsystem/name and not the Symbol. This memo
   * carries the last observed fire across a clear→re-register of the same
   * identity. Bounded window, because a deliberate stop-then-start-hours-later
   * must NOT inherit a stale fire and read as starved.
   */
  private readonly lastFiredMemo = new Map<string, { lastFiredAt: number; clearedAt: number }>();
  private readonly shutdownHooks: ShutdownHook[] = [];
  private shuttingDown = false;
  private signalsInstalled = false;
  private readonly signalHandlers = new Map<SignalName, () => void>();
  private shutdownPromise: Promise<void> | null = null;
  /**
   * Injected rather than imported: this module has ZERO imports by design (it is
   * the lifecycle leaf every subsystem depends on) and importing
   * autopilotRuntimeControls here would invert that. autopilotRuntimeControls
   * wires itself on load, and selfHalt cannot set a pause without loading it, so
   * the gate is present whenever a halt is reachable.
   */
  private haltGate: (() => boolean) | null = null;
  private haltGateUnwiredWarned = false;

  /** Wire the predicate that answers "is the system halted right now?". */
  setHaltGate(gate: (() => boolean) | null): void {
    this.haltGate = gate;
  }

  /**
   * FAIL-OPEN, and on purpose (ledger item 3: a readiness gate fails open, a
   * prediction fails closed). An unwired or throwing gate must never silence
   * autonomous work, because the failure mode of a stuck-closed halt is a system
   * that stays down with nothing able to tell it that it may work again.
   */
  private isHalted(): boolean {
    if (!this.haltGate) {
      if (!this.haltGateUnwiredWarned) {
        this.haltGateUnwiredWarned = true;
        console.warn('[TimerRegistry] halt gate not wired — acting timers will NOT be withheld by a halt');
      }
      return false;
    }
    try {
      return this.haltGate() === true;
    } catch (e) {
      console.warn(`[TimerRegistry] halt gate threw (${e instanceof Error ? e.message : String(e)}) — treating as not halted`);
      return false;
    }
  }

  setInterval(
    subsystem: string,
    name: string,
    handler: () => void | Promise<unknown>,
    ms: number,
    opts: SetTimerOpts = {},
  ): symbol {
    return this.register('interval', subsystem, name, handler, ms, opts);
  }

  setTimeout(
    subsystem: string,
    name: string,
    handler: () => void | Promise<unknown>,
    ms: number,
    opts: SetTimerOpts = {},
  ): symbol {
    return this.register('timeout', subsystem, name, handler, ms, opts);
  }

  /** Clear a single timer by the id returned from setInterval/setTimeout. */
  clear(id: symbol): boolean {
    const entry = this.timers.get(id);
    if (!entry) return false;
    if (entry.kind === 'interval') {
      clearInterval(entry.handle);
    } else {
      clearTimeout(entry.handle);
    }
    // Carry the observed fire across the delete, keyed by IDENTITY rather than by
    // Symbol, so a self-rescheduling handler does not erase its own evidence.
    // Only a real fire is memoised — a never-fired entry has nothing to carry.
    if (entry.lastFiredAt > 0) {
      const key = `${entry.subsystem}/${entry.name}`;
      if (!this.lastFiredMemo.has(key) && this.lastFiredMemo.size >= MAX_LAST_FIRED_MEMO) {
        // Names can be generated (`auto-1`, `auto-2`, ...), so the key space is not
        // statically bounded. Drop the oldest insertion rather than grow without limit.
        const oldest = this.lastFiredMemo.keys().next();
        if (!oldest.done) this.lastFiredMemo.delete(oldest.value);
      }
      this.lastFiredMemo.set(key, { lastFiredAt: entry.lastFiredAt, clearedAt: Date.now() });
    }
    this.timers.delete(id);
    return true;
  }

  /**
   * Register an async shutdown hook. Called on SIGINT/SIGTERM/SIGHUP, in
   * registration order, each with its own deadline. Hook exceptions are
   * caught and logged to stderr but do not block other hooks.
   */
  onShutdown(
    subsystem: string,
    name: string,
    handler: () => void | Promise<unknown>,
    opts: ShutdownHookOpts = {},
  ): void {
    this.ensureSignalsInstalled();
    this.shutdownHooks.push({
      subsystem,
      name,
      handler,
      timeoutMs: opts.timeoutMs ?? 5000,
    });
  }

  stats(): TimerRegistryStats {
    const byKind: Record<TimerKind, number> = { interval: 0, timeout: 0 };
    const bySubsystem: Record<string, number> = {};
    const byHaltClass: Record<HaltClass, number> = { observing: 0, acting: 0, vital: 0 };
    let skippedTicks = 0;
    for (const t of this.timers.values()) {
      byKind[t.kind] += 1;
      bySubsystem[t.subsystem] = (bySubsystem[t.subsystem] ?? 0) + 1;
      byHaltClass[t.haltClass] += 1;
      skippedTicks += t.skippedTicks;
    }
    return {
      timers: this.timers.size,
      byKind,
      bySubsystem,
      shutdownHooks: this.shutdownHooks.length,
      shuttingDown: this.shuttingDown,
      byHaltClass,
      haltGateWired: this.haltGate !== null,
      skippedTicks,
    };
  }

  /**
   * Programmatic shutdown. Clears every timer, runs every hook.
   * Idempotent: concurrent calls return the same Promise.
   */
  shutdown(reason: string = 'programmatic'): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    this.shutdownPromise = this.doShutdown(reason);
    return this.shutdownPromise;
  }

  /** For tests only. Forgets all state without running hooks. */
  _resetForTests(): void {
    for (const entry of this.timers.values()) {
      if (entry.kind === 'interval') clearInterval(entry.handle);
      else clearTimeout(entry.handle);
    }
    this.timers.clear();
    this.shutdownHooks.length = 0;
    this.shuttingDown = false;
    this.shutdownPromise = null;
    this.haltGate = null;
    this.haltGateUnwiredWarned = false;
    if (this.signalsInstalled) {
      for (const [sig, handler] of this.signalHandlers) {
        process.removeListener(sig, handler);
      }
      this.signalHandlers.clear();
      this.signalsInstalled = false;
    }
  }

  private register(
    kind: TimerKind,
    subsystem: string,
    name: string,
    handler: () => void | Promise<unknown>,
    ms: number,
    opts: SetTimerOpts,
  ): symbol {
    if (this.shuttingDown) {
      // Refuse to create new work during shutdown. Returning a bogus id
      // keeps the call site's code-shape identical while the timer is a
      // no-op.
      return Symbol(`${subsystem}/${name}/shutdown-refused`);
    }
    // Install signal handlers on FIRST registry use, whether that's a
    // timer or an onShutdown hook. A subsystem that only registers
    // intervals (common heartbeat shape) still needs SIGTERM to clear
    // them — otherwise the "61 unpaired timers" leak this registry
    // exists to fix would survive right through the shutdown path.
    this.ensureSignalsInstalled();
    const haltClass: HaltClass = opts.haltClass ?? 'observing';
    if (haltClass === 'vital' && !opts.haltExemptReason?.trim()) {
      throw new Error(`TimerRegistry: ${subsystem}/${name} declared haltClass 'vital' without haltExemptReason — an unexplained halt exemption is refused`);
    }
    const id = Symbol(`${subsystem}/${name}`);
    // Self-clean setTimeout entries after fire, so stats() does not
    // report phantom timers and long-running processes don't slowly
    // accumulate stale Map entries. Intervals are kept until explicitly
    // cleared or until shutdown.
    // Wrap handler to update lastFiredAt on every fire; for one-shot
    // timeouts also self-clean the entry. Watchdog D2 reads lastFiredAt
    // to spot intervals that have gone silent (handler hung / unhandled
    // rejection killed the chain / etc.).
    // A withheld tick is COUNTED, not merely skipped: an unrecorded skip is the
    // shape where a system is quietly doing nothing and nothing says so.
    const withheld = (): boolean => {
      const entry = this.timers.get(id);
      if (!entry || entry.haltClass !== 'acting') return false;
      if (!this.isHalted()) return false;
      entry.skippedTicks += 1;
      entry.lastSkipAt = Date.now();
      if (entry.skippedTicks === 1) {
        console.warn(`[TimerRegistry] halt withheld ${subsystem}/${name} (haltClass=acting)`);
      }
      return true;
    };
    const wrappedHandler =
      kind === 'timeout'
        ? () => {
            // A one-shot withheld by a halt is DROPPED, not deferred: keeping the
            // entry alive would make stats() report a timer that will never fire.
            if (withheld()) { this.timers.delete(id); return; }
            const entry = this.timers.get(id);
            if (entry) entry.lastFiredAt = Date.now();
            this.timers.delete(id);
            handler();
          }
        : () => {
            if (withheld()) return;
            const entry = this.timers.get(id);
            if (entry) entry.lastFiredAt = Date.now();
            handler();
          };
    // A re-registration of the same identity within the window inherits the fire
    // its predecessor observed. Outside the window this is a genuine fresh start
    // and must read 0, or a stop/start hours apart would look instantly starved.
    const memo = this.lastFiredMemo.get(`${subsystem}/${name}`);
    const inherited: { lastFiredAt: number; lastFiredAtInherited: boolean } =
      memo && Date.now() - memo.clearedAt <= REREGISTER_INHERIT_WINDOW_MS
        ? { lastFiredAt: memo.lastFiredAt, lastFiredAtInherited: true }
        : { lastFiredAt: 0, lastFiredAtInherited: false };
    const raw =
      kind === 'interval'
        ? setInterval(wrappedHandler, ms)
        : setTimeout(wrappedHandler, ms);
    if (opts.unref) raw.unref();
    this.timers.set(id, {
      kind,
      subsystem,
      name,
      handle: raw,
      createdAt: Date.now(),
      unref: !!opts.unref,
      intervalMs: ms,
      ...inherited,
      haltClass,
      haltExemptReason: opts.haltExemptReason,
      skippedTicks: 0,
      lastSkipAt: 0,
    });
    return id;
  }

  /**
   * 2026-05-15 (M-17 R10): per-timer rows for selfWatchdogDaemon's
   * silent-timer detector. Returns a snapshot — modifying the array
   * doesn't affect the registry.
   */
  list(): TimerRegistryRow[] {
    const out: TimerRegistryRow[] = [];
    for (const [id, t] of this.timers.entries()) {
      out.push({
        id,
        kind: t.kind,
        subsystem: t.subsystem,
        name: t.name,
        intervalMs: t.intervalMs,
        createdAt: t.createdAt,
        lastFiredAt: t.lastFiredAt,
        lastFiredAtInherited: t.lastFiredAtInherited,
        unref: t.unref,
        haltClass: t.haltClass,
        haltExemptReason: t.haltExemptReason,
        skippedTicks: t.skippedTicks,
        lastSkipAt: t.lastSkipAt,
      });
    }
    return out;
  }

  private ensureSignalsInstalled(): void {
    if (this.signalsInstalled) return;
    this.signalsInstalled = true;
    for (const sig of HANDLED_SIGNALS) {
      const h = () => {
        void this.shutdown(`signal:${sig}`);
      };
      this.signalHandlers.set(sig, h);
      process.on(sig, h);
    }
  }

  private async doShutdown(reason: string): Promise<void> {
    // 1. Clear every tracked timer.
    const timersCleared = this.timers.size;
    for (const entry of this.timers.values()) {
      try {
        if (entry.kind === 'interval') clearInterval(entry.handle);
        else clearTimeout(entry.handle);
      } catch {
        // Continue — we want the rest cleared even if one throws.
      }
    }
    this.timers.clear();

    // 2. Run shutdown hooks in registration order, each with its own deadline.
    const hookResults: Array<{ name: string; ok: boolean; error?: string; durationMs: number }> = [];
    for (const hook of this.shutdownHooks) {
      const start = Date.now();
      try {
        await Promise.race([
          Promise.resolve(hook.handler()),
          new Promise<void>((_, reject) =>
            setTimeout(
              () => reject(new Error(`shutdown-hook timeout after ${hook.timeoutMs}ms`)),
              hook.timeoutMs,
            ).unref(),
          ),
        ]);
        hookResults.push({
          name: `${hook.subsystem}/${hook.name}`,
          ok: true,
          durationMs: Date.now() - start,
        });
      } catch (err) {
        hookResults.push({
          name: `${hook.subsystem}/${hook.name}`,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - start,
        });
      }
    }

    // 3. Print a one-line summary to stderr so the tail of the harness log
    //    shows exactly what ran and what didn't. Intentionally does NOT
    //    write to Omega here — callers wire that up via an onShutdown hook
    //    if they want it, so TimerRegistry has no dep on OmegaEventBus.
    const okCount = hookResults.filter((r) => r.ok).length;
    const failCount = hookResults.length - okCount;
    process.stderr.write(
      `[TimerRegistry] shutdown reason=${reason} timers_cleared=${timersCleared} ` +
        `hooks_ok=${okCount} hooks_fail=${failCount}\n`,
    );
    if (failCount > 0) {
      for (const r of hookResults.filter((r) => !r.ok)) {
        process.stderr.write(`[TimerRegistry] hook_failed ${r.name}: ${r.error}\n`);
      }
    }
  }
}

// Singleton. There's one process; there's one registry. Exporting the
// class is intentional only for tests / typing.
export const TimerRegistry = new TimerRegistryImpl();
export type { TimerRegistryImpl };

/**
 * Convenience wrapper for the most common call pattern — a subsystem
 * heartbeat. Returns a handle you can pass to `TimerRegistry.clear(id)`.
 *
 * Example:
 *   const id = registerHeartbeat('sain', 'diag-tick', () => diag.tick(), 30_000);
 */
export function registerHeartbeat(
  subsystem: string,
  name: string,
  handler: () => void | Promise<unknown>,
  intervalMs: number,
  opts: SetTimerOpts = {},
): symbol {
  return TimerRegistry.setInterval(subsystem, name, handler, intervalMs, opts);
}
