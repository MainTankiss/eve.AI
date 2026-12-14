"use strict";

// Where the playerbot economy trades. Jita holds the only seeded market:
// bots buy there only when the accessible regional market has no non-Jita
// stock, and never sell there.
// Their own market forms at the bot hub, one jump away, from what they mine,
// build and list. Player buy orders anywhere are read from the market
// database (read-only) so bots can fill them by courier or manufacture.

const path = require("path");

const JITA_SYSTEM_ID = 30000142;
// Jita IV - Moon 4: canonical seed station and fallback if its offer is out.
const JITA_BUY_STATION_ID = 60003760;
// New Caldari II - Kaalakiota Corporation Factory: factory, belts in system,
// 0.95 security, one jump from Jita.
const BOT_HUB_STATION_ID = 60014935;
// Each pilot sells, buys and builds from the hub of its own empire, so the
// roster does not converge on one station. Bots never trade in Jita.
const REGIONAL_HUB_STATION_IDS = Object.freeze({
  1: 60014935, // Caldari: New Caldari II - Kaalakiota Corporation Factory
  2: 60005686, // Minmatar: Hek VIII - Moon 12 - Boundless Creation Factory
  4: 60008494, // Amarr: Amarr VIII (Oris) - Emperor Family Academy
  8: 60011866, // Gallente: Dodixie IX - Moon 20 - Federation Navy Assembly Plant
});

function hubStationForRace(raceID) {
  return REGIONAL_HUB_STATION_IDS[Number(raceID)] || BOT_HUB_STATION_ID;
}

// A bot's own hub; pilots created before hubs existed keep New Caldari.
function getHubStationIDForBot(botOrCharacterID) {
  let bot = botOrCharacterID && typeof botOrCharacterID === "object" ? botOrCharacterID : null;
  if (!bot || !Number(bot.hubStationID)) {
    const characterID = Number(bot ? bot.characterID : botOrCharacterID) || 0;
    if (characterID) {
      try {
        const runtime = economyBotRuntimeRef || (economyBotRuntimeRef = require("./playerBotRuntime"));
        const record = typeof runtime.getBotByCharacterID === "function" ? runtime.getBotByCharacterID(characterID) : null;
        if (record) bot = record;
      } catch (_) {
        // Fall through to the shared hub.
      }
    }
  }
  const hubStationID = Number(bot && bot.hubStationID) || 0;
  return Object.values(REGIONAL_HUB_STATION_IDS).includes(hubStationID) ? hubStationID : BOT_HUB_STATION_ID;
}

let marketDatabase = null;
const MARKET_SUPPLY_CACHE_MS = 30_000;
const MARKET_SUPPLY_CACHE_MAX_ENTRIES = 2048;
const marketSupplyCache = new Map();
const marketSupplyRegionQueryCache = new WeakMap();
let marketSupplyRegionIDs = null;

function readMarketSupplyCache(cache, typeID, now = Date.now()) {
  const entry = cache.get(typeID);
  if (!entry) return null;
  if (now - entry.readAt >= MARKET_SUPPLY_CACHE_MS) {
    cache.delete(typeID);
    return null;
  }
  // Map insertion order is the LRU order: most recently used is last.
  cache.delete(typeID);
  cache.set(typeID, entry);
  return entry.offers;
}

function writeMarketSupplyCache(cache, typeID, offers, readAt = Date.now()) {
  cache.delete(typeID);
  while (cache.size >= MARKET_SUPPLY_CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(typeID, { readAt, offers });
}

let playerBotMarketReader = null;
function openMarketDatabase() {
  if (!playerBotMarketReader) {
    playerBotMarketReader = require("./playerBotMarketDatabase").createMarketReader({
      repoRoot: path.resolve(__dirname, "../../../.."),
      warn: (message) => require("../../utils/logger").warn(message),
    });
  }
  return playerBotMarketReader.open();
}

function getMarketSupplyRegionIDs() {
  if (marketSupplyRegionIDs) return marketSupplyRegionIDs;
  const systems = (economyWorldDataRef || (economyWorldDataRef = require("../../space/worldData"))).getSolarSystems();
  marketSupplyRegionIDs = [...new Set([
    0,
    ...systems.map((system) => Math.trunc(Number(system.regionID) || 0)).filter((regionID) => regionID > 0),
  ])].sort((left, right) => left - right);
  return marketSupplyRegionIDs;
}

function buildSellOffersQuery(regionIDs) {
  const regions = [...new Set((Array.isArray(regionIDs) ? regionIDs : [])
    .map((regionID) => Math.trunc(Number(regionID)))
    .filter((regionID) => Number.isSafeInteger(regionID) && regionID >= 0))];
  if (!regions.length) {
    return {
      sql: "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
        "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock WHERE type_id = ? AND quantity > 0 " +
        "UNION ALL " +
        "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
        "type_id AS typeID, price, vol_remaining AS quantity, owner_id AS ownerID FROM market_orders " +
        "WHERE type_id = ? AND bid = 0 AND state = 'open' AND vol_remaining > 0",
      regions,
    };
  }
  const placeholders = regions.map(() => "?").join(",");
  return {
    sql: "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
      "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock " +
      `WHERE region_id IN (${placeholders}) AND type_id = ? AND quantity > 0 ` +
      "UNION ALL " +
      "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
      "type_id AS typeID, price, vol_remaining AS quantity, owner_id AS ownerID FROM market_orders " +
      `WHERE region_id IN (${placeholders}) AND type_id = ? AND bid = 0 AND state = 'open' AND vol_remaining > 0`,
    regions,
  };
}

function querySellOffers(database, typeID, regionIDs) {
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!database || !numericTypeID) return [];
  const { sql, regions } = buildSellOffersQuery(regionIDs);
  const cacheKey = regions.join(",");
  let cached = marketSupplyRegionQueryCache.get(database);
  if (!cached || cached.key !== cacheKey) {
    cached = { key: cacheKey, statement: database.prepare(sql) };
    marketSupplyRegionQueryCache.set(database, cached);
  }
  const parameters = regions.length
    ? [...regions, numericTypeID, ...regions, numericTypeID]
    : [numericTypeID, numericTypeID];
  return cached.statement.all(...parameters).map((row) => ({
    stationID: Number(row.stationID) || 0,
    solarSystemID: Number(row.solarSystemID) || 0,
    regionID: Number(row.regionID) || 0,
    typeID: Number(row.typeID) || 0,
    price: Number(row.price) || 0,
    quantity: Number(row.quantity) || 0,
    ownerID: Number(row.ownerID) || 0,
  })).filter((row) => row.stationID && row.price > 0 && row.quantity > 0);
}

// R14-A: the corp-market shelf restock needs only the total quantity ONE
// station still holds for one type. listSellOffers materializes every
// universe-wide offer for the type (~5,200 seed_stock rows; getMarketSupply
// RegionIDs covers every region in static space, so its IN list bounds
// nothing) and onShelf filters down to the one station — a multi-second
// synchronous stmt.all() on a cold OS cache against the 36 GB market
// database (measured: 1.9 s cold, 68 ms warm per type). This aggregate uses
// the station-leading indexes and touches one row per side. Region scoping:
// dropping the all-regions IN list keeps the same rows unless a row's
// region_id is absent from static space data, in which case the aggregate
// sees one extra row — strictly more correct, not less.
let stationSellOffersStatementsCache = null; // { db, seed, orders }
function stationSellOffersStatements(db) {
  if (stationSellOffersStatementsCache && stationSellOffersStatementsCache.db === db) {
    return stationSellOffersStatementsCache;
  }
  if (typeof stationSeedStockCache !== "undefined" && stationSeedStockCache) {
    stationSeedStockCache.clear();
  }
  stationSellOffersStatementsCache = {
    db,
    seed: db.prepare(
      "SELECT COALESCE(SUM(quantity), 0) AS total FROM seed_stock " +
      "WHERE station_id = ? AND type_id = ? AND price > 0 AND quantity > 0"),
    orders: db.prepare(
      "SELECT COALESCE(SUM(vol_remaining), 0) AS total FROM market_orders " +
      "WHERE station_id = ? AND type_id = ? AND bid = 0 AND state = 'open' AND price > 0 AND vol_remaining > 0"),
  };
  return stationSellOffersStatementsCache;
}

function sumStationSellOffers(stationID, typeID) {
  const numericStationID = Math.trunc(Number(stationID)) || 0;
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!numericStationID || !numericTypeID) return 0;
  try {
    const db = openMarketDatabase();
    if (!db) return 0;
    const statements = stationSellOffersStatements(db);
    const cacheKey = `${numericStationID}:${numericTypeID}`;
    let seed = readBoundedSeedCache(stationSeedStockCache, cacheKey);
    if (seed === null) {
      seed = Number(statements.seed.get(numericStationID, numericTypeID)?.total) || 0;
      writeBoundedSeedCache(stationSeedStockCache, cacheKey, seed, STATION_SEED_STOCK_CACHE_MAX_ENTRIES);
    }
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const orders = Number(getMirrorSellIndex(mirror).stationTypeQty.get(cacheKey)) || 0;
      return seed + orders;
    }
    const orders = Number(statements.orders.get(numericStationID, numericTypeID)?.total) || 0;
    return seed + orders;
  } catch (_) { return 0; }
}

const ADVISORY_MIRROR_MAX_STALE_MS = 5_000;
const ADVISORY_MIRROR_OPTIONS = Object.freeze({ maxStaleMs: ADVISORY_MIRROR_MAX_STALE_MS });
const SEED_STOCK_SUPPLY_CACHE_MS = 300_000;
const SEED_HAS_OFFER_CACHE_MAX_ENTRIES = 8_192;
const STATION_SEED_STOCK_CACHE_MAX_ENTRIES = 8_192;
const seedStockSupplyCache = new Map();
const seedStockRegionQueryCache = new WeakMap();
const seedHasOfferCache = new Map();
const seedHasOfferStatementCache = new WeakMap();
const hasSellOfferStatementCache = new WeakMap();
const stationSeedStockCache = new Map();
const mirrorSellOffersCache = new WeakMap();
const EMPTY_SELL_OFFERS = Object.freeze([]);
const EMPTY_STATION_TYPE_QTY = new Map();
const EMPTY_OWNER_ZERO_MIN = new Map();

function readSeedStockSupplyCache(cache, typeID, now = Date.now()) {
  const entry = cache.get(typeID);
  if (!entry) return null;
  if (now - entry.readAt >= SEED_STOCK_SUPPLY_CACHE_MS) {
    cache.delete(typeID);
    return null;
  }
  cache.delete(typeID);
  cache.set(typeID, entry);
  return entry.offers;
}

