import { Worker } from "node:worker_threads";
import { DocumentDiff, documentDiff } from "../shared/diffModel";
import type { DiffComputationOptions } from "./diffComputer";

export interface DiffRequest { id: number; original: string; modified: string; options: DiffComputationOptions }
export interface DiffAnswer { id: number; diff: DocumentDiff }

/**
 * Finds changes in a worker thread. The engine may take as long as `diffEditor.maxComputationTime`
 * allows, seconds for a long document with small edits everywhere, and the extension host has
 * edits to acknowledge meanwhile. The worker lives while someone uses the service.
 */
export class DiffService {
  private worker: Worker | undefined;
  private readonly waiting = new Map<number, (diff?: DocumentDiff) => void>();
  private requests = 0;
  private users = 0;

  public constructor(private readonly file: string, private readonly reportError: (error: string) => void) {}

  public use(): { dispose(): void } {
    let using = true;
    this.users++;
    return { dispose: () => {
      if (!using) return;
      using = false;
      if (--this.users === 0) this.stop();
    } };
  }

  /** Always answers. When the engine cannot, everything counts as changed. */
  public compute(original: string, modified: string, options: DiffComputationOptions): Promise<DocumentDiff> {
    return new Promise(resolve => {
      const id = ++this.requests;
      this.waiting.set(id, diff => resolve(diff ?? documentDiff(original, modified, [])));
      this.worker ??= this.start();
      this.worker.postMessage({ id, original, modified, options } satisfies DiffRequest);
    });
  }

  private start(): Worker {
    const worker = new Worker(this.file);
    worker.on("message", ({ id, diff }: DiffAnswer) => {
      this.waiting.get(id)?.(diff);
      this.waiting.delete(id);
    });
    worker.on("error", error => {
      this.reportError(String(error));
      if (this.worker === worker) this.stop();
    });
    return worker;
  }

  private stop(): void {
    void this.worker?.terminate();
    this.worker = undefined;
    for (const answer of this.waiting.values()) answer();
    this.waiting.clear();
  }
}
