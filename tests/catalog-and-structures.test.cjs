const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
function source(file, name) {
  const text = fs.readFileSync(path.join(__dirname, '../integration/server/server/src/services', file), 'utf8');
  return text.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}`))[0];
}
test('catalog presence matches scoped offer list for seed and live supply', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE seed_stock(station_id INTEGER,solar_system_id INTEGER,region_id INTEGER,type_id INTEGER,price REAL,quantity INTEGER);
    CREATE TABLE market_orders(station_id INTEGER,solar_system_id INTEGER,region_id INTEGER,type_id INTEGER,price REAL,vol_remaining INTEGER,owner_id INTEGER,bid INTEGER,state TEXT);
    INSERT INTO seed_stock VALUES(1,2,3,1,10,3),(1,2,3,2,0,2),(0,2,3,3,1,1);
    INSERT INTO market_orders VALUES(1,2,4,4,3,1,7,0,'open'),(1,2,4,5,3,1,7,1,'open'),(1,2,4,6,3,1,7,0,'closed'),(1,2,4,7,3,0,7,0,'open');`);
  const code = ['buildSellOffersQuery','querySellOffers','queryHasSellOffer'].map(n => source('playerbots/playerBotEconomyRuntime.js',n)).join('\n');
  const [list, has] = new Function(`const marketSupplyRegionQueryCache=new WeakMap(); ${code}\nreturn [querySellOffers,queryHasSellOffer]`)();
  for (const regions of [[],[3],[4],[3,4,4]]) for (let id = 0; id <= 8; id++) {
    assert.equal(has(db,id,regions), list(db,id,regions).length > 0);
  }
});
test('system reads clone only matches and preserve refresh and destruction flags', () => {
  const rows = [{solarSystemID:1},{solarSystemID:2},{solarSystemID:1,destroyedAt:1}];
  let ticks=0, clones=0;
  const code=source('structure/structureState.js','listStructuresForSystem');
  const list = new Function('ensureStructureCache','cloneValue','tickStructures','toPositiveInt',`${code}\nreturn listStructuresForSystem`)(() => ({rows}), x => { clones++; return structuredClone(x); }, () => ticks++, Number);
  const result = list(1);
  assert.deepEqual(result,[rows[0]]);
  assert.notEqual(result[0],rows[0]);
  assert.deepEqual(list(1,{refresh:false,includeDestroyed:true}),[rows[0],rows[2]]);
  assert.deepEqual(list(0),[]);
  assert.equal(clones,3);
  assert.equal(ticks,1);
});
