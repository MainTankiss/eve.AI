// Only author-controlled strings and explicitly bound template parameters enter here.
// Dynamic values are inserted once. The caller keeps its original escaping boundary.


const preference = "playerbots.locale";
const restoreKey = "playerbots.locale.return";

function readLocale() {
  try {
    const override = new URL(location.href).searchParams.get("lang");
    const selected = override || localStorage.getItem(preference);
    return selected === "zh-CN" ? selected : "en";
  } catch { return "en"; }
}

async function loadChinese() {
  if (readLocale() !== "zh-CN") return null;
  try {
    const { default: copy } = await import("./zh-cn.js");
    return copy?.common && copy.app ? copy : null;
  } catch { return null; }
}

const copy = await loadChinese();
export const translations = copy || {};
export const locale = copy ? "zh-CN" : "en";

export function translator(scope) {
  const dictionary = locale === "zh-CN" ? translations[scope] : undefined;
  return function tr(english, ...args) {
    const template = dictionary && Object.hasOwn(dictionary, english) && typeof dictionary[english] === "string" ? dictionary[english] : english;
    return args.length ? template.replace(/\{(\d+)\}/g, (slot, i) => i < args.length ? String(args[i]) : slot) : template;
  };
}

// English plural suffixes and auxiliary verbs have no separate Chinese token.
export const englishOnly = value => locale === "en" ? value : "";

export const tr = translator("common");
export const enumText = translator("labels");

// Only call on the dashboard's authored activity and reason fields.
// Use the same boundaries as describeWork; never split arbitrary API messages.
export function activityText(value) {
  if (locale !== "zh-CN" || !value || typeof value !== "string") return value;
  const known = text => Object.hasOwn(translations.labels || {}, text);
  const describe = text => {
    if (known(text)) return enumText(text);
    const at = text.lastIndexOf(": ");
    const head = text.slice(0, at), tail = text.slice(at + 2);
    if (at > 0 && known(head) && known(tail)) return enumText("{0}: {1}", enumText(head), enumText(tail));
    return text;
  };
  if (value.startsWith("Paused during: ")) return enumText("Paused during: {0}", describe(value.slice(15)));
  if (value.startsWith("Last director note: ")) return enumText("Last director note: {0}", value.slice(20));
  if (value.startsWith("Operation is ")) return enumText("Operation is {0}", enumText(value.slice(13)));
  if (value.startsWith("Operation ")) return enumText("Operation {0}", enumText(value.slice(10)));
  if (value.startsWith("Retrying ") && value.endsWith(" later")) return enumText("Retrying {0} later", enumText(value.slice(9, -6)));
  if (value.startsWith("Task: ")) {
    const task = value.slice(6).match(/^(.+) \(([^()]+)\)$/);
    return task ? enumText("Task: {0} ({1})", enumText(task[1]), enumText(task[2])) : enumText("Task: {0}", enumText(value.slice(6)));
  }
  const seed = value.match(/^Autonomous work is off while the roster seeds \(([\d,]+) of ([\d,]+)\)$/);
  if (seed) return enumText("Autonomous work is off while the roster seeds ({0} of {1})", seed[1], seed[2]);
  return describe(value);
}

const searchSelectors = [
  "#guide-search", "#corp-filter", "#industry-search", "#roadmap-search", '#view input[data-roster="search"]', '#view input[data-h="search"]',
];
const marketForms = ["#market-search", "#market-commodities-search"];
const marketFields = ["search", "item", "station", "corporation", "category", "noOrders"];
const edited = new Set();

function hasDraft() {
  if (document.querySelector("#settings-bar.dirty, dialog[open]")) return true;
  for (const control of edited) {
    if (!control.isConnected) { edited.delete(control); continue; }
    if (control.closest(marketForms.join(",")) || control.matches(searchSelectors.join(","))) continue;
    if (control.type === "checkbox" || control.type === "radio") {
      if (control.checked !== control.defaultChecked) return true;
    } else if (control.tagName === "SELECT") {
      const options = Array.from(control.options);
      const initial = options.findIndex(option => option.defaultSelected);
      if (control.multiple || control.selectedIndex !== Math.max(0, initial)) return true;
    } else if (control.value !== control.defaultValue) return true;
  }
  return false;
}

