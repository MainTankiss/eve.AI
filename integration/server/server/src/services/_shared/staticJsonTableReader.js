"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { resolveDataDir } = require("../../gameStore/storeRoot");

const SAFE_TABLE_NAME = /^[A-Za-z0-9_]+$/;

function staticJsonTablePath(tableName, options = {}) {
  const normalizedTableName = String(tableName || "").trim();
  if (!SAFE_TABLE_NAME.test(normalizedTableName)) {
    throw new TypeError(`invalid static table name: ${normalizedTableName}`);
  }
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : resolveDataDir();
  return path.join(dataDir, normalizedTableName, "data.json");
}

function readStaticJsonTable(tableName, options = {}) {
  let filePath;
  try {
    filePath = staticJsonTablePath(tableName, options);
    const raw = fs.readFileSync(filePath, "utf8");
    if (!raw.trim()) {
      throw new SyntaxError("Unexpected end of JSON input");
    }
    return {
      data: JSON.parse(raw),
      filePath,
      success: true,
    };
  } catch (error) {
    return {
      data: null,
      error,
      filePath: filePath || null,
      success: false,
    };
  }
}

// Authoring and audit commands need a usable generated table, not a silent
// fallback to a historical repository copy or a stateful runtime import.
function requireStaticJsonTable(tableName, options = {}) {
  const result = readStaticJsonTable(tableName, options);
  if (!result.success) {
    throw new Error(`Generated table ${tableName} is unavailable at ${result.filePath}. Run tools\\DatabaseCreator\\CreateDatabase.bat /force with matching inputs.`,
      { cause: result.error });
  }
  return result.data;
}

module.exports = {
  readStaticJsonTable,
  requireStaticJsonTable,
  staticJsonTablePath,
};
