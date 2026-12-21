import { translator } from "./i18n.js";
const tr = translator("view-story");

// Story: the living universe (docs/living-universe.md). What happened, as
// the Galactic News and the corporations' bulletins tell it, the events
// running now (pirate incursions, market shocks), the coalitions, and what
// the pilots' own lives have been up to.

import { getJSON } from "./api.js";
import { $, esc, num, pageHead, emptyState, rel } from "./ui.js";

let cached = null;
let cachedAt = 0;

const KIND_LABELS = {
  incursion: tr("Incursion"), market: tr("Market"), politics: tr("Politics"), absorbed: tr("Corporations"), ceo: tr("Corporations"), kill: tr("Kill"),
  quit: tr("Pilots"), retire: tr("Pilots"), career: tr("Pilots"), rich: tr("Pilots"), broke: tr("Pilots"), recruit: tr("Recruitment"), work: tr("Work"), grudge: tr("Grudge"),
};

function stars(importance) {
  return importance >= 3 ? `<span class="pill bad">${tr("Headline")}</span>` : importance >= 2 ? `<span class="pill warn">${tr("News")}</span>` : "";
}

function logPanel(log) {
  if (!log.length) return emptyState("history", tr("Nothing yet"), tr("Stories appear as pilots live, fight, trade and fall out."));
  return `<div class="panel"><div class="panel-head"><h2>${tr("Timeline")}</h2><p>${tr("Newest first. News and headlines also go to the Galactic News channel, by mail to the players they involve, and into the bot corporations' bulletins.")}</p></div>
    <div class="table-wrap"><table><thead><tr><th>${tr("When")}</th><th>${tr("What")}</th><th>${tr("Story")}</th><th></th></tr></thead><tbody>${log.map((entry) => `<tr>
      <td class="muted small">${esc(rel(entry.at))}</td><td>${esc(KIND_LABELS[entry.kind] || entry.kind)}</td><td>${esc(entry.text)}</td><td>${stars(entry.importance)}</td></tr>`).join("")}</tbody></table></div></div>`;
}

function nowPanel(data) {
  const incursions = data.incursions || [];
  const shocks = data.shocks || [];
  const coalitions = data.coalitions || [];
  const rows = [
    ...incursions.map((entry) => `<li><strong>${tr("Pirate incursion")}</strong>${tr(": {0} corporation(s), until {1}", num(entry.corps.length), esc(new Date(entry.until).toLocaleString()))}</li>`),
    ...shocks.map((entry) => `<li><strong>${esc(entry.kind === "shortage" ? tr("Shortage") : tr("Glut"))}</strong> ${tr("of {0}, until {1}", esc(entry.name), esc(new Date(entry.until).toLocaleString()))}</li>`),
    ...coalitions.map((entry) => `<li><strong>${esc(entry.name)}</strong>${tr(": {0} corporations", num(entry.members.length))}</li>`),
  ];
  return `<div class="panel"><div class="panel-head"><h2>${tr("Happening now")}</h2></div>${rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="muted">${tr("No incursion, market shock or coalition right now.")}</p>`}</div>`;
}

function livesPanel(data) {
  const life = data.life || {};
  const social = data.social || {};
  const status = data.status || {};
  const cell = (label, value) => `<div class="stat"><div class="muted small">${esc(label)}</div><div class="big">${num(value)}</div></div>`;
  return `<div class="panel"><div class="panel-head"><h2>${tr("Pilots' lives")}</h2><p>${tr("Decided by the brain's life loop and checked by the server.")}</p></div><div class="stats">
    ${cell(tr("Life decisions"), life.lifeCommands)}${cell(tr("Pilots with history"), life.pilotsWithHistory)}${cell(tr("Quit a corp"), life.quits)}${cell(tr("Changed career"), life.careers)}${cell(tr("Retired"), life.retired)}
    ${cell(tr("Ads posted"), social.ads)}${cell(tr("Reached out"), social.seeks)}${cell(tr("Joined players"), social.joinedPlayers)}${cell(tr("Jobs paid"), social.jobsPaid)}${cell(tr("Grudges"), social.grudges)}
    ${cell(tr("Stories"), status.recorded)}${cell(tr("News posted"), status.news)}${cell(tr("Absorbed corps"), status.absorbed)}${cell(tr("New CEOs"), status.ceosReplaced)}</div>
    ${status.newsRoom ? `<p class="muted small">${tr("News channel: Galactic News ({0}).", esc(status.newsRoom))}</p>` : `<p class="muted small">${tr("The Galactic News channel appears with the first story.")}</p>`}</div>`;
}

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Story"), href: "#story" }]);
  if (!cached || ctx.fresh || Date.now() - cachedAt > 30_000) {
    cached = await getJSON("/api/story");
    cachedAt = Date.now();
  }
  $("view").innerHTML = `${pageHead("history", tr("Story"), tr("The living universe: what happened, what is happening, and what the pilots are up to."))}${nowPanel(cached)}${livesPanel(cached)}${logPanel(cached.log || [])}`;
}
