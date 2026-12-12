# R16 Performance Notes — LLM Brief

**Branch:** `perf/native-r15` → base `main` (upstream `kroryan/evejs-playerbots-addon`)
**Scope:** reduce main-thread loop delay and worst stalls in EVEJS Playerbots (mod + shipped server overlay) **without** reducing workload, changing gameplay semantics, or weakening safeguards.
**Goals:** mean loop delay < 50 ms; worst stall < 250 ms. Report both separately.
**State at handoff:** suite green (888 tests — 853 pass / 0 fail / 35 skipped); PR #1 ready for review; upstream `main` merged in through `001f1ea`.

---

## 1. TL;DR for an agent

| # | Change | Where | Effect | Proof |
|---|---|---|---|---|
| P24 | Boolean supply checks → scoped `LIMIT 1` query; courierPays filter+sort+some → early-exit scan; item-ID high-water scan without full normalize | `playerBotEconomyRuntime` consumers, `playerBotDirectorRuntime`, `itemStore` | Removes universe-wide sell-offer materialization and per-row item builds | 6000-trial differential PASS |
| P25 | `emitInstanceChange` payloads shallow-copied (listener contract documented); dungeon purge no longer double-clones; NPC entity index bucketed by `systemID`; operation runtime JSON round-trips → walk clone | `dungeonRuntime` (live), `nativeNpcStore` (live), `playerBotOperationRuntime` | Removes deep clones on change events and per-system entity scans | indexed-vs-scan differential PASS (532 ms → 244 ms) |
| P26 | Corporation member/race reads use frozen shared character record; receipt-only writes declare empty `indexDelta`; attribute-map clone via plain loop; dogma `computeValue` buckets edges when > 8 | `corporationRuntimeState`, `itemStore`, `liveFittingState` (live), `dogma/evaluator/graph` (live) | Cuts per-tick deep clones and O(edges²) graph evaluation | 4000-trial graph differential PASS |
| P27 | Transaction `commit()` derives `indexDelta` from staged/removed rows when the caller omits one (explicit caller delta still wins) | `itemStore` | Eliminates full ~31k-item index rebuilds + full projection replace | in-window rebuilds 17 (P26) → **0** (P33/P37 boots) |
| P28 | Structure reads use live-row `peek*` instead of `listStructures()` deep clones; remaining bot JSON round-trips → walk clone; `sameJsonText` identity short-circuit | 5 peek sites, `playerBotIndustryCycleRuntime`, `playerBotColonyRuntime`, `playerBotCorpEconomyRuntime`, `common/frozenIntern` (live) | Removes clone-all-structure reads and repeated JSON text walks | suite green; intern identity differential PASS |
| P29 | Remaining guarded JSON round-trips → `cloneValue` walk clone; `server/src/common/clone.js` added to the overlay/manifest | `playerBotAllianceFormationRuntime`, `playerBotGrievanceRuntime`, `playerBotProvisioningRuntime`, `playerBotPlanetaryRuntime`, `playerBotProjectStore`, `playerBotLocalDefenseConfig` | Removes JSON stringify/parse allocation churn; overlay carries the shared clone helper | suite green; overlay install path exercised by builders |
| P30 | Scalar-only `getCharacterRecord` deep-clone reads → `readSharedCharacterRecord` (frozen normalized) with peek/clone fallbacks | `playerBotChatRuntime` (×7), `playerBotCorpSkinsRuntime` (×2), `playerBotAllianceFormationRuntime`, `playerBotBrainBridge`, `playerBotCorporationPriorities`, `playerBotAddonApiRuntime` | Removes a whole-record deep clone per scalar read | suite green |
| P32 | Route-search candidates carry `parent`/`gate`/`hops` instead of copying path arrays per hop; path materializes once at destination; lazy destination-gate lookup | `playerBotSpaceRuntime` | Cold search 3160 ms → 1386 ms | real-galaxy differential: 768 routes identical |
| P34 | Per-system-ID memo for route security and stargate adjacency (static game data) | `playerBotSpaceRuntime` | Cold search 1386 ms → 1187 ms; removes 86 s + 45 s clipped profile time | real-galaxy differential: 768 routes identical |
| — | Upstream merges | PR #75 (industry stock board), PRs #76–#79 (mining escort, industry reservations, market dashboard) | New features integrated, upstream tests added to our suite | 888 tests green |

