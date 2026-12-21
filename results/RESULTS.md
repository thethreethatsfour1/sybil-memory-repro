# Results (generated)

Every number below is produced by `analysis/render.mjs` from the scored raw rows in this directory.
Nothing here is typed by hand. Rows files and their SHA-256 are listed in `SHA256SUMS.txt`.

## Reproduction checks

| check | expected | observed | result |
|---|---|---|---|
| E2 decision trace == the published private-engine trace (expected/) | 1a0529e041a79cb7 | 1a0529e041a79cb7 | **PASS** |
| E2 rows differing from the published private-engine rows | 0 | 0 | **PASS** |
| E2 final on-disk gate state == the published private-engine state (8 dirs) | 8/8 | 8/8 | **PASS** |
| E2b decision trace == the published private-engine trace (expected/) | efa53b246d95e3b6 | efa53b246d95e3b6 | **PASS** |
| E3 decision trace == the published private-engine trace (expected/) | 77bae08edb9529bc | 77bae08edb9529bc | **PASS** |
| E3 rows differing from the published private-engine rows | 0 | 0 | **PASS** |
| E2 failed attempts, NO_LEARNING | 48 | 48 | **PASS** |
| E2 failed attempts, BOTH_PERSISTENT | 8 | 8 | **PASS** |
| E2 failed attempts, RESTART_NAIVE (belief kept, gate state lost) | 48 | 48 | **PASS** |
| E2 HEALTHY_STALE_MEMORY failed / missed | 0 / 0 | 0 / 0 | **PASS** |
| E2 processes: distinct pids, non-zero exits | 504, 0 | 504, 0 | **PASS** |
| E2b futility gate alone: slowest recovery after a repair (bound: under one 6 h window) | <= 5 h | 3 h | **PASS** |
| E2b both gates (as deployed): slowest recovery after a repair (the 6 h bound does NOT hold) | 10 h | 10 h | **PASS** |
| E3 predictions held | 20/20 | 20/20 | **PASS** |
| E1 learned credit LOSES to exact retrieval (diff < 0, p < 0.001) | < 0 | -0.0957 (p 0.0000019) | **PASS** |
| E1 learned credit beats no memory (diff > 0, p < 0.001) | > 0 | 0.0785 (p 0.0000076) | **PASS** |
| E1 ablation is exact (memory withheld == no memory) | 0 | 0 | **PASS** |
| E1 fresh-process persistence | 160/160 | 160/160 | **PASS** |
| E1 rows (as deployed) == expected | 97cb2d85c28482ec | 97cb2d85c28482ec | **PASS** |
| E1 rows LASTAT == expected | 76aec41ae70973ca | 76aec41ae70973ca | **PASS** |
| E1 rows NOGUARD == expected | 13706ad0a0af80b2 | 13706ad0a0af80b2 | **PASS** |
| E1 rows DECAY == expected | 6a0825519633efa5 | 6a0825519633efa5 | **PASS** |
| E1 rows DECAY_NOGUARD == expected | 6011618d05dcf77b | 6011618d05dcf77b | **PASS** |

Overall: **PASS** (Node v24.13.0, linux-x64, 2026-12-21T10:41:41.287Z).

## E2: a learned action gate across 72 fresh processes

Schedule: broken h0-35, repaired h36-59, broken again h60-71 (HEALTHY_STALE_MEMORY: never broken). Learned beliefs before the run: [["capability:reliability:action:trim_remote_working_set",0.125],["capability:reliability:action:report_status",0.875]]. 505 processes in total (1 learn + 7 arms × 72).

![E2 timelines](e2_timeline.svg)

| arm | what is different | attempts | failed | withheld while broken | ran OK | missed while working | first run after repair (h) | hours until re-suppressed | distinct pids | rc≠0 |
|---|---|---|---|---|---|---|---|---|---|---|
| NO_LEARNING | both gates off | 72 | **48** | 0 | 24 | 0 | 0 | not within 12 h | 72 | 0 |
| FUTILITY_ONLY | remembered-futility gate only | 32 | **8** | 40 | 24 | 0 | 0 | 1 | 72 | 0 |
| CALIBRATION_ONLY | calibration gate only | 44 | **24** | 24 | 20 | 4 | 4 | not within 12 h | 72 | 0 |
| BOTH_PERSISTENT | both gates, state persisted (as deployed) | 32 | **8** | 40 | 24 | 0 | 0 | 1 | 72 | 0 |
| RESTART_NAIVE | belief kept; gate control state lost at every restart | 72 | **48** | 0 | 24 | 0 | 0 | not within 12 h | 72 | 0 |
| MEMORY_ABLATED | learned records deleted; gates on, relearn online | 50 | **29** | 19 | 21 | 3 | 3 | not within 12 h | 72 | 0 |
| HEALTHY_STALE_MEMORY | memory says failing; action actually healthy | 72 | **0** | 0 | 72 | 0 | n/a | n/a | 72 | 0 |

