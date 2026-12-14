"use strict";
// Read-only market planning snapshot worker (persistent reusable + legacy one-shot).
// No game-state authority in this worker.
const fs = require("node:fs");
const { parentPort, workerData, isMainThread, threadId } = require("node:worker_threads");
if (isMainThread || !parentPort) throw new Error("Market snapshot requires a worker");
const { DatabaseSync } = require("node:sqlite");

const JITA_SYSTEM_ID = 30000142;
const SEED_REGIONS_TTL_MS = 300_000;
const MAX_STMT_CACHE = 128;

let db = null;
let openedFile = null;
let openedFileId = null;
let stmtCache = new Map();
let populatedSeedRegions = null;
let populatedSeedRegionsAt = 0;
let requestCount = 0;

function closeDb() {
  if (db) {
    try { db.close(); } catch (_) {}
  }
  db = null;
  openedFile = null;
  openedFileId = null;
  stmtCache = new Map();
  populatedSeedRegions = null;
  populatedSeedRegionsAt = 0;
}

function statFileId(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st && st.isFile() ? `${st.dev}:${st.ino}` : null;
  } catch (_) {
    return null;
  }
}

function ensureDb(filePath) {
  if (typeof filePath !== "string" || !filePath) {
    throw new Error("Missing market snapshot database path");
  }
  const fileId = statFileId(filePath);
  if (db && (openedFile !== filePath || (fileId && openedFileId && openedFileId !== fileId))) {
    closeDb();
  }
  if (!db) {
    db = new DatabaseSync(filePath, { readOnly: true });
    try {
      db.exec(
        "PRAGMA busy_timeout = 25; " +
        "PRAGMA cache_size = -65536; " +
        "PRAGMA temp_store = MEMORY; " +
        "PRAGMA mmap_size = 0;",
      );
    } catch (_) {}
    openedFile = filePath;
    openedFileId = fileId;
    stmtCache = new Map();
    populatedSeedRegions = null;
    populatedSeedRegionsAt = 0;
  }
  return db;
}

function getPrepared(database, sql) {
  let stmt = stmtCache.get(sql);
  if (!stmt) {
    stmt = database.prepare(sql);
    if (stmtCache.size >= MAX_STMT_CACHE) {
      stmtCache.delete(stmtCache.keys().next().value);
    }
    stmtCache.set(sql, stmt);
  }
  return stmt;
}

function normalizeRegions(regionIDs) {
  return [...new Set((Array.isArray(regionIDs) ? regionIDs : [])
    .map((regionID) => Math.trunc(Number(regionID)))
    .filter((regionID) => Number.isSafeInteger(regionID) && regionID >= 0))];
}

function getPopulatedSeedRegions(database) {
  const now = Date.now();
  if (populatedSeedRegions && populatedSeedRegions.size > 0 && now - populatedSeedRegionsAt < SEED_REGIONS_TTL_MS) {
    return populatedSeedRegions;
  }
  const set = new Set();
  try {
    const rows = getPrepared(database, "SELECT DISTINCT region_id FROM seed_stock").all();
    for (let i = 0; i < rows.length; i += 1) {
      const regionID = Math.trunc(Number(rows[i] && rows[i].region_id));
      if (Number.isSafeInteger(regionID) && regionID >= 0) set.add(regionID);
    }
  } catch (_) {
    return null;
  }
  populatedSeedRegions = set;
  populatedSeedRegionsAt = now;
  return set;
}

function resolveSeedRegions(database, callerRegions) {
  const normalized = normalizeRegions(callerRegions);
  const populated = getPopulatedSeedRegions(database);
  if (!normalized.length) {
    return { seedRegions: [], impossible: Boolean(populated && populated.size === 0) };
  }
  if (!populated) {
    return { seedRegions: normalized, impossible: false };
  }
  const intersected = normalized.filter((regionID) => populated.has(regionID));
  return {
    seedRegions: intersected,
    impossible: intersected.length === 0,
  };
}

function buildSeedStockOffersSql(seedRegions) {
  if (!seedRegions.length) {
    return "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
      "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock WHERE type_id = ? AND quantity > 0";
  }
  const placeholders = seedRegions.map(() => "?").join(",");
  return "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
    "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock " +
    `WHERE region_id IN (${placeholders}) AND type_id = ? AND quantity > 0`;
}

