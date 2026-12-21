"use strict";

// Fleet advert sweep: bots browse open fleet adverts on their periodic timer,
// check whether they meet the advert's skill/fitting requirements, and join
// if they qualify and the advert hasn't hit its member cap.

const lazy = (path) => { let cached; return () => (cached ||= require(path)); };
const deps = {
  fleets: lazy("../fleets/fleetRuntime"),
  space: lazy("./playerBotSpaceRuntime"),
  fleetUp: lazy("./playerBotFleetUpRuntime"),
  bots: lazy("./playerBotRuntime"),
  logger: lazy("../../utils/logger"),
};

const log = deps.logger();
const state = { lastError: null };


function sweepFleetAdverts() {
  try {
    const roster = deps.bots().getPlanningRoster ? deps.bots().getPlanningRoster() : deps.bots().listBots();
    for (const bot of roster) {
      try {
        const session = deps.space().getActorSession(bot);
        const ads = deps.fleets().getAvailableFleetAds(session);
        for (const [fleetID, advert] of ads.entries()) {
          if (deps.fleetUp().canJoinAdvert(bot, advert)) {
            deps.fleets().applyToJoinFleet(session, fleetID);
            log.info(`[PlayerBots] Bot ${bot.characterID} joined fleet ${fleetID} via advert sweep`);
          }
        }
      } catch (err) {
        log.warn(`[PlayerBots] Advert sweep failed for bot ${bot.characterID}: ${err.message}`);
      }
    }
    state.lastError = null;
  } catch (err) {
    state.lastError = err.message;
    log.warn(`[PlayerBots] Fleet advert sweep error: ${err.message}`);
  }
}

module.exports = { sweepFleetAdverts, _testing: { state } };