function writeSeedStockSupplyCache(cache, typeID, offers, readAt = Date.now()) {
  cache.delete(typeID);
  while (cache.size >= MARKET_SUPPLY_CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(typeID, { readAt, offers });
}

function readBoundedSeedCache(cache, key, now = Date.now()) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (now - entry.readAt >= SEED_STOCK_SUPPLY_CACHE_MS) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function writeBoundedSeedCache(cache, key, value, maxEntries, readAt = Date.now()) {
  cache.delete(key);
  while (cache.size >= maxEntries) {
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { readAt, value });
}

function buildSeedStockOffersQuery(regionIDs) {
  const regions = [...new Set((Array.isArray(regionIDs) ? regionIDs : [])
    .map((regionID) => Math.trunc(Number(regionID)))
    .filter((regionID) => Number.isSafeInteger(regionID) && regionID >= 0))];
  if (!regions.length) {
    return {
      sql: "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
        "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock WHERE type_id = ? AND quantity > 0",
      regions,
    };
  }
  const placeholders = regions.map(() => "?").join(",");
  return {
    sql: "SELECT station_id AS stationID, solar_system_id AS solarSystemID, region_id AS regionID, " +
      "type_id AS typeID, price, quantity, 0 AS ownerID FROM seed_stock " +
      `WHERE region_id IN (${placeholders}) AND type_id = ? AND quantity > 0`,
    regions,
  };
}

function querySeedStockOffers(database, typeID, regionIDs) {
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!database || !numericTypeID) return [];
  const { sql, regions } = buildSeedStockOffersQuery(regionIDs);
  const cacheKey = regions.join(",");
  let cached = seedStockRegionQueryCache.get(database);
  if (!cached || cached.key !== cacheKey) {
    cached = { key: cacheKey, statement: database.prepare(sql) };
    seedStockRegionQueryCache.set(database, cached);
  }
  const parameters = regions.length ? [...regions, numericTypeID] : [numericTypeID];
  return cached.statement.all(...parameters).map((row) => ({
    stationID: Number(row.stationID) || 0,
    solarSystemID: Number(row.solarSystemID) || 0,
    regionID: Number(row.regionID) || 0,
    typeID: Number(row.typeID) || 0,
    price: Number(row.price) || 0,
    quantity: Number(row.quantity) || 0,
    ownerID: Number(row.ownerID) || 0,
  })).filter((row) => row.stationID && row.price > 0 && row.quantity > 0);
}

function buildSeedStockReferencePriceQuery(regionIDs) {
  const regions = [...new Set((Array.isArray(regionIDs) ? regionIDs : [])
    .map((regionID) => Math.trunc(Number(regionID)))
    .filter((regionID) => Number.isSafeInteger(regionID) && regionID >= 0))];
  const regionClause = regions.length ? ` AND region_id IN (${regions.map(() => "?").join(",")})` : "";
  return {
    sql: "SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0" + regionClause,
    regions,
  };
}

function getMirrorSellIndex(mirror) {
  if (!mirror) {
    return {
      generation: null,
      byType: null,
      stationTypeQty: EMPTY_STATION_TYPE_QTY,
      ownerZeroMinPriceByType: EMPTY_OWNER_ZERO_MIN,
    };
  }
  let cached = mirrorSellOffersCache.get(mirror);
  const generation = mirror.generation;
  if (!cached || cached.generation !== generation) {
    const byType = new Map();
    const stationTypeQty = new Map();
    const ownerZeroMinPriceByType = new Map();
    const sourceRows = Array.isArray(mirror.openOrders)
      ? mirror.openOrders
      : (mirror.openByOrderId instanceof Map ? Array.from(mirror.openByOrderId.values()) : []);
    for (let i = 0; i < sourceRows.length; i += 1) {
      const row = sourceRows[i];
      if (!row) continue;
      if (row.state !== undefined && row.state !== "open") continue;
      if (row.bid === null || row.bid === undefined || Number(row.bid) !== 0) continue;
      const quantity = Number(row.vol_remaining) || 0;
      const price = Number(row.price) || 0;
      const stationID = Number(row.station_id) || 0;
      const rowTypeID = Math.trunc(Number(row.type_id)) || 0;
      if (!rowTypeID || !stationID || !(price > 0) || !(quantity > 0)) continue;
      const ownerID = Number(row.owner_id) || 0;
      const offer = {
        stationID,
        solarSystemID: Number(row.solar_system_id) || 0,
        regionID: Number(row.region_id) || 0,
        typeID: rowTypeID,
        price,
        quantity,
        ownerID,
      };
      let bucket = byType.get(rowTypeID);
      if (!bucket) {
        bucket = [];
        byType.set(rowTypeID, bucket);
      }
      bucket.push(offer);
      const stKey = `${stationID}:${rowTypeID}`;
      stationTypeQty.set(stKey, (stationTypeQty.get(stKey) || 0) + quantity);
      if (ownerID === 0) {
        const prevMin = ownerZeroMinPriceByType.get(rowTypeID);
        if (prevMin === undefined || price < prevMin) {
          ownerZeroMinPriceByType.set(rowTypeID, price);
        }
      }
    }
    cached = { generation, byType, stationTypeQty, ownerZeroMinPriceByType };
    mirrorSellOffersCache.set(mirror, cached);
  }
  return cached;
}

function getMirrorSellOffersForType(mirror, typeID) {
  if (!mirror) return EMPTY_SELL_OFFERS;
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!numericTypeID) return EMPTY_SELL_OFFERS;
  const idx = getMirrorSellIndex(mirror);
  return (idx.byType && idx.byType.get(numericTypeID)) || EMPTY_SELL_OFFERS;
}

function buildListingRowsFromRam(typeID, regionID, seedOffers, mirror, botOwnerIDs) {
  const asksRaw = [];
  for (let i = 0; i < seedOffers.length; i += 1) {
    const row = seedOffers[i];
    if (!row || !row.stationID || !(row.price > 0) || !(row.quantity > 0)) continue;
    if (regionID && row.regionID && row.regionID !== regionID) continue;
    asksRaw.push(row);
  }
  const mirrorAsks = getMirrorSellOffersForType(mirror, typeID);
  for (let i = 0; i < mirrorAsks.length; i += 1) {
    const row = mirrorAsks[i];
    if (!row || !row.stationID || !(row.price > 0) || !(row.quantity > 0)) continue;
    if (regionID && row.regionID && row.regionID !== regionID) continue;
    asksRaw.push(row);
  }
  const best = new Map();
  for (let index = 0; index < asksRaw.length; index += 1) {
    const row = asksRaw[index];
    const k = `${row.stationID}:${row.ownerID}`;
    const previous = best.get(k);
    if (previous === undefined || row.price < asksRaw[previous].price) best.set(k, index);
  }
  const asks = [...best.values()].sort((a, b) => a - b).map((index) => asksRaw[index]);
  let bids = [];
  if (mirror && typeof mirror.getBuyBucket === "function") {
    const botOwnersSet = botOwnerIDs instanceof Set
      ? botOwnerIDs
      : (Array.isArray(botOwnerIDs) ? new Set(botOwnerIDs.map(Number)) : getBotOwnerIDs());
    const ownerSig = getBotOwnerSignature(botOwnersSet);
    const bucket = mirror.getBuyBucket(ownerSig, botOwnersSet);
    bids = selectBuyOrderRows(bucket, 100, typeID, regionID).map((row) => ({ ...row, listingBid: true }));
  }
  return { asks, bids };
}

function compareMirrorDetailedOrderRows(left, right) {
  const leftIssued = left.issued_at;
  const rightIssued = right.issued_at;
  if (leftIssued !== rightIssued) {
    if (leftIssued === null || leftIssued === undefined) return -1;
    if (rightIssued === null || rightIssued === undefined) return 1;
    if (typeof leftIssued === "number" && typeof rightIssued === "number") {
      if (leftIssued !== rightIssued) return leftIssued - rightIssued;
    } else {
      const ls = String(leftIssued);
      const rs = String(rightIssued);
      if (ls !== rs) return ls < rs ? -1 : 1;
    }
  }
  const leftVal = (Number(left.price) || 0) * (Number(left.vol_remaining) || 0);
  const rightVal = (Number(right.price) || 0) * (Number(right.vol_remaining) || 0);
  if (leftVal !== rightVal) return leftVal - rightVal;
  return (Number(left.order_id) || 0) - (Number(right.order_id) || 0);
}

// Bot characters and corporations change rarely, and building the set reads
// every bot's character record. The director asks for it once per candidate
// pilot, so keep it briefly. Callers must not modify the returned set.
const BOT_OWNER_IDS_TTL_MS = 15_000;
let botOwnerIDsCache = null;
let botOwnerIDsCachedAt = 0;

let economyBotRuntimeRef = null;
let economyWorldDataRef = null;

function getBotOwnerIDs() {
  return (typeof economyBotRuntimeRef !== "undefined" ? (economyBotRuntimeRef || (economyBotRuntimeRef = require("./playerBotRuntime"))) : require("./playerBotRuntime")).getMarketBotOwnerIDs();
}

function isJitaStation(stationID) {
  const worldData = typeof economyWorldDataRef !== "undefined" ? (economyWorldDataRef || (economyWorldDataRef = require("../../space/worldData"))) : require("../../space/worldData");
  const station = worldData.getStationByID(Number(stationID));
  if (Number(station && station.solarSystemID) === JITA_SYSTEM_ID) return true;
  try {
    const structure = worldData.getStructureByID(Number(stationID));
    return Number(structure && structure.solarSystemID) === JITA_SYSTEM_ID;
  } catch (_) {
    return false;
  }
}

const preparedStmtCache = new WeakMap();
const buyOrderSnapshotCache = new WeakMap();
const botOwnerSigCache = new WeakMap();
const jitaSellSnapshotCache = new WeakMap();
const EMPTY_BUY_ROWS = Object.freeze([]);
let marketMirrorClient = undefined;

function getMarketMirror(db, options = undefined) {
  if (typeof process !== "undefined" && process.env && process.env.EVEJS_PLAYER_BOTS_MARKET_MIRROR === "0") {
    return null;
  }
  if (!db || db.isRealSqlite !== true || typeof db.filePath !== "string" || !db.filePath || db.filePath === ":memory:") {
    return null;
  }
  if (marketMirrorClient === undefined) {
    try {
      marketMirrorClient = require("./playerBotMarketMirrorClient");
    } catch (_) {
      marketMirrorClient = null;
    }
  }
  return marketMirrorClient ? marketMirrorClient.getMirrorForDb(db, options) : null;
}

