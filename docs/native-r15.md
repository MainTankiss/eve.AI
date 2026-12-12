# Native 0.2.152.20 candidate · maintenance through R16

Base: `50c1b38` (EveJS 261130.2). This is the cumulative difference, not a second import of #74. Main already has the WAL mirror, scheduler partitioning, roadmap, fitting, docking and response fixes. The snapshot worker below serves planning requests; it does not replace the mirror. No roster, driver interval, economy rate or launcher setting changes.

## Package code · change → reason and effect

Paths start at `integration/server/server/src/`. For the playerbot rows, prepend `services/playerbots/playerBot` and append `.js`.

| File | Change and purpose |
|---|---|
| `gameStore/index.js` | Index transient markers by prefix to narrow removals; the original Set still decides membership. |
| `services/dungeon/dungeonRuntimeState.js` | Cache frozen summaries by instance identity so repeated site sweeps avoid rebuilding unchanged records. |
| `services/dungeon/dungeonUniverseSiteService.js` | Check pending hacking outcomes before copying the population graph; retain replay when recovery is needed. |
| `AutonomyRuntime` | Warm common modules at scheduler binding instead of first work; recheck queued tasks before indexed owner lookup. |
| `ColonyRuntime` | Reuse feasibility results within a recipe search; avoid rebuilding candidates while keeping coverage ranking separate. |
| `CombatRuntime` | Prune expired searches and cap both site caches so unique keys cannot retain snapshots indefinitely. |
| `CorpMarketRuntime` | Reuse candidate stations and aggregate shelf quantity for one station/type rather than materializing every offer. |
| `CorpShipStockRuntime` | Request stock candidates for shortages at relevant hubs; avoid synchronous broad market scans. |
| `DirectorRuntime` | Use planning balances and wait for completed station snapshots. Keep replenishment allowances and refit logic from main. |
| `EconomyRuntime` | Coordinate worker reads and expose planning prices, package candidates and station totals; distinguish pending results from empty supply. |
| `ExplorationRuntime` | Retry a pending sale after five seconds rather than completing it prematurely. |
| `MarketDatabase` | Recognize Node 26's aliased SQLite constructor so real readers expose the path workers need. |
| `MarketSnapshot.worker` | Run market snapshot queries away from the simulation thread. This is an added file, not a stock replacement. |
| `MiningEscortRuntime` | Prefer active operation records to avoid copying unrelated operations during escort selection. |
| `OperationRuntime` | Filter fitting items before copying; retain goods while quotes are pending; discard precomputed candidates if skill or local coverage changes the needs. Keep capital docking restrictions. |
| `ProfilerRuntime` | Normalize Windows separators for attribution without rewriting the source profile. |
| `TradeRunRuntime` | Cache hub plans and retry prewarming so successive traders can share market work. |

## R16 follow-up · allocation pressure

- `structure/structureState.js`: filter by system before copying. A local synthetic sweep made 105 copies instead of 14,000 with the same eight refreshes and results.
- `playerbots/playerBotFitCatalogRuntime.js` and `playerbots/playerBotEconomyRuntime.js`: check cached offers first, then stop SQL at the first eligible offer. This avoids allocating all station rows to answer a yes/no question. It does not change purchase validation.
- `tests/catalog-and-structures.test.cjs`: compare seed and player-order presence against the full list and verify refresh, destruction and copy isolation. Fixture results are not live stall measurements.

## Packaging and tests

- `windows-native/evejs-launcher.mod.json`, `windows-native/README.md`, `README.md`, `CHANGELOG.md`: identify the Native candidate; the shared add-on remains 0.2.152.
- `windows-native/history/overlay-0.2.152.19.json`: preserve the shipped ZIP's hashes for upgrade recognition. `integration/manifest.json`: refresh source and overlay hashes; do not substitute locally modified bytes for stock hashes.
- `tests/trade-haulers.test.cjs`: load the director's planning helpers into the isolated VM. `tests/perf-and-combat-logistics-enhancements.test.cjs`: close the mirror before deleting its temporary Windows database. Behaviour assertions are unchanged.

