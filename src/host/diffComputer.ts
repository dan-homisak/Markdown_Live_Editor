import type { DocumentDiff, TextReplacement } from "../shared/diffModel";
import { documentDiff } from "../shared/diffModel";
import { withTables } from "../shared/tableDiff";
// The package is published as an ES module only; esbuild includes it in the host bundle.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore TS1479: this file is only ever loaded from that bundle.
import { createTsDiffComputer } from "@vscode/diff/core";

/** What `diffEditor.*` says about finding changes. */
export interface DiffComputationOptions {
  ignoreTrimWhitespace: boolean;
  maxComputationTimeMs: number;
}

let computer: ReturnType<typeof createTsDiffComputer> | undefined;

/** Changes between two texts, found by the engine the stock diff uses, and in tables by row and cell. The texts use LF line breaks. */
export function computeDocumentDiff(original: string, modified: string, options: DiffComputationOptions): DocumentDiff {
  const { ignoreTrimWhitespace, maxComputationTimeMs } = options;
  const engine = computeTextDiff(original, modified, options);
  // Zero stands for no limit. What tables take comes on top, and never more than the text may.
  const deadline = maxComputationTimeMs > 0 ? performance.now() + maxComputationTimeMs : Infinity;
  const left = (): number => maxComputationTimeMs > 0 ? Math.max(1, deadline - performance.now()) : 0;
  return withTables(original, modified, engine, (old, now) => computeTextDiff(old, now, { ignoreTrimWhitespace, maxComputationTimeMs: left() }),
    { ignoreTrimWhitespace, outOfTime: () => performance.now() > deadline });
}

function computeTextDiff(original: string, modified: string, options: DiffComputationOptions): DocumentDiff {
  computer ??= createTsDiffComputer();
  const { edits } = computer.computeDiff(original, modified, {
    maxComputationTimeMs: options.maxComputationTimeMs,
    computeMoves: false,
    extendToSubwords: false,
  });
  const replacements = edits.replacements.map((edit): TextReplacement => ({
    from: edit.range.start,
    to: edit.range.endExclusive,
    insert: edit.newText,
    trimWhitespace: edit.data.isTrimWhitespaceChange,
  }));
  return documentDiff(original, modified, replacements, options.ignoreTrimWhitespace);
}