function getPreparedStatement(db, sql) {
  let map = preparedStmtCache.get(db);
  if (!map) {
    map = new Map();
    preparedStmtCache.set(db, map);
  }
  let stmt = map.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    map.set(sql, stmt);
  }
  return stmt;
}

function getSqliteDataVersion(db) {
  const isRealSqlite = Boolean(
    db && (db.isRealSqlite === true || (db.constructor && db.constructor.name === "DatabaseSync")),
  );
  let dataVersion = null;
  if (isRealSqlite) {
    try {
      const dvRow = getPreparedStatement(db, "PRAGMA data_version").get();
      if (dvRow && Number.isSafeInteger(Number(dvRow.data_version))) {
        dataVersion = Number(dvRow.data_version);
      }
    } catch (_) {
      dataVersion = null;
    }
  }
  return { isRealSqlite, dataVersion };
}

function isValidCorpFlag(value) {
  return value !== null && value !== undefined && (Number(value) === 0 || Number(value) === 1);
}

function filterBotOwnedRows(rows) {
  // Cleanup may only cancel orders owned by bot characters. A bot can be a
  // member of a human-led corporation; its corporation's orders belong to
  // that corporation and must never be treated as bot-owned cleanup work.
  const runtime = economyBotRuntimeRef || (economyBotRuntimeRef = require("./playerBotRuntime"));
  if (typeof runtime.hasBotProfile === "function") {
    return rows.filter((row) => runtime.hasBotProfile(Number(row.owner_id)));
  }
  const bots = new Set(runtime.listBots()
    .map((bot) => Number(bot.characterID) || 0)
    .filter((characterID) => characterID > 0));
  return rows.filter((row) => bots.has(Number(row.owner_id)));
}

function getBotOwnerSignature(ownerSet) {
  if (!(ownerSet instanceof Set)) return "";
  const cached = botOwnerSigCache.get(ownerSet);
  if (cached && cached.size === ownerSet.size) return cached.sig;
  const sig = [...ownerSet].sort((left, right) => left - right).join(",");
  botOwnerSigCache.set(ownerSet, { size: ownerSet.size, sig });
  return sig;
}

function buildBuyOrderSnapshot(allOpen, botOwnersSet, dataVersion, ownerSig) {
  const all = [];
  const byType = new Map();
  const byRegion = new Map();
  const byTypeRegion = new Map();
  for (let i = 0; i < allOpen.length; i += 1) {
    const row = allOpen[i];
    if (botOwnersSet.has(Number(row.owner_id))) continue;
    all.push(row);
    const rowTypeID = Math.trunc(Number(row.type_id)) || 0;
    const rowRegionID = Math.trunc(Number(row.region_id)) || 0;
    let typeBucket = byType.get(rowTypeID);
    if (!typeBucket) {
      typeBucket = [];
      byType.set(rowTypeID, typeBucket);
    }
    typeBucket.push(row);
    let regionBucket = byRegion.get(rowRegionID);
    if (!regionBucket) {
      regionBucket = [];
      byRegion.set(rowRegionID, regionBucket);
    }
    regionBucket.push(row);
    const typeRegionKey = `${rowTypeID}:${rowRegionID}`;
    let typeRegionBucket = byTypeRegion.get(typeRegionKey);
    if (!typeRegionBucket) {
      typeRegionBucket = [];
      byTypeRegion.set(typeRegionKey, typeRegionBucket);
    }
    typeRegionBucket.push(row);
  }
  return {
    dataVersion,
    ownerSig,
    all,
    byType,
    byRegion,
    byTypeRegion,
  };
}

function selectBuyOrderRows(snapshot, normalizedLimit, normalizedTypeID, normalizedRegionID) {
  const bucket = normalizedTypeID > 0 && normalizedRegionID > 0
    ? snapshot.byTypeRegion.get(`${normalizedTypeID}:${normalizedRegionID}`) || EMPTY_BUY_ROWS
    : normalizedTypeID > 0
      ? snapshot.byType.get(normalizedTypeID) || EMPTY_BUY_ROWS
      : normalizedRegionID > 0
        ? snapshot.byRegion.get(normalizedRegionID) || EMPTY_BUY_ROWS
        : snapshot.all;
  return bucket.slice(0, normalizedLimit).map((row) => ({ ...row }));
}

// Open buy orders placed by players (not bots) outside Jita.
function listPlayerBuyOrders(limit = 50, typeID = null, regionID = null) {
  try {
    const normalizedLimit = Math.max(1, Math.trunc(Number(limit) || 50));
    const normalizedTypeID = Math.trunc(Number(typeID)) || 0;
    const normalizedRegionID = Math.trunc(Number(regionID)) || 0;
    const db = openMarketDatabase();
    if (!db) return [];
    const botOwnersSet = getBotOwnerIDs();
    const ownerSig = getBotOwnerSignature(botOwnersSet);
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const snapshot = mirror.getBuyBucket(ownerSig, botOwnersSet);
      return selectBuyOrderRows(snapshot, normalizedLimit, normalizedTypeID, normalizedRegionID);
    }
    const { isRealSqlite, dataVersion } = getSqliteDataVersion(db);
    if (isRealSqlite && dataVersion !== null) {
      let snapshot = buyOrderSnapshotCache.get(db);
      if (!snapshot || snapshot.dataVersion !== dataVersion || snapshot.ownerSig !== ownerSig) {
        const sql =
          "SELECT order_id, owner_id, is_corp, station_id, solar_system_id, region_id, type_id, price, vol_remaining, min_volume " +
          "FROM market_orders WHERE bid = 1 AND state = 'open' AND vol_remaining > 0 AND solar_system_id != ? " +
          "ORDER BY price DESC, issued_at";
        const allOpen = getPreparedStatement(db, sql).all(JITA_SYSTEM_ID);
        snapshot = buildBuyOrderSnapshot(allOpen, botOwnersSet, dataVersion, ownerSig);
        buyOrderSnapshotCache.set(db, snapshot);
      }
      return selectBuyOrderRows(snapshot, normalizedLimit, normalizedTypeID, normalizedRegionID);
    }
    const botOwners = [...botOwnersSet];
    const typeClause = normalizedTypeID > 0 ? " AND type_id = ?" : "";
    const regionClause = normalizedRegionID > 0 ? " AND region_id = ?" : "";
    const ownerClause = botOwners.length ? ` AND owner_id NOT IN (${botOwners.map(() => "?").join(",")})` : "";
    const parameters = normalizedTypeID > 0
      ? [JITA_SYSTEM_ID, normalizedTypeID, ...(normalizedRegionID ? [normalizedRegionID] : []), ...botOwners, normalizedLimit]
      : [JITA_SYSTEM_ID, ...(normalizedRegionID ? [normalizedRegionID] : []), ...botOwners, normalizedLimit];
    return getPreparedStatement(
      db,
      "SELECT order_id, owner_id, is_corp, station_id, solar_system_id, region_id, type_id, price, vol_remaining, min_volume " +
      "FROM market_orders WHERE bid = 1 AND state = 'open' AND vol_remaining > 0 AND solar_system_id != ? " +
      typeClause + regionClause + ownerClause + " ORDER BY price DESC, issued_at LIMIT ?",
    ).all(...parameters);
  } catch (error) {
    return [];
  }
}

function listPlayerBuyPriceQuotes(limit = 50, typeID = null, regionID = null) {
  return listPlayerBuyOrders(limit, typeID, regionID).map((row) => ({
    stationID: Number(row.station_id) || 0,
    regionID: Number(row.region_id) || 0,
    ownerID: Number(row.owner_id) || 0,
    price: Number(row.price) || 0,
    quantity: Number(row.vol_remaining) || 0,
  }));
}

// Read-only supply used to plan a bot's shopping destination. The trade
// authority still validates the live order when a purchase is submitted; this
// query prevents a pilot from routing to a hub that does not stock its kit.
// Catalog eligibility needs a boolean, not a universe-wide array of orders.
function queryHasSellOffer(database, typeID, regionIDs) {
  const id = Math.trunc(Number(typeID)) || 0;
  if (!database || !id) return false;
  const { sql, regions } = buildSellOffersQuery(regionIDs);
  const cacheKey = regions.join(",");
  const cache = typeof hasSellOfferStatementCache !== "undefined" ? hasSellOfferStatementCache : null;
  let cached = cache ? cache.get(database) : null;
  if (!cached || cached.key !== cacheKey) {
    cached = {
      key: cacheKey,
      statement: database.prepare(`SELECT 1 FROM (${sql}) WHERE stationID != 0 AND price > 0 AND quantity > 0 LIMIT 1`),
    };
    if (cache) cache.set(database, cached);
  }
  const params = regions.length ? [...regions, id, ...regions, id] : [id, id];
  return Boolean(cached.statement.get(...params));
}

function querySeedHasSellOffer(database, typeID, regionIDs) {
  const id = Math.trunc(Number(typeID)) || 0;
  if (!database || !id) return false;
  const regions = [...new Set((Array.isArray(regionIDs) ? regionIDs : [])
    .map((regionID) => Math.trunc(Number(regionID)))
    .filter((regionID) => Number.isSafeInteger(regionID) && regionID >= 0))];
  const cacheKey = regions.join(",");
  let cached = seedHasOfferStatementCache.get(database);
  if (!cached || cached.key !== cacheKey) {
    const sql = regions.length
      ? `SELECT 1 FROM seed_stock WHERE region_id IN (${regions.map(() => "?").join(",")}) AND type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0 LIMIT 1`
      : "SELECT 1 FROM seed_stock WHERE type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0 LIMIT 1";
    cached = { key: cacheKey, statement: database.prepare(sql) };
    seedHasOfferStatementCache.set(database, cached);
  }
  const params = regions.length ? [...regions, id] : [id];
  return Boolean(cached.statement.get(...params));
}

