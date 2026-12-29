# Session 2026-12-29: review for user-facing defects

Status: closed · Updated: 2026-12-29

## State now

- Working on: nothing; milestones 9 to 14 reach `main` through pull requests.
- Next step: the list in PROGRESS.
- Waiting on a decision: nothing.
- Uncommitted: nothing.
- Installed: the build of `main` after the merge of milestone 14.

## Direction

- 2026-12-29 → PROGRESS milestone 10: defects that affect use of the editor are found by review
  and corrected.

## Checkpoints

### 1. Review findings

- Checks: branch level with its remote (6bb499c); `npm test` exit 0, 50 of 50 files, both bundle
  checks, on the unchanged tree. No host check run yet.
- Learned, reproduced: tidying the properties block rewrites numbers (`01234` to `1234`,
  `12e345678` to `.inf`, 20-digit identifiers rounded), although the README says values are kept.
- Learned, recorded before: read-only documents accept typing (`EditorState.readOnly` is never
  set, table writes do not check); an editor opens without the keyboard; a save that trims
  whitespace removes the space at the caret; `<!--` with `<script>` in a document, or a failing
  highlighter, can stop start-up; history keeps up to 201 full texts per document.
- Learned, from reading only: `htmlToReadableMarkdown` passes table text as a `String.replace`
  pattern (`$'` splices other text in) and drops blank lines in pasted code; a line copied with
  no selection pastes inline, not as a line; paste, Undo and Redo do not scroll to the caret;
  ligatures switched off still show; `[markdown]` font settings are ignored; fragments fail
  after a skipped heading level.
- Rejected: keeping pasted task checkboxes; it changes clipboard sanitization (needs approval).

### 2. Corrected and checked in a window

- Checks: `npm test` exit 0, 52 of 52 files, both bundle checks. The new
  `scripts/edh-editor-state-check.mjs`: 9 of 9 sections; on the installed 0.1.247, 7 of the 8
  sections it had then failed. The start-up section passes there too: a page that carries
  the highlighting grammars holds a `-->` that ends the comment, so that defect is shown by the
  unit test only.
- Learned: a row was a fraction shorter than the stock editor's (19.5 and 20 px at font size 13
  on macOS), because VS Code rounds the line height to whole pixels. Two older checks expected
  the unrounded 18.9 px; they now compute the stock value for the platform.
- Decided (agent): a file that only lacks write permission stays editable, as in the stock
  editor, which asks at the save; typing is refused where the stock editor refuses it.
- Rejected: reading the session's own read-only choice; no extension API shows it.

### 3. The save that trims the space at the caret

- Learned: extensions receive `onWillSaveTextDocument` before VS Code trims, in every run
  measured, so an edit handed to that event is trimmed as well. A repair on the host after the
  save would make the document dirty and start the next auto-save. Accepting an edit made on the
  untrimmed text would widen the validation, which the invariants rule out.
- Learned: a contributed `[markdown]` default of `files.trimTrailingWhitespace: false` can end
  the trimming without either. It changes a setting's effect, so it is a proposal, not a change.
- Learned: that default wins over a global `true`; with it the space survived the save, 2 of 2.

### 4. More corrections, and the review

- Checks: visual, editor-state, structure, toggle, save-sync, editing-surface, wikilink,
  rendering and release host checks each exit 0; the last two failed on macOS before, for the
  unrounded line height they expected. Units 52 of 52. Stock and live screenshots opened.
- Corrected: tidying wrote `[[Note]]` in properties as `[ [ Note ] ]`; a table above about
  120,000 rows stopped the document from opening; table columns left out the letter spacing.
- Learned, from the `invariant-reviewer`: paste, copy and cut in the find box act on the document
  (older than this session); Undo still changes a read-only document; a pixel line height is
  divided by the `[markdown]` font size but multiplied by the injected one; the host's read-only
  gate has no test. Smaller: focus during a press on a table handle, late cell focus after Undo,
  a remembered copied line that is not forgotten, wrong read-only messages.
- Left as proposals: rich text pasted into a fenced code block is converted and nests a fence;
  the README documents the rule, so changing it needs approval.

### 5. The review's findings corrected

