# Session 2026-12-30: keeping the preview of untouched blocks

Status: open · Updated: 2026-12-30

## State now

- Working on: milestone 22 in [PROGRESS](../PROGRESS.md), branch `list-left-arrow`. Backward keys pass the
  control that folds a list item; images, links and wikilinks without a label show their source;
  two checks repaired.
- Next step: the same at the edges of a collapsed item, where arrows stand still and Delete removes the
  hidden rows; then the review's findings, the host checks, the verification text in PROGRESS and
  TESTING, the pull request, the merge and the install.
- Waiting on a decision: nothing
- Uncommitted: clean after each checkpoint commit
- Installed: 0.1.265, without this change

## Direction

- 2026-12-30 → PROGRESS, milestone 21: the preview an edit keeps must equal a whole projection of the same syntax
  tree, exactly. Differences found on the way are fixed, not tolerated.

## Checkpoints

### 1. Cause, fix and what else it uncovered

- Learned: a list's numbers depend only on its own top-level block. Contents and footnotes need
  their positions, numbers and targets read again, not a new projection.
- Learned: the path that keeps untouched blocks had faults that documents with numbered lists were
  shielded from: a fence indented by spaces lost its further rows when the row above was deleted; a
  row that left or entered a table kept its old preview; an empty code block in a quote vanished.
- Learned: an opening fence on the last line made every later edit throw. Fixed by itself.
- Learned: the parser sometimes keeps a tree unlike a fresh parse, when part of the indentation
  before the first indented code row is deleted. It is not the preview's doing and stays as it was.
- Checks: 1.2 million random edits against a whole projection of the same tree, no difference. Each
  part of the fix removed in turn makes `src/test/markdownPreviewUpdates.test.ts` fail.

### 2. Measured and checked in a real window

- Results are in PROGRESS, milestone 21: about 32 ms a key with a numbered list instead of 58.
- Checks: all host checks named there; the preview-only run ends on the warning of Q10 as before.

### 3. The documents compared with the code

- Every document was read against the code and corrected where it differed; no behavior changed.
- Learned: three groups of the release check run in no gate. Run on macOS they showed two faults of
  the checks and one defect, the left arrow at the start of an item that can be folded. All three
  are in TESTING and PROGRESS, under known gaps.

### 4. Keys beside a control that cannot be edited

- Learned: the arrows and Backspace are the browser's own in this editor, and it neither moves nor
  deletes past a non-editable element. The editor has to carry them out wherever one stands at the
  caret.
- Learned: the interaction group ends on the console warning of Q10 on the unfixed build as well.
- Decided: A47, a missing label shows the source.
