import { enumText } from "./i18n.js";
import { translator, englishOnly } from "./i18n.js";
const tr = translator("view-market");

// Market: an overview (recent traded volume and value, items traded with
// no bot sell order open, the oldest unfilled buy orders), open buy and
// sell orders and completed wallet trades for the bot pilots and their
// corporations, a browser of all marketable SDE items (best bot bid/ask
// shown per item; "No open bot orders" is an optional filter), and one
// commodity's order-book depth. Read-only: nothing here places or changes
// an order. Trade price and volume figures are the bots' wallet fills;
// a listing alone is not a sale.

import { getJSON } from "./api.js";
import { $, coalesce, corpLogo, emptyState, esc, icon, num, pageHead, pager, skeleton, stat, when } from "./ui.js";

const tabs = { overview: tr("Overview"), buy: tr("Buy orders"), sell: tr("Sell orders"), trades: tr("Trade history"), commodities: tr("Commodities") };
const pageSize = 30;
const overviewSize = 10;
const state = {
  view: "buy", page: 0, search: "", station: "", corporation: "", item: "",
  commodityTypeID: 0,
  commoditySearch: "", commodityCategory: "", commodityPage: 0, commodityNoOrders: false,
};
const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyCell = (value) => `${money.format(Number(value) || 0)} ISK`;
const hasFilters = () => Boolean(state.search || state.station || state.corporation || state.item);
const hasCommodityFilters = () => Boolean(state.commoditySearch || state.commodityCategory || state.commodityNoOrders);
const industryLink = (label = tr("Industry")) => `<a href="#industry">${esc(label)}</a>`;
// Where a commodity's "Back" link returns to: the tab it was opened from,
// so the browser's search and page survive the round trip.
const backView = () => ["sell", "trades", "overview", "commodities"].includes(state.view) ? state.view : "buy";
const plainDate = (value) => { const at = Date.parse(value || ""); return Number.isFinite(at) ? new Date(at).toLocaleString() : ""; };

