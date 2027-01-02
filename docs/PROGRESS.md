# Progress and handoff

Updated: 2027-01-02.

## Actual repository state

- Git: agents work on a branch and worktree per task and merge through pull requests (A35). A session
  starts from the newest remote code and ends with its work pushed (A49, milestone 23).
  `main` is the only long-lived branch. The history was rewritten on 2026-11-13 (milestone 4), so
  every commit hash cited in these documents is the one in use after that rewrite.
- Product source differs from 047e615 in these places: the list-nesting fix of milestone 3, the
  save race fix of milestone 5, the corrections of milestone 6, find, replace and multiple
  cursors in milestone 7, wikilinks in a workspace folder in milestone 8, suggestions while
  typing in milestone 9, the corrections of milestone 10, pasting inside code in milestone 14,
  rendered comparisons in milestones 15 to 17, 19 and 20, the faster classification of milestone 18,
  the kept preview of milestone 21, the corrections of milestone 22, and titles, dates, links in
  cells and new notes of milestone 24, corrected in milestone 26, spelling and grammar in milestone 28, the structure of tables in milestone 29, and the last save of milestone 30.
  The extension version counts the commits on `main` (A36). The installed version is the one of the
  last merge.
- Layout: source and unit tests in `src/`, shipped assets in `media/`, scripts in `scripts/`,
  frozen fixtures in `test/fixtures/`, hand-testing documents in `samples/`, all project
  documents under `docs/`, agent tooling in `.claude/`. `qa/` and `dist/` are local output.
- Gates that pass: unit tests; the visual, structure-control, toggle, save-and-typing,
  editing-surface, editor-state, find, wikilink, titles and dates, spelling and grammar, comparison, rendering and whole-surface release
  host checks; the documentation and privacy checks; the agent tooling tests; and the install. They
  pass on macOS as well since 2026-12-29. Two host runs are not gates: the preview-only run, which reports a
  console warning, and the code-highlighting check, which times out on some runs. See
  [TESTING](TESTING.md).
- GitHub runs the checks that need no VS Code window on every push (A34, milestone 12). There is
  no lint configuration.
- Checked with Node.js 24, npm 11 and VS Code 1.146 on Windows up to milestone 7. Milestones 8 and
  9 were checked on macOS with the same versions, and those after them on macOS with VS Code 1.150.

## Milestone 1: agent framework (2026-11-13)

Decision A17. Added AGENTS.md in its current shape, CLAUDE.md, the documents under `docs/`,
four skills, a read-only reviewer subagent, session-continuity and Stop hooks with tests, and a
documentation checker that also fails when a document names an npm script or a repository path
that does not exist. Accepted decisions A01-A16 were reconstructed from the repository record and
are labeled as unconfirmed. What was adopted and what was left out is in [RESEARCH](RESEARCH.md).

Baseline of the unchanged product before any of it, at version 0.1.228: `npm run compile` exit 0
with a clean tree afterwards; the visual host check exit 0 with both screenshots opened; the unit
tests exit 0.

## Milestone 2: privacy rules and cleanup (2026-11-13)

Decisions A18-A22.

**Privacy (A18, A19)**

- AGENTS.md has a "Public repository" section: no messages, nothing about how the work is done,
  no personal identifiers, no raw run output.
- Journals no longer carry quotations, times of day or session identifiers. The link between a
  session and its journal moved into local hook state. The documentation checker enforces the
  journal rules and rejects email addresses in agent documents.
- New `scripts/check-privacy.mjs` scans everything git would commit for home-directory paths and
  for names in a local, ignored list. The Stop hook runs it every turn.
- 128 raw logs, result files and screenshots under `qa/` left version control; the files remain
  on disk and `qa/` is ignored. The seven dated reports moved to `docs/reports/` with one local
  path removed, wording about requests made neutral, and links to files that no longer exist
  turned into plain names.

**Layout and packaging (A20, A21)**

- Test inputs moved to `test/fixtures/` behind a hash manifest and a unit test that fails when a
  fixture changes. The documents for hand-testing moved to `samples/`. Three of the seven
  Markdown documents that were at the repository root were never read by a test.
- The design spec moved to `docs/DESIGN_SPEC.md`. A tracked crash-reporter log was removed.
- The package is built from an allowlist and went from 222 files to 10. It no longer carries a
  680 KB fixture, the spec, a build launcher, 48 compiled tests or 104 source maps.
- The manifest gained a public description, repository, issue and homepage links and keywords.
  `undici`, which every host check imports, is now a declared development dependency.
- An editor recommendation for a linter the project does not use was removed. Stale script
  headers were corrected.

**Testing (A21)**

- [TESTING](TESTING.md) is the test plan: tiers, what each kind of change must run, every suite
  with its status, fixture rules and known gaps.
- `npm test` now runs the unit tests through Node's test runner, which reports every file and
  continues after a failure, then the two bundle checks. The informal `qa:*` scripts were
  replaced by named tiers: `test:host` and five focused host commands, and `test:all`.
- Every host suite was run. Three Live Preview suites fail, and the code-highlighting check
  times out intermittently; all of it also happens on an untouched copy of the last commit, so
  it predates this work. The failures are recorded check by check in TESTING, with two behaviors
  to settle (Q09) and the repair proposed as P07.
- One attempt to stop the intermittent timeouts, by changing the shared launch settings of the
  host checks, made the toggle check fail and was reverted. That file is unchanged.

**Documents (A20, A22)**

- The README was rewritten for the public, with a screenshot cropped to document content.
- The spec was reconciled with the shipped editor: heading markers, properties, fence rows,
  code highlighting, footnotes and generated contents; a duplicated paragraph was removed.
  Shipped behavior was established from the code and from host screenshots, not from the older
  documents.

### Verification

All on 2026-11-13, on Windows, from the repository root, on the final tree.

- `npm run test:all`: **passed**, exit 0 in 66 seconds. In order: 25 of 25 unit test files and
  both bundle checks; the documentation check (26 agent documents and the README, 88 relative
  links, 185 repository paths, 58 npm script references, 22 accepted, 9 proposed and 9 open
  entries with 162 references); the privacy check (207 text files, a local list of 3 names);
  42 of 42 agent tooling tests; the visual host check (69 named check sections, none failing,
  table borders checked on 19 cells and 7 gutters); the structure-controls check; the toggle
  check.
- `./Build_and_Install`: **passed**, exit 0 in 13 seconds, 0.1.229 to 0.1.230, and the installed
  version was verified as 0.1.230.
- Package contents: 10 files, 855 KB, where it had been 222 files and 1.7 MB: the manifest,
  README, license, notices, `dist/extension.js`, `dist/onig.wasm` and the four files in `media/`.
- Hooks: the tool and prompt hooks were seen firing in a live session, and the tool hook linked
  the session to its journal in local state; the compaction hook, run by hand on a real
  transcript, reproduced only genuine messages.

Gate suites across the day, with the committed launch settings and the same product source:

| Suite | Runs |
| --- | --- |
| Visual check | Passed 4 of 4 |
| Structure controls | Passed 2 of 2 |
| Toggle | Passed 5 of 5 |

Suites that are not gates:

| Suite | Current tree | Untouched copy of the last commit |
| --- | --- | --- |
| Code highlighting | Passed 4 of 6 runs; the others timed out | Passed 4 of 5 runs |
| Rendering check | 23 of 25 checks | 24 of 25 checks |
| Release check, whole surface | 16 of 20 checks | 16 of 20 checks |
| Release check, Live Preview only | 7 of 16 checks, then 8 of 16 | 10 of 16 checks |

Not run: the benchmarks, the selection-rendering and device-scale variants of the visual check,
and anything on macOS. The installed build was not exercised by hand in a reloaded window.

## Milestone 3: purpose-built fixtures and repaired suites (2026-11-13)

Decisions A23 and A24. This milestone changed product code; the two before it did not.

**Fixtures (A23)**

- `test/fixtures/` now holds four documents written only as test input: `markdown-constructs.md`
  (70 cases, one section per construct), `code-languages.md` (nine fenced blocks),
  `table-cells.md` (cell content, tall and wrapping rows, table shapes) and the generated
  `gutter-stress.md`. Each has case identifiers and a stated contract.
- The sample documents that had been copied in as fixtures went back to `samples/`. A unit test
  asserts each fixture's contract and fails if any test or script refers to the samples folder.
- Checks find their input by identifier. The visual check derives its two navigation rows from
  `TC-NAV-01` and `TC-NAV-02` instead of fixed line numbers.

**Editor defect fixed (A24)**

- Tab on a list item that is its parent's first child, followed by Shift+Tab, left the item at
  its parent's level. Shift+Tab now removes indentation beyond the parent's content column
  before it unnests (`src/editor/markdown/markdownListEditing.ts`). A failing unit test came
  first; it covers bullets, numbers, quotes and tasks.

**Tests repaired, replaced or removed (A24)**

- Two host expectations that a later, deliberate change had made wrong were corrected; one was
  rewritten to state its intent; three that asserted stylesheet internals were removed. Reasons
  for each are in [TESTING](TESTING.md) under "What was repaired" and "Removed checks".
- The release check reverts its document after a failed check, so one failure no longer fails
  the checks that follow.
- The installer no longer looks for a list of 29 marker strings in the installed files. It
  compares every installed runtime file with the build, byte for byte.
- `npm test` deletes old compiled tests before compiling. A renamed test had kept running from
  its stale output.
- The rendering check and the whole-surface release check pass and joined `npm run test:all`.

**Found, not fixed**

- Rendering the constructs fixture logs a CodeMirror measure-loop warning that the old sample
  document never triggered. It needs the fixture's small tables. Recorded as Q10 with what was
  ruled out.

### Verification

All on 2026-11-13, on Windows, on the final tree of this milestone.

- `npm run test:all`: **passed**, exit 0 in 153 seconds. In order: 25 of 25 unit test files and
  both bundle checks; the documentation check; the privacy check; 42 of 42 agent tooling tests;
  the visual host check with no failing section; structure controls; toggle; the rendering
  check, 25 of 25; the whole-surface release check, 17 of 17.
- Before that run, the rendering check passed three times in a row and the whole-surface
  release check twice.
- `npm run test:host:preview`: 15 of 15 checks passed, twice; the run exits 1 because of the
  console warning in Q10.