function buildMarketOrdersOffersSql(orderRegions) {
  if (!orderRegions.length) {
    return "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
      "type_id AS typeID, price, vol_remaining AS quantity, owner_id AS ownerID FROM market_orders " +
      "WHERE type_id = ? AND bid = 0 AND state = 'open' AND vol_remaining > 0";
  }
  const placeholders = orderRegions.map(() => "?").join(",");
  return "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
    "type_id AS typeID, price, vol_remaining AS quantity, owner_id AS ownerID FROM market_orders " +
    `WHERE region_id IN (${placeholders}) AND type_id = ? AND bid = 0 AND state = 'open' AND vol_remaining > 0`;
}

function mapOfferRows(rawRows) {
  const out = [];
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    const stationID = Number(row && row.stationID) || 0;
    const price = Number(row && row.price) || 0;
    const quantity = Number(row && row.quantity) || 0;
    if (!stationID || !(price > 0) || !(quantity > 0)) continue;
    out.push({
      stationID,
      solarSystemID: Number(row.solarSystemID) || 0,
      regionID: Number(row.regionID) || 0,
      typeID: Number(row.typeID) || 0,
      price,
      quantity,
      ownerID: Number(row.ownerID) || 0,
    });
  }
  return out;
}

function queryOffers(database, typeID, callerRegions, seedOnly) {
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!database || !numericTypeID) return [];
  const { seedRegions, impossible } = resolveSeedRegions(database, callerRegions);
  const orderRegions = normalizeRegions(callerRegions);
  if (seedOnly) {
    if (impossible) return [];
    const sql = buildSeedStockOffersSql(seedRegions);
    const params = seedRegions.length ? [...seedRegions, numericTypeID] : [numericTypeID];
    return mapOfferRows(getPrepared(database, sql).all(...params));
  }
  if (impossible) {
    const sql = buildMarketOrdersOffersSql(orderRegions);
    const params = orderRegions.length ? [...orderRegions, numericTypeID] : [numericTypeID];
    return mapOfferRows(getPrepared(database, sql).all(...params));
  }
  const sql = buildSeedStockOffersSql(seedRegions) + " UNION ALL " + buildMarketOrdersOffersSql(orderRegions);
  const params = [
    ...(seedRegions.length ? [...seedRegions, numericTypeID] : [numericTypeID]),
    ...(orderRegions.length ? [...orderRegions, numericTypeID] : [numericTypeID]),
  ];
  return mapOfferRows(getPrepared(database, sql).all(...params));
}

function buildSeedReferencePriceQuery(seedRegions, orderRegions, seedOnly, seedImpossible) {
  const seedClause = seedRegions.length ? ` AND region_id IN (${seedRegions.map(() => "?").join(",")})` : "";
  const orderClause = orderRegions.length ? ` AND region_id IN (${orderRegions.map(() => "?").join(",")})` : "";
  if (seedOnly) {
    if (seedImpossible) return null;
    return {
      sql: "SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0" + seedClause,
      paramsFor: (id) => [id, ...seedRegions],
    };
  }
  if (seedImpossible) {
    return {
      sql: "SELECT MIN(price) AS price FROM market_orders WHERE type_id = ? AND station_id != 0 AND owner_id = 0 AND is_corp IN (0, 1) AND bid = 0 AND state = 'open' AND price > 0 AND vol_remaining > 0" + orderClause,
      paramsFor: (id) => [id, ...orderRegions],
    };
  }
  return {
    sql: "SELECT MIN(price) AS price FROM (" +
      "SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0" + seedClause +
      " UNION ALL " +
      "SELECT MIN(price) AS price FROM market_orders WHERE type_id = ? AND station_id != 0 AND owner_id = 0 AND is_corp IN (0, 1) AND bid = 0 AND state = 'open' AND price > 0 AND vol_remaining > 0" + orderClause +
      ")",
    paramsFor: (id) => [id, ...seedRegions, id, ...orderRegions],
  };
}

function readReferencePrices(database, ids, callerRegions, seedOnly) {
  const { seedRegions, impossible } = resolveSeedRegions(database, callerRegions);
  const orderRegions = normalizeRegions(callerRegions);
  const query = buildSeedReferencePriceQuery(seedRegions, orderRegions, seedOnly, impossible);
  const seedStmt = query ? getPrepared(database, query.sql) : null;
  const jitaStmt = getPrepared(database, "SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND solar_system_id = ? AND quantity > 0");
  return ids.map((typeID) => {
    const seedPrice = seedStmt ? (Number(seedStmt.get(...query.paramsFor(typeID))?.price) || 0) : 0;
    const jitaPrice = seedPrice > 0 ? 0 : (Number(jitaStmt.get(typeID, JITA_SYSTEM_ID)?.price) || 0);
    return {
      typeID,
      seedPrice,
      jitaPrice: Number.isFinite(jitaPrice) && jitaPrice > 0 ? jitaPrice : 0,
    };
  });
}