function switchLanguage(notify) {
  if (hasDraft()) {
    notify(tr("Finish or cancel your edits before switching language."), "warn");
    return;
  }
  const next = locale === "en" ? "zh-CN" : "en";
  const url = new URL(location.href);
  const section = document.getElementById("settings-sections")?.dataset.active;
  if (section && url.hash.startsWith("#settings")) url.hash = "#settings/" + section;
  try {
    localStorage.setItem(preference, next);
    url.searchParams.delete("lang");
  } catch { url.searchParams.set("lang", next); }
  // Never persist forms, credentials, API responses or pending actions.
  try {
    const searches = searchSelectors.map(selector => document.querySelector(selector)?.value || "");
    const market = {};
    for (const selector of marketForms) {
      const form = document.querySelector(selector);
      for (const key of marketFields) {
        const field = form?.elements.namedItem(key);
        if (field) market[key] = field.type === "checkbox" ? field.checked : field.value;
      }
    }
    sessionStorage.setItem(restoreKey, JSON.stringify({ hash: url.hash, y: window.scrollY, searches, market }));
  } catch { /* storage is optional */ }
  if (url.href !== location.href) history.replaceState(history.state, "", url.href);
  location.reload();
}

export function restoreLanguageContext() {
  try {
    const data = JSON.parse(sessionStorage.getItem(restoreKey));
    sessionStorage.removeItem(restoreKey);
    if (!data || data.hash !== location.hash) return;
    searchSelectors.forEach((selector, i) => {
      const field = document.querySelector(selector);
      if (!field || typeof data.searches?.[i] !== "string" || !data.searches[i]) return;
      field.value = data.searches[i];
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    for (const selector of marketForms) {
      const form = document.querySelector(selector);
      if (!form || !data.market) continue;
      for (const key of marketFields) {
        const field = form.elements.namedItem(key);
        if (!field || !Object.hasOwn(data.market, key)) continue;
        if (field.type === "checkbox") field.checked = data.market[key] === true;
        else field.value = String(data.market[key]);
      }
      // The two allow-listed forms only refresh market searches.
      form.requestSubmit();
    }
    if (Number.isFinite(data.y)) window.scrollTo(0, data.y);
  } catch { /* invalid or disabled browser storage */ }
}

export function installLanguage(notify) {
  document.documentElement.lang = locale;
  const button = document.getElementById("language");
  if (locale === "zh-CN") {
    button.textContent = "English";
    button.title = "切换为英语";
    button.setAttribute("aria-label", button.title);
    // Only the static shell before the first render. No user or server content is present.
    const shell = ".skip-link, .brand, .brand-text small, #open-palette, .nav-search-text, #navigation, .issue-note, .issue-note a, #server-chip, #connection-state, #crumbs strong, #updated-at, #override, #refresh, #notifications, #guide-link, #panel-toggle, .footer span, .footer-issue, .footer-issue a, #siderail";
    for (const element of document.querySelectorAll(shell)) {
      for (const attr of ["title", "aria-label"]) {
        if (element.hasAttribute(attr)) element.setAttribute(attr, tr(element.getAttribute(attr)));
      }
      for (const node of element.childNodes) {
        if (node.nodeType !== 3) continue;
        const key = node.data.trim();
        if (key) node.data = node.data.replace(key, () => tr(key));
      }
    }
  }
  const track = event => {
    if (event.target.matches("input:not([data-dev-toggle]),select,textarea")) edited.add(event.target);
  };
  document.addEventListener("input", track, true);
  document.addEventListener("change", track, true);
  window.addEventListener("hashchange", () => edited.clear());
  button.addEventListener("click", () => switchLanguage(notify));
}