function tabsNav(view) {
  return `<nav class="tabs" aria-label="${tr("Market views")}">${Object.entries(tabs).map(([key, label]) =>
    `<a href="#market${key === "buy" ? "" : `/${key}`}"${key === view ? ' class="active" aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
}

function partyCell(party) {
  if (!party) return "—";
  const parts = [];
  let logo = "";
  if (party.kind === "corporation") {
    logo = corpLogo(party.id, 14, "corp-logo inline");
    if (party.pilotName) parts.push(tr("via {0}", party.pilotName));
    parts.push(tr("Corporation wallet"));
  } else {
    logo = corpLogo(party.corporationID, 14, "corp-logo inline");
    if (party.corporationName) parts.push(`${party.corporationTicker ? `[${party.corporationTicker}] ` : ""}${party.corporationName}`);
    parts.push(tr("Pilot"));
  }
  if (party.bot) parts.push(tr("Bot"));
  return `<strong>${esc(party.name)}</strong><span class="sub">${logo}${esc(parts.filter(Boolean).join(" · "))}</span>`;
}

function itemCell(row) {
  return `<a href="#market/commodity/${row.typeID}"><strong>${esc(row.item)}</strong></a>`;
}

function tradesTable(rows) {
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th scope="col">${tr("Traded")}</th><th scope="col">${tr("Item")}</th><th scope="col">${tr("Station")}</th>
      <th scope="col">${tr("Buyer")}</th><th scope="col">${tr("Seller")}</th>
      <th scope="col" class="num">${tr("Quantity")}</th><th scope="col" class="num">${tr("Unit price")}</th><th scope="col" class="num">${tr("Total")}</th>
    </tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <td class="nowrap">${when(row.time) || "—"}</td>
      <td>${itemCell(row)}</td>
      <td>${esc(row.station)}</td>
      <td>${partyCell(row.buyer)}</td>
      <td>${partyCell(row.seller)}</td>
      <td class="num nowrap">${num(row.quantity)}</td>
      <td class="num nowrap">${moneyCell(row.price)}</td>
      <td class="num nowrap">${moneyCell(row.total ?? row.price * row.quantity)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function ordersTable(rows) {
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th scope="col">${tr("Listed")}</th><th scope="col">${tr("Item")}</th><th scope="col">${tr("Station")}</th>
      <th scope="col">${tr("Placed by")}</th>
      <th scope="col" class="num">${tr("Remaining")}</th><th scope="col" class="num">${tr("Unit price")}</th>
    </tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <td class="nowrap">${when(row.time) || "—"}</td>
      <td>${itemCell(row)}</td>
      <td>${esc(row.station)}</td>
      <td>${partyCell(row.owner)}</td>
      <td class="num nowrap">${num(row.quantity)}${row.enteredQuantity > row.quantity ? `<span class="sub">${tr("of {0} listed", num(row.enteredQuantity))}</span>` : ""}</td>
      <td class="num nowrap">${moneyCell(row.price)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

function coverageLine(data) {
  const at = data.generatedAt ? new Date(data.generatedAt).toLocaleString() : "";
  if (data.view === "trades" && data.history) {
    const history = data.history;
    const span = tr("{0} to {1}", new Date(history.from).toLocaleDateString(), new Date(history.to).toLocaleDateString());
    const seen = history.earliestAt
      ? tr("oldest trade shown {0}", new Date(history.earliestAt).toLocaleString())
      : tr("no trades in this period");
    return `<p class="muted panel-body">${tr("{0} · last {1} days ({2}; {3}) · generated {4}", esc(data.coverage?.scope || tr("Wallet trades")), num(history.windowDays), esc(span), esc(seen), esc(at))}</p>`;
  }
  return `<p class="muted panel-body">${tr("{0} · generated {1}", esc(data.coverage?.scope || tr("Open orders")), esc(at))}</p>`;
}

function setFacetOptions(select, facets, current, allLabel) {
  if (!select) return;
  const options = [`<option value="">${esc(allLabel)}</option>`];
  for (const facet of facets || []) {
    const label = facet.ticker ? `[${facet.ticker}] ${facet.name}` : facet.name;
    options.push(`<option value="${esc(facet.name)}"${facet.name === current ? " selected" : ""}>${esc(label)}</option>`);
  }
  if (current && !(facets || []).some((facet) => facet.name === current)) {
    options.push(`<option value="${esc(current)}" selected>${esc(current)}</option>`);
  }
  select.innerHTML = options.join("");
  select.value = current || "";
}

const draw = coalesce(async () => {
  const panel = $("market-results");
  if (!panel) return;
  const { view, search, station, corporation, item, page } = state;
  const query = new URLSearchParams({ view, offset: page * pageSize, limit: pageSize });
  if (search) query.set("search", search);
  if (station) query.set("station", station);
  if (corporation) query.set("corporation", corporation);
  if (item) query.set("item", item);
  try {
    const data = await getJSON(`/api/market?${query}`);
    if (panel !== $("market-results") || view !== state.view || search !== state.search || page !== state.page) return;
    state.page = Math.floor((Number(data.offset) || 0) / pageSize);
    const form = $("market-search");
    if (form) {
      setFacetOptions(form.elements.station, data.facets?.stations, state.station, tr("All stations"));
      setFacetOptions(form.elements.corporation, data.facets?.corporations, state.corporation, tr("All corporations"));
    }
    let body;
    if (!data.rows.length) {
      const message = hasFilters()
        ? emptyState("briefcase", tr("No results match these filters"), tr("Try clearing a filter."))
        : view === "trades"
          ? emptyState("briefcase", tr("No wallet trades in this period"), tr("Completed fills by bot pilots and their corporations appear here; listings alone are not sales."))
          : emptyState("briefcase", tr("No open {0} orders", enumText(view)), view === "buy" ? tr("Bot pilots and their corporations have no buy orders open right now.") : tr("Bot pilots and their corporations have no sell orders open right now."));
      body = message;
    } else {
      body = view === "trades" ? tradesTable(data.rows) : ordersTable(data.rows);
    }
    panel.innerHTML = coverageLine(data) + body + (data.total > 0 ? pager(state.page, pageSize, data.total, "market") : "");
  } catch (error) {
    if (panel === $("market-results")) {
      panel.innerHTML = `<div class="panel-body"><div class="notice error" role="alert">${esc(error.message)}</div></div>`;
    }
  }
});

function tradedWithoutSellTable(rows) {
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th scope="col">${tr("Item")}</th><th scope="col">${tr("Category")}</th><th scope="col">${tr("Last trade")}</th>
      <th scope="col" class="num">${tr("Trades")}</th><th scope="col" class="num">${tr("Volume")}</th>
      <th scope="col" class="num">${tr("Value")}</th><th scope="col" class="num">${tr("VWAP")}</th><th scope="col" class="num">${tr("Buy orders")}</th>
    </tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <td>${itemCell(row)}</td>
      <td>${esc(row.categoryName || tr("Unknown category"))}</td>
      <td class="nowrap">${when(row.lastAt) || "—"}</td>
      <td class="num nowrap">${num(row.count)}</td>
      <td class="num nowrap">${num(row.volume)}</td>
      <td class="num nowrap">${moneyCell(row.value)}</td>
      <td class="num nowrap">${row.vwap === null || row.vwap === undefined ? "—" : moneyCell(row.vwap)}</td>
      <td class="num nowrap">${num(row.buyOrderCount)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

const drawOverview = coalesce(async () => {
  const panel = $("market-overview-results");
  if (!panel) return;
  try {
    const data = await getJSON(`/api/market-overview?limit=${overviewSize}`);
    if (panel !== $("market-overview-results") || state.view !== "overview") return;
    const recent = data.recentTrades || {};
    const last24 = data.last24Hours || {};
    const counts = data.counts || {};
    const windowDays = num(recent.windowDays);
    const tradedRows = data.tradedWithoutSellOrders || [];
    const oldestRows = data.oldestUnfilledBuyOrders || [];
    const unknownBuys = Number(counts.buyOrdersWithUnknownTime) || 0;
    const marketable = data.marketable || {};
    const marketableLine = marketable.available === false
      ? tr("Marketable SDE item count unknown (the SDE list is unavailable)")
      : tr("{0} of {1} marketable SDE items have no bot orders{2}", num(marketable.noOrderMarketableTypes), num(marketable.marketableTypes), Number(marketable.unknownMarketableTypes) ? (" " + tr("· {0} published types excluded as unknown", num(marketable.unknownMarketableTypes))) : "");
    panel.innerHTML = `
      <div class="stats">
        ${stat(tr("Traded value"), moneyCell(recent.value), tr("{0} wallet trades in the last {1} days", num(recent.count), windowDays))}
        ${stat(tr("Traded volume"), tr("{0} units", num(recent.volume)), recent.latestAt ? tr("Last trade {0}", plainDate(recent.latestAt)) : tr("No trades in this period"))}
        ${stat(tr("Last 24 hours"), moneyCell(last24.value), tr("{0} trades · {1} units", num(last24.count), num(last24.volume)))}
        ${stat(tr("Traded with no sell order"), num(counts.tradedItemsWithoutSellOrders), tr("of {0} items traded in the window", num(counts.tradedItems)))}
      </div>
      <div class="panel"><div class="panel-head"><h2>${tr("{0}Recently traded items with no bot sell order", icon("history"))}</h2>
        <p>${tr("Bot wallet trades in the last {0} days; a buy order may still be open. {1}", esc(windowDays), industryLink(tr("Open Industry")))}</p></div>
        ${tradedRows.length
          ? tradedWithoutSellTable(tradedRows)
          : emptyState("history", recent.count ? tr("Every traded item has a sell order") : tr("No wallet trades in this period"),
            recent.count ? tr("Each item traded in this period has an open bot sell order.") : tr("No completed fill was recorded in a bot or bot-corporation wallet in this period."))}
      </div>
      <div class="panel"><div class="panel-head"><h2>${tr("{0}Oldest unfilled buy orders", icon("briefcase"))}</h2>
        <p>${tr("Open bot buy orders with a known listing time, oldest first.")}</p></div>
        ${oldestRows.length
          ? ordersTable(oldestRows)
          : emptyState("briefcase", Number(counts.openBuyOrders) ? tr("No buy order has a known listing time") : tr("No open buy orders"),
            Number(counts.openBuyOrders) ? tr("Open buy orders exist, but none carries a listing time to rank by.") : tr("Bot pilots and their corporations have no buy orders open right now."))}
        ${unknownBuys ? `<p class="muted panel-body">${tr("{0} open buy order{1} ha{2} no known listing time and {3} not ranked here (unknown, not newest).", num(unknownBuys), englishOnly(unknownBuys === 1 ? "" : "s"), englishOnly(unknownBuys === 1 ? "s" : "ve"), englishOnly(unknownBuys === 1 ? "is" : "are"))}</p>` : ""}
      </div>
      <p class="muted panel-body">${tr("{0} · {1} · {2} · generated {3}", esc(data.coverage?.orders?.scope || tr("Open bot orders")), esc(data.coverage?.trades?.scope || tr("Bot wallet trades")), esc(marketableLine), esc(data.generatedAt ? new Date(data.generatedAt).toLocaleString() : ""))}</p>`;
  } catch (error) {
    if (panel === $("market-overview-results")) {
      panel.innerHTML = `<div class="panel-body"><div class="notice error" role="alert">${esc(error.message)}</div></div>`;
    }
  }
});

const quoteCell = (price, quantity, orders) => price === null || price === undefined
  ? "—"
  : `${moneyCell(price)}<span class="sub">${tr("{0} units · {1} order{2}", num(quantity), num(orders), englishOnly(orders === 1 ? "" : "s"))}</span>`;

function commoditiesTable(rows, windowDays) {
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th scope="col">${tr("Item")}</th><th scope="col">${tr("Category")}</th><th scope="col">${tr("Group")}</th>
      <th scope="col" class="num">${tr("Bot best bid")}</th><th scope="col" class="num">${tr("Bot best ask")}</th>
      <th scope="col">${tr("Trades, last {0}d", esc(num(windowDays)))}</th>
      <th scope="col" class="num">${tr("Volume")}</th><th scope="col" class="num">${tr("Value")}</th>
    </tr></thead>
    <tbody>${rows.map((row) => {
      const trades = row.recentTrades || {};
      return `<tr>
        <td>${itemCell(row)}</td>
        <td>${esc(row.categoryName || tr("Unknown category"))}</td>
        <td>${esc(row.groupName || tr("Unknown group"))}</td>
        <td class="num nowrap">${quoteCell(row.bestBid, row.bidQuantity, row.bidOrders)}</td>
        <td class="num nowrap">${quoteCell(row.bestAsk, row.askQuantity, row.askOrders)}</td>
        <td class="nowrap">${trades.count ? `${num(trades.count)} · ${when(trades.lastAt) || "—"}` : tr("None")}</td>
        <td class="num nowrap">${num(trades.volume)}</td>
        <td class="num nowrap">${moneyCell(trades.value)}</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}

function setCategoryOptions(select, categories, current) {
  if (!select) return;
  const options = [`<option value="">${tr("All categories")}</option>`];
  for (const category of categories || []) {
    options.push(`<option value="${esc(category.id)}"${String(category.id) === String(current) && current !== "" ? " selected" : ""}>${esc(category.name)} (${num(category.count)})</option>`);
  }
  if (current !== "" && current !== null && current !== undefined
    && !(categories || []).some((category) => String(category.id) === String(current))) {
    options.push(`<option value="${esc(current)}" selected>${tr("Category {0}", esc(current))}</option>`);
  }
  select.innerHTML = options.join("");
  select.value = current || "";
}

function commoditiesCoverage(data) {
  const coverage = data.coverage || {};
  const checked = coverage.marketableTypes === null || coverage.marketableTypes === undefined
    ? tr("Marketable type count unknown")
    : tr("{0} marketable types checked", num(coverage.marketableTypes));
  const noOrders = coverage.noOrderMarketableTypes === null || coverage.noOrderMarketableTypes === undefined
    ? ""
    : (" " + tr("· {0} of {1} have no bot orders", num(coverage.noOrderMarketableTypes), num(coverage.marketableTypes)));
  const unknown = Number(coverage.unknownMarketableTypes)
    ? (" " + tr("· {0} published types have no market group in the SDE record and are excluded as unknown", num(coverage.unknownMarketableTypes)))
    : "";
  return `<p class="muted panel-body">${tr("{0} · {1}{2}{3} · generated {4}", esc(coverage.scope || tr("Published marketable SDE items")), esc(checked), esc(noOrders), esc(unknown), esc(data.generatedAt ? new Date(data.generatedAt).toLocaleString() : ""))}</p>`;
}

const drawBrowser = coalesce(async () => {
  const panel = $("market-commodities-results");
  if (!panel) return;
  const { commoditySearch, commodityCategory, commodityPage, commodityNoOrders } = state;
  const query = new URLSearchParams({ offset: commodityPage * pageSize, limit: pageSize });
  if (commoditySearch) query.set("search", commoditySearch);
  if (commodityCategory) query.set("category", commodityCategory);
  if (commodityNoOrders) query.set("noOrders", "1");
  try {
    const data = await getJSON(`/api/market-commodities?${query}`);
    if (panel !== $("market-commodities-results") || state.view !== "commodities"
      || commoditySearch !== state.commoditySearch || commodityCategory !== state.commodityCategory
      || commodityNoOrders !== state.commodityNoOrders
      || commodityPage !== state.commodityPage) return;
    state.commodityPage = Math.floor((Number(data.offset) || 0) / pageSize);
    const form = $("market-commodities-search");
    if (form) setCategoryOptions(form.elements.category, data.facets?.categories, state.commodityCategory);
    let body;
    if (!data.available) {
      body = emptyState("briefcase", tr("Marketable item list unavailable"), tr("The local SDE item list could not be read, so marketable items cannot be listed. That is unknown, not an empty market."));
    } else if (!data.rows.length) {
      body = hasCommodityFilters()
        ? emptyState("briefcase", tr("No commodities match these filters"), tr("Try clearing the search, category or No open bot orders filter."))
        : emptyState("briefcase", tr("No marketable items"), tr("The local SDE item list has no published marketable types."));
    } else {
      body = commoditiesTable(data.rows, data.history?.windowDays);
    }
    panel.innerHTML = commoditiesCoverage(data) + body + (data.total > 0 ? pager(state.commodityPage, pageSize, data.total, "commodities") : "");
  } catch (error) {
    if (panel === $("market-commodities-results")) {
      panel.innerHTML = `<div class="panel-body"><div class="notice error" role="alert">${esc(error.message)}</div></div>`;
    }
  }
});

function depthTable(levels, emptyText) {
  if (!levels.length) return emptyState("briefcase", emptyText, "");
  return `<div class="table-wrap"><table>
    <thead><tr><th scope="col" class="num">${tr("Unit price")}</th><th scope="col" class="num">${tr("Quantity")}</th><th scope="col" class="num">${tr("Orders")}</th></tr></thead>
    <tbody>${levels.map((level) => `<tr>
      <td class="num nowrap">${moneyCell(level.price)}</td>
      <td class="num nowrap">${num(level.quantity)}</td>
      <td class="num nowrap">${num(level.orders)}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}

async function drawCommodity(ctx, typeID) {
  // Station/corporation filters belong to the order and trade lists. From
  // the Commodities browser (or Overview) the detail shows every open bot
  // order, matching the row's bot best bid/ask, not a stale list filter.
  const useListFilters = !["commodities", "overview"].includes(state.view);
  const station = useListFilters ? state.station : "";
  const corporation = useListFilters ? state.corporation : "";
  const query = new URLSearchParams({ typeID: String(typeID) });
  if (station) query.set("station", station);
  if (corporation) query.set("corporation", corporation);
  try {
    const data = await getJSON(`/api/market-commodity?${query}`);
    if (state.commodityTypeID !== typeID) return;
    const trades = data.trades || {};
    const history = data.history || {};
    const scope = [
      data.coverage?.orders?.scope,
      data.coverage?.trades?.scope,
    ].filter(Boolean).join(" · ");
    const historyLine = history.from
      ? tr("Wallet trades: last {0} days, {1} to {2}{3}.", num(history.windowDays), new Date(history.from).toLocaleDateString(), new Date(history.to).toLocaleDateString(), history.earliestAt ? tr("; oldest trade shown {0}", new Date(history.earliestAt).toLocaleString()) : tr("; no trades in this period"))
      : "";
    const filtered = station || corporation
      ? `<p class="muted">${tr("Filtered by {0}.", [station && tr("station {0}", station), corporation && tr("corporation {0}", corporation)].filter(Boolean).join(" · "))} <button class="btn small" type="button" data-market-clear>${tr("Clear filters")}</button></p>`
      : "";
    const marketableNote = data.marketable === true
      ? tr("Marketable in the local SDE")
      : data.marketable === false
        ? tr("Not marketable in the local SDE")
        : tr("Marketability unknown in the local SDE record");
    const sdeLine = `<p class="muted">${esc(data.categoryName || tr("Unknown category"))} · ${esc(data.groupName || tr("Unknown group"))} · ${esc(marketableNote)}</p>`;
    $("view").innerHTML = `
      <p><a href="#market/${backView()}">${tr("{0} Back to Market", icon("arrow-left"))}</a></p>
      ${pageHead("briefcase", esc(data.item || tr("Commodity")), tr("Open bot orders and bot wallet trades for this item."), `<a class="btn ghost" href="#industry">${tr("Industry")}</a>`)}
      ${sdeLine}
      ${filtered}
      <div class="stats">
        ${stat(tr("Best bid"), data.bestBid === null || data.bestBid === undefined ? tr("No buy orders") : moneyCell(data.bestBid), tr("{0} buy order{1}", num(data.bidOrders), englishOnly(data.bidOrders === 1 ? "" : "s")))}
        ${stat(tr("Best ask"), data.bestAsk === null || data.bestAsk === undefined ? tr("No sell orders") : moneyCell(data.bestAsk), tr("{0} sell order{1}", num(data.askOrders), englishOnly(data.askOrders === 1 ? "" : "s")))}
        ${stat(tr("Stock listed"), tr("{0} units", num(data.askQuantity)), tr("Total quantity on open sell orders"))}
        ${stat(tr("Bid quantity"), tr("{0} units", num(data.bidQuantity)), data.spread === null ? tr("No two-sided market") : tr("Spread {0} ({1}%)", moneyCell(data.spread), num(data.spreadPercent)))}
        ${stat(tr("Traded volume"), tr("{0} units", num(trades.volume)), tr("{0} wallet trades in the period{1}", num(trades.count), trades.vwap ? (" " + tr("· VWAP {0}", moneyCell(trades.vwap))) : ""))}
        ${stat(tr("Last trade"), trades.lastPrice ? moneyCell(trades.lastPrice) : tr("None in this period"), trades.lastAt ? new Date(trades.lastAt).toLocaleString() : tr("Listings are not sales"))}
      </div>
      <div class="panel"><div class="panel-head"><h2>${tr("{0}Sell orders, lowest ask first", icon("briefcase"))}</h2>
        <p>${tr("{0} units listed.", num(data.askQuantity))}</p></div>
        ${depthTable(data.depth?.asks || [], tr("No sell orders"))}
      </div>
      <div class="panel"><div class="panel-head"><h2>${tr("{0}Buy orders, highest bid first", icon("briefcase"))}</h2>
        <p>${tr("{0} units wanted.", num(data.bidQuantity))}</p></div>
        ${depthTable(data.depth?.bids || [], tr("No buy orders"))}
      </div>
      <div class="panel"><div class="panel-head"><h2>${tr("{0}Recent wallet trades", icon("history"))}</h2>
        <p>${esc(historyLine)}${scope ? ` ${esc(scope)}.` : ""}</p></div>
        ${(data.recentTrades || []).length
          ? tradesTable(data.recentTrades)
          : emptyState("history", tr("No wallet trades in this period"), tr("No completed fill for this item was recorded in a bot or bot-corporation wallet. Open listings do not count as sales."))}
        <p class="muted panel-body">${tr("{0} units for {1} in the window{2}.", num(trades.volume), moneyCell(trades.value), trades.high ? (" " + tr("· high {0} · low {1}", moneyCell(trades.high), moneyCell(trades.low))) : "")}</p>
      </div>`;
    if (ctx?.setCrumbs) ctx.setCrumbs([{ label: tr("Market"), href: "#market" }, { label: data.item || tr("Commodity") }]);
    const clear = $("view").querySelector("[data-market-clear]");
    if (clear) clear.addEventListener("click", () => {
      state.search = ""; state.station = ""; state.corporation = ""; state.item = ""; state.page = 0;
      location.hash = "#market";
    });
  } catch (error) {
    if (state.commodityTypeID !== typeID) return;
    $("view").innerHTML = `<div class="notice error" role="alert">${esc(error.message)}</div>`;
  }
}

export async function render(ctx) {
  const param = String(ctx.param || "");
  if (param.startsWith("commodity/")) {
    const typeID = Math.trunc(Number(param.slice("commodity/".length).split("/")[0]) || 0);
    if (typeID > 0) {
      state.commodityTypeID = typeID;
      await drawCommodity(ctx, typeID);
      return;
    }
  }
  state.commodityTypeID = 0;
  const view = ["sell", "trades", "overview", "commodities"].includes(param) ? param : "buy";
  const viewChanged = view !== state.view;
  if (viewChanged) state.page = 0;
  state.view = view;
  if (view === "overview") {
    if (ctx.fresh || !$("market-overview-results")) {
      $("view").innerHTML = `${pageHead("briefcase", tr("Market"), tr("Recent traded volume and value, items traded with no bot sell order, and the oldest unfilled buy orders."))}
        ${tabsNav(view)}
        <div id="market-overview-results">${skeleton(3)}</div>`;
    }
    await drawOverview();
    return;
  }
  if (view === "commodities") {
    if (ctx.fresh || !$("market-commodities-results")) {
      $("view").innerHTML = `${pageHead("briefcase", tr("Market"), tr("All marketable items from the local SDE list. Bot best bid and ask are from open orders of bot pilots and their corporations only."))}
        ${tabsNav(view)}
        <section class="panel" aria-label="${tr("Commodities")}">
          <div class="panel-head">
            <form class="toolbar" id="market-commodities-search">
              <input class="field" type="search" name="search" maxlength="80" aria-label="${tr("Search commodities by item, group, category or type ID")}"
                placeholder="${tr("Item, group, category or type ID")}" value="${esc(state.commoditySearch)}">
              <select class="field" name="category" aria-label="${tr("Filter by category")}"><option value="">${tr("All categories")}</option></select>
              <label class="check"><input type="checkbox" name="noOrders"${state.commodityNoOrders ? " checked" : ""}> ${tr("No open bot orders")}</label>
              <button class="btn" type="submit">${tr("Search")}</button>
              <button class="btn ghost" type="button" data-commodities-reset>${tr("Reset")}</button>
            </form>
          </div>
          <div id="market-commodities-results">${skeleton(3)}</div>
        </section>`;
      const form = $("market-commodities-search");
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        state.commoditySearch = String(fields.get("search") || "").trim();
        state.commodityCategory = String(fields.get("category") || "").trim();
        state.commodityNoOrders = fields.get("noOrders") === "on";
        state.commodityPage = 0;
        void drawBrowser();
      });
      form.querySelector("[data-commodities-reset]").addEventListener("click", () => {
        state.commoditySearch = ""; state.commodityCategory = ""; state.commodityPage = 0; state.commodityNoOrders = false;
        // form.reset() restores the values the form was built with, which
        // may be a preserved search from before a detail round trip.
        form.elements.search.value = "";
        form.elements.category.value = "";
        form.elements.noOrders.checked = false;
        void drawBrowser();
      });
      $("market-commodities-results").addEventListener("click", (event) => {
        const button = event.target.closest("[data-page^='commodities:']");
        if (button && !button.disabled) {
          state.commodityPage = Math.max(0, state.commodityPage + (button.dataset.page === "commodities:prev" ? -1 : 1));
          void drawBrowser();
        }
      });
    }
    await drawBrowser();
    return;
  }
  if (ctx.fresh || !$("market-results")) {
    $("view").innerHTML = `${pageHead("briefcase", tr("Market"), tr("Open orders and completed wallet trades for bot pilots and their corporations."))}
      ${tabsNav(view)}
      <section class="panel" aria-label="${tabs[view]}">
        <div class="panel-head">
          <form class="toolbar" id="market-search">
            <input class="field" type="search" name="search" maxlength="80" aria-label="${tr("Search by item, station, pilot or corporation")}"
              placeholder="${tr("Item, station, pilot or corporation")}" value="${esc(state.search)}">
            <input class="field" type="search" name="item" maxlength="80" aria-label="${tr("Filter by item")}"
              placeholder="${tr("Item")}" value="${esc(state.item)}">
            <select class="field" name="station" aria-label="${tr("Filter by station")}"><option value="">${tr("All stations")}</option></select>
            <select class="field" name="corporation" aria-label="${tr("Filter by corporation")}"><option value="">${tr("All corporations")}</option></select>
            <button class="btn" type="submit">${tr("Search")}</button>
            <button class="btn ghost" type="button" data-market-reset>${tr("Reset")}</button>
          </form>
        </div>
        <div id="market-results">${skeleton(3)}</div>
      </section>`;
    const form = $("market-search");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      state.search = String(fields.get("search") || "").trim();
      state.item = String(fields.get("item") || "").trim();
      state.station = String(fields.get("station") || "").trim();
      state.corporation = String(fields.get("corporation") || "").trim();
      state.page = 0;
      void draw();
    });
    form.querySelector("[data-market-reset]").addEventListener("click", () => {
      state.search = ""; state.item = ""; state.station = ""; state.corporation = ""; state.page = 0;
      // Clear explicitly: form.reset() would restore preserved values.
      form.elements.search.value = "";
      form.elements.item.value = "";
      form.elements.station.value = "";
      form.elements.corporation.value = "";
      void draw();
    });
    $("market-results").addEventListener("click", (event) => {
      const button = event.target.closest("[data-page^='market:']");
      if (button && !button.disabled) {
        state.page = Math.max(0, state.page + (button.dataset.page === "market:prev" ? -1 : 1));
        void draw();
      }
    });
  }
  await draw();
}