- The list fix was red before the change (the round-trip assertion failed with the item at its
  parent's level) and green after it.
- `./Build_and_Install`: **passed**, exit 0 in 13 seconds, 0.1.230 to 0.1.231, verified by the
  new byte comparison. The package still holds 10 files.

Not run: the code-highlighting check on the final tree (it is intermittent and not a gate; its
fixture changed, and it has not been run against the new one), the benchmarks, the
selection-rendering and device-scale variants of the visual check, and anything on macOS. The
installed build was not exercised by hand in a reloaded window.

## Milestone 4: history cleanup (2026-11-13)

Decision A25.

- The work of milestones 1 to 3 was committed to `main` in two commits: the list fix, then the
  restructuring.
- `qa/` and `debug.log` were then removed from every commit with git's own filter. 109 of 110
  commits remain; the one that touched only those paths became empty and was dropped. No commit
  touches the removed paths, and the tree at the tip is identical to what it was before.
- A search of every file in every remaining commit finds no home-directory path.
- Every commit hash changed. The five hashes cited in these documents were updated; a hash
  quoted anywhere else from before 2026-11-13 no longer exists.
- A bundle of the complete earlier history was saved outside the repository before the rewrite.
- The rewritten `main` replaced the remote branch by a forced push, made with the commit that
  records this milestone.
- The dated reports in `docs/reports/` were kept.

Limits of the cleanup:

- The hosting service keeps a reference for one old pull request. It still reaches 69 commits
  of the earlier history, the newest from 2026-08-12. Every file in those commits was searched:
  none contains a home-directory path. Three early QA files are among them.
- Copies made before the rewrite, such as clones, forks and caches, are not changed by it.

### Verification

- A rehearsal on a throwaway clone first, then the real rewrite: the filter exited 0 in 29
  seconds both times.
- After the rewrite: `git log main -- qa debug.log` lists nothing; the diff between the old and
  new tip is empty; the working tree was clean; the local files under `qa/` are still on disk.
- `npm run check:docs`, `npm run check:privacy`, `npm run test:agent` and `npm test` passed on
  the rewritten tree, and `./Build_and_Install` installed 0.1.233.

## Milestone 5: reliability audit and the save race (2026-11-13)

Decision A24. An audit of version 0.1.233 found four defects; the
[reliability audit](reports/reliability-audit-2026-11-13.md) has the mechanisms and the
measurements. The first is fixed here. The other three, and one more found while the fix was
reviewed, are under known gaps.

**The defect.** Every save made the host send the whole document to the webview twice, with
unchanged text. A snapshot that crossed an edit on its way rolled that edit back in the editor;
the host then accepted the edit, the two sides disagreed, and the next keystroke was rejected
and lost with the conflict warning.

**The fix.**

- The host sends a snapshot only for a change event that carries content changes
  (`src/extension.ts`). A save that changes no text sends nothing.
- When an acknowledgement leaves no edit unanswered and the editor does not hold the
  acknowledged text, the webview applies it (`src/webview/liveEditor.ts`). This covers the
  snapshots that remain, such as a document that changes away and back while an edit is on its
  way.
- Validation, the queue, acknowledgements and rejections are unchanged.

**Review.** The reviewer subagent read the change and found no blocker. It reported two places
where the webview step fell short, and both were reproduced in the real window and fixed:

- A crossing snapshot that arrived during a source-editor composition waited for the
  composition to end and was then applied over the acknowledged text, so the edit stayed
  rolled back and the next keystroke was rejected. The acknowledged text now replaces the
  waiting snapshot.
- In a table cell the restored text came back with the caret one position early until two
  frames later. The caret is now placed with the restore, and the focus requests left waiting
  for a render are dropped, so a key pressed at once lands in order.

**Tests.** Written first and seen failing on the unfixed build:

- `scripts/check-markdown-host-lifecycle.mjs` asserts that an event without content changes
  sends no snapshot. It failed with two snapshots where one was expected.
- `scripts/edh-save-sync-check.mjs`, new, `npm run test:host:sync`, in `npm run test:all`. In a
  real window it failed first on the two snapshots a save sent; with only the host fixed it
  failed on the edit left rolled back, whose next keystroke was rejected.
- After the review the same check gained four cases: two unanswered edits, which passed
  unchanged; a simulated composition, which failed on the edit left rolled back; a table cell,
  which failed on the caret position at the answer; and a key pressed at the answer with the
  cell read on the next four frames, which failed while a waiting focus request still moved the
  caret back. The check delivers the crossing snapshot to the webview itself. It now counts a
  save only when the file on disk grew, and it reads the restored state without a delay.

### Verification

All on 2026-11-13, on Windows. The first two entries are from the final tree of this milestone,
after the review.

- `npm run test:all`: **passed**, exit 0 in 171 seconds. In order: 25 of 25 unit test files and
  both bundle checks; the documentation check; the privacy check; 42 of 42 agent tooling tests;
  the visual host check with no failing section, both screenshots opened; structure controls;
  toggle; save and typing (300 edits through 24 saves that reached the disk, none rejected);
  the rendering check, 25 of 25; the whole-surface release check, 17 of 17.
- `node scripts/edh-save-sync-check.mjs --crlf`: passed.
- The measurements of the audit, repeated with auto-save after 1000 ms. They come from a probe
  that is not in the repository, and the after column was taken before the review changes,
  which touch only the composition and table cell handling:

| Run | Before | After |
| --- | --- | --- |
| Second edit 1016 to 1047 ms after the first | 13 of 33 trials diverged | 0 of 42 |
| 500 edits 6 ms apart, a save about every 90 ms | 33 lost | 0 lost |
| 180 edits at nine a second, a save every 650 ms | 3 lost | 0 lost |
| 150 edits the same way on a 650 KB document | 6 lost | 0 lost |

- `./Build_and_Install`: installed 0.1.236.

Not run: `npm run test:host:preview` and the code-highlighting check, which are not gates; the
benchmarks; anything on macOS. Composition with a real input method was not exercised: the
composition case in the check sends the two composition events itself. The installed build was
not exercised by hand in a reloaded window.

**Remaining limits.**

- A snapshot of changed content that crosses an unanswered edit still makes the host reject
  that edit. That is the conflict the warning exists for. A save that changes the text is such
  a snapshot; see the trimming entry under known gaps.
- A composition that begins on rolled-back text, in the moment between a crossing snapshot and
  the acknowledgement, is sent on the old text when it ends, and the host rejects it. Read from
  the code, not reproduced.

## Milestone 6: defects reported against 0.1.228 (2026-11-13)

Decisions A26 and A27. Eight defects and one wish for a setting were reported against version
0.1.228. Each was first looked for in a real window. Seven defects were reproduced and
corrected, the setting exists, and one defect is not reproduced.

**The cell highlight flickered while typing.** A keystroke in a table cell replaces the text
that the highlight's ranges were attached to, and the word at the caret reached the highlight
through a selection event that arrives a frame or two after the key. In between, the previous
word was still the query and matched nothing: sampled frame by frame, 41 frames had no
highlight on the word being typed while 17 characters were entered.

- The query for a focused cell is read from the cell itself, and cells are repainted in a
  microtask after the change that moved them, before the browser paints
  (`src/editor/occurrenceHighlight.ts`).

**The cell highlight looked different from the one in prose.** A cell match is filled through
the CSS Custom Highlight API, which draws neither a rounded corner nor a border; a prose match
had both. In a theme that sets `editor.selectionHighlightBorder`, a high-contrast theme among
them, a cell match had no border at all.

- A prose match is square now, as a cell match is and as the stock editor's are. This changes
  what prose looked like: its corners had a 2 px radius.
- A cell match gets its border from one positioned box per match, in a layer over the table,
  with the same rule as the prose border. The layer exists only while the theme draws a border.

**Column widths moved on every keystroke.** Measured: the column grew by one character for each
character typed. That is how the layout works, so the answer is a setting (A27),
`tableLayout.typingResizeDelay`: while typing, the table keeps the widths it has and the text
wraps inside its cell; the table resizes once typing has paused for the delay, or at once when
another cell takes the caret, the table changes shape or the editor is resized. The default is
0, which leaves the behavior as it was (Q11).

**Line numbers could be selected.** The gutter had no rule against selection and lies outside
CodeMirror's content, so a drag that began there was the browser's own and selected the numbers.

- Line numbers cannot be selected. A gesture that begins in the gutter is a document selection
  from the text edge of that row: a click puts the caret at the start of the line, a drag
  selects the rows it passes, and Shift+click extends (`src/editor/documentClipboard.ts`).

**A context menu showed an orange outline.** A menu takes focus when it opens, and the browser
drew its own focus ring around it, 0.8 px in `rgb(229, 151, 0)`, whenever it counted that focus
as one to mark. The menus draw no outline now; the focused item's background is the mark.

**Text pasted from a Markdown editor arrived changed.** The rich content was converted back to
Markdown: a heading came back underlined, list markers had three spaces after them, and a line
that followed a nested list came back inside the list item, indented.

**Text pasted from a code block arrived escaped.** The rich content of a code editor is its text
with colors. Converting it put a backslash before every `*`, `[`, `]` and leading `-`.

- Automatic paste takes the plain text unchanged when it is the source of the rich content: the
  clipboard was written by a VS Code editor, or the rich content is preformatted text with no
  structure and the same text, or it has structure and the plain text holds all of its text and
  writes each kind of that structure in Markdown. The rule is pure
  (`src/shared/clipboardPasteSource.ts`) and answers no whenever it cannot show that, so a web
  page or a word processor converts as before. **Paste Rich** always converts.
- The converter writes `#` headings, one space after a list marker, and nests a list at its
  parent's content column.

**The caret landed in a task's hidden marker.** The characters of a concealed `- [x]` have no
width and sit at one point beside the checkbox. A click between the checkbox and the text
landed on one of them: the marker's source appeared, and with the caret beside the check letter
every word x in the document was highlighted, with a stray border beside the other checkboxes.

- A pointer selection never ends inside a concealed task marker; it ends at the start of the
  task's text. The keyboard still walks into the marker and reveals it
  (`src/editor/markdown/markdownRendering.ts`).
- The check letter of a rendered marker asks for no highlight, and a match that lies wholly
  inside a concealed marker is not drawn.

**The editor stayed blank after its window was minimized: not reproduced.** Three attempts in a
real window, each with the real screen captured on restore, painted at once: four minutes
minimized; one external edit while minimized; 120 external edits to an 80 KB document while
minimized, where every one was applied while hidden and the first frame came 3 ms after the
window showed. No cause is established and nothing is claimed fixed. Three things changed that
could matter and are safe on their own:

- The one place where the editor hides itself, while it aligns a restored table row after
  start-up, no longer depends on a frame arriving to show itself again. It shows after 400 ms
  whatever happened.
- When its window shows again the editor measures once.
- With the `debug` setting on, the output channel records how long the window was hidden and
  how long the first frame took, or that no frame came within a second. That would tell a slow
  editor from a renderer that painted nothing.

**Tests.**

- `scripts/edh-editing-surface-check.mjs`, new, `npm run test:host:surface`, in
  `npm run test:all`: seven sections in a real window. On the build without the corrections all
  seven failed, each on the defect it covers; with them all seven pass.
- Unit tests, new: `src/test/clipboardPasteSource.test.ts`, `src/test/tableResizeDelay.test.ts`,
  and the task-marker cases in `src/test/highlighting.test.ts`.

### Verification

All on 2026-11-13, on Windows. Two small edits came after the first series of host runs: the
paste rule stopped taking plain text for styled content with paragraphs, and the delay code
stopped measuring when no delay is set. The entries say which runs saw the final source tree.

- `npm test`, final tree: **passed**, exit 0. 27 of 27 unit test files and both bundle checks.
- `npm run check:docs`, `npm run check:privacy` and `npm run test:agent` (42 of 42): **passed**.
- The editing surface check, final tree: exit 0, 7 of 7, its occurrence, gutter and task
  screenshots opened.
- The visual check, final tree: exit 0. Both screenshots were opened on the run before the two
  edits, which also exited 0.
- Before the two edits, each run on its own: structure controls exit 0; toggle exit 0; save and
  typing exit 0 (300 edits through 22 saves); the whole-surface release check exit 0, 17 of 17;
  `node scripts/edh-visual-check.mjs --occurrence-highlight-only` exit 0.
- The rendering check, before the two edits: 24 of 25 on the first run, 25 of 25 on the second.
  The check that failed once expects a task marker's source to appear when the caret is put on
  it from a script, which needs the window to have focus; keystrokes from outside reached
  another check's window during the same series. It is recorded as one failure in two runs,
  not explained further.
- `npm run test:host:preview`, before the two edits: 15 of 15 checks; the run exits 1 on the
  one console warning of Q10, as it did before this milestone.
- `./Build_and_Install`: **passed**, exit 0, 0.1.237 to 0.1.238, and the installed version was
  verified as 0.1.238.

Not run: `npm run test:all` as one command; the code-highlighting check; the device-scale and
selection-rendering variants of the visual check; the benchmarks; anything on macOS. The
reviewer subagent has not read this change. Not exercised by hand: a real copy from the
applications named in the reports, an input method inside a table cell while the delay holds
its widths, and the installed build in a reloaded window.

**Remaining limits.**

- The paste rule was written against rich content in the shapes those applications are known
  to produce, not against captures from them. If a paste from one of them still converts, the
  clipboard's rich content does not have the shape assumed, and a capture of it is what is
  needed.
- With a typing delay set, text typed into a narrow or empty column wraps one character wide
  until typing pauses.
- Occurrence borders inside a table are positioned from the layout at the time of painting.
  They follow column widths, typing and editor geometry; a change of zoom alone is followed by
  the next of those.

## Milestone 7: find, replace and multiple cursors (2026-11-15)

Decisions A28, A29 and A30; plan in
[docs/plans](plans/2026-11-15-find-and-replace.md), all eight steps carried out. Behavior is in
the [README](../README.md#find-and-replace) and sections 11 and 12 of the
[design spec](DESIGN_SPEC.md); the code map is in [ARCHITECTURE](ARCHITECTURE.md).

**Find and replace.** `Ctrl+F` and `Ctrl+H` open a widget that follows the stock editor's:
match case, whole word, regular expressions, a match count, next and previous, replace and
replace all. Find searches the Markdown source, table cells included, each cell as the text it
shows while edited. A match in hidden syntax is revealed when it becomes current, and one in a
table that is off screen is scrolled into view. Replace writes through the existing edit path.
A replace all across prose and tables is two transactions dispatched as one editor update, so
the host receives one change and one Undo takes it back; the table change filter, the intent
rules and the host's validation were not modified.

**Multiple cursors.** Add the next occurrence, select all occurrences, change all occurrences,
cursors above and below, mouse cursors and column selection, with the stock keys. With one
cursor no existing key path changes: the new bindings decline unless several cursors exist.
The table source guard removes a caret that lands in table source when there are several;
copy, cut and paste with several selections are plain text. Occurrences inside table cells
take no cursor and are reported.

**What reuse needed (A30).** The find code and the cursor code refer to nothing in VS Code. The
host's part is two commands, a message, and an element for the widget.

**No dependency was added.** The commands and the column selection come from CodeMirror
packages that were already bundled. The webview bundle grew from 1,771,556 to 1,829,967 bytes.

Choices made while building, each an agent's judgment: a replacement carries its own user
event, so the properties input filter leaves it alone; a cell match that is current is painted
in the cell and becomes the cell's selection only when the widget gives up the focus; with
several cursors `Enter` is a plain line break, and list continuation waits for one cursor; a
cursor added above or below steps over a table, which is what the editor's vertical movement
does at a block.

### Verification

Windows, VS Code 1.146, Node.js 24.

- `npm run test:all`: exit 0, twice. 30 of 30 unit test files, both bundle checks, the
  documentation and privacy checks, 42 of 42 agent tooling tests, then the visual,
  structure-control, toggle, save-and-typing, editing-surface, find, rendering (25 of 25) and
  whole-surface release (17 of 17) host checks. One change came after the second run: where a
  word is both a find match and an occurrence, table cells now stack the two tints in the
  order prose does. `npm test` and the find check ran again after it.
- `node scripts/edh-find-check.mjs`: 20 of 20 sections, in four runs besides the two inside
  the suite, two of them under the light theme. Its thirteen find sections also passed under
  the high-contrast theme. The screenshots were opened, under the dark, light and
  high-contrast themes: the widget beside the stock one, the current match in a far table
  cell, the document after a replace all, matches drawn as borders under high contrast, eight
  selections with the note about table cells, and a column selection.
- The first run of the new check failed one section, and the first run with the cursor
  sections another. Both were the
  check's own mistakes, not the editor's: it looked up a table by its index among mounted
  tables, and it expected a table to stop Add Cursor Below. Both expectations were corrected
  to what the editor does and should do.
- Measured with `node scripts/edh-find-check.mjs --measure`, in the webview with the host
  isolated, on generated documents. A query whose only match is on the last line is found in
  3 ms at 10,000 lines (589,000 characters) and 5 ms at 100,000 lines (5,989,000 characters);
  a query with 10,000 matches is counted in 4 ms. A keystroke typed into the document costs the
  same with the widget open as closed: median 10 ms at 10,000 lines and 28 ms at 100,000 lines,
  60 samples each, in two runs. The 28 ms is the editor's cost before this milestone, not
  find's, and is above the spec's target for that size.
- `Build_and_Install`: installed 0.1.239 and verified the installed payload.

Not exercised: an input method in the find box or with several cursors, a screen reader,
macOS and its keys, a file the system reports as read-only (the check sends the option the
host would send), and the system clipboard with several selections.

### Review (2026-11-16)

The `invariant-reviewer` read the whole milestone. It found the replace write path sound: each
transaction is judged by the unchanged table filter, nothing is written unless every part is
accepted, the search domain leaves out exactly what the filter protects, and one update is one
change to the host. It found no blocker, and these defects, each confirmed before it was fixed:

- **The host mapped every change by reading the document from its start.** That code is older
  than this milestone, but an edit now carries thousands of changes. A unit test mapped 20,000
  changes in a megabyte of text in 18 s; a replace all of 10,012 matches took 4.5 s to come
  back from the host. The mapping now finds each line by searching the line starts: the same
  unit test passes and the same replace all comes back in 0.36 s.
- **A caret at the end of a document that ends in a table** stayed among several cursors, and
  the filter's refusal of text typed there took the typing at every cursor with it. The guard
  now removes that caret too when there are several; a lone caret is untouched.
- **An Enter that belongs to a composition replaced** in the widget. The widget now ignores key
  presses that belong to an input method.
- **A reveal could outlive its query.** A match found by a search that outlasted its first
  slice could become the selection after the user had moved on. The request is now tied to
  its query and dropped by any command, by closing, and by an edit to the document.
- Smaller: navigation and replace wait while text is composed in the editor or in a cell, or
  is still on its way to the host; a cell that mounts late is not focused if the focus has
  moved; inside a cell the table's configured keys are recognized by parsing them, not by one
  spelling; an open completion list keeps its keys with several cursors; a copy or paste mode
  asked for from the menu is not left armed by a copy or paste of several selections; and a
  cut or paste that the table guard refused is no longer announced as done.

**Undo in the find box.** The reviewer expected the page's own Undo, run from the find box, to
reach text typed into the document, because the browser keeps one history for a page. A key
press sent by a host check does not run that command, so this was not reproduced. The widget
now cancels the key and keeps a history for each of its boxes, which removes the question; a
replacement is undone from the text, not from the box.

The replace transactions moved into a pure function, `planReplaceTransactions`, so the table
guard's verdict on them is unit tested: one cell, several cells, prose with tables, insertions
beside a table, tables at both ends of a document, and a refused or stale plan.

Checks after the fixes: `npm run test:all`, exit 0 on the second of two runs, with 32 of 32
unit test files, 22 of 22 sections of the find check, rendering 25 of 25 and release 17 of 17;
`node scripts/edh-find-check.mjs --crlf`, 22 of 22; `node scripts/edh-find-check.mjs --measure`,
22 of 22 with the host timing above. `Build_and_Install` installed 0.1.240.

The first of those two runs stopped in the visual check, exit 1: its reverse drag from the text
up across a table selected six cells where all fifteen are expected. The visual check then
passed twice on its own and once inside the second run. That is one failure in four runs on
the same tree. It was not reproduced, its cause is not established, and it has not been run
on the tree before this milestone, so it is recorded as open, not as pre-existing.

## Milestone 8: wikilinks in a workspace folder (2026-11-16)

Decision A31, its first step. Behavior is in the [README](../README.md#wikilinks) and section 6
of the [design spec](DESIGN_SPEC.md); the code map and the messages are in
[ARCHITECTURE](ARCHITECTURE.md#wikilinks). The later steps are P12.

**Lookup.** Inside a workspace folder a wikilink is looked up in a listing of that folder's file
names: without regard to case, with `.md` optional, by the path from the folder's root first,
then from the linking note's folder, then as the end of any longer path. `./`, `../` and a
leading `/` are exact. Several notes of one name open one by rule, and the picker is gone. A
path cannot leave the folder. The lookup is a pure function over a list of paths.

**The listing.** The host makes it with one file search when a live editor first shows or
follows a wikilink, holds it in memory, makes it again after files are created or deleted, and
drops it with its watcher when the last editor that used the folder closes. Nothing is written
to disk for it, and no note is read until a link to it is followed.

**Dimming.** A wikilink whose note is not in the listing is drawn at 70% opacity. The webview
asks the host about the links in view and paints only definite answers. Creating the note
lights the link and deleting it dims the link again, without the document being touched.

**Opening.** A link to a Markdown file, wikilink or ordinary, opens in the live editor at the
heading or block it names, in VS Code's preview tab. An editor that is already open for the
note is shown and moved there. A link into the note it is written in moves the caret and opens
nothing. Other files open in the ordinary editor as before.

**Two defects were found and corrected before this was finished.**

- Document text reached a notification. VS Code turns `[label](command:...)` in a notification
  into a link that runs the command, and a wikilink's name, or the heading of any link, was
  shown there as written. Square brackets and backslashes are now removed from such text. The
  heading case existed before this milestone.
- The command that opens a custom editor does not settle while VS Code replaces a preview tab.
  The host awaited it inside the edit queue, so after one link opened over a preview tab, no
  later edit or link of the note it was followed from was handled. The host no longer waits
  for that command, and never waits for a folder listing either.

**Choices made while building, each an agent's judgment:** the order among same-named notes
when none is at the root or beside the linking note, which is nearest the root and then
alphabetical (Q12); a bare name is a note before a file with no extension, and a name written
with an extension is that file first; folders that begin with a dot are listed and
`node_modules` is not; the limit of 50,000 files, beyond which a missing name is unknown, not
absent; the opacity; a link followed before the first listing has finished reports that and is
followed again; ordinary Markdown links to notes open the live editor as wikilinks do; outside
a workspace folder the earlier lookup beside the file remains.

### Verification

macOS, VS Code 1.146, Node.js 24. The commit before this milestone was built in a separate
directory and run through the same host checks for comparison.

- `npm test`: exit 0. The runner reports 48 tests, none failing: 33 test files, with the
  sixteen cases of the new `src/test/wikiLinkResolution.test.ts` counted singly. Both bundle
  checks pass. The thirteen lookup cases were written first and eleven failed against an empty
  implementation; the three notification cases failed against the unfixed host; the cases for
  a listing that works after a failed one, and for answers that stay painted, fail when those
  two rules are taken out.
- `node scripts/edh-wikilink-check.mjs`: exit 0, 12 of 12 sections, on the final tree. The
  section that watches for a dimmed link lighting up fails when the earlier answers are
  dropped before the new ones arrive. Its
  screenshots were opened: two missing links dimmed among six that are not, the same note
  scrolled to its far heading, and another note opened in the live editor with the heading at
  the top.
- `node scripts/edh-visual-check.mjs`: exit 0, the same 69 check lines as the commit before,
  none failing. `qa/edh-stock.png` and `qa/edh-live.png` were opened: the first line, the
  gutter numbers and both tables are where the stock editor has them.
- `node scripts/edh-markdown-rendering-check.mjs`: exit 1, 24 of 25.
  `node scripts/edh-markdown-release-check.mjs`: exit 1, 16 of 17. Each fails the one check
  that expects the Windows line height, with the same pass and fail names as the commit
  before: see "On macOS" in [TESTING](TESTING.md#on-macos-recorded-2026-11-16).
- `node scripts/edh-markdown-release-check.mjs --live-preview-only`: exit 1 with 15 of 15
  checks and the one console warning of Q10 on three runs, two of them before the last round
  of corrections. Two other runs on the final tree failed 4 and 6 checks, different ones each
  time; the commit before, run between them, failed 2. The failures move from run to run and
  occur without this change; they are not explained. See "On macOS" in TESTING.
- `node scripts/edh-structure-controls-check.mjs`, `node scripts/edh-toggle-check.mjs`,
  `node scripts/edh-save-sync-check.mjs`, `node scripts/edh-editing-surface-check.mjs`: each
  exit 0. The toggle check ran again on the final tree; the other three ran before the last
  round of corrections, which changed the host's link path and the folder listing. `node scripts/edh-find-check.mjs`: exit 1 before its first section, the same on the
  commit before: on macOS it types its query into the document (see "On macOS" in TESTING).
- `npm run check:docs`, `npm run check:privacy`, `npm run test:agent`: each exit 0; 42 of 42 agent
  tooling tests.
- `Build_and_Install`: installed 0.1.245 and verified the installed payload.

Harness and environment, not the editor:

- The first run of the visual check stalled after its geometry checks and was stopped. Run
  again it passed, as did the commit before. A covered test window draws no animation frames.
- The release check's helper reconnected to the wrong editor once a followed link opened a
  second live editor, which failed five later checks. The helper now closes the link's editor
  first. One section of the wikilink check read a notification only from its toast and now
  reads the status bar as well.

Not run: the code-highlighting check. `npm run test:all` was not run as one command, because
on macOS it stops at the find check; each of its parts was run. Not exercised:
Windows, a multi-root workspace, a remote or virtual folder, a folder above the file limit in
a real window (covered by a unit case with mocked VS Code APIs), an input method, a screen
reader, and themes other than the default dark one.

### Review (2026-11-16)

The `invariant-reviewer` read the first version of this milestone and found no write to the
document, no Undo, table-source or geometry problem, and no new reach for a link: in a folder
a wikilink opens fewer files than before. It reported six defects, all corrected before the
verification above:

- Document text in a notification could form a link that runs a command. Corrected as
  described above, with unit cases for a note name and for two headings.
- The first folder listing was awaited inside the edit queue with no bound. Nothing waits for a
  listing now.
- A listing that was cut off or had failed refused notes that exist. A cut-off listing now
  falls back to the lookup beside the note, and a failed one is tried again.
- Any file event told every live editor to forget its answers, so dimmed links lit up for a
  moment, and listings could overlap. A listing that changes no name now tells nobody, only the
  editors that use the folder are told, the earlier answers stay painted until replaced, and
  one listing runs at a time.
- Two editors of one document shared one key, so closing the older one stopped the folder
  being watched for the newer. Each editor now has its own key.
- A dropped answer left its targets never asked again. An answer now names its own targets.

It also expected a followed link to add a permanent tab each time. In a real window the link
replaces the preview tab, as the host check's tab list shows.

It then read the corrections. Four findings were resolved and two partly; what remained was
corrected as well:

- A file search that never answers left a folder "still being listed" for ever and refused
  notes that the earlier lookup opened. A search is now given up after thirty seconds and tried
  again with a growing delay, and before any listing exists a note beside the linking note
  opens as it does outside a folder.
- After a first listing that failed, the links an editor had asked about were never dimmed. A
  listing that works after one that did not now tells the editors to ask again.
- The ordinary editor was still opened with a wait inside the edit queue. A real window showed
  no harm from it (the new section of the host check passes with the wait in place), and the
  wait was removed all the same, so that no call that opens an editor is waited for there.
- Four tests proved less than they claimed. The notification cases now require the document's
  words in the message; the failed-listing case requires the notice and no longer asks by
  hand; the answers an editor keeps moved into a class with its own cases; a section of the
  host check watches every state of the document's DOM for a dimmed link that lights up.

Left as they are, with no way found to reach them: a request is answered as followed before
the other editor exists, and a start position set for a note that never opens stays until that
note is next opened.

## Milestone 9: suggestions while typing (2026-12-02)

Decision A32, the first step of P12. Behavior is in the [README](../README.md#wikilinks) and
sections 5 and 6 of the [design spec](DESIGN_SPEC.md); the code map and the messages are in
[ARCHITECTURE](ARCHITECTURE.md#wikilinks).

**Wikilinks.** Typing the second `[` of `[[` writes `]]` after the caret in the same edit. A list
of the folder's notes opens below the caret and narrows as the name is typed, by name, by a
folder in the path, or by an alias. Up, Down, Enter, a click and Escape work as in the stock
editor's list. A chosen note is written by the shortest name that opens it, and the caret
lands after `]]`; an alias writes `[[Note|Alias]]`. `]` steps over the closing brackets, and
Backspace in an empty `[[]]` takes them away.

**Tags.** In the properties, an item of the `tags` list, or a value of `tags: a, b` or
`tags: [a, b]`, gets a list of the tags used in the folder's notes, from their properties and
from `#tags` in their text, most used first and without the ones the note already lists. On an
empty item the list opens by itself with nothing chosen, so Enter still ends the list.

**Reading notes.** For tags and aliases the host reads the folder's notes when suggestions are
first asked for there, from the open editor's text when a note is open, eight at a time, and
reads a note again when its watcher reports a save. Notes over 2 MB are skipped. Nothing is
written; what was read is dropped when the last live editor in the folder closes. The README
said before that a note is read only when a link to it is followed; it now says this.

**Look.** The list is drawn like the stock suggest widget: its theme colors, the editor's font
and line height, a 16 px kind icon, the detail on the right, and the workbench's large corner
radius on the widget and the chosen row. The wikilink host check opens the stock widget in the
same window and compares background, border, chosen row, outline, radius, row height and the
label's place with the live one.

**Choices made while building, each an agent's judgment:** listed in A32. Two came from what
the checks showed: arrows and Enter pressed while the list waits for the host's next answer
are held and replayed when it arrives, because CodeMirror lets them fall through to the editor
then; and Enter on a tag typed out in full continues the list, because accepting an identical
suggestion would cost a second Enter.

### Verification

macOS, VS Code 1.146, Node.js 24. The unit tests, the wikilink check and the property cases ran
again on the final tree, after the review; the other host checks ran before the review's
corrections, which touched only the suggestion code, the host's answer to it and the notices.

- `npm test`: exit 0. The runner reports 50 test files, none failing, and both bundle checks
  pass. New: `src/test/noteSuggestions.test.ts` and `src/test/markdownSuggestions.test.ts`, and
  a suggestion section in `src/test/markdownLinks.test.ts` that runs the bundled host with
  mocked file reads. The unit cases were written with the code; two of them found defects
  before any host run: an emptied tag item was excluded as the tag `null`, and a flow list with
  the typed tag removed no longer parsed, so no tag was excluded.
- `node scripts/edh-wikilink-check.mjs`: exit 0, 18 of 18 sections, the six new ones included.
  The section for a tag typed out in full fails with the Enter handling taken out. Its
  screenshots were opened beside the stock widget's: the same rounded frame and chosen row with
  the theme's outline, the label at the same place, the folder on the right, and the tag list
  open with no row chosen.
- `node scripts/edh-visual-check.mjs`: exit 0, the same 69 check lines as before, none failing.
  `qa/edh-stock.png` and `qa/edh-live.png` were opened: the first line, the gutter numbers and
  both tables are where the stock editor has them.
- `node scripts/edh-markdown-release-check.mjs --properties-only`: exit 0, 5 of 5.
- `node scripts/edh-markdown-rendering-check.mjs`: exit 1, 24 of 25;
  `node scripts/edh-markdown-release-check.mjs`: exit 1, 16 of 17. Each fails only the check
  that expects the Windows line height, as recorded for macOS in
  [TESTING](TESTING.md#on-macos-recorded-2026-11-16).
- `node scripts/edh-markdown-release-check.mjs --live-preview-only`: 15 of 15 checks, exit 1,
  as recorded for macOS.
- `node scripts/edh-save-sync-check.mjs`, `node scripts/edh-editing-surface-check.mjs`,
  `node scripts/edh-toggle-check.mjs`, `node scripts/edh-structure-controls-check.mjs`: each exit 0.
- `npm run check:docs`, `npm run check:privacy`, `npm run test:agent`: each exit 0; 42 of 42
  agent tooling tests.
- `Build_and_Install`: installed 0.1.247 and verified the installed payload.

Not run: the find check, which on macOS stops before its first section, and the
code-highlighting check; `npm run test:all`
as one command. Not exercised: Windows, an input method while a list is open, a screen reader,
a folder with thousands of notes, a multi-root workspace, themes other than the default dark
one.

### Review (2026-12-02)

The `invariant-reviewer` read the change and found every document change to be one transaction
through the ordinary edit path, the new message checked before it is used, no file read that
the webview names or that lies outside the listed notes, and no change to the Content Security
Policy or to link opening. Corrected after it, each with a case that failed first where a unit
test can reach it:

- Keys held while the list waited were replayed after keys typed later, against a newer list,
  and from a microtask without regard to composition. They are now dropped when the text or
  the selection changes before the answer arrives, and not replayed while text is composed.
  No host check reaches this path: it needs an answer slower than a keystroke.
- Backspace between `[[` and `]]` removed three characters inside code. It now deletes one there.
- Choosing a tag replaced the rest of the line, a YAML comment included. The tag now ends
  before a comment.
- The note being edited counted its tags as they were when the folder was first read, so a tag
  half typed then stayed offered. It now counts by its current text, without its properties.
- An alias holding a bracket or a line break wrote a broken link; it is no longer offered. A tag
  query longer than the host accepts no longer waits five seconds for nothing. Only the first
  request in a folder waits for its notes to be read.
- The host check's suggestion sections each start from the draft note now, and the text file
  measured for the stock widget is reverted.
- `yaml`, which the host bundle now carries as well as the webview bundle, had no notice, nor
  had `@codemirror/lint` and `crelt`, both bundled before this milestone.
  `node scripts/record-markdown-bundle-impact.mjs` added the three.

Not changed, recorded as gaps: `editor.autoClosingBrackets` set to `never` does not stop the
`]]`; a link chosen inside the properties is written without the quotes Obsidian expects there;
an open note other than the one being edited counts by the text it had when it was first read,
until it is saved. Measured after the review: at 50,000 files a query costs the host 9 to 22 ms,
and an empty one is served from a list sorted once per listing.

## Milestone 10: user-facing defects (2026-12-29)

A review of the editor for defects a user would meet, corrected under A24. Behavior is in the
[README](../README.md); the messages and the code map are in [ARCHITECTURE](ARCHITECTURE.md).

**Text that was changed or lost**

- Leaving the properties rewrote numbers (`01234` became `1234`, `12e345678` became `.inf`, long
  identifiers were rounded) and wrote `[[Note]]` as `[ [ Note ] ]`. Values keep their source text.
- Copy, cut and paste in the find box acted on the document: a pasted search term was written
  into the note, over the current match. The find box now keeps its own clipboard.
- A line copied with nothing selected was pasted into the middle of a line, not as a line.
- `$'`, `$&` and `$$` in a pasted web table put other text in their place, and blank lines in
  pasted code were dropped.
- A document VS Code treats as read-only accepted typing, table edits and Undo. The webview
  refuses them and the host refuses them again.

**Opening and moving about**

- An opened editor has the keyboard; before, it took no keys until it was clicked.
- A paste leaves the caret in view, and Undo and Redo bring the changed place into view, in a
  table that was off screen as well.
- A table of more than about 120,000 rows stopped its document from opening. Document text or a
  failing highlighter can no longer stop start-up.
- `[[Note#A#C]]` is found when a heading level is skipped, and `[[v1.2 notes]]` gets its `.md`
  outside a folder as well.
- The history keeps fingerprints; before, it kept up to 201 full texts of every open document
  in the host and 200 more in the webview.

**Matching the stock editor**

- Rows are whole pixels high, as in the stock editor. At a 13 px font on macOS they were 19.5
  px against 20.
- Ligatures that are switched off stay off. `[markdown]` values of the line height, spacing and
  the other metrics count, and a change applies to open editors. Table columns allow for the
  letter spacing.

**Choices made while building, each an agent's judgment:** a file that only lacks write
permission stays editable, as in the stock editor, which asks at the save. A read-only document
announces that it is read-only when a key would have changed it.

### Verification

macOS, VS Code 1.150, Node.js 24, on the final source.

- `npm run compile`: exit 0. `npm test`: exit 0, 52 of 52 test files, both bundle checks. New:
  `src/test/editorHtml.test.ts` and `src/test/readOnlyDocument.test.ts`.
- The new `node scripts/edh-editor-state-check.mjs`: exit 0, 11 of 11 sections. On 0.1.247 seven
  of the eight sections it had then failed; the find box and letter spacing cases were added
  later and failed before their corrections. The start-up section passes on the old build too,
  so that defect is shown by its unit test only. The section on auto-save passes without any
  change here: it guards what VS Code 1.150 does.
- Visual, structure controls, toggle, save and typing, editing surface, wikilinks (18 of 18),
  rendering (25 of 25) and whole-surface release (17 of 17) host checks: each exit 0.
- `node scripts/edh-find-check.mjs`: exit 0, 22 of 22, after it was given the platform's keys;
  with the Windows keys seven sections failed on macOS.
- `node scripts/edh-code-highlighting-check.mjs`: exit 0 in three runs of three, after its
  Go to Line key was corrected for macOS. No color differs in nine languages and three themes.
- `node scripts/edh-markdown-release-check.mjs --live-preview-only`: 15 of 15 checks, exit 1 for
  the console warning of Q10, as before.
- Opened: `qa/edh-stock.png` and `qa/edh-live.png`, where rows, gutter and text line up;
  `qa/edh-find-stock.png` and `qa/edh-find-live.png`, with the same twelve matches; and
  `qa/edh-state-metrics.png`, with 31 px rows and 1 px of letter spacing in text, gutter and table.
- `npm run check:docs`, `npm run check:privacy`, `npm run test:agent`: each exit 0.
- `Build_and_Install`: installed 0.1.249 and verified the installed payload.

Not exercised: Windows and Linux, an input method, a screen reader, the system clipboard with
real applications, and `npm run test:all` as one command.

### Review (2026-12-29)

The `invariant-reviewer` found no unvalidated write, lost acknowledgement or reordered edit. It
found the find box's clipboard defect, Undo in a read-only document, a pixel line height scaled
by the wrong font size, and the missing test of the host's read-only gate; all four are corrected
above, and `scripts/check-markdown-host-lifecycle.mjs` covers the gate and the read-only settings.
The line-height case rests on a unit test of the value, not on a window. Three smaller points
were corrected without a check, listed under known gaps in [TESTING](TESTING.md).

`src/test/markdownLivePreview.test.ts` failed now and then on a busy machine, on the last commit
as well (4 of 84 runs, against 7 of 84 with this change): CodeMirror parses for at most 20 ms of
wall clock per state. The clock stands still in that test now, and 0 of 84 runs failed.

## Milestone 11: package updates (2026-12-29)

Decision A33. Two shipped packages had published advisories. Those of `dompurify` concern options
the editor does not use; two of `markdown-it` could make copying or pasting unusual text slow
enough to freeze the editor. Nothing that ships has a known advisory now.

- Shipped in the webview bundle: `dompurify` 3.4.11 to 3.5.1 (MPL-2.0 or Apache-2.0), `turndown`
  7.2.4 to 7.2.5, `@codemirror/view` 6.43.4 to 6.44.3, `@codemirror/state` 6.7.0 to 6.7.6,
  `@codemirror/language` 6.12.4 to 6.13.1, `@codemirror/commands` 6.10.4 to 6.11.2,
  `@codemirror/lang-markdown` 6.5.0 to 6.5.3, and patch releases of the other CodeMirror packages.
- Shipped in both bundles: `markdown-it` 14.3.0 to 14.3.3, `yaml` 2.8.3 to 2.9.1 (ISC),
  `vscode-textmate` 9.3.2 to 9.4.1, `@lezer/markdown` 1.6.4 to 1.8.3, `@lezer/common` 1.5.2 to
  1.5.7 and `@lezer/highlight` 1.2.3 to 1.2.5. MIT where no license is named.
- New through them: `@codemirror/streamparser` 6.0.0, MIT, by the author of CodeMirror: types that
  were part of `@codemirror/language` before.
- Not shipped: `@vscode/vsce` 3.9.2 to 4.1.1, `esbuild` 0.28.2, `undici` 7.30.5 and type packages.
  The advisory count went from 22 packages to 2, and installed packages from 330 to 173.
- Every updated package is pinned to an exact version. Kept back: `@types/vscode`, which should
  not run further ahead of the oldest supported VS Code, and the new major versions of
  `typescript` and `markdown-it`.
- `THIRD_PARTY_NOTICES.md` lists the 42 bundled packages at their versions. The tool that writes
  it only appends, so the 18 entries for replaced versions were removed. The notice of Oniguruma,
  whose code `vscode-oniguruma` contains, stood under one of them and went with it; running the
  tool again put it back. Builds 0.1.250 and 0.1.251 lacked it, 0.1.252 has it, and the texts of all 44
  license files were compared with the notices.

### Verification

macOS, VS Code 1.150, Node.js 24.

- `npm ci` and `npm test` from the lockfile: exit 0, 52 of 52 test files, both bundle checks; the
  tests also passed after each of the three steps before.
- All ten gating host checks and the code-highlighting check: each exit 0.
- `node scripts/edh-markdown-release-check.mjs --live-preview-only`: 15 of 15
  checks, exit 1 for the console warning of Q10, as before.
- `qa/edh-live.png` and `qa/edh-stock.png` opened: text, line numbers and tables are right.
- The webview bundle grew from 1,859,973 to 1,886,936 bytes and the host bundle from 930,160 to
  937,429. The package holds the same files.
- `Build_and_Install`: installed 0.1.250 and verified the installed payload.

Not exercised: Windows and Linux, the performance benchmarks.

## Milestone 12: checks on GitHub (2026-12-29)

Decision A34. `.github/workflows/checks.yml` runs `npm ci`, `npm test`, `npm run check:docs`,
`npm run check:privacy` and `npm run test:agent` on every push, on Linux, macOS and Windows with
Node.js 24. It uses `actions/checkout` 7.0.1 and `actions/setup-node` 7.2.0, both MIT and pinned
to the commit of the release. What it does not cover is in [TESTING](TESTING.md#on-github).

### Verification

- The workflow's own commands, read from the file and run in order in two fresh checkouts with a
  bare environment: one on a case-sensitive volume, one with CRLF line endings. Each command
  exit 0 in both: 52 of 52 test files, 42 of 42 agent tests. The built bundle had no difference
  from the tracked one.
- The file read by GitHub's own workflow parser: no errors; two copies broken on purpose were
  reported.
- `Build_and_Install`: installed 0.1.251 and verified the installed payload. The package holds the
  same files; the workflow is not among them.
- The first run on GitHub, for commit edf47e3: Linux, macOS and Windows green, 21 to 45 s each.

## Milestone 13: agents manage git and work in parallel (2026-12-29)

Decisions A35 and A36. The procedure is "Branches and parallel work" in
[ENGINEERING](ENGINEERING.md#branches-and-parallel-work). Six things made any two branches or
worktrees collide:

- The build number was stored in `package.json` and `package-lock.json` on every build. It is
  counted from the commits now, and a build changes no tracked file.
- `media/liveEditor.js`, a few very long generated lines, was tracked. It is ignored now.
- Every agent installed its own build into the one VS Code. `Build_and_Install` accepts only a
  clean `origin/main` now, or `--try`.
- Host checks from two worktrees took the foreground from each other. They wait for a lock now.
- A worktree did not have the list of private names, so its privacy check knew less. The list of
  the main checkout is read as well.
- The documentation check of the main checkout read the worktrees inside it as its own documents,
  and the hooks checked the main checkout while the agent worked in a worktree. The check leaves
  other checkouts alone now, and the hooks follow the session into its worktree.

`scripts/record-markdown-bundle-impact.mjs` compares with its own previous record, because the
bundle is no longer in git to compare with.

### Verification

- `npm run test:agent`: 50 of 50, with new cases for the lock (`scripts/shared-lock.test.mjs`),
  the private names in a worktree, the nested worktree and the hooks in one.
- `./Build_and_Install` on a branch refused and installed nothing. A package built with a counted
  version holds that version and the same files as before, and left no tracked change.
- A fresh worktree: `npm ci` and `npm run compile` give a bundle of the same size.
- All ten gating host checks and the code-highlighting check, from a worktree on macOS with VS Code
  1.150: each exit 0. The toggle check was started from the main checkout while the visual check
  ran: it said that it was waiting, ran next and passed, exit 0.
- Milestones 9 to 12 were the first change to reach `main` this way.

Not exercised: the lock, the counted version and the install guard on Windows with a desktop; the
unit tests of the lock pass there. The install at `origin/main` follows the merge of this milestone,
so its result is not recorded here.

## Milestone 14: pasting inside code (2026-12-29)

Decision A38. Automatic paste converted rich content everywhere, so code copied from a web page
arrived in a code block with a fence of its own, and bold or italic words arrived in inline code
with their asterisks. The plain text is pasted there now. `insideCodeText` in
`src/editor/markdown/markdownCodeContext.ts` decides from the syntax tree, for a caret and for a
selection. Rich content without plain text is still converted, so that nothing is lost.

### Verification

- Red first, in a real window: a web code block pasted into a fenced block arrived with its own
  fence, and formatted words arrived with asterisks and a backslash. A second case, a clipboard
  whose plain text is empty, pasted nothing with the first version of the fix; it is corrected.
- `npm test`: exit 0, 53 of 53 test files and both bundle checks. New:
  `src/test/markdownCodeContext.test.ts`, 27 positions in and around code.
- `scripts/edh-editing-surface-check.mjs`, the visual check, the editor-state check and the
  whole-surface release check: each exit 0 on macOS with VS Code 1.150. The live screenshot was
  opened and shows no change.

Not exercised: the other host checks, because nothing they cover changed; what real applications
put on the clipboard; host checks on Windows and Linux.

## Milestone 15: rendered comparisons, side by side (2026-12-29)

Decisions A39 to A43; step 1 of [the plan](plans/2026-12-29-rendered-diff.md). The eye button on a stock
Markdown diff shows both versions rendered in the same tab, with the stock colors, signs, gaps,
divider, marks and shortcuts, and switches back. The behavior is in section 13 of the
[design spec](DESIGN_SPEC.md), the code in [ARCHITECTURE](ARCHITECTURE.md#comparisons).

- **New package:** `@vscode/diff` 0.0.2-145, MIT, no dependencies, in a worker bundle of the
  host, `dist/diffWorker.js`. It makes no network request. Its result is verified before use.
- **State per editor.** Table selection, selection ownership and clipboard state were kept once
  per page. They are kept per editor now, because two editors share the page of a comparison.
- **Two defects found on the way.** A document that an extension only provides the text of, with
  no file system behind it, could be edited in the live editor until the host refused the edit; it is
  read-only now, as in the stock editor. The find box of the original side opened find on the other
  side when asked again.
- **Leveling was redone once.** Gaps computed from absolute heights never settled below rendered
  tables, because CodeMirror guesses the height of lines it has not drawn and every gap changes
  the guess. They come from lines measured on both sides now.

- **Reviewed** by the `invariant-reviewer` subagent, which found no wrong write to a file and eleven
  things to fix; all are fixed. The largest: the engine kept the extension host busy for up to
  `diffEditor.maxComputationTime`, 5 s for 1,000 lines with a quarter of their words changed. It runs
  in a worker now. The others: Undo of a cell edit, task commands and next and previous acted on the
  wrong side or left the focus behind; a change in a folded callout or a row of dashes was not
  visible; the original could go stale, stay under another title or lose its code colors; and two
  computations grew too fast with the number of changes.
- **Tables stand out as text does (A43).** Beside a shaded header the color of a change was 28%
  closer to its surroundings than in the text, and no cell had the stronger color.

### Verification

macOS, VS Code 1.150, Node.js 24, on the final code unless stated.

- `npm test`: exit 0, 108 of 108 and both bundle checks, with a comparison section in the lifecycle
  check. `npm run test:agent`: 50 of 50.
- `node scripts/edh-diff-check.mjs`: 17 of 17 sections in the default theme. The sections `swap` and
  `tables` also with `Default Light Modern` and `Default High Contrast`; the screenshots of the
  tables were opened in all three.
- Painted colors, as distance in OKLab from the unchanged neighbor: changed words 0.213 and changed
  cells 0.211 on the original side in the dark theme, 0.184 and 0.184 in the light one.
- The visual and release host checks exit 0; `qa/edh-stock.png` and `qa/edh-live.png` opened, the
  ordinary live editor is unchanged. The other eight older host checks and the code-highlighting
  check exit 0 on the commit before the table colors, which only a comparison loads.
- One of three release runs that day failed in "recovery switch retains source row positions": the
  page did not follow a changed settings file in time. The same build passed 17 of 17 right after.
- A document of 18,338 lines with 416 changes, `--measure`: shown after 2.3 s, against 1.0 s for the
  live editor alone; scrolling 15.5 ms a frame in the median and 31.3 ms at worst; typing 262 ms a
  key, against 254 ms in the live editor alone. Milestone 18 made both faster. 5,000 lines with
  small edits everywhere: scrolling 8.5 ms in the median, 24 ms at worst.
- The webview bundle grew by 53,457 bytes (12,509 compressed) and the host bundle by 19,513
  (4,766 compressed); the worker bundle has 85,258 (16,853 compressed).

Not exercised: Windows and Linux; a comparison opened by GitLens, which the check stands in for with
ordinary `vscode.diff` tabs; a screen reader; input methods.

## Milestone 16: tables in rendered comparisons (2026-12-29)

Step 2 of [the plan](plans/2026-12-29-rendered-diff.md). Tables are compared by row, column, cell and
character, with hatched rows where the other side has more and equal heights for rows that belong
together. The behavior is in section 13 of the [design spec](DESIGN_SPEC.md), the code in
[ARCHITECTURE](ARCHITECTURE.md#comparisons).

- **The result is checked at run time.** When the lines outside the changes are not the same on both
  sides, or anything fails, the engine's changes are shown instead. 8,000 random pairs of documents:
  7,137 compared by cell, no wrong result and no fallback for a failure.
- **Reviewed** by the `invariant-reviewer` subagent, which found no way to alter a document, a cell, the
  caret or an edit. Fixed with a failing test first: matching had no limit of time or memory (two
  tables of 500 rows and 10 columns of long text took 27 s, 20,000 columns asked for 3 GB); a failure
  in it lost the engine's answer, and the fallback could change it; hatched rows stayed after their
  table was gone; two rows that traded heights were not leveled again; and a press on a hatched row
  acted on the row beside it. What is left of the 27 s is the engine's own limit of 5 s, in the worker.
- **Not changed:** the frame around selected cells also encloses hatched rows between them. What is
  copied holds the selected cells only.
- **A test window without the focus** sent Undo to the chat input that VS Code opens at first start.
  The comparison check starts without that panel now, and emulates the focus when it has none.

- **Typing in a long table is faster everywhere.** Each cell was searched for in the whole table on
  every key. In a table of 2,000 rows a key took 1.1 s in the ordinary live editor; it takes 0.2 s now.

### Verification

macOS, VS Code 1.150, Node.js 24, on the final code unless stated. The screen was locked, so the test
windows had no focus; the comparison and rendering checks emulated it.

- `npm test`: exit 0, 140 of 140 and both bundle checks. `npm run test:agent`: 50 of 50.
- `node scripts/edh-diff-check.mjs`: 21 of 21 sections in the default theme. The sections `swap`,
  `tables`, `rows` and `wrap` also in `Default Light Modern` and `Default High Contrast`; the
  screenshots of the tables were opened in all three.
- The visual, structure-control, editor-state, editing-surface, find and rendering host checks exit 0;
  `qa/edh-stock.png` and `qa/edh-live.png` opened, the ordinary live editor is unchanged. The toggle,
  save-and-typing, wikilink and code-highlighting checks exit 0 on the commit before the faster lookup.
- The release check passed 17 of 17 in three of four runs. The other one failed in "recovery switch
  retains source row positions", the step that was intermittent in milestone 15.
- Painted colors, as distance in OKLab, original and modified side: changed characters from their cell
  0.177 and 0.170 in the dark theme, 0.112 and 0.073 in the light one; a changed word from its line
  0.154 and 0.148, and 0.081 and 0.052.
- `--measure`: a table of 2,000 rows with 1,000 changed is shown after 2.3 s, scrolls at 8.3 ms a frame in the
  median and 18 ms at worst, and takes 267 ms a key in a cell, against 200 ms in the live editor alone.
  The long documents of milestone 15 measure as they did.

Not exercised: Windows and Linux; a window with the real focus on the final code; a screen reader;
input methods.

## Milestone 17: bringing changes over in rendered comparisons (2026-12-29)

Step 3 of [the plan](plans/2026-12-29-rendered-diff.md). Arrows between the two sides put the original's
text back: for a change, or for what is selected of it. The behavior is in section 13 of the
[design spec](DESIGN_SPEC.md), the code in [ARCHITECTURE](ARCHITECTURE.md#comparisons).

- **Tables have rules of their own.** Applied by character like text, the changes of one selected cell
  put the text of a removed column into the cell beside it, and left an added column's empty cells.
  Now cells come over as cells, and rows and columns only as a whole.
- **Reviewed** by the `invariant-reviewer` subagent. Fixed with a failing test first: after a short turn
  of the wheel the arrows stood beside other changes than their own; a drag between text and a table
  brought over cells that were not shown as selected; one cell brought back could move the others of
  its row, or join two of them; a returning column could leave a table without its dashes; cells
  written as `||` did not count as selected; and closing a comparison closed a rendered one of the same
  file with another original. 240,000 random tables, written in five styles, show no text in a wrong
  column or row.
- **Two older defects fixed.** The line with the caret lost the color of its change while text or table
  cells were selected. And in the ordinary live editor, a selection dragged from a table into the text
  below collapsed to the start of the text when the mouse moved on.
- **Tried with the Claude Code extension** 2.1.346 in an isolated window, with proposals opened through
  its own channel. Its tab stays in place, and accept and reject work there after going back to it. Edits
  and arrows in the rendered tab reach the proposal. Closing the rendered tab answers nothing, and it
  closes with the proposal. A save counts as an answer only while the extension's own tab is in
  front, so saving in the rendered tab does not accept.

### Verification

macOS, VS Code 1.150, Node.js 24. The test windows had no focus; the checks emulated it. The last commit
that changes code decides which arrows are measured. What ran on it, and what on the commit before:

- On it: `npm test` parts, 163 of 163 unit tests and both bundle checks; all 23 sections of
  `node scripts/edh-diff-check.mjs` in the default theme; `--measure`.
- On the commit before: the visual, structure-control, toggle, save-and-typing, editing-surface,
  editor-state, find, wikilink, table-deletion, rendering (25 of 25) and release (17 of 17) host checks,
  all exit 0; the sections `swap`, `tables`, `rows`, `wrap`, `arrows` and `bring` in
  `Default Light Modern` and `Default High Contrast`; `npm run test:agent`, 50 of 50.
- Screenshots of the arrows opened in all three themes, and `qa/edh-stock.png` and `qa/edh-live.png`.
- Taking out one fix at a time, the checks for arrows after scrolling, for the shown selection and for the
  selection that stays each fail.
- `--measure`: a table of 2,000 rows with 1,000 changed is shown after 2.5 s and takes 268 ms a key in a
  cell, against 198 ms in the live editor alone. Measuring the arrow of every changed row had made that
  1,006 ms. The long documents of milestone 15 measure as they did.
- Once, `edh-diff-check.mjs` timed out waiting for the stock diff's colors, before anything of the
  extension was open. It did not happen again in the runs after it.

Not exercised: Windows and Linux windows; a window with the real focus; GitLens itself; a screen reader;
input methods.

## Milestone 18: typing in long documents with lists and tables (2026-12-29)

Every edit classifies the lists, the document index (headings, footnotes, numbers) and the list
markers of the whole document. For each syntax node, and for each marker, all three looked at
every table, so the work grew with nodes times tables. The table parser returns tables in
document order and never overlapping, so one table can be the answer, and a binary search finds
it: `markdownRangeContained` and `protectedMarker` in `src/editor/markdown/markdownSyntax.ts`. The
lists and markers no longer enter blocks that hold only inline text, a list item finds its parent
in a map instead of a search through all items, and node objects are made only where a node is
looked into. A link by reference, `[text][label]`, had the same fault: looking for its definition
compared every node with every table before it looked at the node's name. No rule changed.

Lists are still classified over the whole document. Doing it only around an edit was left out:
in a CPU profile of the result the lists and the index take about 8 of 30 ms a key, so it could
not reach the target by itself, and it would need its own proof of equal results.

### Verification

Typing, in a real window on macOS with VS Code 1.150: 60 letters into a paragraph, each timed in
the page from the dispatch to the end of the layout measurement. The document repeats a heading,
a paragraph with strong text, code and a link, a list of two items and a table of one row.

| Document | Before, median of each run | After, median of each run |
| --- | --- | --- |
| 18,338 lines, 1,667 lists and tables | 259.9 and 263.0 ms (95%: 707 and 737) | 30.5, 30.8 and 29.8 ms (95%: 37, 39 and 37) |
| The same with one numbered list and one link by reference | 381.3 ms (95%: 833), one run | 58.1 ms (95%: 81), one run |
| 100,002 lines, 9,091 lists and tables | not measured | 169.5 ms (95%: 185), one run |

The builds ran alternately, without a profiler, before milestone 15 was merged in; the third run
and the second row include the change to reference links. In plain Node, on 18,337 lines of such
blocks, the index went from 116 to 4 ms and the lists from 204 to 4 ms, and both now grow in
proportion to the length. With milestones 15 to 17, 19 and 20 merged in,
`node scripts/edh-diff-check.mjs --only=measure --measure` gives 34.6 ms a key in the live editor
alone and 37.9 ms in a comparison, against the 254 and 262 ms of milestone 15.

- Red first: `src/test/markdownClassificationWork.test.ts` counts how often a table's position is
  read. The old code failed it for the index, the markers and the reference link, for example
  84,550 reads for 1,151 nodes and 50 tables. It also compares both lookups with looking at every
  range.
- Same results: lists, index and markers of the old and the new build were compared on every
  fixture, on the generated document and on 91,000 distinct documents shuffled from lines of
  the fixtures, with the plain parser and the editor's language, at two tab sizes; links and the
  whole preview and presentation as well, except the two whole projections on the documents over
  200,000 characters. No difference.
- With milestones 15 to 17, 19 and 20 merged in: `npm test` exit 0, 222 of 222 and both bundle
  checks; `npm run test:agent` 50 of 50. In a real window, exit 0 each: the visual check with both
  screenshots opened, the structure-control, toggle, save-and-typing, editing-surface,
  editor-state (12 sections), find (22) and wikilink (18) checks, the comparisons (39 sections,
  default theme), the rendering check (25 of 25) and the whole-surface release check (17 of 17).
- The preview-only run failed three of its 15 checks there, and the same three on `main` without
  this change. The first counted inline code on the whole page, where the hidden sample that
  measures rows (milestone 20) has the same class, and stopped with its own document loaded; the
  two after it looked for text that document does not have. The check now counts in the document's
  text. On the commit with that correction, which changes no code of the extension: 15 of 15, and
  exit 1 on the console warning of Q10 only; `npm run test:agent` 50 of 50.
- In a window without the focus the first of these checks fails for another reason, as source at
  the caret shows only with it. The preview-only run does not emulate the focus.

An independent review of the change found no input that alters a result. It found that no test
gave the marker lookup more than one table, and the reference link; both are in this milestone.

Not exercised: the code-highlighting host check; the comparisons in the light and high contrast
themes on the merged tree; Windows and Linux outside GitHub's checks; typing at 100,000 lines on
the old build.

## Milestone 19: inline view and unchanged regions in rendered comparisons (2026-12-29)

Step 4 of [the plan](plans/2026-12-29-rendered-diff.md), decision A44. A rendered comparison has the stock
diff's inline view, also by itself in a narrow window, and leaves out unchanged regions, by the same
settings. The behavior is in section 13 of the [design spec](DESIGN_SPEC.md), the code in
[ARCHITECTURE](ARCHITECTURE.md#comparisons).

- **A defect of milestone 15 fixed.** With the caret at the start of a line below a hatched gap, Backspace joined
  the wrong lines: the browser deletes in ordinary text, and it joined what it found beyond the gap.
  Undo brought the text back. Beside a bar it would have deleted every hidden line. Lines are now joined
  by the text, and a typed edit that reaches over hidden lines nobody selected is refused.
- **Keys at a bar were measured in the stock diff:** they pass over it. The rows a table leaves out are passed
  over the same way.
- **A large table stays quick to type in.** The inline view rebuilt all old rows on every key. It keeps those that did
  not change: in a table of 2,000 rows with 1,000 changed ones, a key takes about 50 ms (median) instead of 628. The
  slowest of twelve keys still takes about 800 ms.

### Review (2026-12-29)

The read-only reviewer found no way to corrupt a document. Fixed, each with a test that failed first:

- The inline view threw, or paired lines that differ, when only one side has a table with several changes in it.
- Only the main caret left hidden lines. Now every caret and both ends of a selection do.
- A `[toc]` line that was added or removed had nothing to color, and in the inline view a removed one was invisible.

### Verification

macOS, VS Code 1.150, Node.js 24. The test windows had no focus; the checks emulated it. The commits after the
last one that changes code change only the check script and documents.

- `npm test` parts: 212 of 212 unit tests and both bundle checks. `npm run test:agent`, 50 of 50.
- All 35 sections of `node scripts/edh-diff-check.mjs` in the default theme. The sections for the inline view, unchanged
  regions, tables, rows, arrows and the narrow window also in `Default Light Modern` and `Default High Contrast`.
- The visual, structure-control, toggle, save-and-typing, editing-surface, editor-state, find, wikilink,
  table-deletion, rendering and release host checks, all exit 0.
- Screenshots opened: unchanged regions side by side, inline, in a table and opened, in the dark theme; a table inline
  in the light theme; regions in high contrast; `qa/edh-stock.png` and `qa/edh-live.png`.
- `--measure`: a table of 2,000 rows with 1,000 changed is shown after 2.9 s, inline after 6.0 s, and takes 267 ms a
  key side by side, 47 ms inline (slowest 757 ms), against 209 ms in the live editor alone. A document of
  18,000 lines with 416 changes is shown after 2.7 s; a key takes 271 ms there, against 260 ms in the live editor
  alone, and scrolling 17 ms a frame.
- Once, in high contrast, an arrow in the inline view did nothing when it was clicked with rows and text selected.
  The same step then passed 52 times in a row, so the cause is not known. The check now reports what lay under the
  pointer.

Not exercised: Windows and Linux windows; a window with the real focus; GitLens itself; a screen reader;
input methods. In the inline view, old rows of a table cannot be selected or copied.

## Milestone 20: comparisons open rendered by themselves (2026-12-29)

Step 5, the last one of [the plan](plans/2026-12-29-rendered-diff.md), decision A45. A stock comparison of two
Markdown files is shown rendered as soon as it is in front, unless `diff.openAutomatically` is off. The
behavior is in section 13 of the [design spec](DESIGN_SPEC.md), the code in
[ARCHITECTURE](ARCHITECTURE.md#comparisons).

- **The keyboard stays where it was.** Replacing the tab took it away from a comparison a command had opened, or
  out of the list of Source Control, depending on one option of `vscode.openWith`. No API tells which of
  the two has it. A dry run of the built-in `diffEditor.switchSide` answers only when a diff has it.
- **Tried with GitLens** 19.7.0 in an isolated window: its commands to compare with a branch and with the
  previous revision open rendered, with its title, and the eye button shows the raw one.
- **What shows meanwhile,** for a short file: the stock diff for 45 ms, two frames of it with colors, then an empty
  pane while the page loads, and the rendered changes 508 ms after the request (medians of nine; at worst
  656 ms).
- **The extension starts with every window.** Loading it takes 20 ms.

### Review (2026-12-29)

The read-only reviewer found no way to lose or change text. Fixed, most with a check in the window:

- With unsaved changes, a click in a list moved the keyboard into the file, and an unrelated editor could have been
  turned into the comparison.
- The focus in any other diff counted as the focus in this one.
- A comparison of `git difftool` lost the tab git waits for. It keeps it now.
- The remembered originals of open comparisons could be dropped after 50 others.
- One read raw while the setting was off could have changed while someone typed in it, one of a file rendered in
  another group was taken from there, and the eye button pressed during a swap undid it.

### Shading, compared pixel by pixel (2026-12-29)

Enlarged pictures beside the stock diff showed what every check had passed: the red and green had gaps between rows,
because the background of inline text is as high as its letters (14 px) and the stock editor fills the row
(18 px). The block for a changed line break was as high as the row and stood out beside it. Corrected:

- Every fill is as high as its row, in text and in table cells, also for find matches and occurrences in the
  ordinary live editor. A change that wraps is colored to the edge.
- Colors are exact. A gradient of one color, used before, is drawn with a grain. A change of whole lines still
  differs by 2 of 255 levels, because the stock diff paints the line over the words.
- The signs, the arrow, the thin bar for missing text, the columns of numbers, the scrollbars, and in high contrast one
  frame per row look like the stock ones. Two marks beside the scrollbar stood too low or were too long.
- The right pane has the pixel its divider took from it, and the thin line beside each scrollbar has the strength it has in stock.
- The word at the caret has the theme's color for it, not that of selected text, in the ordinary live editor too.

- The line with the caret has the frame or fill of the stock editor (A46), and the scrollbar the mark of the caret.
- The red and green marks have the stock heights to the device pixel. The scrollbar beside the marks reacts to the pointer
  and to a press as in stock.

Two sections compare pictures of both diffs: `pixels:` and, with the pointer, a held slider and selected text,
`pixel states:`. At first 21,371 pixels of fills and 117,560 of letters and edges differed on the left side alone. Now no pixel
of a fill does, side by side and inline, in the dark and the light theme; in high contrast 32 on each side, 64 of 4 million, from empty frames only
stock draws. No line of differing pixels is a stripe either.

Differences that are left:

- A change of whole lines is 2 of 255 levels brighter (above).
- The stock editor marks the words like the one at the caret in the middle of its scrollbar, over the whole
  document. The live editor has no such marks, and none for matches of Find.
- The box of a changed word, or of a word like the one at the caret, can be up to one device pixel narrower, and a selected row that goes on in the next one can end
  one pixel earlier. The stock editor measures by the width of the pane, with its fraction.
- Inline, the red marks of old lines that wrap are as high as the lines. Stock counts each as one row.
- In high contrast the held slider of the stock editor vanishes. It stays here. The dashes of a frame can start elsewhere, letters that touch one are blended with it in stock and not here, stock frames
  the start of a line whose line break changed, and inline it moves old lines by the width of their frame.
- Inline, a table whose columns changed is two tables, the old above the new. Where they touch, both borders show. Stock has no tables to compare with.
- `##` headings are red in the stock light theme and black here, a color of the ordinary live editor.

Found on the way, older, and corrected in the ordinary live editor too:

- **Selected text could not be read in the high contrast themes**: white on white in text, and in selected table cells
  black on nearly black. Now it has the theme's color for it, and cells keep theirs.
- Letters moved by a fraction of a pixel when text was selected.
- **Rules for highlights slowed every key in a large table.** In one of 2,000 rows, before this milestone's shading and now: a
  comparison shows after 3.2 and 2.0 s, inline 6.3 and 2.7 s; a key in a cell takes 286 and 180 ms, in the ordinary live editor
  alone 214 and 145 ms. The first pass of a fast scroll takes 12 ms a frame instead of 8.4; later ones are the same.

### Verification

macOS, VS Code 1.150, Node.js 24. The test windows had no focus; the checks emulated it. On the last commit that
changes code:

- `npm test`: 221 of 221 unit tests and both bundle checks. `npm run test:agent`, 50 of 50.
- All 39 sections of `node scripts/edh-diff-check.mjs` in the default theme, and those about looks in a light and a
  high-contrast theme.
- The occurrence check, the four selection checks, and the pixels of a selection, also at a display scale of 1.5.
- The visual, toggle, save-and-typing, editor-state, editing-surface, structure-control, find, wikilink,
  table-deletion, rendering and release host checks, all exit 0.

Not exercised: `code --wait --diff`, which can stop waiting early; Windows and Linux windows; a window with the
real focus; a screen reader; input methods; the fading of a scrollbar when the pointer leaves the tab.

## Milestone 21: the preview an edit keeps (2026-12-30)

A numbered list, a footnote or a contents list anywhere in a document made each key project the
preview of the whole document again. A list's numbers depend only on its own block, so they need no
such thing. Contents lists and footnotes keep their parts now and read their headings, numbers
and targets again from the document index. The whole document is projected again only when a
footnote definition is added, removed or moved, or a link definition is changed in any way.

The way that keeps untouched blocks had faults of its own, which documents with numbered lists had
been shielded from. They are corrected in `markdownChangedWindows` and in the preview field:

- A code fence indented by one to three spaces lost the preview of its further rows when the row above
  it was deleted.
- A row that entered or left a table, because a row beside it changed, kept its old preview.
- A row of spaces in a quote, which is an empty code block, lost its preview at any edit elsewhere.

**Text typed after a code fence on the last line was lost.** When the last line of a document opened
a fence, the preview pointed one position past the end. Mapping it through the next edit threw, so
the typed text stood on the screen and reached neither the editor's document nor the file. Any edit
anywhere in such a document did it.

### Verification

Typing on macOS with VS Code 1.150: 60 letters into a paragraph far below the top of 18,338 lines,
the document of milestone 18 with one such construct at its top. Two runs of each build, alternately.

| At the top of the document | Before, median | After, median |
| --- | --- | --- |
| Nothing more | 34.6 and 31.2 ms | 30.9 and 32.2 ms |
| A numbered list | 57.4 and 59.0 ms | 31.9 and 33.1 ms |
| A footnote | 66.1 and 67.0 ms | 38.3 and 36.5 ms |
| A contents list | 61.2 and 61.8 ms | 32.6 and 32.6 ms |
| A numbered list and a link by reference | 60.0 and 63.2 ms | 32.0 and 34.9 ms |

- Red first: `src/test/markdownPreviewUpdates.test.ts` counts the nodes one letter projects again, and
  `src/test/markdownConstructs.test.ts` edits documents that end in a fence. Each part of the change
  removed in turn makes one of them fail.
- Same result: the kept preview equals a whole projection of the same syntax tree after 1.2 million
  random edits of documents mixed from such constructs and lines of the fixtures; the test repeats
  2,400 of them. The text styles, which share the changed windows, equal it after 192,000.
- In a real window, two letters typed after a last-line fence: in the file with this change, and only
  on the screen, with two exceptions, before it.
- `npm test` exit 0 with both bundle checks; `npm run test:agent`, `npm run check:docs` and
  `npm run check:privacy` exit 0. In a real window, exit 0 each: the visual check with both
  screenshots opened, rendering (25 of 25), release (17 of 17), structure controls, comparisons (39
  sections, default theme), editor state (12), editing surface (7), toggle, save and typing, find (22)
  and wikilinks (18). The preview-only run: 15 of 15, exit 1 on the console warning of Q10.

Not exercised: the code-highlighting check; Windows and Linux windows; input methods beyond the
composition sections of those checks.

## Milestone 22: keys at foldable list items, and links without a label (2026-12-30)

Found when three groups of checks that no gate runs were run while the documents were compared with
the code. All of it is older than milestone 21.

**Keys before the marker of a list item did nothing** when the item had more than one line. Left, word
left, both with Shift, Backspace, word Backspace and, on macOS, Backspace to the start of the line stood
still, for bullets, numbers and tasks, nested and quoted ones too. The control that folds the item is
an element that cannot be edited, and the browser, which carries out these keys, neither moves nor
deletes past it. The editor carries them out at that position now, in `stepBesideListControl`
(`src/editor/markdown/markdownListEditing.ts`), with the results the browser gives on macOS at an item
without the control. Directly below a table, Left goes to the end of its last cell. Left and Shift+Left
were tried at the start of 23 other constructs, and none had the fault.

**At a collapsed item, hidden text could be lost** (A48). Its row ends in dots, which cannot be edited
either:

- Delete at the end of the row, and word Backspace after the dots, removed every hidden row, with only
  the missing dots to show for it. A deletion there opens the item now and removes nothing; the next
  one deletes as usual. A filter in `src/editor/markdown/markdownListStructure.ts` holds any other key to
  the same rule. A selection over hidden rows still deletes them.
- Text typed after the dots, where End and a click beside them put the caret, went into the last hidden
  row and stayed out of sight. It opens the item now, as does joining the row below to a hidden one.
- The arrows did not pass the dots in either direction.

**An image or a link without a label could not be seen at rest** (A47): `![](a.png)`, `[](address)`,
`[[note|]]`, and the same with a label of spaces. They show their source now, in table cells as well.

**Two checks failed on macOS through faults of their own.** One copied a cell with Ctrl instead of Cmd.
The other sent Shift+wheel as other systems do, where macOS sends a sideways wheel. Both pass on the
build without this change as well.

### Verification

- Red first, in a real window: before the change all 33 key presses of "backward keys pass the control
  that folds an item" did nothing, and a probe of the keys at a collapsed item showed the lost rows, the
  text out of sight and the arrows that stood still. The second new check of the rendering suite covers
  those. In `src/test/markdownLivePreview.test.ts` the labels failed first.
- `npm test`, `npm run test:agent`, `npm run check:docs` and `npm run check:privacy`: exit 0.
- In a real window on macOS, exit 0 each: the visual check with both screenshots opened, rendering (27 of
  27), release (17 of 17), structure controls, comparisons (default theme), editor state, editing surface,
  toggle, save and typing, and wikilinks (18). Outside the gates: lists 12 of 12, properties 5 of 5,
  interaction bugs 23 of 23 and the preview-only run 15 of 15, the last two with exit 1 on the console
  warning of Q10, which the build without this change gives as well.
- Two suites failed once and passed when repeated. The preview-only run failed three checks that need
  the focus, then passed; that the window had lost the focus was not shown. Find failed one section, the
  table guard with several cursors, in one of six runs; see known gaps.
- The code-highlighting check: exit 0.
- A review by the `invariant-reviewer` subagent found the caret left among hidden rows after Backspace,
  the keys missing in files without write permission, and an item whose hidden part ends in a table.
  All three are corrected; the first and the last have tests.

Not exercised: Windows and Linux windows, where word left before an item without a control may lead
elsewhere; a file without write permission in a window.

## Milestone 23: working from several computers (2026-12-30)

Decision A49. Until now one computer was assumed: only a document said to fetch, and nothing noticed
work that never left the computer it was made on.

- `scripts/sync.mjs`, as `npm run sync`: fetches, moves the checkout and the main checkout forward
  where nothing can be lost, and names what needs judgment: commits on both sides, uncommitted
  changes in the way, unmerged branches on the remote with the files they change, and work that is on
  this computer only. As `npm run sync:check` it exits 1 while work is not on the remote.
- In Claude Code the SessionStart hook runs the first before it shows the latest journal, so a journal
  written on another computer is seen. The Stop hook asks for a commit and a push of what the session
  did, in every checkout it worked in, also one it only named by path. Its privacy and documentation
  checks cover the same checkouts now.
- The latest open journal is found by the date in its header. After a clone or an update the file
  times, used before, say nothing.
- A branch from before the history rewrite (A25) shares no commit with `main`. It is recognized and
  never offered for pushing.
- [ENGINEERING](ENGINEERING.md#branches-and-parallel-work) has the procedure, what computers do not
  share, and how to set up a new one. The workflow on GitHub needed no change.
- GitHub deletes merged branches and refuses force pushes on every branch (A50). Both were read back
  from GitHub after they were set; a refused force push was not tried.

### Verification

- `npm run test:agent`: 75 of 75. The 25 new cases use real repositories: a remote, two clones and
  worktrees. Eight guards were taken out one at a time in a copy, and each time a case failed.
- `npm test`, `npm run check:docs` and `npm run check:privacy`: exit 0. The privacy check covered paths
  only, because the list of private names was not on the computer it ran on.
- `npm run sync`, `npm run sync:check` and both hooks by hand in a worktree of this repository.
- The three bundles are byte for byte those of a fresh build of `origin/main`. The host checks were
  not repeated for that reason.

Not exercised: the changed hooks in a live session, and the commands on Windows and Linux outside the
tests that GitHub runs.

## Milestone 24: note titles, dates, links in cells and new notes (2026-12-30)

Decisions A51, A52 and A53. The spec has the contract in sections 6 and 14, the README the use.

- One controller (`src/editor/suggest/`) serves the text and table cells, because CodeMirror's list
  cannot work in a cell. The `[[` list moved to it first, without a change in behavior.
- After `[[` the title templates stand above the caret and the notes below it. The host writes the
  titles from the settings. Templates have shortcuts, and an entry in the Explorer's menu.
- After `@`, dates in words; a picker; commands for a selection, the current date and time, and daily
  notes. The parser is `chrono-node` 2.10.3, English only. Corrected around it: phrases about weeks,
  months, quarters and their edges, weekdays, steps of months, and days across a change of the clocks.
- Links in cells open on a plain click, are dimmed when their note is missing, and `\|` separates an
  alias there. Following a link to a missing note creates the note, after a search of the disk.
- Size: the page's script grew from 1.94 MB to 2.18 MB and the host's from 0.96 MB to 1.11 MB; about
  0.1 MB of each is the parser.

### Review (2026-12-30)

Two reviews of the branch, of the page and of the host, before the merge. Each finding was checked in
the code. The confirmed ones are fixed, with a unit test that failed before or a case in the host check, but for
three named below. The weightier ones:

- A date from the picker could be written into another row, when a row was added from outside while the
  picker was open. The way back to a cell now holds only while its table is unchanged.
- A table with more than 2,000 different wikilinks made the page ask about them without end.
- A bare weekday meant today before noon and a week later after it, and "friday last week" the future.
- "In 5 days" was off by an hour, or near midnight by a day, across a change of the clocks.
- `{{number:00}}` gave a number in use once numbers had outgrown the width.
- A note could be created although one of its name existed where the listing was out of date or hid it.

Left as they are: from a Sunday "next friday" is the same day as "this friday", and "next sunday" is not the first
day of "next week", as the parser reads them; on a virtual file system a note is checked for and then written in two
steps; and a folder that is a symbolic link is judged by its path only.

A defect older than this branch came up in the checks: when a second note was opened and closed at once, VS
Code reported nothing for the first, and the host refused its links and task commands until another tab was
shown. The host now looks up the active editor whenever one is left or closed.

### Verification

On macOS with VS Code 1.150, on the finished tree:

- `npm test`: 299 unit tests pass, 76 more than before, and both bundle checks.
- The new `scripts/edh-titles-dates-check.mjs`: 65 of 65 cases, almost every one in the text and in a cell. Its first run as a whole
  failed 7: the check ran "Close All Editor Groups" for "Close Editor", which led to the defect above.
- `scripts/edh-wikilink-check.mjs`: 18 of 18. The section for a missing note states the new rule.
- `scripts/edh-diff-check.mjs`: 40 of 40, one section new. It failed twice in full runs, because the new section took over a
  comparison and focused a cell without a click; it was corrected and passes whole and alone.
- The visual, structure-control, toggle, save-and-typing, editing-surface, editor-state, find, rendering (27 of 27), whole-surface release
  (17 of 17) and code-highlighting checks pass. `qa/edh-stock.png` and `qa/edh-live.png` were compared.
- `npm run test:agent`: 75 of 75. `npm run check:docs` and `npm run check:privacy`: no problems.
- Screenshots opened: both lists in text and cells, at both edges of the window, in light, dark and both
  high-contrast themes beside the stock suggest widget; the picker; a dimmed and a hovered link in a
  cell; the Explorer's menu and name box. In high contrast the lists had a thinner border than the stock
  widget and a shadow it lacks; both corrected.

Not exercised: a real input method or screen reader, Windows, a remote or virtual folder, and a very
large folder of notes. Composition was tested through the browser's own test interface only.

## Milestone 25: Home and End (2026-12-30)

Decision A54. macOS binds Home and End to scrolling the document, and the editor handled them only in list items and with
several cursors. In a table cell and in ordinary text they left the caret where it was and scrolled to the start or the end.

- In a cell and in text they go to the edge of the visible row, and extend a selection with Shift. With whole cells selected
  they go along the row. Shift+Home after Shift+End turns the selection around where it started, as in the stock editor.
- The check of these keys passed all along: a simulated key brings no system command unless it is given one. It now sends the
  commands macOS does.
- That check, `--keyboard-navigation-only`, was in no gate. Its steps for wrapped cells had failed unnoticed since cells render
  their text, because it read the text before the focus replaced it. It is corrected and runs with `npm run test:host`.

### Verification

On macOS with VS Code 1.150:

- `npm test`: 299 unit tests pass, and both bundle checks.
- The key check failed before the change and passes after it: eight steps in cells, with none of them scrolling, and twenty-six in
  a heading, a list item, an indented and a wrapped line.
- The visual, find, comparison (40 of 40), rendering and whole-surface release checks pass.
- `--arrow-navigation-only`, which is in no gate, stops while it prepares a cell with four rows. It does so on `main` without this
  change as well.

Not exercised: Windows and Linux, where the keys worked before through the browser.

## Milestone 26: plain dates, notes for times, narrower lists, settings in sections (2026-12-30)

Decision A55. The spec has the contract in section 14, the README the use.

- A date after the trigger is plain text unless `dates.link` is on. That default was on in milestone 24.
- With links on, `@now` linked to the note of its day, so a time could not have a note of its own. It now
  links to one, named after the new `dates.timeNoteFormat`; the new `dates.timeNote` can set it back.
- The lists after `@` and `[[` were 430 pixels wide with their details at the far edge. They are as wide as their
  rows, at most 40 characters for notes and 46 for dates and titles, in two columns with a gap of three
  characters. What a row writes is in the color of links.
- The settings stand in six sections, in the order they are used, and their descriptions show what a value
  writes. No setting was renamed. The two new ones are the only additions.
- A defect found by the checks, older than this milestone: when a change from outside brought back a text that an
  Undo was known for, the text took the keyboard from an open date picker or find box, and moved the caret. Neither happens now.
- Spaces that vanish at the ends of lines on save were traced to VS Code's Format on Save with Prettier, which
  runs for custom editors too. The editor itself removes none. The README says how to keep them.

### Verification

On macOS with VS Code 1.150, on the finished tree with milestone 25 merged in:

- `npm test`: 305 unit tests pass, and both bundle checks. A new test compares the settings in the manifest with the
  defaults in the code and with the table in the README.
- `scripts/edh-titles-dates-check.mjs`: 74 of 74 cases. An earlier run as a whole failed one, which led to the defect above;
  the case written for it failed before the correction.
- `scripts/edh-wikilink-check.mjs`: 18 of 18. The comparison, visual, structure-control, toggle, save-and-typing, editing-surface,
  editor-state, find, rendering (27 of 27), whole-surface release (17 of 17) and properties (5 of 5) checks pass.
- `npm run test:agent`, `npm run check:docs` and `npm run check:privacy`: no problems.
- Measured at a font of 14 pixels: the lists are 294 to 353 pixels wide, with a gap of 25. The blue text has a contrast of at least
  5.1 with its row in the dark, light and both high-contrast themes, on the chosen row and on the others.
- Screenshots opened: the three lists in the text and in a cell, with short and long names and with a long date format; the
  light and high-contrast themes; the settings page; `qa/edh-stock.png` beside `qa/edh-live.png`.
- A review of the difference found that a long date was cut off in the narrower list, that the caret still moved under an open
  picker, and that a picker format with a time named another note than `@now`. All three are corrected, each with a test.

Not exercised: Windows and Linux in a real window, a screen reader, and a font with letters of different widths.

## Milestone 27: choosing what to compare with (2026-12-30)

Decision A56. A comparison could only be opened from elsewhere: Source Control, whose button shows only while Git sees a change, or
another extension. Every Markdown file now has a compare button in its title bar at all times, in the live editor, the text editor, a
rendered comparison and a stock diff. It opens one list, which the README describes.

- The rows and their order are in `src/shared/comparisonChoices.ts`. The host fills them from VS Code's list of saves, the API of its
  Git extension and the file on disk (`src/host/compareWith.ts`, `src/host/savedVersions.ts`, `src/host/gitVersions.ts`).
- A comparison opens in a tab of its own; one that is open changes in place.
- VS Code has no API for the saves it keeps, so its folder is read, as VS Code reads it itself: it writes the listing in that folder only
  every five minutes, and the newest saves are not in it until then. The rule for the name of a file's folder agreed with all 115 folders of
  a real history on VS Code 1.150. When a later version changes the form, the saves are missing from the list, nothing else.
- Comparisons opened from the Timeline are shown rendered as well.
- Git leaves out the date of a repository's first commit, so a branch or tag that stands on it shows no age.
- Without a remote Git names no origin for a branch. The start of the branch is then where it left `main` or `master`.

### Verification

On macOS with VS Code 1.150:

- `npm test`: 316 unit tests pass, and both bundle checks. `npm run test:agent`, `npm run check:docs` and `npm run check:privacy`: no
  problems.
- The comparison check passes, 41 of 41 sections. The new one opens the list from the text editor, the live editor, a rendered comparison
  and a stock diff, and passes in a light and a high-contrast theme as well.
- The visual, key, toggle, state (12 of 12), structure, save, editing surface, wikilink (18 of 18), title (74 of 74), find (22 of 22),
  rendering (27 of 27) and release (17 of 17) checks pass on the finished tree, with milestone 26 merged in.
- Pictures opened: the list and a comparison with a branch in the three themes, the title bar enlarged, and `qa/edh-stock.png` beside
  `qa/edh-live.png`.

Not exercised: Windows, Linux, a remote window, where the saves are not listed, and a repository with a very long history.

## Milestone 28: spelling and grammar (2026-12-31)

Decision A57. Misspellings and grammar mistakes are underlined wherever the document holds prose, callouts, table cells and
properties among them. The corrections are the first rows of the right-click menu, and stand in a card on hover and at a
selected word. The README and section 15 of the spec describe it, ARCHITECTURE how it is built.

- The engine is `harper.js` 3.2.0 (Apache-2.0), which brings copies of `fflate` 0.8.3, `mimic-fn` 4.0.0, `p-lazy` 5.0.0 and
  `p-memoize` 7.1.1 (MIT). It runs offline in a worker thread, from `dist/proofingWorker.js` (200 KB) and `dist/harper.wasm`
  (20.3 MB, 8.4 MB compressed). The webview grew by 57 KB before it is made smaller, the host by 10 KB.
- The engine alone was not good enough. Its order of corrections put the right word first for fewer common misspellings, some of its
  rules are nearly always wrong on Markdown, and one took misspellings away from the spelling rule. `src/host/proofreader.ts` and
  `src/host/proofingRanking.ts` correct this: the right word is first for 122 of 127 common misspellings.
- The license texts of the 66 Rust libraries in the engine's file were taken from the archives the Rust registry publishes, each checked
  against its checksum. `scripts/record-markdown-bundle-impact.mjs` fails when the file names a library without a text.
- On 61,397 characters of this repository's own documents the grammar rules that are on found three things.
- The right-click menus may now be as high as the window, because the table's menu no longer fitted, and mark the chosen row by a
  border in high contrast.
- The record of bundle sizes builds the webview with the flags of the real build now, and fails when a bundled file contains a copy
  of a package whose notice is missing.

### Verification

On macOS with VS Code 1.151.1, on the finished tree:

- `npm test`: 330 unit tests pass, and both bundle checks. `npm run test:agent` (75), `npm run check:docs` and `npm run check:privacy`:
  no problems.
- The spelling and grammar check passes, 48 of 48 cases: a misspelling of its own in each of 21 constructs, underlined and corrected with
  right-click and Enter as one Undo step; keys, mouse, hover, double-click, the next issue, ignoring, the dictionary and the switches.
- A review against the invariants found one blocker and eight defects, all fixed. The blocker: a table inside an HTML block was read as
  prose, and Alt+F7 selected its hidden source. Seven are covered by a
  host case or a unit test that failed before the fix. The other two are not: the install check now compares the two new files, and an
  answer that arrives during composition waits, which was checked by reading only.
- The underline stands where the stock squiggle does, within 0.3 px in text, in a callout's title and in a table cell.
- Typing in a note of 10,000 lines, 186 keys each: a median of 25.3 ms a key to the next frame with checking on and off alike; 28.8 and
  29.7 ms at 95 percent.
- Pictures opened: the menus, the card and the underlines in the default, a light and a high-contrast theme, and the underline enlarged
  beside the stock squiggle.
- The visual, key, structure, toggle, save, editing surface, state, find, wikilink (18 of 18), title (74 of 74), comparison, rendering
  (27 of 27) and release (17 of 17) checks pass.
- The rendering check failed twice before its first step, with other programs using all of the processor: the editor had not opened. It
  passed in the runs after. The cause is not proven. Opened 17 times each in turn, `main` and this branch took 13 to 458 ms and never
  failed. The check now waits for the extension's button and for the editor, not a fixed time.

Not exercised: Windows, Linux, a remote window, a screen reader, and a real input method.

## Milestone 29: the structure of tables (2027-01-02)

Decision A58. Rows and columns are moved by dragging their handle, with keys and from the menu. A column is aligned left, center or
right, and the rows are sorted by it once. Rows are duplicated, and copied rows inserted. `Tab` in the last cell adds a row, and
`Enter` after a typed header row makes a table. The README describes it, ARCHITECTURE how it is built.

- What is written is decided by functions without an editor (`src/shared/tableReorder.ts`, `src/shared/tableSort.ts`,
  `src/shared/tableCreation.ts`, `src/shared/tableStructureEdits.ts`). Every row keeps its own characters, and a move rewrites only the lines
  that change places.
- A drag shows its result: the held rows follow the pointer, the others make the room they will land in, and the document scrolls at its
  edges. Nothing is written before the button is let go. Where the system asks for less motion, nothing glides.
- Two defects that were there before came to light. The handle of a column was outside the window, out of reach, for a table that begins on
  the first line of a document; and a row added to a table in a list item was written without the indentation, which puts
  it outside the item.

### Verification

On macOS, on the finished tree:

- `npm test`: 354 unit tests pass, and both bundle checks. `npm run test:agent` (75), `npm run check:docs` and `npm run check:privacy`:
  no problems.
- The table cases pass, 13 groups, in the default, a light and a high-contrast theme: dragging, keys, menus, sorting, copied rows, typed
  tables, settings, a table of 120 rows and changes from outside. Each step is one Undo step in VS Code. In the long table a frame of a drag
  takes 8.4 ms in the middle and 15.9 ms at worst.
- A review against the invariants found no blocker and six defects, all fixed. Five have a unit test or a host case. That nothing moves while
  text is being composed was checked by reading only.
- The comparison check moves rows beside hidden ones, side by side and inline.
- The visual check passes, also with `--device-scale` of 1.25, 1.5 and 2, and the stock and live pictures match at rest. Pictures of
  held rows and columns, menus and handles were opened. One showed the cell with the caret see-through while its row moved; that is fixed,
  and a host case fails without the fix.
- The key, structure, toggle, save, editing surface, state, find, wikilink (18 of 18), title (74 of 74), proofing (48 of 48), rendering
  (27 of 27) and release (17 of 17) checks pass.
- `npm run test:all` did not pass in one go, because the comparison check failed in two sections that wait for a changed file. The
  operating system reported changes late or not at all at the time: of three files written by a script without VS Code, two were not reported
  within 90 seconds. The unchanged `main` failed in the same two sections, twice. Once changes were reported again, 40 of 41 sections
  passed in one run, and the last one, `choose`, in three of three runs by itself. On `main` it failed in two of three, once
  for the missing report and once in a step of the script that is corrected now.
- Two checks no longer depend on a fixed time: the list in `choose` is waited for, and so is the editor at the start of the rendering check,
  which failed there once.

Not exercised: Windows, Linux, a remote window, a screen reader, a touch screen, and a real input method.

## Milestone 30: a comparison with the last save follows every save (2027-01-02)

A defect of milestone 27. The left side of a **Last Save** comparison was read again only when the operating system reported the file as
changed. On a busy computer that report comes late or never, and the old text stayed on show after a save. `SavedTextProvider` in
`src/host/savedVersions.ts` now also listens to VS Code's own event for a save. The report is still used for what other programs write.

### Verification

On macOS, on the finished tree:

- `src/test/savedVersions.test.ts` is new: a save without a report refreshes the text, a save of another file does not, and nothing is listened to
  once the comparison closes. The first failed before the fix.
- In VS Code, with the file watcher process of the test window stopped before the save: without the fix the old text stayed in three of three
  runs, until the check gave up after 15 seconds. With it the new text showed 95 ms after the save was asked for, in two of two. This was
  done with a temporary copy of the comparison check, which is not kept.
- `npm test`: 357 unit tests pass, and both bundle checks. `npm run check:docs` and `npm run check:privacy`: no problems.
- `node scripts/edh-diff-check.mjs`: all 41 sections pass in one run, `settings` and `choose` included, which failed in milestone 29.

Not exercised: Windows, Linux and a remote window. The other host checks were not run, because only this provider changed.

## Known gaps and findings

- **The underline is not the stock squiggle to the pixel** (milestone 28). It has the stock one's place, height and color, but a
  period of 5.4 px instead of 6, and rounder, thinner strokes. The stock one is a picture, which the page's policy does not allow, and
  a table cell can only have a text decoration.
- **The list of libraries compiled into the engine may not be complete** (milestone 28). `THIRD_PARTY_NOTICES.md` has the license
  texts of the 66 that `harper.wasm` names. `harper.js` brings no list, and a library that leaves no name in the file is not found.
- **The first correction is sometimes not the right word** (milestone 28): `basicly` offers `basic`, and `workd` never offers
  `worked`, because the engine does not. A misspelling that is a word itself, such as `planed`, is not found.

- **The check of arrow keys in one exact table does not run** (milestone 25): `--arrow-navigation-only` cannot make the cell with four
  rows it needs, so the steps after that are not covered. It is run by hand only, and when it broke is not known.
- **Suggestions leave three things undone** (milestone 9): `editor.autoClosingBrackets` set to
  `never` does not stop the `]]` that `[[` adds; a link chosen in the properties is written
  without the quotes Obsidian expects there; an open note other than the one being edited
  counts its tags by the text it had when first read, until it is saved. That it was saved is
  known only from the operating system's report of the change, which can come late or never
  (found by reading the code in milestone 30).
- **Two facts about Obsidian are unconfirmed** (Q12, Q13): which of several same-named notes it
  opens when none is at the root or beside the linking note, and how it shows a heading link
  at rest. The editor's order in the first case is its own (milestone 8).
- **A view state set for a note that never opens stays** until that note is next opened in the
  live editor, which then starts at that position once (milestone 8). No way to reach this was
  found; the toggle has the same pattern.
- **Find opens over the first lines.** The stock editor moves the first lines of a document
  down while its find widget is open at the top; this editor does not, so the widget covers
  the right end of the first two lines there (milestone 7).
- **A current match inside syntax that a table cell's preview hides has no mark** until the
  cell takes the caret, which shows the cell's source (milestone 7).
- **Typing is slower than the target in long documents.** The spec wants rendering to add at most
  8 ms a key at 10,000 lines and 16 ms at 100,000, in 95% of cases. The whole time a key takes was
  measured: a median of 28 ms at 100,000 mostly plain lines (milestone 7, find closed), and with a
  list and a table every eleven lines 32 ms at 18,338 lines (milestone 21) and 170 ms at 100,002
  (milestone 18).
  It now grows with the length of the document and is spread over several passes over all of it:
  the lists and the index, the list markers, the preview parts, and CodeMirror's comparison of
  decorations and table heights. Numbered lists, footnotes and contents lists no longer double it
  (milestone 21).
- **Indented code on the first line can stay code after its indentation is shortened.** Deleting two
  of the four spaces of a document's very first line keeps it a code block until a later edit parses
  it again. The Markdown parser does this with its own defaults too; no other place in a document
  was found to do it (milestone 21).
- **A replacement rewrites the whole of each cell it changes**, as an edit typed into the cell
  does: elsewhere in that cell `<br/>` becomes `<br>`, `&vert;` the numeric entity, and a
  non-breaking space a space. Replace All does this in every cell it touches. The README says
  so; whether a replacement should leave the rest of a cell byte for byte is undecided.
- **The visual check's reverse drag across a table failed once in four runs** on the final
  tree of milestone 7 and was not reproduced (the Review section above). Until it is
  explained, a failure of that check on a later change needs a second run before it is
  believed, and a second failure needs a comparison with the tree before this milestone.
- **One section of the find check failed once in six runs** (milestone 22): the one in which the guard
  takes a caret out of table source among several cursors. The guard stands down while a change from
  the host, here an Undo, is being applied, and the check does not wait for that to end. This explains the
  failure from the code; it was not reproduced on purpose.
- **Two rules of milestone 7 have no test:** a late match does not take the caret once the
  query changed or the document was edited, and the page's Undo cannot be reached from the
  find box. See known gaps in [TESTING](TESTING.md).
- **An editor that stays blank after its window was minimized is reported and not
  reproduced** (milestone 6). The debug log now records what happens when a window shows again.
- **A read-only state set for one session is not seen** (milestone 10): no extension API shows
  it, so the live editor still accepts edits there. With `files.readonlyFromPermissions` on, a
  change of a file's permissions is noticed when its tab is next activated.
- **In a read-only document that starts with a table**, leaving the table upward needs an empty
  line that cannot be added, so the caret goes below the table (milestone 10, from reading).
- **Pasted task lists lose their checkboxes** (milestone 10). Keeping them changes clipboard
  sanitization, which needs approval.
- **On older versions of VS Code an auto-save removes the space under the caret** when
  `files.trimTrailingWhitespace` is on. Measured on 1.146 on 2026-11-13, auto-save after 1000
  ms: a word and a space, then the next word about a second later, 24 times. The two words were
  joined 19 times, the second word was lost 4 times, and the text was right once. VS Code 1.150
  leaves the document alone on an auto-save while a custom editor shows it, and the space stays
  (six of six, checked on 2026-12-29 by the editor-state check). The versions between were not
  tried. The extension supports 1.101 and later; P13 records why it adds no setting of its own.
- **A console warning in the preview-only host run** (Q10). Until it is explained, that run is
  not a gate.
- **The code-highlighting check timed out on roughly one run in four on Windows** for an unknown
  reason. Against its new fixture it passed three runs of three on macOS (milestone 10); it
  becomes a gate once it has done so on Windows.
- **Quote guides, callout accents and code token precedence have no assertion** in the real
  editor (P10).
- **A01-A16 are unconfirmed reconstructions.**
- **No host check has run on Windows since milestone 8, and none on Linux.** The unit tests and the
  repository checks run on both, on GitHub.
- **No linter** (Q06).
- **Two advisories remain in the packaging tool**, both moderate, in `minimatch` under
  `@vscode/vsce`. Neither ships. No fixed release was two weeks old on 2026-12-29.
- **Most performance targets are unmeasured for the current design.** Apart from typing,
  searching and comparisons (milestones 7 and 15 to 21), the spec's large-file targets were last
  measured on version 0.1.174.
- **Manual coverage never recorded:** OS input method sessions and a screen reader.
- **`scripts/` is flat**, and some case modules are named for when they were written (P08).
- **The README screenshot is the only image.** It shows the dark theme.

## Next steps

From milestone 24: use titles and dates with a real input method and a screen reader, and on
Windows. Decide whether "next friday" on a Sunday should mean the Friday of the following week; the
parser takes the coming one.

From milestone 10: use the editor with a read-only folder once.

From milestone 9: use the suggestions in a real folder of notes, including a large one, and
watch for a list that is slow to answer. The next steps of P12, each after its own approval:
headings and blocks after `#` and `^`, and updating links on rename, which writes files. Suggesting tags while typing `#` in the text, as
Obsidian does, would reuse the tag reading; it is not yet proposed.

From milestone 8: answer Q12 and Q13 by looking in Obsidian.

From milestone 7: try find, replace and multiple cursors in daily use, and decide whether the
widget should move the first lines down as the stock one does, whether the occurrence commands
should reach into table cells, and whether a replacement should leave the rest of a cell
exactly as written. P11 lists what reuse outside VS Code would need from existing
code.

From the earlier milestones:

1. Try the corrections of milestone 6 in daily use, with the applications the paste reports
   came from. Answer Q11 once the typing delay has been tried. If the editor stays blank after
   a minimized window again, turn the `debug` setting on and keep the output channel's lines.
2. Try the text-losing auto-save of older VS Code versions again only if support for them matters.
3. Review A01-A16 in DECISIONS and correct any that misstate intent.
4. Run the code-highlighting check several times on Windows and record the result.
5. Investigate Q10, starting from the table height estimate, then make the preview-only run a
   gate.
6. Carry out P10 so the removed checks have a pixel-based replacement.
