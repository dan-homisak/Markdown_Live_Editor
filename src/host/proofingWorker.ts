import { readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import type { ProofingAnswer, ProofingRequest } from "./proofingService";
import { Proofreader } from "./proofreader";

// Bundled on its own as dist/proofingWorker.js. A failure ends the worker, and the service sees that.

/** The engine loads its file with `fetch`. It gets the bytes from here, and nothing else gets out. */
const load = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return url.startsWith("blob:") ? load(input, init) : Promise.reject(new Error("The proofing worker has no network access."));
}) as typeof fetch;

async function start(): Promise<Proofreader> {
  const { createBinaryModuleFromUrl, LocalLinter } = await import("harper.js");
  const url = URL.createObjectURL(new Blob([readFileSync((workerData as { engine: string }).engine)], { type: "application/wasm" }));
  const engine = new LocalLinter({ binary: createBinaryModuleFromUrl(url, "slim") });
  await engine.setup();
  URL.revokeObjectURL(url);
  return new Proofreader(engine);
}

/** Only in a worker thread, or loading this file, as the bundle check does, would start the engine. */
if (parentPort) {
  const port = parentPort, ready = start();
  let last: Promise<void> = Promise.resolve();
  port.on("message", ({ id, rules, queries }: ProofingRequest) => {
    // In order: the rules of one question hold until all of it is answered.
    last = last.then(async () => {
      const proofreader = await ready;
      await proofreader.configure(rules);
      const issues = [];
      for (const query of queries) issues.push(await proofreader.check(query));
      port.postMessage({ id, issues } satisfies ProofingAnswer);
    });
  });
}
