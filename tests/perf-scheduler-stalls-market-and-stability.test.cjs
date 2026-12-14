"use strict";

// Regression & integration suite for scheduler-storm elimination, main-thread
// stall reduction, market read-amplification fixes, SQLite statement LRU
// bounding, and runtime combat/fit/worker-pool stability improvements.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");

const REPO = path.join(__dirname, "..");
const SERVER = path.join(REPO, "integration/server/server/src");
const BOTS = path.join(SERVER, "services/playerbots");

const readBot = (name) => fs.readFileSync(path.join(BOTS, name), "utf8");

test("workerPool: unrefs adaptive timer, skips timer when disabled, stays lazy, and returns numeric queued", async () => {
  const src = readBot("playerBotWorkerPool.js");
  assert.match(src, /adaptiveWorkerTimer\.unref\(\)/);
  assert.match(src, /if\s*\(isEnabled\(\)\)\s*startAdaptiveScaling\(\);/);
  assert.doesNotMatch(src, /while\s*\(workers\.length < currentMaxWorkers && !shutDown\)\s*\{\s*spawnWorker\(\);/);

  const poolMod = require(path.join(BOTS, "playerBotWorkerPool.js"));
  const pool = poolMod.createComputePool({ enabled: false, maxWorkers: 2 });
  try {
    const stats = pool.getStats();
    assert.equal(stats.adaptiveScaling, false);
    assert.equal(typeof stats.queued, "number");
    assert.equal(stats.queued, 0);
    assert.equal(stats.queuedTotal, 0);
    assert.equal(typeof stats.queuedByPriority, "object");
  } finally {
    await pool.shutdown();
  }
});

test("sqliteStore: bounds read/write prepared statement caches and avoids caching typed-view full scans", () => {
  const src = fs.readFileSync(path.join(SERVER, "gameStore/sqliteStore.js"), "utf8");
  assert.match(src, /EVEJS_SQLITE_READ_STMT_CACHE_MAX/);
  assert.match(src, /EVEJS_SQLITE_WRITE_STMT_CACHE_MAX/);
  assert.match(src, /function touchStatementLru\(/);
  assert.match(src, /sharedSchema && TYPED_TABLES\.has\(table\)/);
});

test("market: PRAGMA cache_size, mirror issued_at & maxStaleMs, owner_id=0 is_corp index plan, and persistent snapshot worker", async () => {
  // 1. Market DB PRAGMA setup
  const dbSrc = readBot("playerBotMarketDatabase.js");
  assert.match(dbSrc, /PRAGMA cache_size = -32768; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0;/);

  // 2. Mirror client issued_at + 300ms nudge + maxStaleMs
  const mirrorSrc = readBot("playerBotMarketMirrorClient.js");
  assert.match(mirrorSrc, /issued_at:\s*raw\.issued_at/);
  assert.match(mirrorSrc, /MIN_NUDGE_INTERVAL_MS\s*=\s*300\b/);
  assert.match(mirrorSrc, /maxStaleMs/);
  assert.match(mirrorSrc, /getMirrorStats/);

  // 3. Real SQLite DB: verify buildSeedReferencePriceQuery binds (owner_id, is_corp, state)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pb-mkt-pr-"));
  const dbPath = path.join(dir, "market.sqlite");
  let worker = null;
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA page_size = 4096;
      PRAGMA journal_mode = WAL;
      CREATE TABLE seed_stock (
        station_id INTEGER, solar_system_id INTEGER, region_id INTEGER,
        type_id INTEGER, price REAL, quantity INTEGER
      );
      CREATE INDEX idx_seed_stock_region_type_price ON seed_stock(region_id, type_id, price);
      CREATE TABLE market_orders (
        order_id INTEGER PRIMARY KEY, owner_id INTEGER, is_corp INTEGER,
        station_id INTEGER, solar_system_id INTEGER, region_id INTEGER,
        type_id INTEGER, bid INTEGER, state TEXT, price REAL,
        vol_remaining INTEGER, min_volume INTEGER, issued_at INTEGER, updated_at INTEGER
      );
      CREATE INDEX idx_market_orders_owner_state ON market_orders(owner_id, is_corp, state, updated_at);
      INSERT INTO seed_stock VALUES (60003760, 30000142, 10000002, 34, 5.5, 100000);
      INSERT INTO market_orders VALUES (1, 0, 0, 60003760, 30000142, 10000002, 34, 0, 'filled', 4.0, 0, 1, 1, 1);
      INSERT INTO market_orders VALUES (2, 140000001, 0, 60003760, 30000142, 10000002, 34, 0, 'open', 5.2, 500, 1, 100, 100);
    `);

    const econSrc = readBot("playerBotEconomyRuntime.js");
    assert.match(econSrc, /AND is_corp IN \(0, 1\)/);
    assert.match(econSrc, /shutdownSnapshotWorker/);

    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT min(price) AS price FROM market_orders " +
      "WHERE type_id = ? AND station_id != 0 AND price > 0 AND vol_remaining > 0 " +
      "AND owner_id = 0 AND is_corp IN (0, 1) AND bid = 0 AND state = 'open' AND region_id IN (?)",
    ).all(34, 10000002);
    const planText = plan.map((r) => String(r.detail || "")).join(" | ");
    assert.match(planText, /idx_market_orders_owner_state/);
    assert.match(planText, /owner_id=\?.*is_corp=\?.*state=\?/);
    db.close();

    // 4. Real persistent snapshot worker: reuses ONE thread, sets -65536 cache, supports seedOnly
    const workerFile = path.join(BOTS, "playerBotMarketSnapshot.worker.js");
    worker = new Worker(workerFile, {
      workerData: { persistent: true, file: dbPath },
      execArgv: [],
    });
    const callWorker = (payload) => new Promise((resolve, reject) => {
      const id = Math.floor(Math.random() * 1e9);
      const onMessage = (msg) => {
        if (!msg || msg.id !== id) return;
        worker.off("message", onMessage);
        resolve(msg);
      };
      worker.on("message", onMessage);
      worker.once("error", reject);
      worker.postMessage({ id, ...payload });
    });

    const diag1 = await callWorker({ type: "diagnostics", file: dbPath });
    assert.equal(diag1.ok, true, diag1.error || "diagnostics failed");
    assert.equal(diag1.diagnostics.cacheSize, -65536);
    assert.deepEqual(diag1.diagnostics.populatedSeedRegions, [10000002]);

    const ref = await callWorker({ file: dbPath, referenceIDs: [34], regions: [10000002], seedOnly: true });
    assert.equal(ref.ok, true, ref.error || "reference query failed");
    assert.equal(ref.seedOnly, true);
    assert.deepEqual(ref.candidates, [{ typeID: 34, seedPrice: 5.5, jitaPrice: 0 }]);

    const diag2 = await callWorker({ type: "diagnostics", file: dbPath });
    assert.equal(diag2.diagnostics.threadId, diag1.diagnostics.threadId);
    assert.equal(diag2.diagnostics.requestCount, 1);

    worker.postMessage({ type: "shutdown" });
    await new Promise((resolve) => worker.once("exit", resolve));
    worker = null;
  } finally {
    if (worker) await worker.terminate().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scheduler storm cure: dormancy decouples players vs liveBudget watched, quietTravel stretches idle recheck, nav wakes cycle-step", () => {
  const dormancy = require(path.join(BOTS, "playerBotDormancyRuntime.js"));
  const future = Date.now() + 600_000;
  const routeTask = {
    status: "queued",
    progress: { quiet: { arriveAtMs: future, path: [30000142, 30000144], jump: false } },
  };
  const origTasks = dormancy._testing.deps.tasks;
  try {
    dormancy._testing.deps.tasks = () => ({ getTask: (id) => (id === "PBT-1" ? routeTask : null) });
    // Touching liveBudget hub (watched) with 0 real players STILL sleeps
    const sleep = dormancy.check(140000001, {
      operation: { status: "active", kind: "relocate", routeTaskID: "PBT-1" },
      record: { solarSystemID: 30000142, stationID: 60003760 },
      watched: new Set([30000142]),
      players: new Set(),
    });
    assert.ok(sleep && sleep.wakeAtMs === future);

    // Real player on quiet.path wakes immediately
    const woken = dormancy.check(140000001, {
      operation: { status: "active", kind: "relocate", routeTaskID: "PBT-1" },
      record: { solarSystemID: 30000142, stationID: 60003760 },
      watched: new Set([30000142]),
      players: new Set([30000144]),
    });
    assert.equal(woken, null);

    // Docked holding sleeps unconditionally even if watched & players contain system
    const holding = dormancy.check(140000002, {
      operation: { status: "holding" },
      record: { solarSystemID: 30000142, stationID: 60003760 },
      watched: new Set([30000142]),
      players: new Set([30000142]),
    });
    assert.ok(holding && holding.hold === true);
  } finally {
    dormancy._testing.deps.tasks = origTasks;
  }

  const vm = require("node:vm");
  const quietSrc = readBot("playerBotQuietTravelRuntime.js");
  const fnStart = quietSrc.indexOf("const QUIET_IDLE_RECHECK_MS");
  const fnEnd = quietSrc.indexOf("\nfunction ", quietSrc.indexOf("function quietRecheckDelayMs"));
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const ctx = { DEFAULTS: { recheckMs: 30_000 }, Math, Number, Set };
  vm.runInNewContext(`${quietSrc.slice(fnStart, fnEnd)}\nthis.quietRecheckDelayMs = quietRecheckDelayMs;`, ctx);
  const now = 1_000_000;
  assert.equal(
    ctx.quietRecheckDelayMs({ arriveAtMs: now + 900_000, jump: true }, new Set([30000142]), now),
    600_000,
  );
  assert.equal(
    ctx.quietRecheckDelayMs({ arriveAtMs: now + 900_000, jump: false }, new Set(), now),
    180_000,
  );
  assert.equal(
    ctx.quietRecheckDelayMs({ arriveAtMs: now + 900_000, jump: false }, new Set([30000142]), now),
    30_000,
  );

  const autonomySrc = readBot("playerBotAutonomyRuntime.js");
  assert.match(autonomySrc, /wakeIndustryCycleStep\(provider\.characterID/);
  const spaceSrc = readBot("playerBotSpaceRuntime.js");
  assert.match(spaceSrc, /players:\s*seenPlayers/);
  assert.match(spaceSrc, /wakeEarlier/);
  const opSrc = readBot("playerBotOperationRuntime.js");
  assert.match(opSrc, /routeBoundChanged/);
  const indSrc = readBot("playerBotIndustryCycleRuntime.js");
  assert.match(indSrc, /routeBoundChanged/);
});

test("main-thread stall elimination: warMobilization peekState/O(N), planetary cooperative scan, director slicing, siteUpkeep 40ms/2", () => {
  const mobSrc = readBot("playerBotWarMobilizationRuntime.js");
  assert.match(mobSrc, /function peekState\(/);
  assert.match(mobSrc, /buildMobilizationRosterContext/);
  assert.match(mobSrc, /yieldMobilizationTurn/);

  const piSrc = readBot("playerBotPlanetaryRuntime.js");
  assert.match(piSrc, /scanColoniesForCharactersCooperative/);
  assert.match(piSrc, /reconcileAutoExportPoliciesDurable/);

  const dirSrc = readBot("playerBotDirectorRuntime.js");
  assert.match(dirSrc, /global-world-upkeep/);
  assert.match(dirSrc, /MAX_CAPSULE_RECOVERIES_PER_PASS\s*=\s*8\b/);
  assert.match(dirSrc, /planDirectorUpgradeStation/);
  assert.match(dirSrc, /budget\.waitFor\(/);

  const fitCatSrc = readBot("playerBotFitCatalogRuntime.js");
  assert.match(fitCatSrc, /8192|8_192/);

  const conflictSrc = readBot("playerBotStructureConflictWarRuntime.js");
  assert.match(conflictSrc, /options\.allowUnarmed/);

  const grievSrc = readBot("playerBotGrievanceRuntime.js");
  assert.match(grievSrc, /function listHostilePairs\(/);
  const allianceSrc = readBot("playerBotAllianceFormationRuntime.js");
  assert.match(allianceSrc, /listHostilePairs/);

  const siteUpkeep = require(path.join(BOTS, "playerBotSiteUpkeepRuntime.js"));
  assert.equal(siteUpkeep.PASS_BUDGET_MS, 40);
  assert.equal(siteUpkeep.PURGE_CHUNK, 2);

  const makerSrc = readBot("playerBotMarketMakerRuntime.js");
  assert.match(makerSrc, /MAX_PASS_MS\s*=\s*2_000|2000/);
  assert.match(makerSrc, /MAX_TRADERS_PER_PASS\s*=\s*6\b/);

  const ansiblexSrc = readBot("playerBotAnsiblexRuntime.js");
  assert.match(ansiblexSrc, /refusedPairs/);
});

test("runtime stability: zero-offense miner/combatStep/fightBack, single-flight droneCapacityReady, T1 refit variant match, and clean PR hygiene", () => {
  const minerSrc = readBot("playerBotMinerDefenseRuntime.js");
  assert.match(minerSrc, /canLaunchDrones/);
  const stepSrc = readBot("playerBotCombatStepRuntime.js");
  assert.match(stepSrc, /hasCombatAction/);
  const fbSrc = readBot("playerBotFightBackRuntime.js");
  assert.match(fbSrc, /reason:\s*"no-offense"/);
  const fitSrc = readBot("playerBotCombatFitRuntime.js");
  assert.match(fitSrc, /minSingleDroneBw/);
  const opSrc = readBot("playerBotOperationRuntime.js");
  assert.match(opSrc, /isFitVariantMatch/);
  assert.match(opSrc, /totalMissingAfterShip/);
  assert.match(opSrc, /noteRefitFailure/);

  // Hygiene: zero mod-host / virtual-module artifacts in any server file
  for (const name of fs.readdirSync(BOTS)) {
    if (!name.endsWith(".js")) continue;
    const text = readBot(name);
    assert.doesNotMatch(text, /evejs-playerbots-inject:/, name);
    assert.doesNotMatch(text, /__pbResolveVirtualWorkerPath/, name);
    assert.doesNotMatch(text, /EVEJS_MODS_SKIP/, name);
  }
});
