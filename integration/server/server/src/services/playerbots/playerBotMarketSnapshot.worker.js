"use strict";
// Read-only market planning snapshot. No game-state authority in this worker.
const { parentPort, workerData, isMainThread } = require("node:worker_threads");
if (isMainThread || !parentPort) throw new Error("Market snapshot requires a worker");
const { DatabaseSync } = require("node:sqlite");
const { querySellOffers, scoreSellStationsForPackage, buildSellOffersQuery, readSeedReferencePrices } = require("./playerBotEconomyRuntime")._testing;
let db;
try {
  db = new DatabaseSync(workerData.file, { readOnly: true });
  if (workerData.referenceIDs) {
    const ids = workerData.referenceIDs;
    if (!Array.isArray(ids) || ids.length > 512 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Invalid reference-price request");
    const candidates = readSeedReferencePrices(db, ids, workerData.regions);
    db.close(); db = null;
    parentPort.postMessage({ ok: true, candidates });
  } else if (workerData.colony) {
    const { typeID, maxPrice } = workerData.colony;
    if (!Number.isSafeInteger(typeID) || typeID <= 0 || !Number.isFinite(maxPrice) || maxPrice <= 0) throw new Error("Invalid colony supply request");
    const query = buildSellOffersQuery(workerData.regions);
    // A single unit is purchased per leg. Min price per station is enough;
    // keep all eligible stations for local range and Jita checks on the game thread.
    const params = query.regions.length ? [...query.regions, typeID, ...query.regions, typeID] : [typeID, typeID];
    const candidates = db.prepare(`SELECT stationID, min(price) AS price FROM (${query.sql}) WHERE stationID > 0 AND price > 0 AND price <= ? AND quantity >= 1 GROUP BY stationID LIMIT 40001`).all(...params, maxPrice);
    if (candidates.length > 40000) throw new Error("Colony supply snapshot row budget exceeded");
    db.close(); db = null;
    parentPort.postMessage({ ok: true, candidates });
  } else if (workerData.listing) {
    const { typeID, regionID, botOwnerIDs } = workerData.listing;
    // The original reference filter allows region 0 or the target region;
    // keep the original known-region universe when no target is available.
    const regions = regionID > 0 && workerData.regions.length
      ? workerData.regions.filter(id => id === 0 || id === regionID)
      : workerData.regions;
    const asks = querySellOffers(db, typeID, regions.length ? regions : workerData.regions);
    const owners = new Set(botOwnerIDs);
    // Keep raw buy-order field names, as the old listing caller passed them.
    // Do not change unrelated bid-reference policy in this performance patch.
    const bidSQL = "SELECT order_id, owner_id, is_corp, station_id, solar_system_id, region_id, type_id, price, vol_remaining, min_volume " +
      "FROM market_orders WHERE bid = 1 AND state = 'open' AND vol_remaining > 0 AND solar_system_id != ? AND type_id = ?" +
      (regionID > 0 ? " AND region_id = ?" : "") + " ORDER BY price DESC, issued_at";
    const bids = [];
    for (const row of db.prepare(bidSQL).iterate(30000142, typeID, ...(regionID > 0 ? [regionID] : []))) {
      if (owners.has(Number(row.owner_id))) continue;
      bids.push({ ...row, listingBid: true });
      if (bids.length >= 100) break;
    }
    // Only the cheapest eligible offer per station/owner matters. Keep its
    // original ordinal to preserve stable ties in the reference scorer.
    const best = new Map();
    asks.forEach((row, index) => {
      if (regionID && row.regionID && row.regionID !== regionID) return;
      const key = `${row.stationID}:${row.ownerID}`;
      const previous = best.get(key);
      if (previous === undefined || row.price < asks[previous].price) best.set(key, index);
    });
    const candidates = [...best.values()].sort((a, b) => a - b).map(index => asks[index]).concat(bids);
    if (candidates.length > 40000) throw new Error("Listing snapshot row budget exceeded");
    db.close(); db = null;
    parentPort.postMessage({ ok: true, candidates });
  } else {
  const rows = [];
  let count = 0;
  const needs = Array.isArray(workerData.needs) ? workerData.needs : null;
  const ids = needs ? [...new Set(needs.map(need => need.typeID))] : workerData.ids;
  // Aggregate only the selected hubs in SQLite. No universe-wide offer rows
  // are materialized or transferred for stock planning.
  const stockMode = needs && Array.isArray(workerData.hubs);
  const query = stockMode ? buildSellOffersQuery(workerData.regions) : null;
  const statement = stockMode ? db.prepare(`SELECT stationID, total(quantity) AS quantity, min(price) AS price FROM (${query.sql}) WHERE stationID IN (${workerData.hubs.map(() => "?").join(",")}) AND quantity > 0 AND price > 0 GROUP BY stationID`) : null;
  for (const id of ids) {
    const offers = stockMode ? statement.all(...(query.regions.length ? [...query.regions, id, ...query.regions, id] : [id, id]), ...workerData.hubs) : querySellOffers(db, id, workerData.regions);
    count += offers.length;
    if (count > 250000) throw new Error("Market snapshot row budget exceeded");
    rows.push([id, offers]);
  }
  db.close(); db = null;
  if (needs && Array.isArray(workerData.hubs)) {
    const byType = new Map(rows);
    const candidates = [];
    for (const hubID of workerData.hubs) {
      const items = []; let value = 0;
      for (const need of needs) {
        let available = 0, cheapest = Infinity;
        for (const offer of byType.get(need.typeID) || []) {
          if (offer.stationID !== hubID || !(offer.quantity > 0 && offer.price > 0)) continue;
          available += offer.quantity; cheapest = Math.min(cheapest, offer.price);
        }
        if (!available) continue;
        const quantity = Math.min(need.quantity, available);
        items.push({ typeID: need.typeID, quantity, referencePrice: cheapest });
        value += quantity * cheapest;
      }
      if (items.length) candidates.push({ hubID, items: items.slice(0, 20), coverage: items.length / needs.length, value });
    }
    parentPort.postMessage({ ok: true, candidates });
  } else if (needs) {
    // World-data Jita classification is applied on the main thread to keep
    // the same semantics without loading the game world inside this worker.
    const candidates = scoreSellStationsForPackage(needs, new Map(rows), () => false);
    if (candidates.length > 40000) throw new Error("Upgrade planning station budget exceeded");
    parentPort.postMessage({ ok: true, candidates });
  } else {
    parentPort.postMessage({ ok: true, rows });
  }
  }
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error.message).slice(0, 160) });
} finally { if (db) db.close(); }
