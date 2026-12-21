// Only for authored action receipts, API errors and operation history.
// Never feed chat, news, entity names, model output or arbitrary DOM text here.
import { locale, translations, enumText } from "./i18n.js";

const exact = translations.server || {};
const patterns = [];
if (locale === "zh-CN") {
  for (const [source, target] of Object.entries(translations.messages || {})) {
    const parts = source.split(/\{\d+\}/);
    const weight = parts.join("").length;
    if (weight < 8 && !["item {0}", "type {0}", "{0} paused.", "{0} resumed."].includes(source)) continue;
    patterns.push({ parts, target, weight });
  }
  patterns.sort((a, b) => b.weight - a.weight);
}

// Match the whole recorded template, consuming fixed delimiters in order.
// Adjacent fields remain together. No regex is compiled from untrusted data.
function bind(text, parts) {
  if (!text.startsWith(parts[0]) || !text.endsWith(parts.at(-1))) return null;
  let cursor = parts[0].length;
  const args = [];
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i];
    const end = i === parts.length - 1 ? text.length - part.length : text.indexOf(part, cursor);
    if (end < cursor) return null;
    args.push(text.slice(cursor, end));
    cursor = end + part.length;
  }
  return args;
}

export function serverMessage(text) {
  if (locale !== "zh-CN" || !text || typeof text !== "string") return text;
  if (Object.hasOwn(exact, text)) return exact[text];
  if (text.length > 4096) return text;
  for (const { parts, target } of patterns) {
    const args = bind(text, parts);
    if (args) return target.replace(/\{(\d+)\}/g, (_, index) => args[index]);
  }
  return text;
}

// Fleet assignments arrive as "kind (stage)" rather than a translated summary.
export function fleetWork(value) {
  if (locale !== "zh-CN" || !value) return value;
  const fields = /^([a-z-]+) \(([a-z-]+)\)$/.exec(value);
  if (!fields) return value;
  const kind = translations.labels?.["kind:" + fields[1]];
  const stage = translations.labels?.["stage:" + fields[2]];
  return kind && stage ? enumText("{0}: {1}", kind, stage) : value;
}

export function dutyMessage(value) {
  if (locale !== "zh-CN" || !value || typeof value !== "string") return value;
  if (["Guarding the mining fleet.", "The refit could not start.", "Could not start fleet duty.",
    "Paused on the dashboard; resume the pilot to join the fleet's work.",
    "Left the bot fleet: no ship for the job."].includes(value)) return enumText(value);
  const kind = key => translations.labels?.["kind:" + key] || key;
  const stage = key => translations.labels?.["stage:" + key] || key;
  let match = /^Fetching a (mining|combat|hauling|escort) ship \(([a-z-]+)\)\.$/.exec(value);
  if (match) return enumText("Fetching a {0} ship ({1}).", enumText(match[1]), stage(match[2]));
  match = /^Fetching a (mining|combat|hauling|escort) ship: (.*)$/.exec(value);
  if (match) return enumText("Fetching a {0} ship: {1}", enumText(match[1]), serverMessage(match[2]));
  match = /^No (mining|combat|hauling|escort) ship: (.*) It follows the FC without working\.$/.exec(value);
  if (match) return enumText("No {0} ship: {1} It follows the FC without working.", enumText(match[1]), serverMessage(enumText(match[2])));
  match = /^Settling ([a-z-]+) before joining the fleet\.$/.exec(value);
  if (match) return enumText("Settling {0} before joining the fleet.", kind(match[1]));
  match = /^Stopping ([a-z-]+) to join the fleet\.$/.exec(value);
  if (match) return enumText("Stopping {0} to join the fleet.", kind(match[1]));
  match = /^Could not stop ([a-z-]+): (.*)$/.exec(value);
  if (match) return enumText("Could not stop {0}: {1}", kind(match[1]), serverMessage(match[2]));
  match = /^Finishing its own ([a-z-]+) work \(([a-z-]+)\) first\. "Call in busy bots" brings it now\.$/.exec(value);
  if (match) return enumText('Finishing its own {0} work ({1}) first. "Call in busy bots" brings it now.', kind(match[1]), stage(match[2]));
  match = /^Could not start fleet duty: (.*)$/.exec(value);
  return match ? enumText("Could not start fleet duty: {0}", match[1]) : serverMessage(value);
}
