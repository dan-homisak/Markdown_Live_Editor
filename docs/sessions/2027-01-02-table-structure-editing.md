# Session 2027-01-02: editing the structure of tables

Status: open · Updated: 2027-01-02

## State now

- Working on: A58, moving, sorting, aligning, duplicating and typing tables, on branch `table-editing`.
- Next step: the remaining host checks of TESTING, a review against the invariants, then the pull request.
- Waiting on a decision: nothing.
- Uncommitted: clean after each checkpoint.
- Installed: unchanged by this branch.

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