---

## 2. Invariants you must not break

1. **Identical results.** Every replacement must return the same values/order as the code it replaced. Differentials exist for: route search (768 real-galaxy routes), dogma graph (4000 trials), NPC index (20k rows), frozenIntern identity, clone swaps (suite + manual audits).
2. **No workload reduction.** Do not lower population, skip jobs, shorten cadences, or change bot settings to make numbers look better.
3. **No persisted-state corruption.** A clone may only be dropped where the value is already detached and not re-read after mutation. Shallow copies are banned for persisted state with nested in-place writers (see `spawnState`).
4. **Test-encoded invariants beat micro-optimizations.** Example: `coordinator-stage0.test.cjs` forbids *any* `require(` in `playerBotCoordinatorPlanner.js` → the P29 clone swap there was reverted.
5. **Game-store authority fence.** `playerBotDirectorRuntime` owns writes; bot modules request via APIs only.
6. **Shipped-file requires need overlay support.** A new top-level `require` in a shipped file needs (a) the target present in `integration/server/` (the overlay) and listed in `integration/manifest.json`, and (b) VM harnesses that mock requires updated with faithful stubs.
7. **Measurement honesty.** Local host stress (RAM/CPU/GPU spikes from unrelated processes) moves stall counts between boots. Judge changes by profile frame shares, warned-rebuild counts, and identical-result differentials — not raw cross-boot stall deltas.

---

## 3. File map (shipped overlay — changes travel with the PR)

```
integration/server/server/src/services/
  playerbots/playerBotSpaceRuntime.js              P28 peek bridges, P32 parent-pointer routes, P34 static-route memos
  playerbots/playerBotOperationRuntime.js          P24 boolean supply, P25 walk clones
  playerbots/playerBotDirectorRuntime.js           P24 early-exit courierPays
  playerbots/playerBotIndustryCycleRuntime.js      P28 walk clones (6 sites)
  playerbots/playerBotColonyRuntime.js             P28 walk clones (3 sites)
  playerbots/playerBotCorpEconomyRuntime.js        P28 walk clone (state snapshot)
  playerbots/playerBotAllianceFormationRuntime.js  P29 walk clone, P30 shared char read
  playerbots/playerBotGrievanceRuntime.js          P29 walk clone
  playerbots/playerBotProvisioningRuntime.js       P29 walk clones (2 sites)
  playerbots/playerBotPlanetaryRuntime.js          P29 walk clone
  playerbots/playerBotProjectStore.js              P29 walk clone
  playerbots/playerBotLocalDefenseConfig.js        P29 walk clone
  playerbots/playerBotChatRuntime.js               P30 shared char reads (7)
  playerbots/playerBotCorpSkinsRuntime.js          P30 shared char reads (2)
  playerbots/playerBotBrainBridge.js               P30 shared char read
  playerbots/playerBotCorporationPriorities.js     P30 shared char read
  playerbots/playerBotAddonApiRuntime.js           P30 shared char read
  playerbots/playerBotNullsecConflictRuntime.js    P28 peek structures
  playerbots/playerBotTerritoryRuntime.js          P28 peek structures (2)
  playerbots/playerBotWildfireRuntime.js           P28 peek structures
  playerbots/playerBotStructureRuntime.js          P28 peek deployment lookup
  corporation/corporationRuntimeState.js           P26 shared char reads (2)
  inventory/itemStore.js                           P24 light high-water, P26 receipt deltas, P27 derived delta
integration/server/server/src/common/clone.js      NEW in overlay: stock clone helper (subsystem "platform")
```

**Live-tree-only (server core, NOT in the PR payload — apply manually if you maintain that install):**
`services/dungeon/dungeonRuntime.js` (P25 shallow payloads/purge), `space/npc/nativeNpcStore.js` (P25 entity index), `services/fitting/liveFittingState.js` (P26 attribute-map clone), `services/dogma/evaluator/graph.js` (P26 edge bucketing), `common/frozenIntern.js` (P28 identity short-circuit), `services/reprocessing/reprocessingSettlementState.js` (P32 redundant clone).