- `tests/fighters-fight.test.cjs`, `tests/idle-combat-pilots.test.cjs`: include station planning and fitting dependencies in VM tests. `tests/structure-defense-and-orders.test.cjs`: supply stock through the snapshot interface.
- `tests/dashboard-live.test.cjs`, `tests/scheduler-and-scene-tick.test.cjs`: provide the dashboard online-status stub and recognize Windows separators in scheduler logger mocks. Six previously failing tests now pass on Windows; production scheduler behavior is unchanged.
- `tests/living-universe.test.cjs`: make the recruitment assertion deterministic by controlling and restoring the random draw; gameplay randomness is unchanged.
- `tests/install-compose-file.test.cjs`, `tests/market-database-path.test.cjs`: use the host's Compose delimiter and path resolution in Windows fixtures; preserve the existing assertions.
- Latest full Windows run: 758 passed, 10 failed, 34 skipped (802 total). Remaining failures include installer test doubles that use POSIX executables on Windows and an unset server-root fixture. A `.cmd` wrapper experiment did not resolve the installer failures and was reverted. No assertions were removed.
- `tools/playerbots/build-windows-native.py`: carry retired paths forward so upgrades from older versions can still disable cleanly. `dist/`: rebuild the Native ZIP and the outer add-on ZIP containing it.

## Server-side work tracked separately · not installed by this package

These changes were measured or inspected on a customized server. They require independent stock-file verification and integration review; do not treat this package as a server replacement.

| File(s) | Local change and reason |
|---|---|
| `space/runtime/dogmaEvents.js`, `sessionNotificationTime.js` | Reuse initialized runtime exports without caching incomplete circular imports. |
| `services/dogma/evaluator/graph.js` | Intern keys, flatten edges and reduce temporary stacking arrays. Differential fixture: 600 stacking cases and 1,056 reads matched. |
| `services/corporation/lpWalletState.js`, `services/account/walletAuthorityMirror.js` | Copy edited LP records selectively and avoid redundant copies of freshly deserialized messages. |
| `services/inventory/simulationInventoryProjection.js`, `services/agent/missionAuthority.js` | Clone and freeze projections in one pass; reuse sorted agent data for ranking. |
| `services/dungeon/dungeonRuntime.js`, `utils/serverCpuWatch.js` | Share frozen instance views on read paths; memoize profile frames and narrow sampling windows. |
| `mods/hotPathPerf/loader.js`, `tools/market-seed/src/main.rs` | Track subsystem disable changes for diagnostics; add a type-leading covering index for supply reads. The index increases storage and is not created by this PR. |
| `gameStore/shared-schema/walletChargeSql.js`, `gameStore/sqliteStore.js` | Local-only rollback-aware baseline cache and store invalidation. R16 adds connection, external-commit and transactional token checks; for large wallets it compares owner-scoped typed rows before reusing a baseline after an unrelated database commit. These changes are **not in the package or PR code** and need stock compatibility review before distribution. Fixture: 7 transaction safety checks and 10 replay cases passed; an unrelated-commit revalidation took 43.9 ms versus a 263.4 ms cold reconstruction in separate runs, excluding snapshot creation. |

**Live evidence and limits:** Two local 30-minute customized-server windows, before and after the R16 follow-up, recorded mean loop delay 31.4 → 31.81 ms, delays above 250 ms 36 → 52, and peak tick 228.2 → 249.3 ms. These windows do not establish a live improvement or causality; the worst-delay goal remains unmet. Warning-only wallet timings are censored, not averages of all operations. The local 5.38 MB wallet replay and unrelated-commit numbers above are fixture results, not server tick averages. A clean stock install, upgrade and rollback remain unverified; reconnect bursts, scheduler round trips and colony maintenance remain open investigations.

## R16-P24 — boolean supply checks and light high-water scan (2026-12-12)

Live attribution (P23) ranked `querySellOffers` materialization and clone bursts highest. Two cold-cache universe-wide offer materializations answered only a boolean; both now use the existing scoped `hasSellOffer` (cached list first, otherwise `SELECT 1 … LIMIT 1` over the same region-scoped UNION, identical `stationID != 0 AND price > 0 AND quantity > 0` eligibility, R16-P10 precedent) with the old list path kept as fallback for alternate economy providers:

