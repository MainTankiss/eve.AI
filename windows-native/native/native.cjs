"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { spawn } = require("node:child_process");
const { Worker } = require("node:worker_threads");
const schema = require("./settings.json");
const root = path.resolve(__dirname, "../..");
const DEFAULT_BRAIN_PORT = 26010;
const DEFAULT_BRAIN_CONCURRENCY = 2;
const DEFAULT_BRAIN_TIMEOUT_MS = 8000;
const DEFAULT_BRAIN_DECISION_TIMEOUT_MS = 30000;
const DEFAULT_BRAIN_MODEL = "qwen2.5:14b";
// Ollama on the server PC itself. The Docker add-on uses the
// playerbots-ollama container instead; there is no such container here.
const NATIVE_OLLAMA_URL = "http://127.0.0.1:11434";

const dashboardFields = [
  "rosterTarget", "rosterCeiling", "maxOnline", "maxPerSystem", "rosterSeedEnabled",
  "rosterSeedBatchSize", "rosterSeedMaxProcessCpuPercent", "autoworkEnabled",
  "addonConcurrency", "addonCycleIntervalMs", "addonBotDelayMs",
];

// Multi-model role settings (R18)
const BRAIN_MODEL_ROLES = ["brainModel", "brainChatModel", "brainToolModel", "brainTacticalModel", "brainStrategicModel", "brainMemoryModel"];
const BRAIN_PROVIDER_ROLES = ["brainProvider", "brainChatProvider", "brainToolProvider", "brainTacticalProvider", "brainStrategicProvider", "brainMemoryProvider"];
const BRAIN_URL_ROLES = ["brainApiUrl", "brainChatUrl", "brainToolUrl", "brainTacticalUrl", "brainStrategicUrl", "brainMemoryUrl"];
const BRAIN_KEY_ROLES = ["brainApiKey", "brainChatApiKey", "brainToolApiKey", "brainTacticalApiKey", "brainStrategicApiKey", "brainMemoryApiKey"];

let options;
let brainChild = null;

function readOptions(installRoot) {
  const file = path.join(installRoot, "config", "playerbots-native.json");
  const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Playerbots options must be a JSON object.");
  }
  const effective = {};
  const overrides = {};
  for (const [key, rule] of Object.entries(schema)) {
    const saved = Object.hasOwn(raw, key);
    const value = saved ? raw[key] : rule.default;
    let valid;
    switch (rule.type) {
      case "boolean":
        valid = typeof value === "boolean";
        break;
      case "string":
        valid = typeof value === "string" && value.length <= rule.maxLength && !/[\u0000-\u001f\u007f]/.test(value);
        break;
      case "integer":
        valid = Number.isInteger(value) && value >= rule.minimum && value <= rule.maximum;
        break;
    }
    if (!valid) throw new Error(`Invalid Playerbots setting ${key}. Correct it in Mods > Configure.`);
    effective[key] = rule.type === "string" ? value.trim() : value;
    if (saved && dashboardFields.includes(key)) overrides[key] = value;
  }
  if (effective.apiPort === effective.dashboardPort) {
    throw new Error("The Playerbots dashboard and private API require different ports.");
  }
  if (effective.rosterTarget > effective.rosterCeiling) {
    throw new Error("Playerbots roster target must be at or below its ceiling.");
  }
  return { effective, overrides };
}

