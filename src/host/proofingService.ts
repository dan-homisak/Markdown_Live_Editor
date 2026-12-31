import { Worker } from "node:worker_threads";
import type { ProofingRules, ProseIssue, ProseQuery } from "../shared/proofing";

export interface ProofingRequest { id: number; rules: ProofingRules; queries: readonly ProseQuery[] }
export interface ProofingAnswer { id: number; issues: readonly (readonly ProseIssue[])[] }

/**
 * A worker that failed this often in a row is not started again: something is wrong that trying does
 * not mend. An answer in between counts anew, so one text the engine cannot take does not end it all.
 */
const MAX_FAILURES = 3;
/** An engine that says nothing for this long hangs, and is ended. */
const PATIENCE_MS = 45_000;

/**
 * Checks spelling and grammar in a worker thread. The engine takes some 400 MB and, for words it
 * has not seen, seconds, so it starts with the first question and ends with the last live editor.
 */
export class ProofingService {
  private worker: Worker | undefined;
  private readonly waiting = new Map<number, (issues: ProofingAnswer["issues"] | null) => void>();
  private requests = 0;
  private users = 0;
  private failures = 0;
  private late: NodeJS.Timeout | undefined;

  public constructor(private readonly file: string, private readonly engine: string, private readonly reportError: (error: string) => void, private readonly patience = PATIENCE_MS) {}

  public use(): { dispose(): void } {
    let using = true;
    this.users++;
    return { dispose: () => {
      if (!using) return;
      using = false;
      if (--this.users === 0) this.stop();
    } };
  }

  /** The issues of each text, or null when the engine cannot say. */
  public check(rules: ProofingRules, queries: readonly ProseQuery[]): Promise<ProofingAnswer["issues"] | null> {
    return new Promise(resolve => {
      if (this.users === 0 || this.failures >= MAX_FAILURES) return resolve(null);
      const id = ++this.requests;
      this.waiting.set(id, resolve);
      this.worker ??= this.start();
      if (this.waiting.size === 1) this.watch();
      this.worker.postMessage({ id, rules, queries } satisfies ProofingRequest);
    });
  }

  private start(): Worker {
    const worker = new Worker(this.file, { workerData: { engine: this.engine } });
    worker.on("message", ({ id, issues }: ProofingAnswer) => {
      if (this.worker !== worker) return;
      this.failures = 0;
      this.waiting.get(id)?.(issues);
      this.waiting.delete(id);
      this.watch();
    });
    worker.on("error", error => this.fail(worker, String(error)));
    return worker;
  }

  /** Questions wait for one another, so the time counts from the last answer. */
  private watch(): void {
    const { worker } = this;
    clearTimeout(this.late);
    if (this.waiting.size > 0) this.late = setTimeout(() => this.fail(worker, "The engine gave no answer."), this.patience);
  }

  private fail(worker: Worker | undefined, error: string): void {
    if (!worker || this.worker !== worker) return;
    this.failures++;
    this.reportError(error);
    this.stop();
  }

  private stop(): void {
    clearTimeout(this.late);
    void this.worker?.terminate();
    this.worker = undefined;
    for (const answer of this.waiting.values()) answer(null);
    this.waiting.clear();
  }
}
