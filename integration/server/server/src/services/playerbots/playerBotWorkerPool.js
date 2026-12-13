"use strict";

const os = require("node:os");
const path = require("node:path");
const { Worker, isMainThread } = require("node:worker_threads");
const { runTaskSync } = require("./playerBotWorkerTasks");

const POOL_SYMBOL = Symbol.for("evejs.playerbots.computePool.v1");
const DEFAULT_WORKER_FILE = path.join(__dirname, "playerBotWorkerTasks.js");
// Total old-generation heap the pool may hold across all its workers. The
// server itself runs with a much larger heap (8 GB by default), so the
// workers must not be allowed to add an unbounded multiple of it when the
// pool scales with the host's thread count. Default 3 GB budget allows
// more workers on large hosts; each worker gets a proportional share.
const WORKER_HEAP_BUDGET_MB = 3072;
const WORKER_HEAP_MIN_MB = 64;
// Per-worker cap raised to 256 MB so large workloads (rankings, trade
// precompute with many hubs) don't OOM. The pool budget still limits the
// total across all workers.
const WORKER_HEAP_MAX_MB = 256;

function defaultWorkerCount() {
  const parallel = typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : (Array.isArray(os.cpus()) ? os.cpus().length : 2);
  // Look up how many threads the host offers and use 85% of them as the
  // compute-worker baseline. The game thread, the save worker and the main
  // process keep the remaining 15%, so off-loaded add-on work (colony spot
  // search, industry candidate evaluation, trade hub precompute, ranking
  // boards, market scanning, route planning, skill optimization) never starves
  // the server's own ticks. Workers spawn lazily -- idle cost is zero until a
  // workload is actually queued -- so a high ceiling only matters at high bot
  // count, not at idle. 128 is an absolute ceiling to prevent worker explosion
  // on very large hosts.
  const wanted = Math.trunc(Number(process.env.EVEJS_PLAYERBOTS_COMPUTE_THREADS) || 0);
  if (wanted > 0) return Math.min(128, wanted);
  return Math.max(1, Math.min(128, Math.floor((Number(parallel) || 2) * 0.85)));
}

// Per-worker old-generation limit. An explicit per-worker setting always
// wins. Otherwise the shared budget is split across the pool, so raising the
// worker count on a big host never multiplies the pool's total heap: 20
// workers on a 24-thread host get about 102 MB each and the pool stays
// inside its 2 GB budget.
function workerHeapLimitMb(maxWorkers) {
  const explicit = Math.trunc(Number(
    process.env.EVEJS_PLAYER_BOTS_COMPUTE_MAX_OLD_SPACE_MB ??
      process.env.EVEJS_PLAYERBOTS_COMPUTE_MAX_OLD_SPACE_MB,
  ) || 0);
  if (explicit > 0) return Math.max(WORKER_HEAP_MIN_MB, explicit);
  const budget = Math.max(
    WORKER_HEAP_MIN_MB,
    Math.trunc(Number(process.env.EVEJS_PLAYERBOTS_COMPUTE_HEAP_BUDGET_MB) || WORKER_HEAP_BUDGET_MB),
  );
  const share = Math.floor(budget / Math.max(1, Math.trunc(Number(maxWorkers) || 1)));
  return Math.min(WORKER_HEAP_MAX_MB, Math.max(WORKER_HEAP_MIN_MB, share));
}