function hasSellOffer(typeID) {
  const id = Math.trunc(Number(typeID)) || 0;
  if (!id) return false;
  const cached = readMarketSupplyCache(marketSupplyCache, id);
  if (cached) return cached.some((offer) => Number(offer && offer.quantity) > 0);
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      if (getMirrorSellOffersForType(mirror, id).length > 0) return true;
      const seedOffers = readSeedStockSupplyCache(seedStockSupplyCache, id);
      if (seedOffers !== null) {
        return seedOffers.some((offer) => Number(offer && offer.quantity) > 0);
      }
      const cachedSeedHas = readBoundedSeedCache(seedHasOfferCache, id);
      if (cachedSeedHas !== null) return cachedSeedHas;
      const found = querySeedHasSellOffer(db, id, getMarketSupplyRegionIDs());
      writeBoundedSeedCache(seedHasOfferCache, id, found, SEED_HAS_OFFER_CACHE_MAX_ENTRIES);
      return found;
    }
    const seedOffers = readSeedStockSupplyCache(seedStockSupplyCache, id);
    if (seedOffers && seedOffers.some((offer) => Number(offer && offer.quantity) > 0)) return true;
    const cachedSeedHas = readBoundedSeedCache(seedHasOfferCache, id);
    if (cachedSeedHas === true) return true;
    return queryHasSellOffer(db, id, getMarketSupplyRegionIDs());
  } catch (_) {
    return listSellOffers(id).some((offer) => Number(offer && offer.quantity) > 0);
  }
}

function listSellOffers(typeID) {
  const numericTypeID = Math.trunc(Number(typeID)) || 0;
  if (!numericTypeID) return [];
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      let seedOffers = readSeedStockSupplyCache(seedStockSupplyCache, numericTypeID);
      if (!seedOffers) {
        seedOffers = querySeedStockOffers(db, numericTypeID, getMarketSupplyRegionIDs());
        writeSeedStockSupplyCache(seedStockSupplyCache, numericTypeID, seedOffers);
      }
      const mirrorOffers = getMirrorSellOffersForType(mirror, numericTypeID);
      if (!mirrorOffers.length) return seedOffers;
      if (!seedOffers.length) return mirrorOffers;
      return [...seedOffers, ...mirrorOffers];
    }
    const cached = readMarketSupplyCache(marketSupplyCache, numericTypeID);
    if (cached) return cached;
    // Market indexes lead with region_id. A type-only scan walks the complete
    // universe-wide seed_stock table for every cold cache entry; querying the
    // same regions present in static space data gives SQLite one bounded index
    // lookup per region while preserving global offer visibility.
    const offers = querySellOffers(db, numericTypeID, getMarketSupplyRegionIDs());
    writeMarketSupplyCache(marketSupplyCache, numericTypeID, offers);
    return offers;
  } catch (_) {
    return [];
  }
}

// The upgrade estimator needs only the lowest seeded ask, not all sell
// orders or station rows. Keep the same eligible regions and planning TTL.
const seedReferenceCache = new Map();
// Keep the scalar SQL identical for synchronous transaction-time validation
// and asynchronous planning. Both readers use the same region universe.
function buildSeedReferencePriceQuery(regions) {
  const regionClause = regions.length ? ` AND region_id IN (${regions.map(() => "?").join(",")})` : "";
  return "SELECT MIN(price) AS price FROM (SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND station_id != 0 AND price > 0 AND quantity > 0" + regionClause + " UNION ALL SELECT MIN(price) AS price FROM market_orders WHERE type_id = ? AND station_id != 0 AND owner_id = 0 AND is_corp IN (0, 1) AND bid = 0 AND state = 'open' AND price > 0 AND vol_remaining > 0" + regionClause + ")";
}
function readSeedReferencePrices(db, ids, regions) {
  const seed = db.prepare(buildSeedReferencePriceQuery(regions));
  const jita = db.prepare("SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND solar_system_id = ? AND quantity > 0");
  return ids.map(typeID => {
    const seedPrice = Number(seed.get(typeID, ...regions, typeID, ...regions)?.price) || 0;
    const jitaPrice = seedPrice > 0 ? 0 : Number(jita.get(typeID, JITA_SYSTEM_ID)?.price) || 0;
    return { typeID, seedPrice, jitaPrice: Number.isFinite(jitaPrice) && jitaPrice > 0 ? jitaPrice : 0 };
  });
}
let seedReferenceStatement = null;
let seedOnlyReferenceStatement = null;
function getSeedReferencePrice(typeID) {
  const id = Math.trunc(Number(typeID)) || 0;
  if (!id) return 0;
  const offers = readMarketSupplyCache(marketSupplyCache, id);
  if (offers) {
    let best = Infinity;
    for (const offer of offers) {
      if (Number(offer.ownerID) === 0 && offer.price > 0 && offer.quantity > 0) best = Math.min(best, offer.price);
    }
    return Number.isFinite(best) ? best : 0;
  }
  const cached = readSeedStockSupplyCache(seedReferenceCache, id);
  if (cached !== null) return cached;
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const mirrorOwnerZero = Number(getMirrorSellIndex(mirror).ownerZeroMinPriceByType.get(id)) || 0;
      const seedOffers = readSeedStockSupplyCache(seedStockSupplyCache, id);
      if (seedOffers !== null) {
        let best = Infinity;
        for (let i = 0; i < seedOffers.length; i += 1) {
          const offer = seedOffers[i];
          if (offer && offer.stationID && offer.price > 0 && offer.quantity > 0) {
            best = Math.min(best, offer.price);
          }
        }
        if (mirrorOwnerZero > 0) best = Math.min(best, mirrorOwnerZero);
        const price = Number.isFinite(best) ? best : 0;
        writeSeedStockSupplyCache(seedReferenceCache, id, price);
        return price;
      }
      const regions = getMarketSupplyRegionIDs();
      const key = regions.join(",");
      if (!seedOnlyReferenceStatement || seedOnlyReferenceStatement.db !== db || seedOnlyReferenceStatement.key !== key) {
        const q = buildSeedStockReferencePriceQuery(regions);
        seedOnlyReferenceStatement = { db, key, regions: q.regions, stmt: db.prepare(q.sql) };
      }
      const seedPrice = Number(seedOnlyReferenceStatement.stmt.get(id, ...seedOnlyReferenceStatement.regions)?.price) || 0;
      let price = 0;
      if (seedPrice > 0 && mirrorOwnerZero > 0) price = Math.min(seedPrice, mirrorOwnerZero);
      else price = seedPrice > 0 ? seedPrice : mirrorOwnerZero;
      writeSeedStockSupplyCache(seedReferenceCache, id, price);
      return price;
    }
    const regions = getMarketSupplyRegionIDs();
    const key = regions.join(",");
    if (!seedReferenceStatement || seedReferenceStatement.db !== db || seedReferenceStatement.key !== key) {
      seedReferenceStatement = { db, key, stmt: db.prepare(buildSeedReferencePriceQuery(regions)) };
    }
    const price = Number(seedReferenceStatement.stmt.get(id, ...regions, id, ...regions)?.price) || 0;
    writeSeedStockSupplyCache(seedReferenceCache, id, price);
    return price;
  } catch (_) { return 0; }
}

// Read-only planning snapshot, never run on the game thread. Single flight,
// shared persistent worker with idle unref; no synchronous fallback on failure.
const MARKET_SNAPSHOT_WORKER_PATH = path.join(__dirname, "playerBotMarketSnapshot.worker.js");
const SNAPSHOT_WORKER_TIMEOUT_MS = 60_000;

const snapshotWorkerClient = {
  worker: null,
  filePath: null,
  nextId: 0,
  inFlight: null,
  spawnCount: 0,
};

function supportsPersistentSnapshotWorker(WorkerCtor) {
  return typeof WorkerCtor === "function" &&
    Boolean(WorkerCtor.prototype) &&
    typeof WorkerCtor.prototype.postMessage === "function";
}

function clearSnapshotInFlight(reason) {
  const active = snapshotWorkerClient.inFlight;
  snapshotWorkerClient.inFlight = null;
  if (active) {
    clearTimeout(active.timer);
    active.reject(new Error(reason || "snapshot worker reset"));
  }
}

function shutdownSnapshotWorker(reason = "snapshot worker shut down") {
  const worker = snapshotWorkerClient.worker;
  snapshotWorkerClient.worker = null;
  snapshotWorkerClient.filePath = null;
  clearSnapshotInFlight(reason);
  if (worker && typeof worker.terminate === "function") {
    return worker.terminate().catch(() => {});
  }
  return Promise.resolve();
}

function ensurePersistentSnapshotWorker(dbFilePath) {
  if (snapshotWorkerClient.worker && snapshotWorkerClient.filePath === dbFilePath) {
    return snapshotWorkerClient.worker;
  }
  if (snapshotWorkerClient.worker && snapshotWorkerClient.filePath !== dbFilePath) {
    shutdownSnapshotWorker("snapshot worker database changed");
  }
  const { Worker } = require("node:worker_threads");
  if (!supportsPersistentSnapshotWorker(Worker)) return null;
  const worker = new Worker(MARKET_SNAPSHOT_WORKER_PATH, {
    execArgv: [],
    env: {
      ...process.env,
      NODE_OPTIONS: "",
    },
    resourceLimits: { maxOldGenerationSizeMb: 128 },
    workerData: { persistent: true, file: dbFilePath },
  });
  snapshotWorkerClient.worker = worker;
  snapshotWorkerClient.filePath = dbFilePath;
  snapshotWorkerClient.spawnCount += 1;

  worker.on("message", (msg) => {
    if (snapshotWorkerClient.worker !== worker) return;
    const active = snapshotWorkerClient.inFlight;
    if (!active || !msg || msg.id !== active.id) return;
    snapshotWorkerClient.inFlight = null;
    clearTimeout(active.timer);
    if (typeof worker.unref === "function") worker.unref();
    active.resolve(msg);
  });
  worker.on("error", (error) => {
    if (snapshotWorkerClient.worker !== worker) return;
    snapshotWorkerClient.worker = null;
    snapshotWorkerClient.filePath = null;
    if (typeof worker.unref === "function") worker.unref();
    clearSnapshotInFlight(String(error && error.message || error));
  });
  worker.on("exit", (code) => {
    if (snapshotWorkerClient.worker !== worker) return;
    snapshotWorkerClient.worker = null;
    snapshotWorkerClient.filePath = null;
    clearSnapshotInFlight(`snapshot worker exited (${code})`);
  });
  // Must call unref() AFTER worker.on("message"), which implicitly refs the MessagePort.
  if (typeof worker.unref === "function") worker.unref();
  return worker;
}

