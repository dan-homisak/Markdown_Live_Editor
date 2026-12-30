# Session 2026-12-30: choosing what to compare with, and Home and End in cells

Status: open · Updated: 2026-12-30

## State now

- Working on: the choice of a comparison's original, branch `compare-with`, which starts from `home-end-in-cells`
- Next step: make the section "choose" of `scripts/edh-diff-check.mjs` pass (`--only=choose`), open its pictures, then README,
  spec, ARCHITECTURE, TESTING, DECISIONS and a milestone in PROGRESS, all checks, pull request, merge, install. The keys are done on `home-end-in-cells`: when its host checks passed, merge it first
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

### 2. The rules of the list

- `src/shared/comparisonChoices.ts` with its test: sections with five rows each and a row that opens the rest, typing searches all
  rows, the last repeatable choice (branch, last commit, ...) stands first, a commit can be typed that is not in the list.
- Learned: the hash of the folder matches real history on this version of VS Code. The `source` of an entry is absent for an
  ordinary save, an identifier like `undoRedo.source`, or a text that can be long; an edit by an assistant has its description there.
- Decided (agent): the button never replaces the tab of the file. From an open rendered comparison or the live editor it opens
  rendered; from a stock diff it stays stock; from the stock text editor it follows `diff.openAutomatically`.
- Decided (agent): `vscode-local-history` and the scheme of the last save join the documents whose stock comparison is replaced,
  so that VS Code's Timeline opens rendered too and the eye button leads back from raw.
- Decided (agent): a version in which the file does not exist opens nothing and is said in a message.

### 3. The host part and the command

- Written, not yet run in a window: the command `compareWith` ("Compare with...", icon `git-compare`, `navigation@4`, shown on every
  Markdown file), the list in `src/host/compareWith.ts`, saves in `savedVersions.ts`, Git in `gitVersions.ts`, and a section
  "choose" in the comparison check.
- Checks of `home-end-in-cells` so far: unit 299 pass; keys, visual, find and rendering checks exit 0; `--arrow-navigation-only`
  fails to set up a cell with four rows. Whether `main` fails the same way is being checked in the worktree `base-check`, which is
  removed afterwards.