- Corrected, each seen to fail first: the document's clipboard handling took copy, cut and paste
  in the find box (editor-state check); Undo changed a read-only document (lifecycle check, which
  now covers the host's gate and the read-only settings as well).
- Corrected from reading, without a failing run: a pixel line height is written in pixels (unit
  case on the value only); focus waits for the end of a press; the focus that returns to a cell
  after Undo yields to the find box and to composition; a remembered copied line is forgotten at
  the next copy; a cut or a clear in a read-only document says so.
- Learned: `src/test/markdownLivePreview.test.ts` failed now and then on a busy machine, on the
  last commit too (4 of 84 runs, against 7 of 84 here): CodeMirror parses for at most 20 ms
  of wall clock per state. The clock now stands still in that test; 0 of 84 failed after.

### 6. Verified and installed

- Checks: `npm test` 52 of 52; ten host suites exit 0, code highlighting 3 of 3; the
  preview-only run 15 of 15 with the warning of Q10. Numbers are in PROGRESS milestone 10.
- Learned: the find and code-highlighting checks pressed Windows keys on macOS, or `Cmd+G` for
  Go to Line; with the platform's keys they pass there for the first time.
- Installed 0.1.248.

### 7. The trimming at the caret is VS Code's, and fixed there

- Learned: the host checks of this day ran on VS Code 1.150, not 1.146 as first recorded. 1.150
  skips trimming on an auto-save while a custom editor shows the document. The measurements of
  checkpoint 3 used an explicit save and did not show it.
- Checks: the editor-state check has an eleventh section, 11 of 11 in two runs: six auto-saves
  of six keep the space, and a save by key trims.
- Rejected: P13. On current versions it would only cost; it stays in DECISIONS with the reason.
- Installed 0.1.249.

### 8. Package updates

- → A33: the outdated packages are updated, the shipped ones included. Rule used: newest stable
  release of the same major version that was two weeks old, pinned exactly.
- Shipped: dompurify 3.5.1, markdown-it 14.3.3, turndown 7.2.5, yaml 2.9.1, vscode-textmate
  9.4.1, `@codemirror/view` 6.44.3, `@codemirror/state` 6.7.6 and the other CodeMirror and Lezer
  packages. New through them: `@codemirror/streamparser` 6.0.0, MIT, same author, types split out
  of `@codemirror/language`. One copy of each core package. Nothing that ships has an advisory.
- Checks: `npm test` exit 0 after each of three steps, 52 of 52. Webview bundle 1,859,973 to
  1,886,936 bytes.
- Kept back: `@types/vscode`, so that the types do not run further ahead of the oldest supported
  VS Code; typescript 7 and markdown-it 15, new major versions.
- `THIRD_PARTY_NOTICES.md`: the tool only appends, so 18 entries for old versions were removed.
- Then: `@vscode/vsce` 4.1.1; eleven host checks exit 0; installed 0.1.250. Details are in PROGRESS
  milestone 11.

### 9. Checks on GitHub

- → A34: the checks that need no window run on GitHub on every push. P04 is done and Q05 answered.
- Learned: `git status` lists `media/liveEditor.js` as changed after a build in a CRLF checkout,
  while `git diff` is empty. Only the line endings are being compared; the content is the same.
- Next: after the first push, read the run on all three systems.
- Learned: removing old entries from the notices by their heading also removed a section that
  belonged to a package still bundled. After removing entries, run
  `node scripts/record-markdown-bundle-impact.mjs` again and see that it adds nothing.

### 10. Git and parallel work

- The first run of the workflow on GitHub: Linux, macOS and Windows green, 21 to 45 s each. That
  was also the first run of milestones 9 to 12 on Windows and Linux.
- → A35, A36: agents manage branches, pull requests and merging; VS Code holds finished work only.
- Approved and installed on the development machine: `gh` 2.107.0, GitHub's command-line tool.
- Learned: `gh pr merge --delete-branch` also switches the local checkout to `main`, which fails in
  a worktree while the main checkout has `main`. Delete the remote branch separately.
- Rejected: squash merges, because a branch that starts from another branch would then conflict
  with its own content.
- Learned: the documentation check and the hooks also had to learn about worktrees; the Stop hook
  showed it by reporting files of a nested worktree.
- Checks: eleven host checks exit 0 with the lock, one more started at the same time from the main
  checkout waited and passed.

### 11. Protection of main

- → A37: GitHub refuses a change to `main` without a pull request and passing checks.
- Milestones 9 to 13 are on `main` (pull requests 2 and 3); installed 0.1.254 from there.

### 12. Pasting inside code

- → A38: Automatic paste takes the plain text inside a code block or inline code. P14 is done.
- Reproduced first in a real window: a web code block pasted into a block arrived with its own fence.
