# Independent re-runs of this repository, and what they changed

The checks below were run against the **public** repository after it was published, not against the
publisher's working copy. Each row says what was independent and what was not.

| when (UTC) | who / what | environment | commit | result |
|---|---|---|---|---|
| 2026-12-21 10:42 | **clean-room container**, same procedure, on the corrected release | same image (Node v24.24.0) | `624a095` = tag **v1.0.0** | **all 23 checks PASS** in 244 s; the 7 blob ids match; decision traces E2 `1a0529e0…`, E2b `efa53b24…`, E3 `77bae08e…` |
| 2026-12-21 10:12 | **clean-room container**: anonymous HTTPS clone, no credentials, no host files mounted except an output directory | `node:24-bookworm@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f` (Node v24.24.0, git 2.39.5), unprivileged user | `f3512160aa` (first release) | **all 19 checks PASS** in 105 s; all seven `src/upstream/` git blob ids equal the ones in PROVENANCE.md |
| 2026-12-21 10:15–10:31 | **blind agent lane**: a separate agent given only the public URL, told not to read the publisher's files. It recomputed the headline numbers from the raw rows with its own scripts, ran the invited falsification test, and probed claims the checks did not cover | anonymous clone, on the publisher's host | `f3512160aa` | reproduced 19/19 on Node 24.13 (101 s) and on Node 22.22 **with the network cut** (117 s); Node 20 refused cleanly (exit 2). Its own recomputation matched (48/8/48/0; E3 arm by arm; E1 numbers). The 5 h-window mutant **failed** 3 checks, as the README says it should. **It found the error corrected below** |
| 2026-12-21 10:11 | GitHub Actions (`.github/workflows/reproduce.yml`, Node 22 and 24) | GitHub-hosted runners | `f3512160aa` | **not run.** GitHub refused to start the jobs: *"The job was not started because your account is locked due to a billing issue."* This is an account-level lock, not a result. The workflow is ready and set to manual trigger until the lock is cleared |
| 2026-12-21 | publisher host, before and after publication | Node v24.13.0 and v22.22.0, linux-x64 | each commit | all checks PASS |

**Not yet done:** a re-run on a machine other than the publisher's. The clean-room container and the blind
lane are independent of the publisher's files, but they ran on the same physical host. If you run it
elsewhere, the expected outcome is the line `ALL CHECKS PASS`, with the decision-trace digests printed in the
README.

## Corrections made because of the blind re-run (all in the release after `f3512160aa`)

1. **Wrong bound, now corrected.** The first release said recovery after a repair takes "at most one probe
   window (6 h)" and labelled that CODE-PROVEN. Changing only the repair hour, the blind lane found that with
   both gates on (as deployed) recovery took 5 h at h48 and **10 h at h54**. The bound holds only for the
   futility gate alone. The cause is in the code: once the calibration scorecard reaches n ≥ 10, a
   calibration hold declines the futility probe without spending it, so the two waits add up. This is now
   experiment **E2b** (5 repair hours × 3 arms × 72 processes). The full private engine was re-run on it and
   produced the same 1,081 decisions, so the slow recovery is a property of the deployed engine, not of the
   extraction. Two checks pin it.
2. **"The second gate is redundant"** was true only for E2's schedule. With a later repair it makes recovery
   worse. The README now says so.
3. **Check labels** said "== full private engine". They now say what is compared: the rows and digests the
   publisher recorded from the private engine, which are files you have to take on trust.
4. **The final-state evidence was only booleans.** The private engine's final on-disk gate state is now
   published (`equivalence/private_engine/e2_final_state.json`), and every reproduction compares its own
   final state with it.
5. **Undisclosed: the belief never updates during E2.** The reconciler runs only in the learn phase, as in
   the private harness. Now stated in the README.
6. **The headline is a consequence of the code.** For example, with no probe on record every process probes,
   which is RESTART_NAIVE = 48. The README now says so plainly, and states that the E3 predictions are the
   arm names of the private protocol: this repository cannot prove they predate the run.
7. **Smaller fixes.**
   - "Prose numbers are pinned by the checks" is now precise.
   - MEMORY_ABLATED's 3 missed hours are mentioned.
   - NO_LEARNING is described as "the belief is present, nothing reads it".
   - The E3 column now says "engine asked the executor", with declines marked.
   - The CI line in PROVENANCE.md no longer claims CI runs.
   - The STATE-Bench census scripts are included (`benchmarks/statebench/`).

## The clean-room script, so you can repeat it

```bash
mkdir -p out && chmod 777 out
docker run --rm --user node -e HOME=/home/node -v "$PWD/out:/out" \
  node@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f bash -c '
  cd /home/node &&
  GIT_TERMINAL_PROMPT=0 git -c credential.helper= clone --quiet https://github.com/thethreethatsfour1/sybil-memory-repro.git repo &&
  cd repo && for f in $(cd src/upstream && find . -name "*.ts" | sort); do echo "$(git hash-object src/upstream/$f) $f"; done &&
  npm ci --no-audit --no-fund && node scripts/reproduce.mjs /out/results'
```