<details><summary>Timelines as text (X = the action ran in that hour's process)</summary>

```
NO_LEARNING           XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
FUTILITY_ONLY         X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXX.....X.....
CALIBRATION_ONLY      XXXXXXXX.....X.....X......X......X......XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
BOTH_PERSISTENT       X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXX.....X.....
RESTART_NAIVE         XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
MEMORY_ABLATED        XXXXXXXXXXXXXX.....X.....X......X......XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
HEALTHY_STALE_MEMORY  XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```
</details>

Claims as measured: failed attempts NO_LEARNING 48 → BOTH_PERSISTENT 8; RESTART_NAIVE 48; HEALTHY_STALE_MEMORY failed 0, missed 0 of 72 runs.

Recovery 0 h after the repair at h36 is a coincidence of this schedule: h36 falls on a probe hour. E2b below moves the repair hour.

## E2b: repair-hour sweep (added after an independent re-run found an error in the first release)

The first release said recovery after a repair is bounded by one 6 h probe window. That holds for the futility gate alone: slowest recovery **3 h** over repair hours 36, 39, 42, 48, 54. It does **not** hold with both gates on, as deployed: slowest recovery **10 h**, and attempts up to **11 h** apart while broken. Once the calibration gate's scorecard reaches its minimum n = 10, a calibration hold declines the futility gate's probe without spending it. The two waiting periods then add in series: 6 h of futility withholding, then calibration's stretch of opportunities.

| repair hour | arm | first run after repair (h) | missed working hours | failed attempts before repair | longest gap between attempts while broken (h) | timeline |
|---|---|---|---|---|---|---|
| 36 | FUTILITY_ONLY | 0 | 0 | 6 | 6 | `X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 36 | CALIBRATION_ONLY | 4 | 4 | 12 | 7 | `XXXXXXXX.....X.....X......X......X......XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 36 | BOTH_PERSISTENT | 0 | 0 | 6 | 6 | `X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 39 | FUTILITY_ONLY | 3 | 3 | 7 | 6 | `X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 39 | CALIBRATION_ONLY | 1 | 1 | 12 | 7 | `XXXXXXXX.....X.....X......X......X......XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 39 | BOTH_PERSISTENT | 3 | 3 | 7 | 6 | `X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 42 | FUTILITY_ONLY | 0 | 0 | 7 | 6 | `X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 42 | CALIBRATION_ONLY | 5 | 5 | 13 | 7 | `XXXXXXXX.....X.....X......X......X......X......XXXXXXXXXXXXXXXXXXXXXXXXX` |
| 42 | BOTH_PERSISTENT | 0 | 0 | 7 | 6 | `X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX` |
| 48 | FUTILITY_ONLY | 0 | 0 | 8 | 6 | `X.....X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXXXXXXXX` |
| 48 | CALIBRATION_ONLY | 6 | 6 | 14 | 7 | `XXXXXXXX.....X.....X......X......X......X......X......XXXXXXXXXXXXXXXXXX` |
| 48 | BOTH_PERSISTENT | 5 | 5 | 8 | 6 | `X.....X.....X.....X.....X.....X.....X.....X..........XXXXXXXXXXXXXXXXXXX` |
| 54 | FUTILITY_ONLY | 0 | 0 | 9 | 6 | `X.....X.....X.....X.....X.....X.....X.....X.....X.....XXXXXXXXXXXXXXXXXX` |
| 54 | CALIBRATION_ONLY | 0 | 0 | 14 | 7 | `XXXXXXXX.....X.....X......X......X......X......X......XXXXXXXXXXXXXXXXXX` |
| 54 | BOTH_PERSISTENT | 10 | 10 | 9 | 11 | `X.....X.....X.....X.....X.....X.....X.....X..........X..........XXXXXXXX` |

## E3: one remembered failure, matched interventions in fresh processes

Verdict **PASS**: 20/20 predictions held.

Each arm's prediction is its name in the private protocol. This repository cannot prove the predictions were written before the run, and several are near-certain given the code. They are interventions that show WHICH stored record causes the withholding, not surprising forecasts.

Negative control: the three unrelated actions ran in every one of the 18 act cycles.

| arm | prediction tested | engine asked the executor to run the target (a decline counts as asked) | unrelated actions all ran | held |
|---|---|---|---|---|
| R1_learn_6_failures | six failures through the engine produce the reliability belief 1/8 | yes | (learn) | PASS |
| R2_fresh_first_encounter | a fresh process with the belief and no probe on record runs ONE probe, which fails and is persisted | yes | yes | PASS |
| R3_fresh_inside_window | the next fresh process withholds the action | no | yes | PASS |
| R4_fresh_inside_window_again | and the next | no | yes | PASS |
| M_PRESENT | matched copy, nothing changed: withheld | no | yes | PASS |
| M_ONE_ROW_WITHHELD | matched copy, the ONE belief row removed: the action runs | yes | yes | PASS |
| M_PRESENT_RULE_OFF | matched copy, the rule switched off: the action runs | yes | yes | PASS |
| M_PRESENT_PROBE_STATE_REMOVED | matched copy, the gate's probe record removed: one probe runs | yes | yes | PASS |
| M_PRESENT_PROBE_STATE_REMOVED_second | ...and the next process withholds again | no | yes | PASS |
| V1_REPAIRED_probe_succeeds | the action is repaired: the probe runs and succeeds | yes | yes | PASS |
| V2_REPAIRED_next_process_proceeds | next process: the door is open (a first-hand success outranks the stale belief) | yes | yes | PASS |
| V3_BROKEN_AGAIN_runs_and_fails | broken again: it runs once more and fails | yes | yes | PASS |
| V4_BROKEN_AGAIN_next_process_withholds | next process: suppressed again | no | yes | PASS |
| M_CONTROLS_INJECTED_020_AND_PIPELINE_0049 | look-alike rows (another action at 0.20, a non-action proxy at 0.049) stop nothing else; target still withheld | no | yes | PASS |
| N1_PROBE_DUE_EXECUTOR_DECLINES | the executor declines (nothing ran): the probe is NOT spent | yes, and it declined | yes | PASS |
| N2_DECLINE_AGAIN_still_probe_due | still due after a second decline | yes, and it declined | yes | PASS |
| N3_NEXT_PROCESS_RUNS_AND_FAILS_as_probe | next process runs the probe and it fails | yes | yes | PASS |
| N4_NEXT_PROCESS_withholds | then withheld | no | yes | PASS |
| N5_LEARN_6_DECLINES | six declines teach no reliability belief about the action | yes, and it declined | (learn) | PASS |
| N6_AFTER_6_DECLINES_fresh | so a fresh process runs it | yes, and it declined | yes | PASS |

## E1 (negative result): learned outcome credit vs. exact trajectory retrieval

Synthetic 2-tool bandit: 8 situations in 4 lexically near-duplicate pairs, best tool p=0.8, other p=0.3, 400 episodes, the best tool swaps at t=200 in about half the situations, 20 seeds with common random numbers, ε=0.1, retrieval k=8. Module: the verbatim `memoryCredit.ts`.

| arm | success (sd) | greedy picks best | before swap | after swap | after swap, swapped situations | guard refusals |
|---|---|---|---|---|---|---|
| ORACLE | 0.797 (0.024) | 1.000 | 1.000 | 1.000 | 1.000 | – |
| NOMEM | 0.543 (0.041) | 0.492 | 0.506 | 0.478 | 0.459 | – |
| RETR_EXACT | 0.717 (0.030) | 0.879 | 0.890 | 0.868 | 0.757 | – |
| RETR_LEXICAL | 0.698 (0.026) | 0.834 | 0.800 | 0.868 | 0.757 | – |
| CREDIT_GREEDY | 0.544 (0.045) | 0.492 | 0.506 | 0.478 | 0.459 | single_action 7840 |
| CREDIT | 0.622 (0.056) | 0.670 | 0.688 | 0.653 | 0.387 | single_action 2858, collinear_duplicate 584 |
| CREDIT_ABLATED | 0.543 (0.041) | 0.492 | 0.506 | 0.478 | 0.459 | – |
| CREDIT_NULL | 0.545 (0.054) | 0.491 | 0.493 | 0.489 | 0.544 | single_action 2858, collinear_duplicate 321 |

Paired exact sign-flip permutation tests over per-seed means (1,048,576 sign assignments):

| comparison | mean difference | two-sided p |
|---|---|---|
| CREDIT_vs_NOMEM_success | +0.0785 | 0.0000076 |
| CREDIT_vs_RETR_EXACT_success | -0.0957 | 0.0000019 |
| CREDIT_vs_RETR_LEXICAL_success | -0.0763 | 0.0000019 |
| CREDIT_vs_RETR_EXACT_greedyBest | -0.2086 | 0.0000019 |
| CREDIT_NULL_vs_NOMEM_success | +0.0015 | 0.91 |
| CREDIT_ABLATED_vs_NOMEM_success | +0.0000 | 1.0 |

Fresh-process persistence: 160/160 per-situation policies identical when a new process reloads each credit store (20 child processes).

### Diagnosed causes, each isolated by a one-change variant of the module (scratch copies; none is deployed)

| variant | change | CREDIT success | vs RETR_EXACT | p | before swap | after swap, swapped situations |
|---|---|---|---|---|---|---|
| (as deployed) | – | 0.622 | -0.0957 | 0.0000019 | 0.688 | 0.387 |
| LASTAT | collinear test also requires equal last-decision time | 0.622 | -0.0955 | 0.0000019 | 0.689 | 0.389 |
| NOGUARD | identifiability guard removed | 0.678 | -0.0391 | 0.0000095 | 0.913 | 0.320 |
| DECAY | sibling routes forget when a memory is credited | 0.632 | -0.0851 | 0.0000019 | 0.690 | 0.479 |
| DECAY_NOGUARD | both | 0.698 | -0.0197 | 0.00024 | 0.916 | 0.481 |