// The brain: where it runs, what it talks to and what it is told to use.
// Ollama is addressed by BRAIN_OLLAMA_URL (the brain then runs in remote
// mode against that address); an OpenAI-compatible or Claude API is
// addressed by BRAIN_API_URL. The two are not interchangeable, so the
// launcher's "API address" goes to the one the chosen provider reads.
// Multi-model role settings (R18): separate models for different roles.
function brainPlan(effective, installRoot = root) {
  const provider = String(effective.brainProvider || "ollama").trim().toLowerCase();
  const apiUrl = String(effective.brainApiUrl || "").trim().replace(/\/+$/, "");
  const model = String(effective.brainModel || DEFAULT_BRAIN_MODEL).trim();
  const apiKey = String(effective.brainApiKey || "").trim();
  const port = Number(effective.brainPort) || DEFAULT_BRAIN_PORT;
  const stateDir = path.join(installRoot, "_local", "playerbots-native");
  const env = {
    BRAIN_PROVIDER: provider,
    BRAIN_MODEL: model,
    BRAIN_API_KEY: apiKey,
    BRAIN_CONCURRENCY: String(Number(effective.brainConcurrency) || DEFAULT_BRAIN_CONCURRENCY),
    BRAIN_LINE_TIMEOUT_MS: String(Number(effective.brainTimeoutMs) || DEFAULT_BRAIN_TIMEOUT_MS),
    BRAIN_DECISION_TIMEOUT_MS: String(DEFAULT_BRAIN_DECISION_TIMEOUT_MS),
    BRAIN_JOB_DECISION_MS: "180000",
    BRAIN_PORT: String(port),
    // Nothing is pulled here: the model server is the user's own.
    BRAIN_PULL_MODEL: "0",
    BRAIN_SETTINGS_FILE: path.join(stateDir, "brain-settings.json"),
    BRAIN_MEMORY_FILE: path.join(stateDir, "brain-memory.json"),
  };
  const settings = {
    provider,
    model,
    lineTimeoutMs: Number(effective.brainTimeoutMs) || DEFAULT_BRAIN_TIMEOUT_MS,
    concurrency: Number(effective.brainConcurrency) || DEFAULT_BRAIN_CONCURRENCY,
    decisionTimeoutMs: DEFAULT_BRAIN_DECISION_TIMEOUT_MS,
  };
  // Add multi-model role settings
  for (const role of BRAIN_MODEL_ROLES) {
    const value = String(effective[role] || "").trim();
    if (value) {
      env[role.toUpperCase()] = value;
      settings[role] = value;
    }
  }
  for (const role of BRAIN_PROVIDER_ROLES) {
    const value = String(effective[role] || "").trim().toLowerCase();
    if (value) {
      env[role.toUpperCase()] = value;
      settings[role] = value;
    }
  }
  for (const role of BRAIN_URL_ROLES) {
    const value = String(effective[role] || "").trim().replace(/\/+$/, "");
    if (value) {
      env[role.toUpperCase()] = value;
      settings[role] = value;
    }
  }
  for (const role of BRAIN_KEY_ROLES) {
    const value = String(effective[role] || "").trim();
    if (value) {
      env[role.toUpperCase()] = value;
      settings[role] = value;
    }
  }
  if (provider === "ollama") {
    const remoteUrl = apiUrl || NATIVE_OLLAMA_URL;
    env.BRAIN_OLLAMA_URL = remoteUrl;
    env.BRAIN_API_URL = "";
    settings.mode = "remote";
    settings.remoteUrl = remoteUrl;
    settings.apiUrl = "";
  } else {
    env.BRAIN_OLLAMA_URL = "";
    env.BRAIN_API_URL = apiUrl;
    settings.mode = "local";
    settings.remoteUrl = "";
    settings.apiUrl = apiUrl;
  }
  // An empty API key in the launcher keeps the one the dashboard saved.
  if (apiKey) settings.apiKey = apiKey;
  return {
    env,
    settings,
    settingsFile: env.BRAIN_SETTINGS_FILE,
    memoryFile: env.BRAIN_MEMORY_FILE,
    port,
    provider,
    apiUrl,
    model,
  };
}

// The launcher's choices win over what the dashboard saved earlier, so the
// URL in the launcher is the one the brain uses after the next Game start.
// The rest of the dashboard's brain settings (a separate chat model, the
// burst timers, a pinned model) are kept.
function writeBrainSettings(file, patch) {
  let saved = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
  } catch (_) { saved = {}; }
  const next = { ...saved, ...patch };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
  return next;
}

function brainScript(installRoot = root) {
  const candidates = [
    path.join(__dirname, "brain", "index.js"),          // installed layout: server/playerbots-native/brain/
    path.join(installRoot, "addons", "playerbots", "brain", "index.js"), // optional overlay
    path.join(root, "addons", "playerbots", "brain", "index.js"),   // development checkout
  ];
  return candidates.find((file) => fs.existsSync(file)) || null;
}

