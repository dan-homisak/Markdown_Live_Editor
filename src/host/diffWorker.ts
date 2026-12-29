import { parentPort } from "node:worker_threads";
import { computeDocumentDiff } from "./diffComputer";
import type { DiffAnswer, DiffRequest } from "./diffService";

// Bundled on its own as dist/diffWorker.js. A failure ends the worker, and the service sees that.
parentPort?.on("message", ({ id, original, modified, options }: DiffRequest) => {
  parentPort?.postMessage({ id, diff: computeDocumentDiff(original, modified, options) } satisfies DiffAnswer);
});