function scoreSnapshotStationsForPackage(needs, offersByType) {
  const normalizedNeeds = (Array.isArray(needs) ? needs : [])
    .map((need) => ({
      typeID: Math.trunc(Number(need && need.typeID)) || 0,
      quantity: Math.max(1, Math.trunc(Number(need && need.quantity)) || 1),
    }))
    .filter((need) => need.typeID > 0);
  const stations = new Map();
  for (const need of normalizedNeeds) {
    const offers = offersByType instanceof Map
      ? offersByType.get(need.typeID)
      : offersByType && offersByType[need.typeID];
    const byStation = new Map();
    for (const offer of Array.isArray(offers) ? offers : []) {
      const stationID = Number(offer && offer.stationID) || 0;
      const quantity = Number(offer && offer.quantity) || 0;
      const price = Number(offer && offer.price) || 0;
      if (!stationID || quantity <= 0 || price <= 0) continue;
      if (!byStation.has(stationID)) byStation.set(stationID, []);
      byStation.get(stationID).push({ quantity, price });
    }
    for (const [stationID, stationOffers] of byStation) {
      let remaining = need.quantity;
      let cost = 0;
      let available = 0;
      for (const offer of stationOffers.sort((left, right) => left.price - right.price)) {
        const quantity = Math.min(remaining, offer.quantity);
        if (quantity <= 0) break;
        cost += quantity * offer.price;
        remaining -= quantity;
        available += quantity;
      }
      const entry = stations.get(stationID) || {
        stationID,
        coverage: 0,
        completeTypes: 0,
        totalTypes: normalizedNeeds.length,
        estimatedCost: 0,
        isJita: false,
      };
      entry.coverage += Math.min(available, need.quantity);
      entry.completeTypes += remaining <= 0 ? 1 : 0;
      entry.estimatedCost += cost;
      stations.set(stationID, entry);
    }
  }
  const totalUnits = normalizedNeeds.reduce((sum, need) => sum + need.quantity, 0);
  return [...stations.values()].map((entry) => ({
    ...entry,
    totalUnits,
    complete: entry.completeTypes === entry.totalTypes,
  })).sort((left, right) =>
    Number(right.complete) - Number(left.complete) ||
    Number(left.isJita) - Number(right.isJita) ||
    right.coverage - left.coverage ||
    left.estimatedCost - right.estimatedCost ||
    left.stationID - right.stationID);
}