function configure(installRoot = root, runOptions = {}) {
  const stateFile = path.join(installRoot, "_local", "playerbots-native", "overlay-state.json");
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : null;
  if (state?.schema !== 1 || state.status !== "active") {
    throw new Error("Playerbots source integration is incomplete. Retry Enable or Disable in EVEJS Launcher with Game stopped.");
  }
  options = readOptions(installRoot);
  for (const [key, rule] of Object.entries(schema)) {
    // Keep the existing environment default when the launcher has no saved threshold.
    if (key === "rosterSeedMaxProcessCpuPercent" && !Object.hasOwn(options.overrides, key)) continue;
    // The brain has its own environment; it is set below, not in the server's.
    if (key.startsWith("brain")) continue;
    const value = options.effective[key];
    process.env[`EVEJS_PLAYER_BOTS_${rule.env}`] = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
  }
  const effective = options.effective;
  const brainUrl = String(effective.brainUrl || "").trim().replace(/\/+$/, "");
  if (brainUrl) {
    // An existing brain service, on this PC or on another machine.
    process.env.EVEJS_PLAYER_BOTS_BRAIN_URL = brainUrl;
  } else if (effective.brainEnabled) {
    const port = Number(effective.brainPort) || DEFAULT_BRAIN_PORT;
    process.env.EVEJS_PLAYER_BOTS_BRAIN_URL = `http://127.0.0.1:${port}`;
  } else {
    delete process.env.EVEJS_PLAYER_BOTS_BRAIN_URL;
  }
  Object.assign(process.env, {
    EVEJS_PLAYER_BOTS_ADDON_MODE: "auto",
    EVEJS_PLAYER_BOTS_ADDON_TOKEN: randomBytes(32).toString("hex"),
    EVEJS_PLAYER_BOTS_ADDON_API_HOST: "127.0.0.1",
    EVEJS_PLAYER_BOTS_ADDON_URL: `http://127.0.0.1:${options.effective.apiPort}`,
    EVEJS_PLAYER_BOTS_DASHBOARD_HOST: "127.0.0.1",
    EVEJS_PLAYER_BOTS_STARTUP_SEED_BATCH_SIZE: "0",
  });
  // A brain service already named in the launcher is used as it is; only a
  // brain started here needs the child process.
  if (!brainUrl && effective.brainEnabled) {
    startBrain(effective, installRoot, runOptions);
  }
}

function launcherOverrides() {
  options ??= readOptions(root);
  return options.overrides;
}

function startDriver(imageServerUrl) {
  const worker = new Worker(path.join(__dirname, "index.js"), {
    env: { ...process.env, EVEJS_PLAYER_BOTS_IMAGE_SERVER_URL: imageServerUrl || "http://127.0.0.1:26001/" },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 384 },
  });
  worker.unref();
  let exited = false;
  let stopping = false;
  const completion = new Promise((resolve) => {
    worker.on("error", (error) => console.error("[PlayerBots] Driver error:", error.message));
    worker.once("exit", (code) => {
      exited = true;
      if (!stopping) console.error(`[PlayerBots] Driver exited (${code}). Restart Game to relaunch it.`);
      resolve();
    });
  });
  return {
    async shutdown() {
      if (exited || stopping) return completion;
      stopping = true;
      worker.postMessage("stop");
      const timer = setTimeout(() => { void worker.terminate(); }, 5_000);
      try {
        await completion;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function startBrain(effective = options?.effective, installRoot = root, runOptions = {}) {
  if (brainChild) return brainChild;
  if (!effective) return null;
  const script = brainScript(installRoot);
  if (!script) {
    console.error("[PlayerBots] Brain script not found in this package.");
    return null;
  }
  const plan = brainPlan(effective, installRoot);
  writeBrainSettings(plan.settingsFile, plan.settings);
  // The settings file is written even when the caller only wants the values
  // applied: the launcher's choices must win at every Game start.
  if (runOptions.spawnBrain === false) return null;
  const env = { ...process.env, ...plan.env };
  brainChild = spawn(process.execPath, [script], { env, stdio: ["ignore", "pipe", "pipe"] });
  brainChild.stdout.on("data", (data) => console.log("[brain]", String(data).trim()));
  brainChild.stderr.on("data", (data) => console.error("[brain]", String(data).trim()));
  brainChild.on("exit", (code) => {
    brainChild = null;
    if (code !== 0) console.error("[Brain] exited with code", code);
  });
  return brainChild;
}

function stopBrain() {
  const child = brainChild;
  brainChild = null;
  if (!child) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    child.once("exit", done);
    try {
      child.kill();
    } catch (_) {
      resolve();
      return;
    }
    const timer = setTimeout(done, 3_000);
    if (timer.unref) timer.unref();
  });
}

// A brain started here must not outlive the server that owns it.
process.once("exit", () => {
  if (!brainChild) return;
  try {
    brainChild.kill();
  } catch (_) { /* already gone */ }
});

module.exports = { brainPlan, brainScript, configure, launcherOverrides, readOptions, startBrain, startDriver, stopBrain };