| File | Change → reason → effect |
|---|---|
| `playerBotOperationRuntime.js` (refit replacement search) | `candidates.find(... economy.listSellOffers(id).some(quantity > 0))` → `economy.hasSellOffer(id)` (fallback preserved); the guard in `resolveSeededT1Module` accepts either interface. Cold-cache cost per candidate drops from a ~5,200-row universe-wide materialization to one bounded LIMIT 1 index lookup. |
| `playerBotOperationRuntime.js` (sibling-substitute ranking loop) | `hasSellOffer` pre-check skips unstocked candidates before `listSellOffers`; stocked candidates keep the exact existing ranking over real offers. |
| `playerBotDirectorRuntime.js` (`courierPays`) | filter+sort+some → single early-exit scan with the identical predicate (Jita station, quantity > 0, price > 0, price <= order price); no allocation or sort. |
| `services/inventory/itemStore.js` (`getLocalItemIDHighWaterMark`) | full `normalizeInventoryItem`/`buildInventoryItem` per row (31k items when the ID reserve batch is empty) → light scan reading only coerced itemID/typeID, which is exactly the null rule and carried itemID of the normalize path. Note: a corrupt plastic-wrap row that previously threw inside build now simply contributes its ID — the scan is read-only ID allocation, no item is built or mutated. |

Differential test (`p24-diff.cjs`, scratch): 3,000 randomized courier fixtures and 3,000 randomized high-water fixtures (nulls, string/NaN/fractional IDs, shipID fallbacks, invalid types) — old vs new identical on every trial. Full suite after rebuild: 802 tests, 767 passed / 0 failed / 35 skipped (same counts as P22); both ZIPs rebuilt (349 payload files in the Native ZIP). Live-tree copies are patched identically (backup `_local/playerbots-fresh-r16-backups/20261212-151500-a9969f1f`). No live-server gain is claimed from this pass; a matched 30-minute window is the next measurement.

## R16-P25/P26 — instance-change payloads, NPC system index, shared character records, receipt deltas, attribute-map and dogma loops (2026-12-12)

Offline chain work from the P23 profile, top-down. Shipped files are in the PR commit; server-only files (present in the live tree, not in the mod payload) are noted as live-only.

| File (shipped?) | Change → reason → effect |
|---|---|
| `playerBotOperationRuntime.js` (shipped) | Six guarded `JSON.parse(JSON.stringify(...))` detached copies → common `cloneValue` walk clone (identical JSON semantics incl. BigInt/cycle fallback; ~4× on large payloads per `common/clone.js`). Two VM test harnesses gained a faithful `../../common/clone` stub entry. |
| `services/corporation/corporationRuntimeState.js` (shipped) | `buildDefaultMemberState` and the corporation-creation read used `getCharacterRecord` (private deep clone of the whole record) but read only scalars (`title`, division/squadron/base/station/shipType, `raceID`). Both now prefer frozen `readSharedCharacterRecord` (same normalized values, zero clone) with `getCharacterRecord` fallback. `normalizeMemberState` runs per member on every corp load; P23 attribution put 24 clipped s above this frame. |
| `services/inventory/itemStore.js` (shipped) | Two receipt-only writes (idempotent grant settlement, grant-receipt attach) declared no `indexDelta`, forcing a full 31k-item index rebuild + full projection replace on next read. Both now declare the explicit empty delta `{upsertedIDs: [], removedIDs: []}` — the only row touched is the receipts ledger row. Sole `itemMutationEvents` subscriber uses the default selector, for which `[]` and `null` are identical. |
| `services/dungeon/dungeonRuntime.js` (live-only) | `emitInstanceChange` deep-cloned before/after instances per dungeon change (P23: 78 clipped s above this wrapper). Every registered listener (cache mgr, universe site service, global scheduler, scan manager, LivingNewEden adapter) reads payloads synchronously and retains only scalars, so payloads are now shallow copies (arrays still deep-cloned); both purge paths drop their double clone of the removed instance. New listener contract documented in code: payloads are read-only. |
| `space/npc/nativeNpcStore.js` (live-only) | `listNativeEntitiesForSystem` scanned and clone-filtered every NPC row per call (per-tick scene callers). Entities joined the existing generation-guarded entity index, additionally bucketed by `systemID`; the full predicate is re-applied to candidates and results are identical (differential vs old scan through upserts/removes/root-replaces/generation bumps; 20k rows ×50: 532 ms scan vs 244 ms indexed). |
| `services/fitting/liveFittingState.js` (live-only) | `cloneAttributeMap` entries().map()+fromEntries() → plain loop with identical numeric coercion (incl. `__proto__` handling). Must stay a mutable copy: internal callers `Object.assign` and modifier-apply into it. |
| `services/dogma/evaluator/graph.js` (live-only) | `computeValue` rescanned all edges for each of 10 operator-precedence passes. Attributes with >8 edges now group edges by operation once (per-operation and penalized order preserved; 4,000-trial differential identical in value and operand-evaluation order). |