function runPersistentSnapshotTask(dbFilePath, taskPayload, timeoutMs = SNAPSHOT_WORKER_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = ensurePersistentSnapshotWorker(dbFilePath);
    } catch (error) {
      return reject(error);
    }
    if (!worker) return reject(new Error("persistent snapshot worker unavailable"));
    if (snapshotWorkerClient.inFlight) {
      return reject(new Error("snapshot worker busy"));
    }
    const id = ++snapshotWorkerClient.nextId;
    const timer = setTimeout(() => {
      if (!snapshotWorkerClient.inFlight || snapshotWorkerClient.inFlight.id !== id) return;
      const active = snapshotWorkerClient.inFlight;
      snapshotWorkerClient.inFlight = null;
      const timedOutWorker = snapshotWorkerClient.worker;
      snapshotWorkerClient.worker = null;
      snapshotWorkerClient.filePath = null;
      const done = () => active.reject(new Error("worker timed out"));
      if (timedOutWorker && typeof timedOutWorker.terminate === "function") {
        timedOutWorker.terminate().then(done, done);
      } else {
        done();
      }
    }, Math.max(100, Number(timeoutMs) || SNAPSHOT_WORKER_TIMEOUT_MS));
    if (typeof timer.unref === "function") timer.unref();
    snapshotWorkerClient.inFlight = { id, resolve, reject, timer };
    if (typeof worker.ref === "function") worker.ref();
    try {
      worker.postMessage({ ...taskPayload, id, file: dbFilePath });
    } catch (error) {
      snapshotWorkerClient.inFlight = null;
      clearTimeout(timer);
      if (typeof worker.unref === "function") worker.unref();
      shutdownSnapshotWorker("postMessage failed");
      reject(error);
    }
  });
}

function querySnapshotWorkerDiagnostics(dbFilePath) {
  let filePath = dbFilePath;
  if (!filePath) {
    try {
      const db = openMarketDatabase();
      filePath = db && db.filePath;
    } catch (_) {
      filePath = null;
    }
  }
  if (!filePath) return Promise.resolve(null);
  return runPersistentSnapshotTask(filePath, { type: "diagnostics" }, 10_000)
    .then((res) => (res && res.ok ? res.diagnostics : null))
    .catch(() => null);
}

let supplySnapshotInFlight = null;
function preloadSellOffers(typeIDs) {
  if (upgradePlanningInFlight) return Promise.resolve(null);
  if (supplySnapshotInFlight) return supplySnapshotInFlight;
  let db;
  try { db = openMarketDatabase(); } catch (_) { return Promise.resolve(null); }
  if (!db || !db.filePath) return Promise.resolve(null);
  const ids = [...new Set(typeIDs.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length || ids.length > 10000) return Promise.resolve(null);
  const regions = getMarketSupplyRegionIDs();
  const started = Date.now();
  const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
  const seedOnly = Boolean(mirror);
  let WorkerCtor = null;
  try { WorkerCtor = require("node:worker_threads").Worker; } catch (_) { WorkerCtor = null; }
  let promise;
  if (supportsPersistentSnapshotWorker(WorkerCtor)) {
    promise = runPersistentSnapshotTask(db.filePath, { ids, regions, seedOnly }, SNAPSHOT_WORKER_TIMEOUT_MS)
      .then((result) => {
        if (!result || !result.ok || !Array.isArray(result.rows)) return null;
        const map = new Map(result.rows);
        if (map.size !== ids.length || ids.some(id => !Array.isArray(map.get(id)))) return null;
        if (seedOnly) {
          const liveMirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS) || mirror;
          const freshSeed = Date.now() - started < SEED_STOCK_SUPPLY_CACHE_MS;
          const freshSupply = Date.now() - started < MARKET_SUPPLY_CACHE_MS;
          const merged = new Map();
          for (const [id, seedRows] of map) {
            if (freshSeed && (seedStockSupplyCache.get(id)?.readAt ?? -Infinity) <= started) {
              writeSeedStockSupplyCache(seedStockSupplyCache, id, seedRows, started);
            }
            const mirrorRows = liveMirror ? getMirrorSellOffersForType(liveMirror, id) : EMPTY_SELL_OFFERS;
            const combined = !mirrorRows.length ? seedRows : (!seedRows.length ? mirrorRows : [...seedRows, ...mirrorRows]);
            merged.set(id, combined);
            if (freshSupply && (marketSupplyCache.get(id)?.readAt ?? -Infinity) <= started) {
              writeMarketSupplyCache(marketSupplyCache, id, combined, started);
            }
          }
          return merged;
        }
        // A long snapshot is still useful for its plan, but do not mark old
        // rows fresh in the normal offer cache.
        if (Date.now() - started < MARKET_SUPPLY_CACHE_MS) {
          for (const [id, rows] of map) {
            if ((marketSupplyCache.get(id)?.readAt ?? -Infinity) <= started) writeMarketSupplyCache(marketSupplyCache, id, rows, started);
          }
        }
        return map;
      })
      .catch(() => null);
  } else {
    promise = new Promise(resolve => {
      let worker, timer, settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (worker) worker.terminate().catch(() => {});
        resolve(value);
      };
      try {
        const { Worker } = require("node:worker_threads");
        worker = new Worker(MARKET_SNAPSHOT_WORKER_PATH, {
          execArgv: [],
          env: {
            ...process.env,
            NODE_OPTIONS: "",
          },
          resourceLimits: { maxOldGenerationSizeMb: 128 },
          workerData: { file: db.filePath, ids, regions },
        });
        worker.once("message", result => {
          if (!result || !result.ok || !Array.isArray(result.rows)) return finish(null);
          const map = new Map(result.rows);
          if (map.size !== ids.length || ids.some(id => !Array.isArray(map.get(id)))) return finish(null);
          if (Date.now() - started < MARKET_SUPPLY_CACHE_MS) {
            for (const [id, rows] of map) {
              if ((marketSupplyCache.get(id)?.readAt ?? -Infinity) <= started) writeMarketSupplyCache(marketSupplyCache, id, rows, started);
            }
          }
          finish(map);
        });
        worker.once("error", () => finish(null));
        worker.once("exit", () => finish(null));
        timer = setTimeout(() => finish(null), SNAPSHOT_WORKER_TIMEOUT_MS);
        timer.unref();
        worker.unref();
      } catch (_) { finish(null); }
    });
  }
  supplySnapshotInFlight = promise;
  promise.finally(() => {
    if (supplySnapshotInFlight === promise) supplySnapshotInFlight = null;
    scheduleUpgradePlanning();
  });
  return promise;
}


// R3: director ship-market planning must never block the game thread on cold
// SQLite offer scans. Only station rankings cross the worker boundary. The
// short-lived result is advisory; purchase authority still checks live orders.
const UPGRADE_PLANNING_TTL_MS = 180_000;
const UPGRADE_PLANNING_MAX_PACKAGES = 128;
const UPGRADE_PLANNING_MAX_ROWS = 40_000;
const UPGRADE_PLANNING_MAX_PENDING = 64;
const upgradePlanningCache = new Map();
const upgradePlanningPending = new Map();
let upgradePlanningRows = 0, upgradePlanningInFlight = null;
let upgradePlanningTimer = null, upgradePlanningRetryAt = 0;
let upgradePlanningWarnAt = -Infinity;

function upgradePlanningKey(needs) {
  // Preserve need ordering and duplicate entries: the original scorer does.
  return JSON.stringify((Array.isArray(needs) ? needs : []).map(need => ({
    typeID: Math.trunc(Number(need && need.typeID)) || 0,
    quantity: Math.max(1, Math.trunc(Number(need && need.quantity)) || 1),
  })).filter(need => need.typeID > 0));
}

function removeUpgradePlanningEntry(key) {
  const entry = upgradePlanningCache.get(key);
  if (entry) upgradePlanningRows -= entry.rows.length;
  upgradePlanningCache.delete(key);
}

function cacheUpgradePlanning(key, rows, started) {
  if (Date.now() - started >= UPGRADE_PLANNING_TTL_MS ||
      rows.length > UPGRADE_PLANNING_MAX_ROWS) return false;
  removeUpgradePlanningEntry(key);
  while (upgradePlanningCache.size >= UPGRADE_PLANNING_MAX_PACKAGES ||
         upgradePlanningRows + rows.length > UPGRADE_PLANNING_MAX_ROWS) {
    removeUpgradePlanningEntry(upgradePlanningCache.keys().next().value);
  }
  upgradePlanningCache.set(key, { rows, started });
  upgradePlanningRows += rows.length;
  return true;
}

function scheduleUpgradePlanning() {
  if (upgradePlanningTimer || upgradePlanningInFlight || supplySnapshotInFlight ||
      !upgradePlanningPending.size) return;
  upgradePlanningTimer = setTimeout(() => {
    upgradePlanningTimer = null;
    drainUpgradePlanning();
  }, Math.max(250, upgradePlanningRetryAt - Date.now()));
  upgradePlanningTimer.unref();
}