---

## 4. How to re-verify (exact commands)

```bash
# Suite (run from the PR worktree root)
"C:/Users/Rizonx/AppData/Local/Programs/Python/Python312/python.exe" tools/playerbots/build-addon-package.py
"C:/Users/Rizonx/AppData/Local/Programs/Python/Python312/python.exe" tools/playerbots/build-windows-native.py
"C:/Program Files/nodejs/node.exe" --test tests/*.test.cjs     # expect 888 tests, 853 pass, 0 fail, 35 skipped

# Route differential (real galaxy, seeded pairs)
cd Y:/EVEJS-Server/server/src
"C:/Program Files/nodejs/node.exe" C:/Users/Rizonx/AppData/Local/hermes/cache/scratch/p32-route-dump.cjs out.json
# compare against p32-routes-old.json — every route must match field-for-field

# Offline check before any edit/boot
tasklist | grep -Ei '^(node|eve|market-server)'
netstat -ano | grep LISTENING | grep -E ':(2600[0124]|26400|4011[0123]|8080) '
```

**Boot measurement convention (15-minute steady window):** preload a `--require` capture script that writes `from = boot + 5 min`, `to = boot + 20 min` (15-min steady window), `profileAt = boot + 21 min` (6-min CPU profile) and starts `ServerCpuWatch.start({minutes:6})` only after the window closes; profiles go to a scratch dir so the profiler never pollutes the steady comparison. Audit the window with `Downloads/R16-audit.py <from> <to>`.

---

## 5. Deferred on purpose (do not "fix" without the missing audit)

| Item | Why deferred |
|---|---|
| `dungeonRuntimeState.normalizeSpawnState` deep clone | Nested `spawnState` objects are mutated in place (`dungeonRuntime.js` `spawnState.missionMining.objectiveCompletedAtMs ||=`); a shallow copy would corrupt persisted base rows. Needs a COW-at-mutation redesign. |
| Core snapshot APIs (mission / skill / corporation state getters) | Detached copies **are** the contract; callers mutate snapshots. |
| `playerBotInterruptRuntime` / `playerBotLocalDefenseRuntime` clone helpers | 8–9 tiny payloads each, many VM harnesses — poor risk/benefit. |
| `structureState.ensureMutableCurrent` COW | Legitimate copy-on-write for live structure rows. |
| `moonExtractionsService.ensureStateShape` clone | Persisted state normalization; needs its own mutation audit. |
| PI / addon step chunking | Only 3 of 25 P23 incidents were adjacent to an addon step; chunking changes cadence semantics. |
| Production-increment reindex / projection reuse | P27 removed the *cause* of the rebuilds (0 in-window rebuilds); the bigger redesign is not needed yet. |

---

## 6. Measurement history (honest, load-dependent)

| Boot | Window | Mean delay | >250 ms | Worst stall | In-window full index rebuilds |
|---|---|---|---|---|---|
| P23 | 30 min | 30.5 ms | 25 | 1248.9 ms | 6 (644 ms) |
| P26 | 30 min | 30.72 ms | 47 | 2329.9 ms | 17 (2464 ms) |
| P33 | 30 min | 30.54 ms | 29 | 1140.9 ms | **0** |
| P37 | 15 min | see `docs/r16-handover.md` | | | |

Cross-boot stall counts are **not** a code effect when host stress differs (user-reported RAM/CPU/GPU spikes). The reliable signals: profile frame shares (route search 5.2% → targeted by P34; supply queries 5.0% → 1.3% after P24) and warned-rebuild counts (17 → 0 after P27).

---

## 7. Known operational wart (not mod scope)

On SIGBREAK shutdown the core durable-scheduler worker can log `uncaughtException … gameStore shutdown is in progress` and write a Node report (`server/src/services/scheduler/durableSchedulerProcess.worker.js`). It is a core-server shutdown race, not a runtime error, and does not affect persistence (flush completes). File it upstream; do not "fix" it in the Playerbots mod.
