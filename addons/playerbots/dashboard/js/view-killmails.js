import { translator } from "./i18n.js";
const tr = translator("view-killmails");

// Killmails: every recorded kill and loss, its own page (it was a tab under
// World until it got lost there).

import { getJSON } from "./api.js";
import { $, pageHead } from "./ui.js";
import { killboardHtml } from "./view-world.js";

let cached = null;
let cachedAt = 0;

export async function render(ctx) {
  ctx.setCrumbs([{ label: tr("Killmails"), href: "#killmails" }]);
  if (!cached || ctx.fresh || Date.now() - cachedAt > 30_000) {
    cached = await getJSON("/api/kills");
    cachedAt = Date.now();
  }
  $("view").innerHTML = `${pageHead("target", tr("Killmails"), tr("Every recorded kill and loss: who died, in what, where, and who landed the final blow."))}${killboardHtml(cached)}`;
  $("view").querySelectorAll("img").forEach((img) => img.addEventListener("error", () => { img.hidden = true; }, { once: true }));
}
