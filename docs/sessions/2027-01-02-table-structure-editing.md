# Session 2027-01-02: editing the structure of tables

Status: closed · Updated: 2027-01-02

## State now

- Working on: nothing. The structure of tables is merged (milestone 29, A58), and the fix for comparisons with the
  last save is finished on `last-save-refresh` (milestone 30).
- Next step: the pull request of that branch, its merge, and `./Build_and_Install` at `origin/main`.
- Waiting on a decision: nothing.
- Uncommitted: clean.
- Installed: 0.1.276, with milestone 29.

## Direction

- 2027-01-02 → A58: six additions to tables, with a drag that shows its result while it lasts.
- 2027-01-02, pending: the branch `hidden-host-checks` numbers its decisions A57 and A58 too. Whichever
  merges second takes new numbers.

## Checkpoints

1. The planners for orders, blocks, sorting and typed tables are pure and unit tested. The header row
   stays in every one of them: an order that moves it is refused.
2. Findings in the real editor: the first `th` of a row is its line-number cell, so a check that wants a
   header cell has to ask for `.mlrt-table-cell`. Selected cells have no lines of their own, because the
   overlay draws them, and the first column alone draws the left edge of the table; both had to be
   drawn separately while cells are away from their places.
3. Options not taken: a ghost image of the row beside a line that marks the target, because the result
   is not visible before the drop; moving the header by a drag, because it replaces the header unnoticed.
4. The review against the invariants found no blocker and six defects, all fixed with a test that failed
   before or a host case: the selection shrank after a sort, a table typed above another one took its rows,
   a waiting paste had no end, the move keys overrode keys that were set before, a move was possible during
   composition (checked by reading only), and new rows lost the indentation of a table in a list.
5. A screenshot of a comparison showed that the cell with the caret was see-through while its row moved,
   because its fill is translucent in some themes. Pictures at rest do not show such defects.
6. Starting a host check while the window of the one before is still closing fails with a port in use: the
   scripts take a port that does not answer for a free one. A pause of a few seconds avoids it.
7. Two sections of the comparison check fail while the operating system reports file changes late or not at all, on `main` as
   well. Before looking for a cause in the code, write a file and measure when a watcher hears of it.
8. A missing file report can be forced in a host check: stop the file watcher process of the test window (the child process that has
   `watcher.node` loaded) with SIGSTOP. VS Code's main process has that module loaded too and has to keep running.