function drainUpgradePlanning() {
  if (upgradePlanningInFlight || supplySnapshotInFlight || !upgradePlanningPending.size) return;
  if (Date.now() < upgradePlanningRetryAt) return scheduleUpgradePlanning();
  const [key, { needs, hubs, listing, referenceIDs, colony }] = upgradePlanningPending.entries().next().value;
  upgradePlanningPending.delete(key);
  const started = Date.now();
  const ticket = { key };
  upgradePlanningInFlight = ticket;
  let worker = null, timer = null, settled = false;
  const finish = (rows, error) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    const release = () => {
      if (upgradePlanningInFlight === ticket) upgradePlanningInFlight = null;
      scheduleUpgradePlanning();
    };
    if (rows && cacheUpgradePlanning(key, rows, started)) {
      upgradePlanningRetryAt = 0;
    } else {
      // Do not turn an unavailable snapshot into a false empty market.
      // This package will be requested again on the next director attempt.
      upgradePlanningRetryAt = Date.now() + 5_000;
      if (Date.now() - upgradePlanningWarnAt >= 60_000) {
        upgradePlanningWarnAt = Date.now();
        try { require("../../utils/logger").warn(`[PlayerBots] Upgrade planning snapshot deferred: ${String(error || "invalid or oversized result").slice(0, 160)}`); } catch (_) {}
      }
    }
    // Keep ownership until the native query has actually stopped. A timeout
    // must not spawn additional workers behind a still-running SQLite call.
    if (worker) worker.terminate().then(release, release);
    else release();
  };
  try {
    const db = openMarketDatabase();
    if (!db || !db.filePath) return finish(null, "market reader not ready");
    const { Worker } = require("node:worker_threads");
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    const handleResult = (result, seedOnly) => {
      try {
        if (!result || !result.ok || !Array.isArray(result.candidates) ||
            result.candidates.length > UPGRADE_PLANNING_MAX_ROWS) return finish(null, result && result.error);
        if (referenceIDs) {
          const byID = new Map(result.candidates.map(row => [row.typeID, row]));
          if (byID.size !== referenceIDs.length || result.candidates.length !== referenceIDs.length ||
              referenceIDs.some(id => !byID.has(id) || !Number.isFinite(byID.get(id).seedPrice) ||
                byID.get(id).seedPrice < 0 || !Number.isFinite(byID.get(id).jitaPrice) || byID.get(id).jitaPrice < 0)) {
            return finish(null, "invalid reference-price snapshot");
          }
          if (seedOnly) {
            const liveMirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS) || mirror;
            const ownerZeroMap = liveMirror ? getMirrorSellIndex(liveMirror).ownerZeroMinPriceByType : null;
            if (ownerZeroMap && ownerZeroMap.size > 0) {
              for (const row of result.candidates) {
                const mirrorOwnerZero = Number(ownerZeroMap.get(row.typeID)) || 0;
                if (mirrorOwnerZero > 0) {
                  row.seedPrice = row.seedPrice > 0 ? Math.min(row.seedPrice, mirrorOwnerZero) : mirrorOwnerZero;
                  if (row.seedPrice > 0) row.jitaPrice = 0;
                }
              }
            }
          }
          if (Date.now() - started < SEED_STOCK_SUPPLY_CACHE_MS) {
            for (const row of result.candidates) {
              if ((seedReferenceCache.get(row.typeID)?.readAt ?? -Infinity) <= started) {
                writeSeedStockSupplyCache(seedReferenceCache, row.typeID, row.seedPrice, started);
              }
            }
          }
          return finish(result.candidates);
        }
        if (colony) {
          if (result.candidates.some(row => !Number.isSafeInteger(row.stationID) || row.stationID <= 0 ||
            !Number.isFinite(row.price) || row.price <= 0 || row.price > colony.maxPrice)) {
            return finish(null, "invalid colony supply snapshot");
          }
          if (seedOnly) {
            const liveMirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS) || mirror;
            const mirrorOffers = liveMirror ? getMirrorSellOffersForType(liveMirror, colony.typeID) : EMPTY_SELL_OFFERS;
            if (mirrorOffers.length) {
              const byStation = new Map();
              for (let i = 0; i < result.candidates.length; i += 1) {
                const row = result.candidates[i];
                byStation.set(row.stationID, row.price);
              }
              for (let i = 0; i < mirrorOffers.length; i += 1) {
                const offer = mirrorOffers[i];
                if (!offer || !Number.isSafeInteger(offer.stationID) || offer.stationID <= 0) continue;
                if (!Number.isFinite(offer.price) || offer.price <= 0 || offer.price > colony.maxPrice) continue;
                if (!(offer.quantity >= 1)) continue;
                const prev = byStation.get(offer.stationID);
                if (prev === undefined || offer.price < prev) byStation.set(offer.stationID, offer.price);
              }
              if (byStation.size > 40000) return finish(null, "Colony supply snapshot row budget exceeded");
              const merged = [];
              for (const [stationID, price] of byStation) merged.push({ stationID, price });
              return finish(merged);
            }
          }
          return finish(result.candidates);
        }
        if (listing) {
          if (seedOnly) {
            const liveMirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS) || mirror;
            const seedAsks = result.candidates;
            const mirrorAsks = liveMirror ? getMirrorSellOffersForType(liveMirror, listing.typeID) : EMPTY_SELL_OFFERS;
            const combinedAsks = [];
            for (let i = 0; i < seedAsks.length; i += 1) combinedAsks.push(seedAsks[i]);
            for (let i = 0; i < mirrorAsks.length; i += 1) {
              const row = mirrorAsks[i];
              if (!row || !row.stationID || !(row.price > 0) || !(row.quantity > 0)) continue;
              if (listing.regionID && row.regionID && row.regionID !== listing.regionID) continue;
              combinedAsks.push(row);
            }
            const best = new Map();
            for (let index = 0; index < combinedAsks.length; index += 1) {
              const row = combinedAsks[index];
              const k = `${row.stationID}:${row.ownerID}`;
              const prev = best.get(k);
              if (prev === undefined || row.price < combinedAsks[prev].price) best.set(k, index);
            }
            const merged = [...best.values()].sort((a, b) => a - b).map((index) => combinedAsks[index]);
            if (liveMirror && typeof liveMirror.getBuyBucket === "function") {
              const botOwnersSet = new Set(Array.isArray(listing.botOwnerIDs) ? listing.botOwnerIDs : []);
              const ownerSig = getBotOwnerSignature(botOwnersSet);
              const bucket = liveMirror.getBuyBucket(ownerSig, botOwnersSet);
              const rawBids = selectBuyOrderRows(bucket, 100, listing.typeID, listing.regionID);
              for (let i = 0; i < rawBids.length; i += 1) {
                merged.push({ ...rawBids[i], listingBid: true });
              }
            }
            if (merged.length > 40000) return finish(null, "Listing snapshot row budget exceeded");
            return finish(merged);
          }
          return finish(result.candidates);
        }
        if (hubs) return finish(result.candidates);
        const rows = result.candidates.map(row => ({
          ...row, isJita: Boolean(isJitaStation(row.stationID)),
        })).sort((left, right) =>
          Number(right.complete) - Number(left.complete) ||
          Number(left.isJita) - Number(right.isJita) ||
          right.coverage - left.coverage ||
          left.estimatedCost - right.estimatedCost ||
          left.stationID - right.stationID);
        finish(rows);
      } catch (error) { finish(null, error.message); }
    };

    if (supportsPersistentSnapshotWorker(Worker)) {
      const seedOnly = Boolean(mirror);
      const taskPayload = {
        needs,
        hubs,
        listing,
        referenceIDs,
        colony,
        regions: getMarketSupplyRegionIDs(),
        seedOnly,
      };
      if (seedOnly && Array.isArray(needs) && needs.length) {
        const ids = [...new Set(needs.map((need) => need.typeID))];
        const hubSet = Array.isArray(hubs) ? new Set(hubs) : null;
        const mirrorOffers = [];
        for (let i = 0; i < ids.length; i += 1) {
          const id = ids[i];
          const offers = getMirrorSellOffersForType(mirror, id);
          if (!offers.length) continue;
          const filtered = hubSet ? offers.filter((row) => hubSet.has(row.stationID)) : offers;
          if (filtered.length) mirrorOffers.push([id, filtered]);
        }
        if (mirrorOffers.length) taskPayload.mirrorOffers = mirrorOffers;
      }
      runPersistentSnapshotTask(db.filePath, taskPayload, SNAPSHOT_WORKER_TIMEOUT_MS).then(
        (result) => handleResult(result, seedOnly),
        (error) => finish(null, error && error.message ? error.message : String(error)),
      );
      return;
    }

    worker = new Worker(MARKET_SNAPSHOT_WORKER_PATH, {
      execArgv: [],
      env: {
        ...process.env,
        NODE_OPTIONS: "",
      },
      resourceLimits: { maxOldGenerationSizeMb: 128 },
      workerData: { file: db.filePath, needs, hubs, listing, referenceIDs, colony, regions: getMarketSupplyRegionIDs() },
    });
    worker.once("message", result => handleResult(result, false));
    worker.once("error", error => finish(null, error.message));
    worker.once("exit", () => finish(null, "worker exited"));
    timer = setTimeout(() => finish(null, "worker timed out"), SNAPSHOT_WORKER_TIMEOUT_MS);
    timer.unref();
    worker.unref();
  } catch (error) { finish(null, error.message); }
}

// null means pending/unavailable, [] means a completed search with no offers.
function getUpgradePlanningCandidates(needs, hubs = null) {
  const normalized = JSON.parse(upgradePlanningKey(needs));
  const key = hubs ? JSON.stringify({ needs: normalized, hubs }) : upgradePlanningKey(needs);
  if (!normalized.length) return [];
  if (normalized.length > 512) return null;
  const entry = upgradePlanningCache.get(key);
  if (entry && Date.now() - entry.started < UPGRADE_PLANNING_TTL_MS) {
    upgradePlanningCache.delete(key);
    upgradePlanningCache.set(key, entry);
    return entry.rows;
  }
  removeUpgradePlanningEntry(key);
  if (upgradePlanningInFlight?.key !== key &&
      !upgradePlanningPending.has(key) && upgradePlanningPending.size < UPGRADE_PLANNING_MAX_PENDING) {
    upgradePlanningPending.set(key, { needs: normalized, hubs });
  }
  scheduleUpgradePlanning();
  return null;
}

