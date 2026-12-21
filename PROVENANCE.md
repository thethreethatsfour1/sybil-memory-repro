# Provenance

## Verbatim files

Each file in `src/upstream/` is byte-identical to the same path in the private repository at commit
`558102dc5556c1cf9fea947fbd4beb41fd57faed` (2026-12-20T23:55:40Z), which was the deployed commit when these runs
were made. The deployed tree's copies have the same SHA-256. Check them yourself with
`git hash-object <file>` and `sha256sum <file>`.

| path (under `src/upstream/`) | git blob id | SHA-256 |
|---|---|---|
| `server/autonomy/rememberedFutility.ts` | `2f13b7737d11b2c306130b950ee72cd86c97fd0b` | `d648406193a1494e788cce0da3b7fabdf569b21c7c587edcea12b889771c781d` |
| `server/autonomy/valueFunction.ts` | `2976df5e98afc8239a7824e734c25c4f9e67fb6e` | `1ec4efb0dc9db0413d0521f758e875b8fc51066a2876b297da54703ffaa45234` |
| `server/autonomy/memoryCredit.ts` | `be3af1d158a51f1274554a67e8c69b88137e6aa2` | `ceaa93277c535f5176ffa019d8dd30b6893dd77dc9953a55c39fffa294afdcf8` |
| `server/autonomy/actionPrecondition.ts` | `51091533b08b3a764fa8f67598cfa91dc71d3eac` | `98103fe461a7fd4d10dc5dcbb8a79ce88de542870c577b24d6b519ae68263b12` |
| `server/ops/artifactPaths.ts` | `fd3542163d74dcd21fe9be22b9eeea5d006fa4f7` | `90307c89189f4a0d4203bbc5a63894a893893b96d97c0b0a9441fb9214dbf800` |
| `server/ops/lifecycle/TimerRegistry.ts` | `3c898609e0694b999accbcf45da19cfa7687e11f` | `913061759a791d23b6570ae11a889c45d9f34eaf59c6dee0944abc6d9e510587` |
| `server/utils/uniqueTmpPath.ts` | `4c18f2e4da51037acab76f5b6a29e0f5086283d1` | `35b23296f780ef7458020ad6ccfe93134a8df76757d064fb0fc50a215b7a7b28` |

`rememberedFutility.ts` is also unchanged since commit `0837eb08c899`, on which the December 7 run was made.
`valueFunction.ts` and `memoryCredit.ts` changed between the two commits. All of E1, E2 and E3 still reproduce
the December 7 numbers exactly (see `equivalence/README.md`).

## Private files the extraction was taken from (same commit; not published)

| private path | SHA-256 | used for |
|---|---|---|
| `server/autonomy/autonomyEngine.ts` (4,007 lines) | `6827196a0c8218ea195859dfc81bfcadf4d3c0ac27a52a3ba9d69a983575ce6e` | `src/engine/memoryGateEngine.ts`, `beliefStore.ts`, reconciler in `outcomeRows.ts` |
| `server/convergence/spineConsumers.ts` | `4e789de14bd40a561ea496c30f8939e70928218d05f86330f64cf9af15d91a2b` | outcome-row shape in `outcomeRows.ts` |
| `server/autonomy/autonomyConsequenceVerifier.ts` | `e5217e2ba79a6265c4200016f50aea30637353fa69d5eebd139ab7271d816f57` | `src/engine/consequence.ts` |
| `server/ops/sybil/actionSpecRegistry.ts` | `b16ec27dd5d767615ac88bc68e64a87dcfef51921ceb917e3356a60c09fcdd6d` | the `report_status` post-condition in `consequence.ts` |
| `server/memory/livingMemory.ts` (5,811 lines) | `53572e6b974b0b0f94c29c83eceef0bf83990f6f176d3fade2a58fb1d4b45ceb` | the overwrite semantics in `beliefStore.ts` |
| `scripts/ops/memory_causal/harness.ts` | `7c82efc1f71dcb9b090e3a3361bdd424d5bc63335ee1f2cfcc9c218d9840befc` | `harness/harness.ts` (same CLI) |
| `scripts/ops/memory_causal/run_matched.sh` | `dd97e42e088829dd39985aade7e922774a6283348cedbbe84771ee0eb065e7f7` | `experiments/e3_causal_arms.mjs` |

## Toolchain

- tsx 4.21.0, the same version the private repository uses, pinned in `package-lock.json`.
- Private-engine runs: Node v24.13.0 on the host; E1 on the deployed compiled module ran on Node v24.19.0 inside
  the production container.
- Capsule reference run (`results/`): Node v24.13.0, linux-x64. The repository's CI workflow is configured for Node 22 and 24, but GitHub has not let it run: the publisher's account is under a billing lock. See VERIFICATION.md for the re-runs that did happen.