function handleTask(task) {
  requestCount += 1;
  const database = ensureDb(task.file || (workerData && workerData.file));
  const seedOnly = task.seedOnly === true;
  const callerRegions = Array.isArray(task.regions) ? task.regions : [];

  if (task.referenceIDs) {
    const ids = task.referenceIDs;
    if (!Array.isArray(ids) || ids.length > 512 || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
      throw new Error("Invalid reference-price request");
    }
    const candidates = readReferencePrices(database, ids, callerRegions, seedOnly);
    return { ok: true, candidates, seedOnly };
  }

  if (task.colony) {
    const { typeID, maxPrice } = task.colony;
    if (!Number.isSafeInteger(typeID) || typeID <= 0 || !Number.isFinite(maxPrice) || maxPrice <= 0) {
      throw new Error("Invalid colony supply request");
    }
    const { seedRegions, impossible } = resolveSeedRegions(database, callerRegions);
    const orderRegions = normalizeRegions(callerRegions);
    let candidates = [];
    if (seedOnly) {
      if (!impossible) {
        const subSql = buildSeedStockOffersSql(seedRegions);
        const sql = `SELECT stationID, min(price) AS price FROM (${subSql}) WHERE stationID > 0 AND price > 0 AND price <= ? AND quantity >= 1 GROUP BY stationID LIMIT 40001`;
        const params = [...(seedRegions.length ? [...seedRegions, typeID] : [typeID]), maxPrice];
        candidates = getPrepared(database, sql).all(...params);
      }
    } else if (impossible) {
      const subSql = buildMarketOrdersOffersSql(orderRegions);
      const sql = `SELECT stationID, min(price) AS price FROM (${subSql}) WHERE stationID > 0 AND price > 0 AND price <= ? AND quantity >= 1 GROUP BY stationID LIMIT 40001`;
      const params = [...(orderRegions.length ? [...orderRegions, typeID] : [typeID]), maxPrice];
      candidates = getPrepared(database, sql).all(...params);
    } else {
      const subSql = buildSeedStockOffersSql(seedRegions) + " UNION ALL " + buildMarketOrdersOffersSql(orderRegions);
      const sql = `SELECT stationID, min(price) AS price FROM (${subSql}) WHERE stationID > 0 AND price > 0 AND price <= ? AND quantity >= 1 GROUP BY stationID LIMIT 40001`;
      const params = [
        ...(seedRegions.length ? [...seedRegions, typeID] : [typeID]),
        ...(orderRegions.length ? [...orderRegions, typeID] : [typeID]),
        maxPrice,
      ];
      candidates = getPrepared(database, sql).all(...params);
    }
    if (candidates.length > 40000) throw new Error("Colony supply snapshot row budget exceeded");
    return { ok: true, candidates, seedOnly };
  }

  if (task.listing) {
    const { typeID, regionID, botOwnerIDs } = task.listing;
    const regions = regionID > 0 && callerRegions.length
      ? callerRegions.filter((id) => id === 0 || id === regionID)
      : callerRegions;
    const targetRegions = regions.length ? regions : callerRegions;
    const asks = queryOffers(database, typeID, targetRegions, seedOnly);
    const bids = [];
    if (!seedOnly) {
      const owners = new Set(Array.isArray(botOwnerIDs) ? botOwnerIDs : []);
      const bidSQL = "SELECT order_id, owner_id, is_corp, station_id, solar_system_id, region_id, type_id, price, vol_remaining, min_volume " +
        "FROM market_orders WHERE bid = 1 AND state = 'open' AND vol_remaining > 0 AND solar_system_id != ? AND type_id = ?" +
        (regionID > 0 ? " AND region_id = ?" : "") + " ORDER BY price DESC, issued_at";
      for (const row of getPrepared(database, bidSQL).iterate(JITA_SYSTEM_ID, typeID, ...(regionID > 0 ? [regionID] : []))) {
        if (owners.has(Number(row.owner_id))) continue;
        bids.push({ ...row, listingBid: true });
        if (bids.length >= 100) break;
      }
    }
    const best = new Map();
    asks.forEach((row, index) => {
      if (regionID && row.regionID && row.regionID !== regionID) return;
      const key = `${row.stationID}:${row.ownerID}`;
      const previous = best.get(key);
      if (previous === undefined || row.price < asks[previous].price) best.set(key, index);
    });
    const candidates = [...best.values()].sort((a, b) => a - b).map((index) => asks[index]).concat(bids);
    if (candidates.length > 40000) throw new Error("Listing snapshot row budget exceeded");
    return { ok: true, candidates, seedOnly };
  }

  const rows = [];
  let count = 0;
  const needs = Array.isArray(task.needs) ? task.needs : null;
  const ids = needs ? [...new Set(needs.map((need) => need.typeID))] : (Array.isArray(task.ids) ? task.ids : []);
  const stockMode = Boolean(needs && Array.isArray(task.hubs));
  const mirrorOffersMap = Array.isArray(task.mirrorOffers) ? new Map(task.mirrorOffers) : null;

  if (stockMode) {
    const hubs = task.hubs;
    if (!hubs.length) return { ok: true, candidates: [], seedOnly };
    const hubPlaceholders = hubs.map(() => "?").join(",");
    const { seedRegions, impossible } = resolveSeedRegions(database, callerRegions);
    const orderRegions = normalizeRegions(callerRegions);
    let statement = null;
    let paramsMode = "none";
    if (seedOnly) {
      if (!impossible) {
        const subSql = buildSeedStockOffersSql(seedRegions);
        statement = getPrepared(database, `SELECT stationID, total(quantity) AS quantity, min(price) AS price FROM (${subSql}) WHERE stationID IN (${hubPlaceholders}) AND quantity > 0 AND price > 0 GROUP BY stationID`);
        paramsMode = "seed";
      }
    } else if (impossible) {
      const subSql = buildMarketOrdersOffersSql(orderRegions);
      statement = getPrepared(database, `SELECT stationID, total(quantity) AS quantity, min(price) AS price FROM (${subSql}) WHERE stationID IN (${hubPlaceholders}) AND quantity > 0 AND price > 0 GROUP BY stationID`);
      paramsMode = "orders";
    } else {
      const subSql = buildSeedStockOffersSql(seedRegions) + " UNION ALL " + buildMarketOrdersOffersSql(orderRegions);
      statement = getPrepared(database, `SELECT stationID, total(quantity) AS quantity, min(price) AS price FROM (${subSql}) WHERE stationID IN (${hubPlaceholders}) AND quantity > 0 AND price > 0 GROUP BY stationID`);
      paramsMode = "both";
    }
    for (const id of ids) {
      let offers = [];
      if (statement) {
        let params;
        if (paramsMode === "seed") {
          params = [...(seedRegions.length ? [...seedRegions, id] : [id]), ...hubs];
        } else if (paramsMode === "orders") {
          params = [...(orderRegions.length ? [...orderRegions, id] : [id]), ...hubs];
        } else {
          params = [
            ...(seedRegions.length ? [...seedRegions, id] : [id]),
            ...(orderRegions.length ? [...orderRegions, id] : [id]),
            ...hubs,
          ];
        }
        offers = statement.all(...params);
      }
      if (seedOnly && mirrorOffersMap) {
        const extra = mirrorOffersMap.get(id);
        if (Array.isArray(extra) && extra.length) {
          offers = offers.length ? offers.concat(extra) : extra;
        }
      }
      count += offers.length;
      if (count > 250000) throw new Error("Market snapshot row budget exceeded");
      rows.push([id, offers]);
    }
    const byType = new Map(rows);
    const candidates = [];
    for (const hubID of hubs) {
      const items = [];
      let value = 0;
      for (const need of needs) {
        let available = 0;
        let cheapest = Infinity;
        for (const offer of byType.get(need.typeID) || []) {
          if (offer.stationID !== hubID || !(offer.quantity > 0 && offer.price > 0)) continue;
          available += offer.quantity;
          cheapest = Math.min(cheapest, offer.price);
        }
        if (!available) continue;
        const quantity = Math.min(need.quantity, available);
        items.push({ typeID: need.typeID, quantity, referencePrice: cheapest });
        value += quantity * cheapest;
      }
      if (items.length) candidates.push({ hubID, items: items.slice(0, 20), coverage: items.length / needs.length, value });
    }
    return { ok: true, candidates, seedOnly };
  }

  for (const id of ids) {
    let offers = queryOffers(database, id, callerRegions, seedOnly);
    if (seedOnly && needs && mirrorOffersMap) {
      const extra = mirrorOffersMap.get(id);
      if (Array.isArray(extra) && extra.length) {
        offers = offers.length ? offers.concat(extra) : extra;
      }
    }
    count += offers.length;
    if (count > 250000) throw new Error("Market snapshot row budget exceeded");
    rows.push([id, offers]);
  }
  if (needs) {
    const candidates = scoreSnapshotStationsForPackage(needs, new Map(rows));
    if (candidates.length > 40000) throw new Error("Upgrade planning station budget exceeded");
    return { ok: true, candidates, seedOnly };
  }
  return { ok: true, rows, seedOnly };
}

