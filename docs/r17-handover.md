# R17 handover — perf/native-r15-resubmit

Round 17 picks up from the R16 line merged upstream as `kroryan/evejs-playerbots-addon#80`
(merge commit `d87daeb`, tree identical to `c4a65bf`). This round works **only inside the
playerbots add-on overlay**; no core EveJS server file is modified, so other mods keep
working. Docker is not buildable on the development host, so every source change is
carried through `integration/manifest.json` and both shipped packages so that Docker,
Windows-native and unpacked installs all receive the same files and checksums.

## Baseline

- Branch: `perf/native-r15-resubmit` @ `d87daeb` (upstream `main` after the #80 merge).
- Full suite on the merged tree: **888 tests, 853 pass, 0 fail, 35 skipped, exit 0**.
- Server offline for the whole round; no live install was changed.

## Fixes

### Installer rollback parity

`rollback.py` existed twice in the tree — at the repository root and at
`addons/playerbots/rollback.py` — with **different contents** (2981 vs 3057 bytes). The
repository root doubles as an unpacked release, so `tests/repository-layout.test.cjs`
requires both copies to be byte-identical with `addons/playerbots/` as the source of
truth. The root copy now matches `addons/playerbots/rollback.py` and the test passes.

### Trade policy reads without a deep clone

`playerBotTradeRuntime.js` returned a `JSON.parse(JSON.stringify(...))` deep copy from
both `readPolicyMap()` and `readAutoBuyPolicyMap()`. Every caller either reads scalar
fields off a single entry or replaces the whole entry before saving:

| Read | Callers |
|---|---|
| `readPolicyMap` | `getAutoSellPolicyForBot`, `listActiveAutoSellPolicies`, `getAutoSellPolicy`, `setAutoSellPolicy`, `disableAutoSellPolicy`, `scheduleTradeTasks` |
| `readAutoBuyPolicyMap` | `getAutoBuyPolicyForBot`, `listActiveAutoBuyPolicies`, `setAutoBuyPolicy`, `disableAutoBuyPolicy*`, `scheduleTradeTasks` |

No caller mutates a nested field in place, so both reads now return the live read.
`playerBotIndustryRuntime.js` already returns raw references and is the existing
precedent. The change removes a deep clone per policy read, which is GC weight on a
hot path.

## Multi-core handling — 85% thread baseline

`playerBotWorkerPool.js` sized the compute pool as `availableParallelism - 2` and capped
it at **6** workers. It now uses **85% of the threads the host reports**:

```js
Math.max(1, Math.min(64, Math.floor((Number(parallel) || 2) * 0.85)))
```

- On a 24-thread host that is **20 workers** instead of 6.
- The game thread, the save worker and the main process keep the remaining 15%.
- Workers spawn **lazily**, so idle cost is zero until a workload is actually queued;
  the higher ceiling only matters at high bot count.
- `EVEJS_PLAYERBOTS_COMPUTE_THREADS` still overrides the count (now accepted up to 64);
  `EVEJS_PLAYERBOTS_COMPUTE_WORKERS=0` disables the pool; synchronous fallback keeps
  single-core hosts working.

The pool already existed and already runs read-only compute on `worker_threads`
(`playerBotWorkerPool.js` + `playerBotWorkerTasks.js`). Wired tasks are
`colonyFindBestSpot`, `industryEvaluateCandidates` and `tradePrecomputeHubPlans`;
`rankingsBuildBoards` and `killSummarySortBoards` are pure and pool-ready but not yet
called from anywhere.

To add a workload later: write a pure function (input to result, no shared game-state
mutation) in `playerBotWorkerTasks.js`, register it in `TASKS`, and call
`pool.run("taskName", payload)` from the main-thread runtime. A worker must never write
`itemStore`, `walletState` or `gameStore` directly — serialize the payload, compute, and
return the result for the game thread to apply.

## Stall instrumentation (what exists, and what it did not capture)

- `playerBotTickStallWatch.js` is always on and costs one comparison per tick. It
  records only ticks longer than 1000 ms, with per-scene work and outside-scene
  milliseconds. Sub-second stalls are not captured.
- `playerBotPerformanceTelemetry.js` samples event-loop delay (p50/p95/p99/max) every
  5 s, observes GC, keeps per-subsystem work rings, scheduler queue backlog and host
  CPU. It classifies p95 as healthy (≤50 ms), constrained (≤100 ms), degraded (≤250 ms)
  or overloaded. It is opt-in: `EVEJS_PLAYER_BOTS_TELEMETRY_FILE=1` plus
  `EVEJS_DATA_ROOT`.
- The previous R16 measurement window ran without the telemetry environment variables,
  so it produced a valid CPU profile but **no live stall data**. A stall measurement
  needs `EVEJS_PROXY_LOCAL_INTERCEPT=1`, `EVEJS_PLAYER_BOTS_PERF_DIR`, and
  `EVEJS_PLAYER_BOTS_TELEMETRY_FILE=1` with `EVEJS_DATA_ROOT` set.
- The R16 CPU profile was dominated by GC (about 60% self time), then dogma graph
  evaluation and fitting state — main-thread and core-server cost rather than
  playerbots per-bot compute. That is why this round's allocation and worker-scaling
  work targets the add-on's own paths.

## Packaging (Docker included)

Docker cannot be built on the development host, so consistency is enforced through the
manifest and the packages:

- `integration/manifest.json` regenerated with `build-addon-package.py --manifest-only`
  (311 server files, 53 add-on files); changed files get new `sourceSha256` /
  `overlaySha256` entries.
- `dist/evejs-playerbots-addon-v0.2.152.zip` rebuilt (311 server files in 12
  subsystems, 53 add-on files).
- `dist/evejs-playerbots-windows-v0.2.152.20.zip` rebuilt (352 payload files).

The `manifest-checksums` and `windows-native-package` tests verify that every overlay
file matches its manifest checksum and that the Windows payload carries the same files
with the same hashes, so an install through any route receives identical code.

## Validation

- Full suite after every change in this round: **888 tests, 853 pass, 0 fail,
  35 skipped, exit 0**.
- `node --check` passes over the whole overlay.

## Deliberately not changed

- `playerBotTaskRuntime.js` `cloneTask` (17 call sites), the local `clone` helpers in
  `playerBotInterruptRuntime.js` and `playerBotLocalDefenseRuntime.js`, and the cycle
  clone in `playerBotSupplyRuntime.js` all return copies of stored objects to callers.
  Replacing them needs a per-caller mutation audit first; removing them blindly could
  let a caller mutate stored state.
- `playerBotWorldSeedRuntime.js` keeps its JSON copy: it is a disk-write snapshot and
  the copy is what makes the written file stable.
- Wiring `rankingsBuildBoards` / `killSummarySortBoards` into the dashboard ranking
  path is a feature addition and is left for review.