// R9: a compact package of scalar reference prices. A cold or failed
// result is not a zero price; the director must defer its estimate.
function getPlanningReferencePrices(typeIDs) {
  const ids = [...new Set(typeIDs.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
  if (!ids.length) return new Map();
  if (ids.length > 512) return null;
  const key = `reference:${ids.join(",")}`;
  const entry = upgradePlanningCache.get(key);
  if (entry && Date.now() - entry.started < UPGRADE_PLANNING_TTL_MS) {
    upgradePlanningCache.delete(key);
    upgradePlanningCache.set(key, entry);
    return new Map(entry.rows.map(row => [row.typeID, row.seedPrice || row.jitaPrice]));
  }
  removeUpgradePlanningEntry(key);
  if (upgradePlanningInFlight?.key !== key && !upgradePlanningPending.has(key) &&
      upgradePlanningPending.size < UPGRADE_PLANNING_MAX_PENDING) {
    upgradePlanningPending.set(key, { referenceIDs: ids });
  }
  scheduleUpgradePlanning();
  return null;
}

// R10: colony planners need the cheapest eligible unit at each station,
// not every offer. Retain station identity for authoritative world checks.
function getColonyPlanningOffers(typeID, maxPrice) {
  const id = Number(typeID), cap = Number(maxPrice);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(cap) || cap <= 0) return [];
  const key = `colony:${id}:${cap}`;
  const entry = upgradePlanningCache.get(key);
  if (entry && Date.now() - entry.started < UPGRADE_PLANNING_TTL_MS) {
    upgradePlanningCache.delete(key);
    upgradePlanningCache.set(key, entry);
    return entry.rows;
  }
  removeUpgradePlanningEntry(key);
  if (upgradePlanningInFlight?.key !== key && !upgradePlanningPending.has(key) &&
      upgradePlanningPending.size < UPGRADE_PLANNING_MAX_PENDING) {
    upgradePlanningPending.set(key, { colony: { typeID: id, maxPrice: cap } });
  }
  scheduleUpgradePlanning();
  return null;
}

// Share the R3 bounded planning queue; return compact hub purchase plans.
function getStockPlanningCandidates(needs, hubs) {
  const ids = [...new Set(hubs.map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return [];
  if (ids.length > 16) return null;
  return getUpgradePlanningCandidates(needs, ids);
}

// R6: mining/PI/exploration listing price reads share the existing bounded
// worker queue. Pending is distinct from a completed result with no price.
function getListingPlanningPrice(options = {}) {
  const typeID = Math.trunc(Number(options.typeID)) || 0;
  const regionID = Math.trunc(Number(options.regionID)) || 0;
  if (!typeID) return { ready: true, pricing: null };
  const key = `listing:${typeID}:${regionID}`;
  const entry = upgradePlanningCache.get(key);
  if (entry && Date.now() - entry.started < MARKET_SUPPLY_CACHE_MS) {
    upgradePlanningCache.delete(key);
    upgradePlanningCache.set(key, entry);
    // Use current owner identities and station classification, not stale
    // worker-side assumptions. The fallback prices are specific to this sale.
    return { ready: true, pricing: getListingReferencePrice({ ...options,
      asks: entry.rows.filter(row => !row.listingBid),
      bids: entry.rows.filter(row => row.listingBid),
    }) };
  }
  const warmSeedOffers = readSeedStockSupplyCache(seedStockSupplyCache, typeID);
  if (warmSeedOffers !== null) {
    try {
      const db = openMarketDatabase();
      const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
      if (mirror) {
        const { asks, bids } = buildListingRowsFromRam(typeID, regionID, warmSeedOffers, mirror, options.botOwnerIDs);
        return { ready: true, pricing: getListingReferencePrice({ ...options, asks, bids }) };
      }
    } catch (_) {
      // Fall through to async snapshot queue.
    }
  }
  removeUpgradePlanningEntry(key);
  if (upgradePlanningInFlight?.key !== key && !upgradePlanningPending.has(key) &&
      upgradePlanningPending.size < UPGRADE_PLANNING_MAX_PENDING) {
    upgradePlanningPending.set(key, { listing: { typeID, regionID, botOwnerIDs: [...getBotOwnerIDs()] } });
  }
  scheduleUpgradePlanning();
  return { ready: false, pricing: null };
}

function getListingReferencePrice(options = {}) {
  const targetStationID = Math.trunc(Number(options.stationID)) || 0;
  const targetRegionID = Math.trunc(Number(options.regionID)) || 0;
  const botOwners = options.botOwnerIDs instanceof Set
    ? options.botOwnerIDs
    : new Set(Array.isArray(options.botOwnerIDs) ? options.botOwnerIDs.map(Number) : []);
  const stationIsJita = typeof options.stationIsJita === "function"
    ? options.stationIsJita
    : isJitaStation;
  const eligible = (offer) => {
    const stationID = Math.trunc(Number(offer && offer.stationID)) || 0;
    const regionID = Math.trunc(Number(offer && offer.regionID)) || 0;
    const ownerID = Math.trunc(Number(offer && offer.ownerID)) || 0;
    return stationID > 0 && Number(offer && offer.price) > 0 && Number(offer && offer.quantity) > 0 &&
      !botOwners.has(ownerID) && !stationIsJita(stationID) &&
      (!targetRegionID || !regionID || regionID === targetRegionID);
  };
  const bestOffer = (offers, ascending) => {
    let local = null, regional = null;
    const better = (offer, old) => !old || (ascending
      ? Number(offer.price) < Number(old.price) : Number(offer.price) > Number(old.price));
    for (const offer of Array.isArray(offers) ? offers : []) {
      if (!eligible(offer)) continue;
      if (better(offer, regional)) regional = offer;
      if (Number(offer.stationID) === targetStationID && better(offer, local)) local = offer;
    }
    return local || regional;
  };
  const ask = bestOffer(options.asks, true);
  if (ask) return { price: Number(ask.price), side: "ask", stationID: Number(ask.stationID) };
  const bid = bestOffer(options.bids, false);
  if (bid) return { price: Number(bid.price), side: "bid", stationID: Number(bid.stationID) };

  const fallbackBid = Number(options.fallbackBid) || 0;
  if (fallbackBid > 0) return { price: fallbackBid, side: "fallback-bid", stationID: targetStationID };
  const basePrice = Number(options.basePrice) || 0;
  if (basePrice > 0) return { price: basePrice, side: "base", stationID: targetStationID };
  return null;
}

function scoreSellStationsForPackage(needs, offersByType, stationIsJita = isJitaStation) {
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
        isJita: Boolean(stationIsJita(stationID)),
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

function findSellStationsForPackage(needs) {
  const typeIDs = [...new Set((Array.isArray(needs) ? needs : [])
    .map((need) => Math.trunc(Number(need && need.typeID)) || 0).filter(Boolean))];
  const offersByType = new Map(typeIDs.map((typeID) => [typeID, listSellOffers(typeID)]));
  return scoreSellStationsForPackage(needs, offersByType);
}

function selectBestJitaSeedStation(needs, offersByType, stationIsJita = isJitaStation, excludedStationIDs = []) {
  const normalizedNeeds = (Array.isArray(needs) ? needs : []).map((need) => ({
    ...need,
    // Industry plans use `quantity`; single-item runtime requests may use
    // `units`. Preserve the requested amount when ranking seeded stations.
    quantity: need && need.quantity !== undefined ? need.quantity : need && need.units,
  }));
  const excluded = new Set((Array.isArray(excludedStationIDs) ? excludedStationIDs : [])
    .map((stationID) => Math.trunc(Number(stationID)) || 0).filter(Boolean));
  const candidates = scoreSellStationsForPackage(normalizedNeeds, offersByType, stationIsJita)
    .filter((candidate) => candidate.isJita && !excluded.has(Number(candidate.stationID)));
  candidates.sort((left, right) =>
    Number(right.complete) - Number(left.complete) ||
    right.coverage - left.coverage ||
    left.estimatedCost - right.estimatedCost ||
    left.stationID - right.stationID);
  return candidates[0] || null;
}

// The supported Jita seed preset stocks all 18 NPC stations in the Jita
// system. A bot must be able to fall through to another one when its canonical
// station has been bought out, while still checking non-Jita regional supply
// first at the caller.
function findBestJitaSeedStation(needs, excludedStationIDs = []) {
  const typeIDs = [...new Set((Array.isArray(needs) ? needs : [])
    .map((need) => Math.trunc(Number(need && need.typeID)) || 0).filter(Boolean))];
  const offersByType = new Map(typeIDs.map((typeID) => [typeID, listSellOffers(typeID)]));
  const candidate = selectBestJitaSeedStation(needs, offersByType, isJitaStation, excludedStationIDs);
  return candidate ? Number(candidate.stationID) : 0;
}

// Open sell orders bots still have in Jita (left from before the rule).
function listBotSellOrdersInJita() {
  try {
    const db = openMarketDatabase();
    if (!db) return [];
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const filtered = filterBotOwnedRows(mirror.openSellOrdersJita);
      return filtered.map((row) => ({ ...row }));
    }
    const { isRealSqlite, dataVersion } = getSqliteDataVersion(db);
    if (isRealSqlite && dataVersion !== null) {
      const cached = jitaSellSnapshotCache.get(db);
      if (cached && cached.dataVersion === dataVersion) {
        return cached.rows.map((row) => ({ ...row }));
      }
    }
    const rows = getPreparedStatement(
      db,
      "SELECT order_id, owner_id, station_id, type_id, vol_remaining FROM market_orders " +
      "WHERE bid = 0 AND state = 'open' AND solar_system_id = ?",
    ).all(JITA_SYSTEM_ID);
    const filtered = filterBotOwnedRows(rows);
    if (isRealSqlite && dataVersion !== null) {
      jitaSellSnapshotCache.set(db, {
        dataVersion,
        rows: filtered.map((row) => ({ ...row })),
      });
      return filtered.map((row) => ({ ...row }));
    }
    return filtered;
  } catch (error) {
    return [];
  }
}

// Snapshot the owner's open orders for durable listing reconciliation.
function listOpenSellOrders(ownerID, stationID, typeID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db);
    if (mirror) {
      const numOwnerID = Number(ownerID);
      const numStationID = Number(stationID);
      const numTypeID = Number(typeID);
      const ownerRows = Number.isFinite(numOwnerID) ? mirror.openByOwner.get(numOwnerID) : null;
      const orders = [];
      if (ownerRows) {
        for (let i = 0; i < ownerRows.length; i += 1) {
          const row = ownerRows[i];
          if (
            row.owner_id !== null && Number(row.owner_id) === numOwnerID &&
            isValidCorpFlag(row.is_corp) &&
            row.state === "open" &&
            row.station_id !== null && Number(row.station_id) === numStationID &&
            row.type_id !== null && Number(row.type_id) === numTypeID &&
            row.bid !== null && Number(row.bid) === 0
          ) {
            orders.push({
              order_id: row.order_id,
              owner_id: row.owner_id,
              station_id: row.station_id,
              type_id: row.type_id,
              price: row.price,
              vol_entered: row.vol_entered,
              vol_remaining: row.vol_remaining,
              updated_at: row.updated_at,
            });
          }
        }
      }
      return { success: true, orders };
    }
    const orders = getPreparedStatement(
      db,
      "SELECT order_id, owner_id, station_id, type_id, price, vol_entered, vol_remaining, updated_at " +
      "FROM market_orders WHERE owner_id = ? AND is_corp IN (0, 1) AND state = 'open' AND station_id = ? AND type_id = ? AND bid = 0",
    ).all(Number(ownerID), Number(stationID), Number(typeID));
    return { success: true, orders };
  } catch (error) {
    return { success: false, error: String(error && error.message || error).slice(0, 160) };
  }
}

// A bot's open buy orders, optionally at one station and of one type.
function listOpenBuyOrders(ownerID, stationID = 0, typeID = 0) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db);
    if (mirror) {
      const numOwnerID = Number(ownerID);
      const numStationID = Number(stationID);
      const numTypeID = Number(typeID);
      const filterStation = numStationID > 0;
      const filterType = numTypeID > 0;
      const ownerRows = Number.isFinite(numOwnerID) ? mirror.openByOwner.get(numOwnerID) : null;
      const orders = [];
      if (ownerRows) {
        for (let i = 0; i < ownerRows.length; i += 1) {
          const row = ownerRows[i];
          if (
            row.owner_id !== null && Number(row.owner_id) === numOwnerID &&
            isValidCorpFlag(row.is_corp) &&
            row.state === "open" &&
            row.bid !== null && Number(row.bid) === 1 &&
            row.vol_remaining !== null && Number(row.vol_remaining) > 0 &&
            (!filterStation || (row.station_id !== null && Number(row.station_id) === numStationID)) &&
            (!filterType || (row.type_id !== null && Number(row.type_id) === numTypeID))
          ) {
            orders.push({
              order_id: row.order_id,
              owner_id: row.owner_id,
              station_id: row.station_id,
              region_id: row.region_id,
              type_id: row.type_id,
              price: row.price,
              vol_entered: row.vol_entered,
              vol_remaining: row.vol_remaining,
              escrow: row.escrow,
            });
          }
        }
      }
      return { success: true, orders };
    }
    const clauses = ["owner_id = ?", "is_corp IN (0, 1)", "state = 'open'", "bid = 1", "vol_remaining > 0"];
    const parameters = [Number(ownerID)];
    if (Number(stationID) > 0) { clauses.push("station_id = ?"); parameters.push(Number(stationID)); }
    if (Number(typeID) > 0) { clauses.push("type_id = ?"); parameters.push(Number(typeID)); }
    const orders = getPreparedStatement(
      db,
      "SELECT order_id, owner_id, station_id, region_id, type_id, price, vol_entered, vol_remaining, escrow " +
      `FROM market_orders WHERE ${clauses.join(" AND ")}`,
    ).all(...parameters);
    return { success: true, orders };
  } catch (error) {
    return { success: false, orders: [], error: String(error && error.message || error).slice(0, 160) };
  }
}

