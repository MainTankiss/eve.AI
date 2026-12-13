## Native 0.2.152.20: maintenance through R16

[Detailed file-by-file change, rationale, measurements and local-only work](https://github.com/xrizonx/evejs-playerbots-addon/blob/perf/native-r15/docs/native-r15.md). This branch targets `main` at the existing #74 integration; it does not re-import #74. Bot population, cadence and economy rates are not intentionally reduced.

| Files / area | Change and intended benefit |
|---|---|
| `playerBotEconomyRuntime.js`, `playerBotMarketDatabase.js`, `playerBotMarketSnapshot.worker.js` | Fix Node 26 SQLite detection, move planning snapshot reads off-thread and aggregate station supply instead of materializing broad lists. Preserve pending versus empty supply. |
| `playerBotFitCatalogRuntime.js`, `playerBotEconomyRuntime.js` | Honor cached supply, otherwise short-circuit scoped SQL existence queries. A synthetic 50-query fixture measured 261.4 ms before and 1.71 ms after; this is not a live-server result. |
| `structureState.js` | Filter by system before cloning while preserving refresh and destroyed-record rules. Synthetic sweep: 14,000 → 105 clones, eight refreshes in both. |
| `playerBotDirectorRuntime.js`, `playerBotCorpMarketRuntime.js`, `playerBotCorpShipStockRuntime.js`, `playerBotOperationRuntime.js`, `playerBotTradeRunRuntime.js` | Reuse planning, hub and candidate work, respect pending quotes, and avoid unnecessary copying or synchronous broad scans. |
| `playerBotAutonomyRuntime.js`, `playerBotColonyRuntime.js`, `playerBotCombatRuntime.js`, `playerBotExplorationRuntime.js`, `playerBotMiningEscortRuntime.js`, `playerBotProfilerRuntime.js` | Warm common paths, reuse feasibility results, bound caches, handle pending sales, narrow escort reads and improve Windows profile attribution. |
| `gameStore/index.js`, `dungeonRuntimeState.js`, `dungeonUniverseSiteService.js` | Narrow transient marker removal, reuse frozen summaries and avoid unnecessary population graph copies. |
| `install.py`, `addons/playerbots/playerbots.py`, `tests/installer.test.cjs`, `tests/installer-native.test.cjs`, `tests/hiring-trade-deals.test.cjs` | Resolve `docker`/`node` via `shutil.which()` so `.cmd` shims launch under Windows `CreateProcess`; fake tools are `.cmd` shims over `.py` on win32 with CRLF-tolerant log parsing; installer-native fixture carries a stand-in EveJS performance add-on; one test gains the standard `EVEJS_ROOT` skip guard. Dist ZIP and manifest checksum rebuilt (only `playerbots.py`, `install.py`, `integration/manifest.json` entries changed in the ZIP). |
| `tests/catalog-and-structures.test.cjs` and existing fighter, combat, trade, structure and performance tests | Add presence/copy isolation regression coverage and adapt existing harnesses to the planning interfaces. |
| Native metadata, `windows-native/history/overlay-0.2.152.19.json`, package builder, `integration/manifest.json`, `dist/` | Preserve prior upgrade hashes and retired-path handling, refresh manifests and rebuild the Native and outer add-on ZIPs. |

Paths for server source files are under `integration/server/server/src/`; exact paths and remaining changed files appear in the detailed notes and PR Files tab.

### Validation and limitations
- Windows / Node 26.13.1: latest full local suite (no `EVEJS_ROOT`) **767 passed, 0 failed, 35 skipped** at `6b57686` — the remaining installer/fixture failures are fixed (see table row above). Both ZIPs were checked, including the embedded Native ZIP and 349 payload hashes.
- Two 30-minute customized-server windows before and after R16 showed mean loop delay **31.4 → 31.81 ms**, delays over 250 ms **36 → 52**, peak tick **228.2 → 249.3 ms**. This does **not** demonstrate a live gain; worst-delay goal remains unmet and workloads may differ.
- Local-only wallet work (`walletChargeSql.js` and `sqliteStore.js`) is documented but **not shipped in this PR**. Transaction/replay fixtures passed, but stock compatibility and integration require review. Other core-server-only graph, profiling and market-index changes are likewise not included in the package.
- Draft remains open: verify clean stock installation, upgrade and rollback, then the live stall investigation (worst delay goal unmet). Customized-server boot is not a clean package test; the optional external EveJS performance bundle was absent from the build environment.
### R16-P23 stall attribution capture (2026-12-12, measurement only — no code change)

Fresh matched 30-minute steady window on the customized server (boot 12:28:10Z, window 12:33:10–13:03:10Z, `EVEJS_PLAYER_BOTS_PERF_DIR` set; separate 6-minute ServerCpuWatch CPU capture after the window; clean SIGBREAK shutdown with flush verified):

- Average loop delay **30.5 ms** (30 samples) — goal <50 ms met; worst stall **1,248.9 ms**, **25** delays >250 ms (prior window: 52) — goal <250 ms still unmet. Stalls recur through the window (18 after 12:40Z), not only at ramp.
- Most >250 ms delays have near-zero tick duration (worst: 1,248.9 ms delay, 1.6 ms tick) → between-tick main-thread blocks.
- Scheduler round trips of 1,009–1,275 ms carry 0.07–0.23 ms execution: IPC delivery is an effect of the main-thread block, not scheduler work.
- Wallet charge-delta: only 3 warning-only samples, 0 of 25 stalls adjacent — not attributed this window (censored sampling caveat).
- PI addon step coincides with 3 of 25 stalls including the worst (441.9 ms step at 12:35:42Z).
- 19 of 25 stalls have no instrumented callback owning the block; the separate CPU capture ranks `copyJsonValue` clone/serialize, `querySellOffers` materialization and itemStore normalize/index bursts highest (ranking only; segment files overlap).
- Next: bracket between-tick bursts (clone/`querySellOffers` callers, stall-watch callback logging) and chunk the PI step; no patch claimed from this capture. Full ranked attribution in local handover `R16-P23.md` (not shipped).

Suite unchanged this pass: **767 passed, 0 failed, 35 skipped** at `6b57686` (P22 full run); no files changed in P23, so the PR head is unchanged.

### R16-P26 boot + R16-P27 derived index delta (2026-12-12, 3cf0f47)

Matched 30-min window (steady [13:53:48Z, 14:23:48Z), same procedure/settings as P23): mean loop delay 30.72 ms (target <50 ms met), delays >250 ms 47 (P23: 25), worst 2329.9 ms (P23: 1248.9 ms). Profile shares confirm targeted paths dropped (supply queries 5.0%→1.3%, dungeon payload clones halved, NPC scans/high-water gone); the between-tick remainder (GC-class) grew with workload phase — no stall-reduction claim for P24-P26.

The one remaining no-delta commit (ledger-only receipt prune) forced full index rebuilds — 17 warned rebuilds/2.46s in-window. P27: transaction commit() derives the exact index delta from staged/removed rows when omitted (explicit deltas win; integrity self-check remains). Suite 767/0/35.

### R16-P28 — peek structure reads + walk clones (2026-12-12, 2a1e1ec)

Allocation/GC pass from the P26 profile: five audited read-only shipped sites no longer deep-clone every structure per call (NullsecConflict, SpaceRuntime bridges, Territory, Wildfire, StructureRuntime deployment lookup) — live-row peek with fallback, each verified scalar-only/no-retention. MoonMining cached refinery list deliberately left cloned. Guarded JSON round trips in IndustryCycle/Colony/CorpEconomy replaced with the walk clone. Live-only: frozenIntern sameJsonText object-identity short-circuit. Suite 767/0/35.

### R16-P29/P30 — walk clones, overlay clone.js, shared character reads (2026-12-12, cb9c71e)

Remaining guarded JSON round trips in shipped bot code (AllianceFormation, Grievance, Provisioning, Planetary, ProjectStore, LocalDefenseConfig) now use the walk clone. common/clone.js is now carried in the overlay/manifest (byte-identical stock, subsystem platform) so installs and integration-tree tests resolve it; two VM harnesses stubbed, one source assertion updated. CoordinatorPlanner reverted — its load-nothing invariant wins. Scalar-only getCharacterRecord deep-clone reads (ChatRuntime ×7, CorpSkins ×2, AllianceFormation, BrainBridge, CorporationPriorities, AddonApi) now prefer the frozen shared normalized record with peek/clone fallbacks. Audited and left alone: normalizeSpawnState (nested in-place mutation), core snapshot APIs (detached copies by design), Interrupt/LocalDefense helpers (small payloads). Suite 767/0/35.

### R16-P31 — upstream sync (2026-12-12, merge 62b6a9e)

Merged upstream main (industry stock board, PR #75 upstream): dashboard industry view + stock targets/queue progress, IndustryChain runtime, 5 new test files. Only manifest/ZIPs overlapped; regenerated (310 files incl. common/clone.js). All R16-P24…P30 work intact. Suite now 840 tests — 805 pass / 0 fail / 35 skipped.

### R16-P32 — route search parent pointers (2026-12-12, 0b32207)

findStargateRoute candidates no longer copy path arrays per hop (parent/gate/hops; heap+frontier order unchanged; path materializes once; lazy destination-gate lookup). Real-galaxy differential: 768 routes identical, cold search 3160ms -> 1386ms. Reprocessing updateSettlement drops a redundant clone (live-only). Suite 840 — 805/0/35. Matched boot test running (R16-P33).

### R16-P34 — route-search static-data memoization (2026-12-12)

findStargateRoute memoizes per-system security and stargate adjacency
(static game data, never invalidated in-process) instead of re-reading
worldData per hop. Real-galaxy differential: 768 routes identical,
cold search 3160ms -> 1187ms. Suite 840 — 805/0/35.

### R16-P35 — upstream merge PRs #76-#79 (2026-12-12, 3561eb9)

Merged upstream main: mining escort withdrawals/guard release, industry
blueprint reservations + deferred jobs, read-only Market dashboard with
bot order depth/wallet trades, and new tests (market-dashboard,
mining-safety-escort, pr-01-mining). Conflicts limited to manifest +
regenerated dist ZIPs (builder regenerated manifest: 311 server files,
53 add-on files; windows payload 352). All R16-P24..P34 markers intact.
Suite: 888 tests — 853/0/35. PR MERGEABLE.

### R16-P33 — matched boot test (2026-12-12, P24–P32 + upstream industry board)

Matched 30-min window (steady [15:38:58Z, 16:08:58Z), same procedure/settings as P26): mean loop delay **30.54 ms** (target <50 ms met), delays >250 ms **29** (P23: 25, P26: 47 — host-stress caveat applies), worst stall **1140.9 ms** (P23: 1248.9, P26: 2329.9 — improved under these conditions), peak tick 267.6 ms, recovered 91. **In-window full item index rebuilds: 0** (P26: 17 / 2464 ms — P27 derived delta holds). Profile clipped: GC/native 71.9%, findStargateRoute 5.2% / 108.5 s via previewSystemRoute — top remaining item. Boot behavior clean: dashboard HTTP 200, bots active 16→25, no real errors. Shutdown clean: Game flush complete, ports clear, offline re-check passed.

### R16-P36/P37 — 15-minute steady-window convention; P37 aborted at user request

Steady windows shortened to **15 minutes** (burn-in 5 min, profile 6 min at +21 min). P37 boot: Game PID 4184, boot `2026-12-12T16:51:28.281Z`, steady [16:56:28Z, 17:11:28Z], profile starts 17:12:28Z; capture `scratch/p37-capture.json` + log `scratch/p37-console.log` preserved. Boot clean: dashboard HTTP 200, PI/addon steps normal. Aborted after boot before the audit ran (user asked to finish); audit `R16-audit.py 2026-12-12T16:56:28 2026-12-12T17:11:28` not executed. Shutdown clean: Game flush complete, ports clear, offline re-check passed.


### Documents on this PR

- `docs/r16-handover.md` — operational handover: what was done, verified, deferred, rollback, next steps.
- `docs/r16-llm-notes.md` — machine-readable LLM brief: file map, invariants, exact re-verification commands, deferred items with reasons, measurement history.

### Deferred (audited, intentionally not changed)

`dungeonRuntimeState.normalizeSpawnState` deep clone (nested in-place writers make shallow copies unsafe), core snapshot APIs (detached copies are the contract), `playerBotInterruptRuntime`/`playerBotLocalDefenseRuntime` tiny clone helpers, `structureState.ensureMutableCurrent` COW, `moonExtractionsService.ensureStateShape`, PI chunking (weak evidence), incremental index reindex beyond P27.

