"use strict";

// The launcher's brain settings on a native install: the model server URL
// reaches the game server, the model API reaches the brain, and the
// launcher's choices win over what the dashboard saved earlier.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const native = require(path.join(__dirname, "../windows-native/native/native.cjs"));

function makeRoot(settings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "playerbots-brain-"));
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(path.join(root, "_local", "playerbots-native"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "_local", "playerbots-native", "overlay-state.json"),
    JSON.stringify({ schema: 1, version: "261130.2", status: "active" }),
  );
  fs.writeFileSync(path.join(root, "config", "playerbots-native.json"), JSON.stringify(settings));
  return root;
}

test("the launcher's brain URL reaches the game server", () => {
  const root = makeRoot({ brainUrl: "http://brain.example:26010" });
  native.configure(root, { spawnBrain: false });
  assert.equal(process.env.EVEJS_PLAYER_BOTS_BRAIN_URL, "http://brain.example:26010");
});

test("brain on with no URL starts the local bridge on its port", () => {
  const root = makeRoot({ brainEnabled: true, brainProvider: "openai", brainModel: "minimaxai/minimax-m3.1-flash" });
  native.configure(root, { spawnBrain: false });
  assert.equal(process.env.EVEJS_PLAYER_BOTS_BRAIN_URL, "http://127.0.0.1:26010");
});

test("an OpenAI-compatible model API is passed to the brain", () => {
  const plan = native.brainPlan({
    brainProvider: "openai",
    brainApiUrl: "https://integrate.api.nvidia.com/v1",
    brainModel: "minimaxai/minimax-m3.1-flash",
    brainApiKey: "nvapi-abcdef",
    brainConcurrency: 4,
    brainTimeoutMs: 15000,
  });
  assert.equal(process.env.EVEJS_PLAYER_BOTS_BRAIN_URL, "http://127.0.0.1:26010");
  assert.equal(plan.provider, "openai");
  assert.equal(plan.env.BRAIN_API_URL, "https://integrate.api.nvidia.com/v1");
  assert.equal(plan.env.BRAIN_OLLAMA_URL, "");
  assert.equal(plan.env.BRAIN_API_KEY, "nvapi-abcdef");
  assert.equal(plan.env.BRAIN_CONCURRENCY, "4");
  assert.ok(plan.settingsFile.endsWith(path.join("_local", "playerbots-native", "brain-settings.json")));
});

test("an Ollama on this PC is not the Docker container", () => {
  const plan = native.brainPlan({ brainProvider: "ollama" });
  assert.equal(plan.env.BRAIN_OLLAMA_URL, "http://127.0.0.1:11434");
  assert.equal(plan.env.BRAIN_API_URL, "");
  assert.equal(plan.provider, "ollama");
  assert.equal(plan.env.BRAIN_PULL_MODEL, "0");
});

test("brain off removes the brain URL", () => {
  process.env.EVEJS_PLAYER_BOTS_BRAIN_URL = "http://old:26010";
  const root = makeRoot({ brainEnabled: false });
  native.configure(root, { spawnBrain: false });
  assert.equal(process.env.EVEJS_PLAYER_BOTS_BRAIN_URL, undefined);
});

test("the launcher's model server wins over a saved dashboard choice", () => {
  const root = makeRoot({ brainEnabled: true, brainProvider: "ollama", brainApiUrl: "" });
  const settingsFile = path.join(root, "_local", "playerbots-native", "brain-settings.json");
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({ provider: "openai", apiUrl: "http://old.example/v1", model: "gpt-4o" }),
  );
  native.configure(root, { spawnBrain: false });
  const saved = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(saved.provider, "ollama");
  assert.equal(saved.apiUrl, "");
});

test("the brain script resolves in the installed layout", () => {
  const script = native.brainScript();
  assert.ok(script.endsWith(path.join("windows-native", "native", "brain", "index.js")) || script.endsWith(path.join("addons", "playerbots", "brain", "index.js")));
});
