import type { DocumentDiff, TextReplacement } from "../shared/diffModel";
import { documentDiff } from "../shared/diffModel";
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

/** Changes between two texts, found by the engine the stock diff uses. The texts use LF line breaks. */
export function computeDocumentDiff(original: string, modified: string, options: DiffComputationOptions): DocumentDiff {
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
