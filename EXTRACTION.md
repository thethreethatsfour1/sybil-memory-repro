# What was extracted, what was removed, and why no removal can change a decision here

The deployed engine is `server/autonomy/autonomyEngine.ts` at private commit `558102dc5556`: 4,007 lines, and a
static plus dynamic import closure of 702 source files (14.1 MB) and 82 npm packages, measured by bundling it.
Those packages include mail, Docker, Postgres, Redis and HTTP clients. This capsule keeps:

- **verbatim**: the seven modules that make up the gates and the learned credit (`src/upstream/`, byte-identical,
  with git blob ids in [PROVENANCE.md](PROVENANCE.md));
- **extracted**: the decision path that calls them, in the same order and with the same persistence
  (`src/engine/`, line references to the private file in each header).

Each row below is one thing the extraction does differently from the private engine. "Cannot change a decision
here" means: in E1, E2 and E3 as published. Equivalence is measured on these inputs only (see
[equivalence/](equivalence/)), not proven in general.

## `processObservation` (private :2877-3290), in the order the doors are passed

| # | private engine | capsule | why it cannot change a decision in these experiments |
|---|---|---|---|
| 1 | derive the action from the observation text (`deriveActionWithBasis`) unless `resolvedAction` is given | always uses `resolvedAction` | every offered observation carries `resolvedAction`, exactly as the private harness passes it |
| 2 | stream-silence hold (`streamSilenceHoldsNoDecision`) | removed | it applies only to observations with a `stream` subject; none is offered |
| 3 | executor precondition (`consultActionPrecondition`) | kept: verbatim `actionPrecondition.ts`, plus the digest-cooldown read extracted from `outputSurfacer.ts` :513 | same rule and inputs; its log rows (`ranking_influence_log.jsonl`) are not written, and no gate reads them |
| 4 | remembered futility (`consultRememberedFutility`, `recordFutilityExecution`) | kept, line for line, calling verbatim `rememberedFutility.ts` | the extra outputs dropped are logs only: a time-bounded `ranking_influence_log.jsonl` row and `livingMemory.logDecisionInfluence`, which no gate reads |
| 5 | in-process cooldown with escalation release | cooldown kept (RAM only); escalation release removed | each process offers each action once, at one risk band; a fresh process starts with an empty cooldown map in both engines |
| 6 | scope via `resolveScope(category, action, risk)` (:1307), a policy table | fixed table for the four actions offered | the private function returns `autonomous` for all four: `equivalence/private_engine/scope_check.json` |
| 7 | decision rows, active state, task ledger | simplified decision rows only | none of these is read by a gate. The one store the gates *do* read from the decision log, the spine outcome rows, is reproduced exactly (row 13) |
| 8 | calibration hold | kept: verbatim `consultCalibration`, `noteCalibrationHold`, `calibrationGateMode` | the shadow-mode console line is dropped |
| 9 | budget gate, value scoring | kept: verbatim `canAfford`, `spend`, `expectedResolution`, `scoreAction` | none |
| 10 | partition policy (`decidePartition`, `dispatchPartition`): may run the act in a worker or fork, or cancel it | removed; the executor runs in-process | every partition decision in the private E2 run chose `main`, the in-process executor (940 of 940 rows: `equivalence/private_engine/partition_targets.json`). Cancel requires confidence < 0.2 on an irreversible act or ≥ 85 °C under load; neither occurs |
| 11 | post-condition judge (`autonomyConsequenceVerifier.ts`, `actionSpecRegistry.ts`, `postExecutionObserver.ts`) | extracted for the four actions: `report_status` has a contract (a new SENT digest row in the email proof log), the other three are UNMEASURED | identical verdicts: nothing sends email here, so `report_status` is always judged VERIFIED_FAILURE in both engines |
| 12 | `recordActionOutcome(action, learningStatus, tier)` | verbatim | none |
| 13 | spine commit: one durable entry, then an asynchronous fan-out to the outcome stores | `commitOutcome` queues the fan-out; `drainOutcomeFanOut` runs it | the private harness waits for the fan-out in `learn` mode (3 s) and exits without waiting in `act` mode, so only learn-phase acts reach `actuator_outcomes.jsonl` and the decision log's spine rows. Measured: 72 act-mode executions left `actuator_outcomes.jsonl` at its 12 learn-phase rows. The capsule drains in learn mode only. This matters: the verbatim `valueFunction.ts` rebuilds a missing scorecard from those rows, and with this model the rebuilt scorecards match the private engine byte for byte (`equivalence/private_engine/e2_final_state.json`, checked on every reproduction) |
| 14 | event-bus emit, castle breaker, awareness hooks | removed | not read by any gate |

## Belief store

| private engine | capsule | why it cannot change a decision here |
|---|---|---|
| `livingMemory` (5,811 lines: write-ahead log, snapshots, owner lock, evidence history, decay projection); `setReliabilityBelief` **overwrites** confidence with the measured value, clamped to [0, 1] (:2965) | `src/engine/beliefStore.ts`: a JSON array; the same overwrite and clamp | the only reader on the decision path, remembered futility, reads `proposition` and `confidence` and nothing else. The reader (`getBeliefData`, :93) is reproduced: same path, same lower-casing, same mtime cache, and an absent store gives null, not an empty map |
| spine consumers also write `autonomy:<category>:<action>` beliefs | not written | no gate reads them; the decision traces are identical without them |

## Reconciler (`reconcileCapabilityReliability`, private :2576-2725)

Kept as written: both input streams, the noise filter, the `unclassified`/`partial`/`timeout`/`blocked` exclusions,
the minimum n = 3, Laplace's rule, and the precedence where `ok` is tested before `fail`. That precedence means a
row whose actor said success and whose judge said VERIFIED_FAILURE counts as a success, which is why
`report_status` learns 0.875 while its verified scorecard says it never resolved. Its log row is shortened.

## Harness (`scripts/ops/memory_causal/harness.ts`) and runners

| private | capsule | effect |
|---|---|---|
| `act`, `learn`, `cycle` modes | `act`, `learn` | `cycle` drives the ranking path with the live belief store; it is private by construction and not part of these claims |
| learn: initialise `livingMemory`, import the spine, sleep 3 s, reconcile, flush | learn: drain the queued fan-out, reconcile, write beliefs | identical learn-phase output (beliefs 0.125 and 0.875, 12 outcome rows), compared |
| the stub's failure string names the real remote host | host name replaced by `<remote-host>` | no gate reads this text: the reconciler's noise filter sees `result` only when it is a string, and here it is an object |
| E2 runner in bash + Python | Node port (`experiments/e2_recovery_horizon.mjs`) | the private engine produced identical traces under both runners (`e2_rows.bash_runner.jsonl` vs `e2_rows.node_runner.jsonl`) |
| E3 runner `run_matched.sh` with `L_*` and `K_*` arms | `experiments/e3_causal_arms.mjs` without them | those arms read a copy of the private live belief store. Their result on 2026-12-07 was that live reliability for the target was 0.588, above the 0.15 line, so the gate correctly did not fire. That stays a private, DEPLOYED-tier observation |

## E1

`experiments/e1_credit_vs_retrieval.mjs` is the private script with three changes: the module path, the output
directory, and the TypeScript loader for its fresh child process. The worlds, arms, seeds and statistics are
unchanged. The four variants are re-expressed on the TypeScript source (`experiments/e1_variants.mjs`); the
private ones patched compiled JavaScript. Run inside the production container, the compiled deployed module gave
rows identical to the verbatim source here (`equivalence/private_engine/e1_rows.deployed_dist.jsonl`).
