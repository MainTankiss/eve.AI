"use strict";

// Local patch (2026-12-14): the static basePrice is for a whole batch
// (portionSize, 100 for ammo and ore), not for one unit.
module.exports = (type) =>
  (Number(type && type.basePrice) || 0) / Math.max(1, Number(type && type.portionSize) || 1);
