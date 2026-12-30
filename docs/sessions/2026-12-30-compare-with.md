# Session 2026-12-30: choosing what to compare with, and Home and End in cells

Status: open · Updated: 2026-12-30

## State now

- Working on: Home and End in table cells, branch `home-end-in-cells`; then the choice of a comparison's original, in a
  branch of its own
- Next step: finish the checks of the keys, merge and install, then start the branch `compare-with`
- Waiting on a decision: nothing
- Uncommitted: nothing after the first commit of the branch
- Installed: 0.1.266 or newer; the keys are not in it

## Direction

- 2026-12-30, pending: what a Markdown file is compared with can be chosen easily: an earlier save, a commit, a branch or
  something else.
- 2026-12-30, pending: the button for comparing is always visible on a Markdown file, not only when Git sees changes.
- 2026-12-30, pending: Home and End do not scroll the document, in table cells either.

## Checkpoints

### 1. Home and End in cells, and what choosing needs

- Learned: no version ever handled plain Home and End in a cell. macOS binds them to scrolling the document. The host
  check passed because a key sent through the debugging protocol carries no command unless it is given one
  (`commands` in `Input.dispatchKeyEvent`).
- Learned: `--keyboard-navigation-only` runs in no gate, and its steps for wrapped cells had failed since cells render their
  text: the setup read the text nodes before the focus replaced them.
- Decided (agent): with whole cells selected, Home and End select the first and the last cell of the row, with Shift they
  extend to it. After Shift+End, Shift+Home turns the selection around where it started, as in the stock editor.
- Learned, for the choice: the button that comes and goes is Git's own `git.openChange` (shown by
  `scmActiveResourceHasChanges`). An extension can add a button, not change that one.
- Decided (agent), for the choice: one command and one title bar button, always shown on Markdown files, open one list that
  can be searched by typing: the last save, the last commit, earlier saves, commits of the file, branches and tags, another
  file. In an open comparison the same list changes the original, through `ComparisonSession.compareWith`.
- Learned, for the choice: VS Code keeps saves in its local history, with no API for extensions. Entries lie under the user
  data folder (`History`, one `entries.json` for each file) and open through the scheme `vscode-local-history`.
  Versions come from the API of the built-in Git extension (`log`, `getRefs`, `toGitUri`).
- Learned: ordinary text had the same gap. The editor installs no standard keymap, so Home and End were handled only in
  list items and with several cursors. `runLineBoundaryKeyCheck` in `scripts/edh-visual-check.mjs` covers text; the fix is a
  low-precedence binding to CodeMirror's `cursorLineBoundary…` and `selectLineBoundary…` commands in
  `src/editor/multiCursor.ts`, and Shift and selections in `home` of `src/editor/markdown/markdownListEditing.ts`.
- Open, for this branch: add the keyboard run to `test:host` and `test:all`, name it in TESTING, describe the keys in the README.
- Learned, for the choice: a file's folder under `History` is VS Code's string hash of its address, in hexadecimal with its
  sign; `entries.json` holds `version` 1, `resource` and `entries` (`id`, `timestamp` and sometimes `source`). An address is the
  file's own, with the scheme `vscode-local-history` and a JSON query of `location` and `associatedResource`. The folder is two
  levels above `globalStorageUri`. In a remote window it is on the other computer, so the list goes without saves there.
- Learned, for the choice: the Git API also has `getBranchBase` and `getMergeBase`, enough to offer the place where a branch began.
