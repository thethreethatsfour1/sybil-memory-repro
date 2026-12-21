# Benchmarks: what was investigated, what was not run, and why no score is claimed

**No benchmark score is reported in this repository.** Two public agent-memory benchmarks were investigated on
2026-12-21 with the resources already provisioned to the publisher: local open-weights models, no paid API, no
new accounts. Neither can test the action gate (E2/E3), and neither can produce a comparable score without paid,
protocol-locked models.

| | FrontierMemory (Letta) | STATE-Bench (Microsoft) |
|---|---|---|
| source | <https://github.com/letta-ai/frontiermemory> (Apache-2.0), <https://frontiermemory.com/blog/v1/> | <https://github.com/microsoft/STATE-Bench> (MIT), v0.8.1; <https://opensource.microsoft.com/blog/2026/05/19/introducing-state-bench-a-benchmark-for-ai-agent-memory/> |
| what a memory system is | a Harbor agent adapter (`--harness module:Class`) that reads 800 past trajectories and writes a `/memory/MEMORY.md` folder (≤ 8 MiB). A fixed task agent then runs 15 tasks × 3 attempts against a no-memory control | `retrieve_learnings(self, query: str, top_k: int = 3) -> list[str]` (Agent Learning Track), or a custom agent; learnings come from training trajectories |
| models the protocol locks | the task model must be GPT-6 Sol or Opus 5.5 (`docs/rules.md`); three APEX tasks use a pinned judge | the user simulator and judges are locked to GPT-5.4. The agent may be open-weights, but only with those locked judges |
| data access | corpus is a Hugging Face dataset gated "auto": free and auto-approved, but it needs an account holder to accept "evaluation only" and "no republishing outside a gated repo". A tokenless fetch returns 401 (re-measured 2026-12-21) | public |
| can it exercise the gate? | **no.** No fault comes and goes, no action is retried after failing, there are no process restarts. The gate could enter only as advice text in `MEMORY.md` | **no.** Measured on the 300 public train trajectories: the ≤ 0.15 gate would fire **0** times. The lowest per-tool reliability is 0.667, and 31 of 2,842 tool calls errored, all deterministic policy refusals |
| what ran here | nothing beyond a refused corpus fetch | its own offline test suite (148 passed, 1 skipped); a one-task run against local models **timed out after 20 minutes inside its first agent turn** (CPU-only, 4,096-token context). That is a plumbing check, not a score |
| status | **MISMATCHED to this mechanism**; any run **BLOCKED on corpus access** (owner action: accept terms, provide a token), then on a **paid task model** for anything comparable (rough estimate $140–$560 for 3 × 15 × 3 trials, from the blog's per-trial costs) | **MISMATCHED to this mechanism**; **runnable locally but not comparable** (judge and simulator would not be the locked GPT-5.4; output files would still be stamped `gpt-5.4` and need relabelling); a valid submission is **BLOCKED on the paid locked models** |

## Where they *could* matter: the E1 question

Both benchmarks ask whether memory built from past outcomes improves later tasks. That is E1's question (learned
credit vs. retrieval), not the gate's. The nearest faithful next step is STATE-Bench's Learning Track, with the
outcome-credit ranker behind `retrieve_learnings` and learnings built from the train trajectories, run as an
explicitly **non-comparable** internal run on a local model with at least 32k context. At the pace measured here,
750 task-runs would take over 250 hours, so it needs a GPU or a faster model first. A comparable submission
needs the paid GPT-5.4 evaluation deployment and the owner's approval to spend.

## Re-checking the STATE-Bench gate numbers yourself

The two scripts in `benchmarks/statebench/` produced the "fires 0 times", "lowest reliability 0.667" and
"31 of 2,842" figures above. Run them against STATE-Bench at commit `9f947e1` (2026-12-02):

```bash
git clone https://github.com/microsoft/STATE-Bench && git -C STATE-Bench checkout 9f947e10e4be541535548e0b95651225afbafa1d
python3 benchmarks/statebench/gate_would_fire_census.py STATE-Bench/datasets/train_task_trajectories
python3 benchmarks/statebench/train_tool_error_census.py STATE-Bench/datasets/train_task_trajectories
```

The full scoping notes, with file and line references into both repositories, are kept with the publisher's
receipts. This file is the public summary.
