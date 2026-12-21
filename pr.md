# #88 Performance and pricing patches (in progress)

## State of this change

This change touches only `CHANGELOG.md`. The out-of-scope runtime changes (`playerBotRuntime.js`, `playerBotCombatRangeRuntime.js`) are at base and no longer listed.

`integration/manifest.json` is identical to base, so there are no stale checksums.

## Still to do

None of these are implemented yet:

1. `unitBasePrice` at five call sites.
2. `peekTask`.
3. The lazy fit snapshot in `loadEmptyWeapons`.
4. Single-entry roster replacement.
5. The 500 ms bot-only cadence. Scenes with a human must keep the stock cadence.

A test for the existing helper `playerBotUnitBasePrice.js` (already on main, manifest entry unchanged) is added in `tests/unit-base-price.test.cjs`. It covers portionSize 100, null, 0 and absent. Tests for patches 1-5 cannot be written until those patches exist. The cadence test must then show that scenes with a human keep the stock cadence.

This change is **not** a fix for #88 and must not be merged as one. The source for the remaining call sites, `peekTask`, `loadEmptyWeapons` (`playerBotCombatRangeRuntime.js`), the roster code and the cadence file was not available in this pass. Baseline and branch suite runs still need to be compared once the code lands.

The CHANGELOG entry for this work was removed. The changelog should only describe shipped code, so status notes live here.

## Deliverables

None. No package was built, so nothing has been copied to `/data/builds/3/out/`.