function createComputePool(options = {}) {
  const maxWorkers = Math.max(1, Math.trunc(Number(options.maxWorkers) || defaultWorkerCount()));
  const maxQueue = Math.max(1, Math.trunc(Number(options.maxQueue) || 256));
  const timeoutMs = Math.max(1, Math.trunc(Number(options.timeoutMs) || 5000));
  const fallbackSync = options.fallbackSync !== false;
  const workerFile = options.workerFile ? path.resolve(options.workerFile) : DEFAULT_WORKER_FILE;
  const workerEnv = options.env;

  const workers = [];
  const queue = [];
  let nextTaskID = 1;
  let shutDown = false;
  let shutdownPromise = null;
  let completed = 0;
  let failed = 0;
  let fallbacks = 0;

  function isEnabled() {
    if (shutDown) return false;
    if (options.enabled === false) return false;
    if (process.env.EVEJS_PLAYERBOTS_COMPUTE_WORKERS === "0") return false;
    if (process.env.NODE_TEST_CONTEXT && process.env.EVEJS_PLAYERBOTS_COMPUTE_WORKERS !== "1") return false;
    return isMainThread && process.env.EVEJS_MODS_DRY_RUN !== "1";
  }

  function makeError(message, code) {
    const err = new Error(message);
    if (code) err.code = code;
    return err;
  }

  function resolveOrFallback(entry, err, allowFallback) {
    if (allowFallback && fallbackSync) {
      fallbacks += 1;
      try {
        const result = runTaskSync(entry.task, entry.payload);
        entry.resolve(result);
      } catch (syncError) {
        failed += 1;
        entry.reject(syncError);
      }
      return;
    }
    failed += 1;
    entry.reject(err);
  }

  function clearTaskTimer(entry) {
    if (entry && entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  function removeWorker(slot) {
    const index = workers.indexOf(slot);
    if (index >= 0) workers.splice(index, 1);
  }

  function spawnWorker() {
    const maxOldGenerationSizeMb = workerHeapLimitMb(maxWorkers);
    const workerOpts = {
      execArgv: [],
      env: {
        ...(workerEnv || process.env),
        NODE_OPTIONS: "",
      },
      resourceLimits: {
        maxOldGenerationSizeMb,
      },
    };
    const worker = new Worker(workerFile, workerOpts);
    if (typeof worker.unref === "function") worker.unref();
    const slot = { worker, current: null, dead: false };

    const handleFailure = (code, reason) => {
      if (slot.dead) return;
      slot.dead = true;
      removeWorker(slot);
      const active = slot.current;
      slot.current = null;
      if (active) {
        clearTaskTimer(active);
        resolveOrFallback(active, makeError(reason, code), !shutDown);
      }
      if (!shutDown && queue.length > 0) {
        dispatch();
      }
    };

    worker.on("message", (msg) => {
      const active = slot.current;
      if (!active || !msg || msg.id !== active.id) return;
      slot.current = null;
      clearTaskTimer(active);
      if (msg.ok) {
        completed += 1;
        active.resolve(msg.result);
      } else {
        failed += 1;
        const errInfo = msg.error && typeof msg.error === "object"
          ? msg.error
          : { message: String(msg.error || "COMPUTE_WORKER_TASK_FAILED") };
        active.reject(makeError(errInfo.message || "COMPUTE_WORKER_TASK_FAILED", errInfo.code));
      }
      if (!shutDown) dispatch();
    });

    worker.on("error", (error) => {
      handleFailure(
        "COMPUTE_WORKER_CRASHED",
        `COMPUTE_WORKER_CRASHED: ${String(error && error.message || error)}`,
      );
    });

    worker.on("exit", (exitCode) => {
      handleFailure(
        "COMPUTE_WORKER_EXITED",
        `COMPUTE_WORKER_EXITED: Compute worker exited with code ${exitCode}`,
      );
    });

    workers.push(slot);
    return slot;
  }

  function assignToSlot(slot, entry) {
    slot.current = entry;
    entry.timer = setTimeout(() => {
      if (slot.current !== entry) return;
      slot.current = null;
      slot.dead = true;
      removeWorker(slot);
      try {
        const terminated = slot.worker.terminate();
        if (terminated && typeof terminated.catch === "function") terminated.catch(() => {});
      } catch (_) { /* ignore termination error */ }
      resolveOrFallback(entry, makeError(`COMPUTE_TASK_TIMEOUT: Compute task ${entry.task} timed out after ${timeoutMs}ms`, "COMPUTE_TASK_TIMEOUT"), !shutDown);
      if (!shutDown && queue.length > 0) dispatch();
    }, timeoutMs);
    if (typeof entry.timer.unref === "function") entry.timer.unref();

    try {
      slot.worker.postMessage({ id: entry.id, task: entry.task, payload: entry.payload });
    } catch (postError) {
      slot.current = null;
      clearTaskTimer(entry);
      resolveOrFallback(entry, postError, true);
      if (!shutDown && queue.length > 0) dispatch();
    }
  }

  function dispatch() {
    if (shutDown || queue.length === 0) return;
    while (queue.length > 0) {
      let slot = workers.find((candidate) => !candidate.dead && !candidate.current);
      if (!slot) {
        if (workers.length < maxWorkers) {
          slot = spawnWorker();
        } else {
          break;
        }
      }
      const next = queue.shift();
      assignToSlot(slot, next);
    }
  }

  function run(task, payload) {
    if (!isEnabled()) {
      const code = shutDown ? "COMPUTE_POOL_SHUTDOWN" : "COMPUTE_POOL_DISABLED";
      const err = makeError(`${code}: Compute worker pool is disabled or shut down`, code);
      if (fallbackSync && !shutDown) {
        fallbacks += 1;
        try {
          return Promise.resolve(runTaskSync(task, payload));
        } catch (syncError) {
          failed += 1;
          return Promise.reject(syncError);
        }
      }
      failed += 1;
      return Promise.reject(err);
    }

    if (queue.length >= maxQueue) {
      const err = makeError(`COMPUTE_POOL_QUEUE_FULL: Compute worker queue full (${maxQueue})`, "COMPUTE_POOL_QUEUE_FULL");
      if (fallbackSync) {
        fallbacks += 1;
        try {
          return Promise.resolve(runTaskSync(task, payload));
        } catch (syncError) {
          failed += 1;
          return Promise.reject(syncError);
        }
      }
      failed += 1;
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      const entry = {
        id: nextTaskID++,
        task,
        payload,
        resolve,
        reject,
        timer: null,
      };
      queue.push(entry);
      dispatch();
    });
  }

  async function runOrNull(task, payload) {
    if (!isEnabled() || queue.length >= maxQueue) {
      return null;
    }
    try {
      return await new Promise((resolve, reject) => {
        const entry = {
          id: nextTaskID++,
          task,
          payload,
          resolve,
          reject,
          timer: null,
        };
        queue.push(entry);
        dispatch();
      });
    } catch (_) {
      return null;
    }
  }

  function getStats() {
    let inFlight = 0;
    for (const slot of workers) {
      if (!slot.dead && slot.current) inFlight += 1;
    }
    return {
      enabled: isEnabled(),
      completed,
      failed,
      fallbacks,
      inFlight,
      queued: queue.length,
      workers: workers.filter((slot) => !slot.dead).length,
      maxWorkers,
      maxQueue,
      timeoutMs,
    };
  }

  async function shutdown() {
    if (shutdownPromise) return shutdownPromise;
    shutDown = true;
    shutdownPromise = (async () => {
      while (queue.length > 0) {
        const entry = queue.shift();
        clearTaskTimer(entry);
        failed += 1;
        entry.reject(makeError("Compute worker pool shut down", "COMPUTE_POOL_SHUTDOWN"));
      }
      const activeSlots = [...workers];
      workers.length = 0;
      await Promise.all(activeSlots.map(async (slot) => {
        slot.dead = true;
        const active = slot.current;
        slot.current = null;
        if (active) {
          clearTaskTimer(active);
          failed += 1;
          active.reject(makeError("Compute worker pool shut down", "COMPUTE_POOL_SHUTDOWN"));
        }
        try {
          await slot.worker.terminate();
        } catch (_) { /* ignore termination errors */ }
      }));
    })();
    return shutdownPromise;
  }

  return {
    isEnabled,
    run,
    runOrNull,
    getStats,
    shutdown,
    isShutdown: () => shutDown,
  };
}

function getGlobalPool() {
  return typeof globalThis !== "undefined" ? (globalThis[POOL_SYMBOL] || null) : null;
}

function installGlobalPool(options = {}) {
  const existing = getGlobalPool();
  if (existing && (typeof existing.isShutdown !== "function" || !existing.isShutdown())) {
    return existing;
  }
  const pool = createComputePool(options);
  if (typeof globalThis !== "undefined") {
    globalThis[POOL_SYMBOL] = pool;
  }
  return pool;
}

async function shutdownGlobalPool() {
  const existing = getGlobalPool();
  if (!existing) return;
  if (typeof globalThis !== "undefined") {
    delete globalThis[POOL_SYMBOL];
  }
  if (typeof existing.shutdown === "function") {
    await existing.shutdown();
  }
}

function getSharedPool() {
  if (process.env.EVEJS_PLAYERBOTS_COMPUTE_WORKERS === "0") return null;
  if (process.env.NODE_TEST_CONTEXT && process.env.EVEJS_PLAYERBOTS_COMPUTE_WORKERS !== "1") {
    const injected = getGlobalPool();
    return injected && typeof injected.isEnabled === "function" && injected.isEnabled() ? injected : null;
  }
  const pool = installGlobalPool();
  return pool && pool.isEnabled() ? pool : null;
}

module.exports = {
  POOL_SYMBOL,
  createComputePool,
  installGlobalPool,
  getGlobalPool,
  getSharedPool,
  shutdownGlobalPool,
};