// Every open order (buy and sell) of one owner.
function listOpenOrdersForOwner(ownerID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const numOwnerID = Number(ownerID);
      const ownerRows = Number.isFinite(numOwnerID) ? mirror.openByOwner.get(numOwnerID) : null;
      const orders = [];
      if (ownerRows) {
        for (let i = 0; i < ownerRows.length; i += 1) {
          const row = ownerRows[i];
          if (
            row.owner_id !== null && Number(row.owner_id) === numOwnerID &&
            isValidCorpFlag(row.is_corp) &&
            row.state === "open"
          ) {
            orders.push({
              order_id: row.order_id,
              bid: row.bid,
              station_id: row.station_id,
              type_id: row.type_id,
              vol_remaining: row.vol_remaining,
            });
          }
        }
      }
      return orders;
    }
    return getPreparedStatement(
      db,
      "SELECT order_id, bid, station_id, type_id, vol_remaining FROM market_orders WHERE owner_id = ? AND is_corp IN (0, 1) AND state = 'open'",
    ).all(Number(ownerID));
  } catch (error) {
    return [];
  }
}

// Detailed open-order snapshot for order-slot hygiene and cap recovery.
function listOpenOrdersForOwnerDetailed(ownerID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror && mirror.openByOwner instanceof Map) {
      const numOwnerID = Number(ownerID);
      const ownerRows = Number.isFinite(numOwnerID) ? mirror.openByOwner.get(numOwnerID) : null;
      if (!ownerRows || ownerRows.length === 0) return [];
      const orders = [];
      let complete = true;
      for (let i = 0; i < ownerRows.length; i += 1) {
        const row = ownerRows[i];
        if (!row) continue;
        if (
          row.owner_id !== null && Number(row.owner_id) === numOwnerID &&
          isValidCorpFlag(row.is_corp) &&
          row.state === "open"
        ) {
          if (
            row.order_id === undefined ||
            row.bid === undefined ||
            row.station_id === undefined ||
            row.type_id === undefined ||
            row.price === undefined ||
            row.vol_entered === undefined ||
            row.vol_remaining === undefined ||
            row.escrow === undefined ||
            row.issued_at === undefined ||
            row.updated_at === undefined
          ) {
            complete = false;
            break;
          }
          orders.push({
            order_id: row.order_id,
            bid: row.bid,
            station_id: row.station_id,
            type_id: row.type_id,
            price: row.price,
            vol_entered: row.vol_entered,
            vol_remaining: row.vol_remaining,
            escrow: row.escrow,
            issued_at: row.issued_at,
            updated_at: row.updated_at,
          });
        }
      }
      if (complete) {
        orders.sort(compareMirrorDetailedOrderRows);
        return orders;
      }
    }
    return getPreparedStatement(
      db,
      "SELECT order_id, bid, station_id, type_id, price, vol_entered, vol_remaining, escrow, issued_at, updated_at " +
      "FROM market_orders WHERE owner_id = ? AND is_corp IN (0, 1) AND state = 'open' " +
      "ORDER BY issued_at ASC, (price * vol_remaining) ASC, order_id ASC",
    ).all(Number(ownerID));
  } catch (error) {
    return [];
  }
}

// Lowest Jita seed ask with stock: the reference traders price against.
function getJitaReferencePrice(typeID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db, ADVISORY_MIRROR_OPTIONS);
    if (mirror) {
      const price = Number(mirror.jitaSeedPriceByType.get(Number(typeID)));
      return Number.isFinite(price) && price > 0 ? price : 0;
    }
    const row = getPreparedStatement(
      db,
      "SELECT MIN(price) AS price FROM seed_stock WHERE type_id = ? AND solar_system_id = ? AND quantity > 0",
    ).get(Number(typeID), JITA_SYSTEM_ID);
    const price = Number(row && row.price);
    return Number.isFinite(price) && price > 0 ? price : 0;
  } catch (error) {
    return 0;
  }
}

function getOpenOrder(orderID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db);
    if (mirror) {
      const id = Number(orderID);
      const row = Number.isFinite(id) ? mirror.openByOrderId.get(id) : null;
      if (row) {
        return {
          order_id: row.order_id,
          owner_id: row.owner_id,
          station_id: row.station_id,
          type_id: row.type_id,
          price: row.price,
          vol_remaining: row.vol_remaining,
          bid: row.bid,
          state: row.state,
        };
      }
    }
    return getPreparedStatement(
      db,
      "SELECT order_id, owner_id, station_id, type_id, price, vol_remaining, bid, state FROM market_orders WHERE order_id = ?",
    ).get(Number(orderID)) || null;
  } catch (error) {
    return null;
  }
}

function getPlayerBuyOrder(orderID) {
  try {
    const db = openMarketDatabase();
    const mirror = getMarketMirror(db);
    if (mirror) {
      const id = Number(orderID);
      const row = Number.isFinite(id) ? mirror.openByOrderId.get(id) : null;
      if (!row || Number(row.bid) !== 1 || row.state !== "open" || Number(row.vol_remaining) <= 0 ||
          Number(row.solar_system_id) === JITA_SYSTEM_ID || getBotOwnerIDs().has(Number(row.owner_id))) {
        return null;
      }
      return {
        order_id: row.order_id,
        owner_id: row.owner_id,
        is_corp: row.is_corp,
        station_id: row.station_id,
        solar_system_id: row.solar_system_id,
        region_id: row.region_id,
        type_id: row.type_id,
        price: row.price,
        vol_remaining: row.vol_remaining,
        min_volume: row.min_volume,
        bid: row.bid,
        state: row.state,
      };
    }
    const row = getPreparedStatement(
      db,
      "SELECT order_id, owner_id, is_corp, station_id, solar_system_id, region_id, type_id, price, vol_remaining, min_volume, bid, state " +
      "FROM market_orders WHERE order_id = ?",
    ).get(Number(orderID));
    if (!row || Number(row.bid) !== 1 || row.state !== "open" || Number(row.vol_remaining) <= 0 ||
        Number(row.solar_system_id) === JITA_SYSTEM_ID || getBotOwnerIDs().has(Number(row.owner_id))) return null;
    return row;
  } catch (_) {
    return null;
  }
}

module.exports = {
  listOpenOrdersForOwner,
  listOpenOrdersForOwnerDetailed,
  BOT_HUB_STATION_ID,
  REGIONAL_HUB_STATION_IDS,
  getHubStationIDForBot,
  hubStationForRace,
  JITA_BUY_STATION_ID,
  JITA_SYSTEM_ID,
  getOpenOrder,
  getPlayerBuyOrder,
  isJitaStation,
  findSellStationsForPackage,
  findBestJitaSeedStation,
  hasSellOffer,
  listSellOffers,
  sumStationSellOffers,
  getSeedReferencePrice,
  getPlanningReferencePrices,
  preloadSellOffers,
  getUpgradePlanningCandidates,
  getStockPlanningCandidates,
  getColonyPlanningOffers,
  listBotSellOrdersInJita,
  listOpenSellOrders,
  listOpenBuyOrders,
  getJitaReferencePrice,
  listPlayerBuyOrders,
  listPlayerBuyPriceQuotes,
  getBotOwnerIDs,
  getListingReferencePrice,
  getListingPlanningPrice,
  shutdownSnapshotWorker,
  _testing: {
    scoreSellStationsForPackage,
    selectBestJitaSeedStation,
    getListingReferencePrice,
    readMarketSupplyCache,
    writeMarketSupplyCache,
    getMarketSupplyRegionIDs,
    buildSellOffersQuery,
    readSeedReferencePrices,
    querySellOffers,
    MARKET_SUPPLY_CACHE_MAX_ENTRIES,
    MARKET_SUPPLY_CACHE_MS,
    ADVISORY_MIRROR_MAX_STALE_MS,
    SEED_STOCK_SUPPLY_CACHE_MS,
    seedStockSupplyCache,
    seedReferenceCache,
    seedHasOfferCache,
    stationSeedStockCache,
    readSeedStockSupplyCache,
    writeSeedStockSupplyCache,
    buildSeedStockOffersQuery,
    buildSeedReferencePriceQuery,
    querySeedStockOffers,
    getMirrorSellIndex,
    getMirrorSellOffersForType,
    shutdownSnapshotWorker,
    getSnapshotWorkerState: () => ({
      active: Boolean(snapshotWorkerClient.worker),
      spawnCount: snapshotWorkerClient.spawnCount,
      filePath: snapshotWorkerClient.filePath,
      inFlight: Boolean(snapshotWorkerClient.inFlight),
    }),
    querySnapshotWorkerDiagnostics,
  },
};