function readPragmaScalar(database, pragma) {
  const row = database.prepare(pragma).get();
  if (!row || typeof row !== "object") return NaN;
  const vals = Object.values(row);
  return vals.length ? Number(vals[0]) : NaN;
}

function readDiagnostics(filePath) {
  const database = ensureDb(filePath || (workerData && workerData.file));
  const populated = getPopulatedSeedRegions(database);
  return {
    ok: true,
    diagnostics: {
      threadId,
      cacheSize: readPragmaScalar(database, "PRAGMA cache_size"),
      tempStore: readPragmaScalar(database, "PRAGMA temp_store"),
      mmapSize: readPragmaScalar(database, "PRAGMA mmap_size"),
      busyTimeout: readPragmaScalar(database, "PRAGMA busy_timeout"),
      populatedSeedRegions: populated ? [...populated].sort((a, b) => a - b) : [],
      requestCount,
    },
  };
}

if (workerData && workerData.persistent === true) {
  if (workerData.file) {
    try { ensureDb(workerData.file); } catch (_) {}
  }
  parentPort.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "shutdown") {
      closeDb();
      try { parentPort.close(); } catch (_) {}
      return;
    }
    if (msg.type === "diagnostics") {
      try {
        parentPort.postMessage({ id: msg.id, ...readDiagnostics(msg.file) });
      } catch (error) {
        parentPort.postMessage({ id: msg.id, ok: false, error: String(error && error.message || error).slice(0, 160) });
      }
      return;
    }
    try {
      const result = handleTask(msg);
      parentPort.postMessage({ id: msg.id, ...result });
    } catch (error) {
      parentPort.postMessage({ id: msg.id, ok: false, error: String(error && error.message || error).slice(0, 160) });
    }
  });
} else {
  try {
    const result = handleTask(workerData || {});
    closeDb();
    parentPort.postMessage(result);
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String(error && error.message || error).slice(0, 160) });
  } finally {
    closeDb();
  }
}