Deferred with reasons: `cloneFreeze` full-projection rebuilds (in-place mutation audit needed), PI step chunking (cadence semantics; weak P23 evidence — 3/25 proximity), itemStore incremental index maintenance (deliberate simplicity in original design; receipt-delta fix removes the verified no-op rebuild triggers instead).

Validation: `node --check` on all touched files; differentials above; packages rebuilt (addon 309 server files; Native 349 payload files); full suite 802 tests — **767 passed / 0 failed / 35 skipped** at the P25/P26 commit (after adding the two `common/clone` test-harness stubs). Live backups: `_local/playerbots-fresh-r16-backups/20261212-155500-*` (nativeNpcStore), `20261212-160500-453cbcd0` (OperationRuntime), `20261212-163000-07b77ed0` (corp), `20261212-164500-5218d0c3` (itemStore), `20261212-170000-ef025f82` (fitting), `20261212-171500-a407b614` (graph). No live-server gain claimed; matched window still the next measurement.

### R16-P26 boot result + P27 derived index delta (2026-12-12)

Matched 30-min window after P24+P25/P26 code (Game PID 24876, boot
13:48:48Z, steady [13:53:48Z, 14:23:48Z), same settings/procedure as P23):
average loop delay 30.72 ms (P23: 30.5 — target <50 ms still met), but
delays >250 ms rose to 47 (P23: 25) and worst stall 2329.9 ms (P23:
1248.9 ms). No delay claim is made for P24–P26: targeted paths measurably
dropped in profile share (supply queries 5.0%→1.3%, dungeon payload clones
71.8→35.4 clipped s, NPC full scans and ID high-water builds gone from top
frames), while the unattributed between-tick remainder (largely GC-class
pauses; ticks on worst stalls were 0.2–5.7 ms) grew with workload phase.

Diagnosis of the new top business frames found one remaining no-delta
commit: idempotent-receipt prune (ledger-only) dirtied the item index —
17 warned full rebuilds in-window totalling 2464 ms (P23: 6, 644 ms).
P27 (this commit): transaction `commit()` derives the exact index delta
from staged/removed rows when the caller omits one (explicit caller delta
still wins; periodic integrity self-check remains the safety net). This
also converts those writes to incremental projection publishes instead of
full projection replaces.

### R16-P28 — peek structure reads and walk clones in shipped bot code (2026-12-12)

Allocation/GC pass prompted by the P26 profile (GC/native 41.5% of samples;
note local system stress varies run to run, so stall counts are not
comparable across boots without matched conditions):

- Five audited read-only sites stopped deep-cloning every structure in the
  universe per call (`listStructures`) and now use the existing live-row
  `peekStructures`/`peekStructuresForSystem` (fallback preserved):
  NullsecConflict conflict scan, SpaceRuntime jump-bridge network build,
  Territory contested/operational checks, Wildfire target list, and
  StructureRuntime deployment lookup. Each site was verified immediate
  scalar-only use with no mutation/retention of rows. MoonMining's cached
  refinery list was deliberately left cloned (rows retained in a cache).
- Guarded `JSON.parse(JSON.stringify(...))` sites in IndustryCycle (6),
  Colony/PI plan handling (3) and CorpEconomy state reads (1) now use the
  common walk clone (identical JSON semantics).
- Live-only core: `frozenIntern.sameJsonText` gains an object-identity
  short-circuit (primitives keep Object.is semantics; differential-tested).

Two VM test harnesses gained faithful `common/clone` stubs (stock core is
not part of the overlay). Suite 767/0/35; packages rebuilt.

### R16-P29/P30 — remaining JSON round trips, overlay clone.js, shared character reads (2026-12-12)

- Guarded `JSON.parse(JSON.stringify(...))` sites in AllianceFormation,
  Grievance, Provisioning (×2), Planetary and ProjectStore now use the
  common walk clone; LocalDefenseConfig's normalize return likewise.
  CoordinatorPlanner was reverted: its test encodes a load-nothing
  invariant for the coordinator process, which wins.
