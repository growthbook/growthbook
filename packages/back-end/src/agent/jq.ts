import { Worker } from "worker_threads";
import { z } from "zod";

// The filter is written by the model, which reads text other people wrote, so
// it is treated as hostile: it runs off the main thread with no host env, a
// hard timeout, and a fresh jq instance (and WASM memory) per call.

const TIMEOUT_MS = 2000;
const MAX_INPUT_CHARS = 16_000_000;
// Each run can hold up to 256 MB of WASM memory (the jq-wasm build cap).
const MAX_CONCURRENT = 2;
// A waiting run keeps its response alive, and every pair ahead of it can take 2s.
const MAX_QUEUED = 10;
const MAX_ERROR_CHARS = 2000;
const MAX_SHAPE_KEYS = 40;
const MAX_SHAPE_CHARS = 4000;

const JQ_PATH = require.resolve("jq-wasm");

// Plain JS so the worker needs no TypeScript loader in dev or under Jest.
// "--" ends jq's options, so a filter starting with "-" is never read as a flag.
const WORKER_SOURCE = `
const { parentPort, workerData } = require("worker_threads");
(async () => {
  const { loadJq } = require(workerData.jqPath);
  const jq = await loadJq();
  const { stdout, stderr, exitCode } = jq.raw(workerData.input, workerData.filter, ["-c", "--"]);
  parentPort.postMessage({
    stdout: stdout.length > workerData.maxOutputChars ? "" : stdout,
    outputChars: stdout.length,
    stderr: stderr.slice(0, ${MAX_ERROR_CHARS}),
    exitCode,
  });
})().catch((e) =>
  parentPort.postMessage({
    error: "jq crashed (out of memory or nested too deeply): " + String((e && e.message) || e).slice(0, ${MAX_ERROR_CHARS}),
  }),
);
`;

const workerMessageSchema = z.union([
  z.object({ error: z.string() }),
  z.object({
    stdout: z.string(),
    outputChars: z.number(),
    stderr: z.string(),
    exitCode: z.number(),
  }),
]);

export type JqResult =
  | { ok: true; values: unknown[] }
  | { ok: false; error: string };

function toResult(message: unknown, maxOutputChars: number): JqResult {
  const parsed = workerMessageSchema.safeParse(message);
  if (!parsed.success) {
    return { ok: false, error: "jq returned an unreadable result" };
  }
  const data = parsed.data;
  if ("error" in data) return { ok: false, error: data.error };
  if (data.exitCode !== 0) {
    return {
      ok: false,
      error: data.stderr || `jq exited with code ${data.exitCode}`,
    };
  }
  if (data.outputChars > maxOutputChars) {
    return {
      ok: false,
      error: `Filter output is ${data.outputChars} characters; the limit is ${maxOutputChars}. Select fewer fields or aggregate.`,
    };
  }
  try {
    return {
      ok: true,
      values: data.stdout
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown),
    };
  } catch {
    return { ok: false, error: "jq produced output that is not JSON" };
  }
}

// ponytail: one worker per call (~20ms to spawn and load jq); pool them if jq volume grows.
function runInWorker(
  input: string,
  filter: string,
  maxOutputChars: number,
): Promise<JqResult> {
  return new Promise((resolve) => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { jqPath: JQ_PATH, input, filter, maxOutputChars },
      env: {},
      execArgv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const finish = (result: JqResult) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(result);
    };
    // terminate() also interrupts a filter that never returns.
    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          error: `jq filter timed out after ${TIMEOUT_MS / 1000} seconds`,
        }),
      TIMEOUT_MS,
    );
    worker.once("message", (message: unknown) =>
      finish(toResult(message, maxOutputChars)),
    );
    worker.once("error", (err) =>
      finish({ ok: false, error: `jq failed: ${err.message}` }),
    );
    worker.once("exit", () =>
      finish({ ok: false, error: "jq stopped unexpectedly" }),
    );
  });
}

let running = 0;
const queue: (() => void)[] = [];

export async function runJq(
  input: unknown,
  filter: string,
  maxOutputChars: number,
): Promise<JqResult> {
  if (running >= MAX_CONCURRENT) {
    if (queue.length >= MAX_QUEUED) {
      return { ok: false, error: "jq is busy. Retry in a moment." };
    }
    // The finishing run hands its slot over, so `running` is unchanged.
    await new Promise<void>((resolve) => queue.push(resolve));
  } else {
    running++;
  }
  try {
    // Serialized only once a slot is held, so waiting runs hold no second copy.
    const json = JSON.stringify(input) ?? "null";
    if (json.length > MAX_INPUT_CHARS) {
      return {
        ok: false,
        error: `Response is ${json.length} characters, too large to filter (limit ${MAX_INPUT_CHARS}). Reduce the request scope first.`,
      };
    }
    return await runInWorker(json, filter, maxOutputChars);
  } finally {
    const next = queue.shift();
    if (next) next();
    else running--;
  }
}

/** A compact type-like outline of a JSON value, for writing a jq filter against it. */
export function describeShape(value: unknown): string {
  return outline(value, 6).slice(0, MAX_SHAPE_CHARS);
}

function outline(value: unknown, depth: number): string {
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return `Array(${value.length})<${depth > 0 ? outline(value[0], depth - 1) : "…"}>`;
  }
  if (value !== null && typeof value === "object") {
    if (depth <= 0) return "{…}";
    const entries = Object.entries(value);
    const shown = entries
      .slice(0, MAX_SHAPE_KEYS)
      .map(([key, child]) => `${key}: ${outline(child, depth - 1)}`);
    if (entries.length > shown.length) {
      shown.push(`…${entries.length - shown.length} more keys`);
    }
    return `{${shown.join(", ")}}`;
  }
  return value === null ? "null" : typeof value;
}
