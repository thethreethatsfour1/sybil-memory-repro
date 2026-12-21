# Equivalence: does the capsule decide what the deployed engine decides?

The capsule is an extraction (see [../EXTRACTION.md](../EXTRACTION.md)). So the question an outsider should ask
first is whether the extraction makes the same decisions as the real engine. On 2026-12-21 the publisher ran the
**full private engine** (`AutonomyEngine` at deployed commit `558102dc5556`, 702-file import closure, loaded by
tsx 4.21.0 on Node v24.13.0) through the same experiments, with the same stub actuator and the same inputs, and
compared the results with the capsule.

## What was compared, and the result

| comparison | units compared | result |
|---|---|---|
| E2, private engine with the **original bash runner** vs. the private engine with **this repo's Node runner** | 505 normalised decision rows | identical: the runner port is faithful |
| E2, private engine (Node runner) vs. **capsule** (Node runner) | 505 normalised decision rows | **identical** |
| E2 final on-disk gate state, private engine vs. capsule, for base plus all 7 arms: verb scorecards (`value_outcomes.json`: discounted n, resolved, totals, tiers, every `[p_before, outcome]` pair), probe records, reliability beliefs | 8 directories | **identical**. The private engine's state itself is published (`private_engine/e2_final_state.json`), and every `npm run reproduce` compares your run's final state with it |
| E2b (repair-hour sweep, added after the first release), private engine vs. capsule | 1,081 normalised decision rows | **identical**, including the slow recovery with both gates on. This sweep exercises a path E2 never did: the calibration hold declining a futility probe |
| E3, private engine vs. capsule (same Node runner) | 20 arms | **identical** |
| E1, the **deployed compiled module** run inside the production container vs. the **verbatim TypeScript source** run here | 160 rows, summary and all 6 tests | **identical**, after removing the scratch path and child pid |
| E1 on today's module vs. the December 7 receipts (an older commit) | every number in the published table, including all 4 variants | unchanged |

A "normalised decision row" is what `analysis/normalize.mjs` keeps. That is: the exit code; the list of actions
the executor was asked to run; the gate counters; and, per probe record, whole hours since the last execution,
whether it worked, the withheld count, the reliability at the probe, and whether a decision id was recorded. Learn
rows also keep the learned beliefs and the outcome-row count. Process ids, wall-clock times, random decision ids
and error prose are dropped.

The runs also checked three things the capsule does not reproduce itself:

- **Scope.** The private `resolveScope` returns `autonomous` for all four actions (`private_engine/scope_check.json`).
- **Partition policy.** All 940 partition rows the private engine wrote in the E2 scratch directories chose `main`,
  the in-process executor (`private_engine/partition_targets.json`). That is why omitting the policy is safe here.
- **Outcome fan-out.** The asynchronous outcome fan-out never completes in `act` mode: 72 act-mode executions left
  the outcome log at its 12 learn-phase rows. The capsule models this; see EXTRACTION.md row 13. Without it the
  RESTART_NAIVE scorecard differed on disk (n ≈ 5.3 rebuilt from the decision log in the engine, against n = 1 in
  the capsule), while the decisions were already identical. That difference was found by this comparison and
  fixed in the capsule before publication.

## Can the comparison fail? Mutation controls

`run_mutation_controls.mjs` copies the capsule, plants one defect, runs E2 and E3 on the copy and compares each
trace with the private engine's. The result is in `mutation_controls/mutation_controls.json`.

| planted defect | caught by E2 | caught by E3 |
|---|---|---|
| probe record kept in RAM only | yes | yes |
| probe window 5 h instead of 6 h | yes | no (E3 runs within minutes, so window length never matters) |
| raw proportion instead of Laplace | yes (stored reliability changes) | yes |
| an executor *decline* recorded as an execution | no (no E2 arm declines) | yes |

Each experiment is blind to a defect the other catches. That is the reason both are in the reproduction, and the
reason "the traces match" is reported per experiment, not as one verdict.

## What you can and cannot check

You **can** check:
- the verbatim files' git blob ids;
- that `npm run reproduce` turns the capsule into exactly the private engine's published rows (it compares them
  row by row and by digest);
- that the mutation controls fail as listed;
- every line of the extracted code against the private line ranges cited in its headers. Those ranges are
  verifiable only with access to the private repository.

You **cannot** re-run the private engine. Its rows are the publisher's measurement, published as raw files. Their
SHA-256 values are in [`SHA256SUMS.private_engine.txt`](SHA256SUMS.private_engine.txt). They were taken on
2026-12-21 between 09:32Z and 09:53Z, and published here unchanged: they contain no outcome text, only decisions
and gate state.