- `server/src/common/clone.js` is now carried in the overlay/manifest
  (byte-identical stock file, subsystem "platform", baseSha256 null) so
  shipped bot modules can require the walk clone in real installs and in
  tests that load the integration tree directly. Two VM harnesses gained
  stubs (corporation-scale dependencies; granularity compileBotModule
  default), one source-text assertion updated (d80-overload).
- Scalar-only `getCharacterRecord` deep-clone reads in ChatRuntime (7),
  CorpSkins (2), AllianceFormation, BrainBridge, CorporationPriorities
  and AddonApi now prefer `readSharedCharacterRecord` (frozen normalized,
  identical values), then peek, then the cloning getter — the same
  fallback shape other bot runtimes already use.
- Audited and left alone: dungeon `normalizeSpawnState` deep clone
  (nested spawnState objects are mutated in place, e.g.
  `spawnState.missionMining.objectiveCompletedAtMs ||=` — a shallow copy
  would corrupt the persisted base row); core snapshot APIs
  (mission/skill/corp state) legitimately return detached copies;
  Interrupt/LocalDefense clone helpers (small payloads, many harnesses).

Suite 802 tests — 767 pass / 0 fail / 35 skipped; packages rebuilt
(addon 310 manifest files; windows payload includes clone.js).

### R16-P31 — upstream sync: industry stock board (2026-12-12)

Merged upstream `main` (`58d912e`: industry stock board PR #75 —
dashboard industry view, stock targets/queue progress, IndustryChain
runtime changes, 5 test files). Overlap with this branch was only
`integration/manifest.json` and the dist ZIPs; both regenerated by the
package builders (310 manifest files incl. `common/clone.js`, windows
payload 350 files). No code conflicts; all R16-P24…P30 patches intact
(marker-verified). Full suite with upstream's new tests: **840 tests —
805 pass / 0 fail / 35 skipped**. Live tree: `playerBotIndustryChainRuntime.js`
synced after verifying byte-identical pre-merge state (backup
`20261212-193000-0e638361`); live dashboard payload under
`server/playerbots-native/` has pre-existing local divergence from the
repo add-on and was left untouched.

### R16-P32 — route search parent pointers, redundant settlement clone (2026-12-12)

`findStargateRoute` candidates copied `systemIDs`/`gates` arrays on
every hop. Candidates now carry `parent`/`gate`/`hops`; heap order and
frontier pruning are unchanged and the winning path materializes once
at the destination (suffix caching preserved). Destination-gate lookup
is lazy (only when the gate row lacks `destinationSolarSystemID`).
Differential on the real galaxy (8,490 systems): 768 seeded routes
byte-identical results, cold-search time 3160 ms → 1386 ms.
Reprocessing `updateSettlement` no longer clones `current` a second
time before handing it to the updater (already detached; live-only).
Suite 840 — 805/0/35.

### R16-P34 — route-search static-data memoization (2026-12-12)

`findStargateRoute` (5.2% of profile samples, 108.5 s clipped in P33) re-read
every system's security via `worldData.getSolarSystemByID` (Map walk per hop)
and re-spread the stargate adjacency array per hop (44.7 s clipped). Both
are static game data for the process (worldData builds once and never
invalidates), so P34 memoizes per system ID: `routeSystemSecurityCache`
(security per system ID) and `routeStargateAdjacencyCache` (frozen adjacency
arrays). The avoidHighsec per-hop check now uses the cached security value.
Differential on the real galaxy: 768 seeded routes identical results before
and after; cold-search time 3160 ms (baseline) → 1386 ms (P32) → 1187 ms
(P34). Suite 840 — 805/0/35. Live tree synced; mirror byte-identical in p10.

### R16-P35 — upstream merge PRs #76-#79 (2026-12-12)

Merged upstream main (001f1ea; PRs #76-#79): mining escort withdrawals +
guard release, industry blueprint reservations with deferred jobs,
read-only Market dashboard with bot order depth/wallet trades, plus
market-dashboard, mining-safety-escort and pr-01-mining tests. Merge
conflicts were limited to integration/manifest.json and dist ZIPs;
manifest regenerated by the builder (311 server files, 53 add-on files),
both packages rebuilt (windows 352 payloads). All R16-P24..P34 perf
markers verified present post-merge. Full suite: 888 tests — 853 pass /
0 fail / 35 skipped.
