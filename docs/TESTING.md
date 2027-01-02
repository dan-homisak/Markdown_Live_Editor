# Test plan

Updated: 2026-12-30. What is tested, by which suite, when each suite runs, and whether it passes
today. [AGENTS.md](../AGENTS.md) names the commands; this document says which ones a change
needs. Results of the last full run are in [PROGRESS](PROGRESS.md).

## Principles

- **Test at the lowest level that can show the behavior.** Logic that needs no editor goes in a
  unit test. Anything a person sees or does in the editor is proved in a real VS Code window.
- **A gate is a suite that passes, runs on every relevant change, and blocks when it fails.** A
  suite that fails today is listed below as not yet a gate, with what is wrong. It is never
  quietly skipped and never "fixed" by loosening it.
- **Fixtures are frozen and separate from working documents** (decision A21).
- **Red first.** For a defect or a defined behavior, see the test fail for the right reason
  before making it pass.
- **Evidence is what ran.** Report commands, counts and exit codes. A screenshot is evidence only
  after it has been opened and looked at.

## Tiers

| Tier | Command | Proves | Time | Gate |
| --- | --- | --- | --- | --- |
| Static | `npm run typecheck` | The code type-checks under strict TypeScript | seconds | Yes; `npm test` and every host script compile first |
| Unit | `npm test` | Pure logic: table model and edits, change validation, clipboard, links, rendering classification, lists, properties, highlighting, fixtures intact; then that the host bundle and the diff worker load without `node_modules` and survives reordered lifecycle events | about 5 s | Yes |
| Host, core | `npm run test:host` | Stock-versus-live geometry within 0.5 px, then table editing, selection, clipboard, Undo and navigation regressions in a real window; then in a second window the keys in cells and text (`--keyboard-navigation-only`) | about 1 min | Yes |
| Host, features | `npm run test:host:structure`, `npm run test:host:toggle`, `npm run test:host:sync`, `npm run test:host:surface`, `npm run test:host:state`, `npm run test:host:find`, `npm run test:host:wikilinks`, `npm run test:host:diff` | Table structure controls, and rows and columns that are dragged, moved, sorted, aligned, duplicated, inserted and typed (`--reorder-only` runs only these, in an ordinary document; moving a row beside hidden ones is in the comparison check); switching editors keeps the viewport; a save that changes no text costs no input while typing; the editing surface around the text: gutter, menus, occurrence highlight, typing resize delay, task markers, automatic paste; opening and focus, read-only documents, what is in view after a paste or Undo, font settings; find and replace; wikilinks in a workspace folder; rendered comparisons | 10 to 60 s each | Yes |
| Host, code colors | `npm run test:host:highlighting` | Code colors match the stock editor | about 30 s | **Not yet**: times out on some runs, see [Suite status](#suite-status) |
| Host, Live Preview | `npm run test:host:rendering`, `npm run test:host:release` | Marker interactions; the rendering surface: source, code, tables inside rendering, themes, links, scrolling | about 1 min each | Yes, since 2026-11-13 |
| Host, Live Preview interactions | `npm run test:host:preview` | Concealment and reveal, lists, links, properties, callouts | about 2 min | **Not yet**: every check passes, but the run reports a console warning, see [Suite status](#suite-status) |
| Repository | `npm run check:docs`, `npm run check:privacy`, `npm run test:agent` | Agent documents are consistent and name real commands and paths; nothing private would be committed; the hooks, the checkers and the synchronization with the remote work | seconds | Yes |
| Install | `./Build_and_Install` | The package builds, installs, and the installed files contain what the build produced | about 15 s | After a merge (decision A36) |
| Manual | none | OS input methods, screen readers, the look on Linux | | Not automated; say so when a change touches input, focus or accessibility |
| Performance | benchmark scripts | Typing and scrolling cost on large documents | minutes | No. These scripts last ran on version 0.1.174; for later numbers see [Known gaps](#known-gaps) |

`npm run test:all` runs every gate above except the install, in order, and stops at the first
failure. Run it before merging and before anything is released.

### On GitHub

Every push runs `.github/workflows/checks.yml` (A34) on Linux, macOS and Windows: `npm ci`,
`npm test`, `npm run check:docs`, `npm run check:privacy` and `npm run test:agent`. Two limits:

- **No host check runs there**, because they need a desktop. A green run says nothing about how
  the editor looks or behaves in VS Code.
- **The privacy check there comes too late and knows less.** The push has already published the
  files, and the list of private names stays on the machine that has it. Run it before pushing.

`main` accepts a change only when these three jobs passed (A37). The rule names the jobs, so a
renamed, added or removed job in the workflow needs the same change in the repository's ruleset;
otherwise GitHub waits for a job that never runs, and nothing can be merged.

## What a change needs

| Change | Run |
| --- | --- |
| Any TypeScript | `npm test` |
| Pure logic under `src/shared/`, parsers, planners | A failing unit test first in the matching file under `src/test/`; then `npm test` |
| The edit path, revisions, acknowledgements, Undo | `npm test`; `npm run test:host`; `npm run test:host:sync`; while iterating, `node scripts/edh-visual-check.mjs --global-undo-only` and `--editing-reliability-only` |
| Table rendering, layout, borders, gutter, line numbers | `npm run test:host` and both screenshots opened; for borders and strokes also `node scripts/edh-visual-check.mjs --device-scale=1.25`, `1.5` and `2` |
| Table editing, selection, clipboard, deletion, navigation, and what a key does to the caret | `npm run test:host`; `npm run test:host:structure` for row and column controls |
| Moving, sorting, aligning, duplicating and typing tables | A failing case first in `src/test/tableReordering.test.ts` for what is written, the sort order or where a dragged row goes; `npm run test:host:structure`, or only its cases with `node scripts/edh-structure-controls-check.mjs --reorder-only`, and the `qa/edh-reorder-*.png` screenshots opened, also with `--theme=<name>` |
| Live Preview: concealment, reveal, lists, links, properties, callouts | Unit tests for the plan or classification; `npm run test:host` because preview changes have broken tables before; `npm run test:host:rendering` and `npm run test:host:release`; then `npm run test:host:preview`, where all 15 checks must pass and the only console entry allowed is the known warning in the status below; for list or property editing also `node scripts/edh-markdown-release-check.mjs --lists-only` or `--properties-only`, which no gate runs |
| Wikilinks: which file a link names, the folder listing, dimming, where a link opens | A failing case first in `src/test/wikiLinkResolution.test.ts` for a lookup rule, or in the workspace-folder cases of `src/test/markdownLinks.test.ts` for what the host opens, lists and answers; `npm run test:host:wikilinks` and its screenshots opened; the Live Preview row above when the rendering of a link changes |
| Suggestions: the `]]` that `[[` adds, the note and tag lists, their ranking, what a choice writes, the notes the host reads | A failing case first in `src/test/inlineSuggestionEditing.test.ts` for an input rule, a context or what a choice writes in a link, in `src/test/markdownSuggestions.test.ts` for tags and properties, in `src/test/noteSuggestions.test.ts` for ranking, link text or what a note declares, or in the suggestion cases of `src/test/markdownLinks.test.ts` for what the host reads and answers; `npm run test:host:wikilinks` and its `suggest` screenshots opened beside `qa/wikilink-suggest-stock.png`; `node scripts/edh-markdown-release-check.mjs --properties-only` when property editing changes |
| Note titles, dates, links in table cells, new notes | A failing case first in `src/test/naturalDates.test.ts` or `src/test/naturalDatesClockChange.test.ts` for what a phrase names, `src/test/dateSuggestions.test.ts` for what is offered and written, `src/test/settingsManifest.test.ts` for a setting, `src/test/noteTitles.test.ts` for a template, `src/test/inlineSuggestions.test.ts` or `src/test/inlineSuggestionEditing.test.ts` for what a choice writes in a line, `src/test/newNotes.test.ts` or `src/test/noteCreation.test.ts` for where a note goes, or `src/test/markdownLinks.test.ts` for what the host creates; `npm run test:host:titles` and its `titles-` screenshots opened, those of the themes beside `qa/titles-theme-stock-*`; `node scripts/edh-diff-check.mjs --only=links` |
| Spelling and grammar: what counts as prose, corrections, the menu rows, the card, the dictionary | A failing case first in `src/test/proseBlocks.test.ts` for which text is read and where a correction lands, `src/test/proofingRanking.test.ts` for the order of corrections, `src/test/proofingService.test.ts` for what the engine marks and accepts, or `src/test/proofingMessages.test.ts` for the messages and what a selection asks for; `npm run test:host:proofing` and its `proofing-` screenshots opened beside `qa/proofing-stock-squiggle.png` |
| Selection painting | `node scripts/edh-visual-check.mjs --selection-rendering-only` (composited pixels), also with `--device-scale=1.5`; `node scripts/edh-selection-parity.mjs` and its screenshots |
| Code highlighting | `npm run test:host:highlighting`. A run that ends in "token colors timed out" is the known intermittent failure: run it again. A run that reports mismatches is a real failure |
| Switching between stock and live editors | `npm run test:host:toggle` |
| Themes, font size, zoom, narrow windows | `node scripts/edh-visual-check.mjs --theme=<name>`; `node scripts/edh-markdown-rendering-check.mjs` with `--light`, `--high-contrast`, `--zoom-one`, `--narrow` |
| Performance claims | Numbers from `scripts/benchmark-markdown-rendering.mjs` (CPU only) or the in-webview paint benchmark, with sample counts and cold or warm conditions. No claim without numbers |
| Dependencies and the bundle | `npm ci`; `npm test`; `node scripts/record-markdown-bundle-impact.mjs` |
| The occurrence highlight | `src/test/highlighting.test.ts`; `npm run test:host:surface` and its two occurrence screenshots opened; `node scripts/edh-visual-check.mjs --occurrence-highlight-only`; `npm run test:host:find`, because find paints cells with the same helpers |
| Multiple cursors, and anything that reads the selection | A failing case first in `src/test/multiCursor.test.ts` for the table source guard, the occurrence commands or how several selections are pasted; `npm run test:host:find`, whose later sections drive several cursors with real keys and the mouse; `npm run test:host`, because the guard and the clipboard are shared with tables; the selection checks in the row above when painting changes |
| Find and replace | A failing case first in `src/test/findModel.test.ts` for matching, the search domain or a replace plan, or in `src/test/findState.test.ts` for the query state and the counter; `npm run test:host:find` and its screenshots opened beside the stock widget's; for replace also `npm run test:host` and `npm run test:host:sync`, because it writes through the edit path and the table guard. Under another theme: `node scripts/edh-find-check.mjs "--theme=Default High Contrast"`. For a performance claim: `node scripts/edh-find-check.mjs --measure` |
| Rendered comparisons: the changes, their colors, the gaps, scrolling, which tabs are replaced, the choice of what to compare with, the session on the host | A failing case first in `src/test/comparisonChoices.test.ts` for the rows of the list and what is read of the saves, in `src/test/savedVersions.test.ts` for when the text on disk is read again, in `src/test/diffModel.test.ts` or `src/test/diffComputer.test.ts` for what counts as a change, `src/test/tableMatch.test.ts` and `src/test/tableDiff.test.ts` for tables, `src/test/diffRevert.test.ts` for what an arrow brings over, `src/test/selectedSource.test.ts` for what counts as selected, `src/test/comparisonField.test.ts` for what is colored, `src/test/tableLeveling.test.ts` for the height of rows, `src/test/alignment.test.ts` for the gaps, `src/test/inlineLayout.test.ts`, `src/test/inlineView.test.ts` and `src/test/wovenTables.test.ts` for the inline view, `src/test/regions.test.ts` for unchanged regions, `src/test/comparisonNavigation.test.ts`, `src/test/sourceReveal.test.ts` for the syntax a change reveals, `src/test/comparison.test.ts` for which tab may be replaced; `npm run test:host:diff` and its screenshots opened beside `qa/diff-stock.png`, also with `"--theme=Default Light Modern"` and `"--theme=Default High Contrast"`. State shared by the two editors: `src/test/editorScope.test.ts`, then `npm run test:host` |
| The line-number gutter, context menus, pointer placement beside task checkboxes, the typing resize delay | `npm run test:host:surface` |
| What Automatic paste takes, and how rich content converts | A failing case first in `src/test/clipboardPasteSource.test.ts` for the rule, in `src/test/markdownCodeContext.test.ts` for what counts as inside code, or in the paste section of `scripts/edh-editing-surface-check.mjs` for the conversion; then `npm run test:host:surface` |
| Opening and focus, read-only documents, what is in view after a paste or Undo, line height and font settings | `npm run test:host:state`; for read-only documents also a case in `src/test/readOnlyDocument.test.ts`, for page values one in `src/test/editorHtml.test.ts` |
| Settings and the manifest | `npm test`; each state exercised in the host; README updated |
| What the package contains | `npm run package`, then the package listing checked against the allowlist in `.vscodeignore` |
| A fixture | The steps in `test/fixtures/README.md` |
| Agent documentation | `npm run check:docs` and `npm run check:privacy` |
| Hooks, checkers and `scripts/sync.mjs` | `npm run test:agent`; the changed hook run by hand with sample JSON on stdin |
| Every change, once it is merged | `./Build_and_Install` (decision A36) |

## Suites

All host checks compile first when started through `npm run`, open their own VS Code window with
a temporary profile, and write screenshots and results to `qa/`, which is local and ignored.
They take the foreground while they run. A lock lets one run at a time on a computer, also when
they are started from several worktrees; the others wait and say so.

| Script | What it checks | Status |
| --- | --- | --- |
| `scripts/edh-visual-check.mjs` | Stock Monaco against the live editor in one window, with a 0.5 px gate, then named regressions over tables, clipboard, selection, Undo and navigation, 69 checks with the gate. Focused runs: `--border-only`, `--table-integrity-only`, `--table-deletion-only`, `--keyboard-navigation-only`, `--arrow-navigation-only`, `--mixed-input-only`, `--editing-reliability-only`, `--global-undo-only`, `--gutter-scroll-only`, `--selection-rendering-only`, `--selection-stroke-only`, `--selection-highlight-only`, `--selection-wrapping-only`, `--occurrence-highlight-only`, `--line-highlight-only`, `--table-line-break-scroll-only`, `--table-selection-outline-only`, `--cursor-highlight-only`, `--empty-delete-only`, `--wrapped-selection-only`, `--prose-selection-only`. `--keyboard-navigation-only` is part of the gate since 2026-12-30: until then it ran only by hand, and had failed unnoticed since cells render their text. On macOS it sends Home and End with the scrolling commands the system binds to them; without those a simulated key passes where a real one scrolls | Passes |
| `scripts/edh-code-highlighting-check.mjs` | Rendered token styles in stock and live across themes and nine languages | **Intermittent**, see below |
| `scripts/edh-structure-controls-check.mjs` | The proximity-driven table structure controls and their menus. Then, in the real document with one host Undo after each: rows and columns dragged, also several selected ones, past the header, cancelled and in a table longer and wider than the window; moved by key and menu; sorted, aligned, duplicated, inserted from a replaced clipboard; `Tab` in the last cell; a typed table and the command | Passes |
| `scripts/edh-toggle-check.mjs` | Viewport handoff when switching editors; `--crlf` for CRLF documents | Passes |
| `scripts/edh-save-sync-check.mjs` | A save that changes no text sends no document snapshot; an acknowledgement restores an edit that a crossing snapshot rolled back, with the caret after it: one edit, two edits, during a simulated composition, and in a table cell with a key pressed at the answer; 300 edits typed through saves that reach the disk are all kept and none is rejected. The check delivers the crossing snapshot to the webview itself, and its settings turn off everything that changes text on save. `--crlf` for CRLF documents | Passes |
| `scripts/edh-editing-surface-check.mjs` | Seven sections in one window, all run and reported together. Line numbers cannot be selected, and a click, a drag and a Shift+click in the gutter select document text. A context menu in the state that draws a focus ring draws none; the check forces that state. The word at the caret of a table cell is highlighted in every frame while typing. An occurrence in a cell has the fill, the height and the border of one in prose, in computed styles and in composited pixels with the ink hidden, under a theme color no stock theme has. With the real setting changed, columns keep their widths while typing, resize after the pause, and resize at once when another cell takes the caret. A click at every point between a checkbox and its text puts the caret at the task's text; the keyboard still reveals the marker; no check letter and no hidden match is highlighted. Automatic paste, through paste events the check builds: code-editor and Markdown-editor text arrive as copied, a web page converts with `#` headings and tight list markers, a web code block is still fenced and plain words still escaped; inside a fenced block and inline code the plain text arrives, and beside inline code a web page is still converted | Passes |
| `scripts/edh-editor-state-check.mjs` | Twelve sections in one window, all run and reported together. An opened editor has the keyboard; a selection dragged from a table into text, or back, stays when the mouse moves on; a read-only document refuses typing and pasting in prose and cells, takes them again when the setting changes, and refuses Undo once it is read-only again; a line copied without a selection is pasted as a line; a pasted web table keeps its dollar signs; copy, cut and paste in the find box leave the document alone; the caret is in view after a paste and the undone place after Undo; line height, spacing and ligatures apply to an open editor, and short table cells stay on one row with more letter spacing; rows are as high as in the stock editor at four line-height settings; an auto-save keeps the space just typed while trailing whitespace is trimmed, which VS Code itself sees to and 1.146 did not. `MLRT_CHECK_EXTENSION` names another build to run it against | Passes |
| `scripts/edh-find-check.mjs` | Twenty-two sections in one window, all run and reported together; each restores the document, so one failure cannot fail the next. The key opens the widget with the word at the caret, from prose and from a table cell. Twelve matches are counted and visited in document order through prose and cells. A match in a hidden link address reveals the link, one in a folded callout shows the folded text, and one in a table that was off screen is scrolled into view and painted current. Escape gives the caret to the current match, in the editor or in its cell. A typed query keeps the focus in the find box and moves to the first match. Match case, whole word, a regular expression and an invalid pattern. Finding never marks the document edited. With text typed into the document first, Undo and Redo in the find box step through what was typed in the box, and Undo pressed there eight more times leaves the document as it was. An Enter marked as part of a composition replaces nothing. The widget's buttons work by mouse and leave the caret in the find box. The Replace command and its key. Replace one in prose and in a cell, each undone by one Undo; a replacement with a pipe is written into a cell as an entity. Replace all across prose and two tables reaches the host as one edit and is undone by one Undo, with no table edit refused and no conflict reported. Nothing is replaced in a read-only document. Multiple cursors: two uses of Add Cursor Below give three drawn cursors, what they type is one Undo step, and Backspace, an arrow key, Shift+End and Escape act on all of them; Add Cursor Below steps over a table, the typed letter arrives at all six cursors, and a caret put into table source among several cursors is removed by the guard; Add Cursor Above; Ctrl+Shift+L by key; F3 leaves a cell that is composing alone; cut with several selections; Ctrl+D selects the word and then adds occurrences; Alt+Enter in the find box selects the eight matches in prose and reports the four in cells, and typing replaces only those eight; Change All Occurrences selects a word sixty times; three selections are copied one to a line and three pasted lines go one to each; Alt+click adds a cursor, Ctrl+click does not, and Shift+Alt+drag selects a column. It also saves the stock editor's widget for comparison. `--theme=<name>` runs under another theme; `--crlf` writes the document with CRLF line endings; `--measure` adds timings: a replace all of ten thousand matches through the real host, then searching and typing on generated documents of 10,000 and 100,000 lines with the host isolated | Passes |
| `scripts/edh-wikilink-check.mjs` | Eighteen sections in one window that has a folder open, each starting from the same note and reported on its own. A wikilink to a note that does not exist is dimmed and no other link is, at the same line height. Creating the note on disk lights the link and deleting it dims the link again. A file created elsewhere leaves the dimmed links dimmed in every state the document's DOM passes through; this section fails when the earlier answers are dropped before the new ones arrive. A link to a text file opens the ordinary editor over a preview tab that held a live editor, and the note it was followed from still follows links afterwards. A plain click on a link to a heading of the same note moves the caret and the view there and opens nothing. A link to a heading of another note opens that note in the live editor with the heading at the top. From a note in a subfolder, a name that exists at the root and beside the note opens the one at the root. Two notes of one name open one by rule with no picker. A note that is already open is shown again and moved to the heading, in the same tab. An ordinary Markdown link to a note that is not open opens it in the live editor. A missing note is created, empty, and opened when its link is followed. Suggestions, typed into a note that is never saved: the stock suggest widget is opened in a text file and measured, and typing `[[` adds `]]` and shows the folder's notes in a widget with the same colors, border, radius, outline, font, row height and label position as the stock one; typing narrows the list, the arrows move, and Enter writes the note with the caret after `]]`; a click chooses, and an alias writes `[[Note\|Alias]]`; `]` steps over the brackets and Backspace in an empty link takes them back; in the properties the `tags` list shows the folder's tags with nothing chosen, Down chooses, a listed tag is not offered again, and Enter on a tag typed out in full goes on to the next item. At the end the folder holds exactly the files it started with, unchanged. It runs with VS Code's default tab settings, so each followed link replaces the preview tab. `--case=<part of a name>[,<another>]` runs the sections whose names contain one of the parts; a failing section saves a screenshot | Passes (2026-12-02, macOS) |
| `scripts/edh-titles-dates-check.mjs` | Titles, dates, links in cells and new notes, with real keys and the mouse in one window that has a folder open; almost every case runs once in the text and once in a table cell. The lists stand at the caret, own the keys while they are open and give them back; one Undo takes a choice back; at the window's top and bottom edge both lists stand on one side, near the right edge and in a table scrolled sideways they stay in the window, and they go when their cell is out of sight. Titles: Up, Down, a click, more typing and Enter, shortcuts inside and outside a link. The lists are as wide as their rows, their columns start in one place each with a gap between them, and what a row writes is in the color of links, with enough contrast in every theme. Dates: the list, plain text from the start, and with links on a note for a time apart from the one of its day, or the same by a setting, words kept with Shift+Enter, the commands, the picker by keys, and nothing written when its table changed meanwhile. Text being composed is left alone. Links in cells: hover, click, Ctrl or Cmd, drags inside the cell and across cells. A missing note is dimmed, created by a click and lit again; the Explorer's command, its name box and daily notes write to a real folder. The settings page shows the sections in their order. The lists, the picker and the stock suggest widget are photographed in light, dark and both high-contrast themes. `--case=<part of a name>[,<another>]` runs the cases whose names contain one of the parts | Passes |
| `scripts/edh-proofing-check.mjs` | Spelling and grammar in one window, with real keys and the mouse. One note has a misspelling of its own in every construct that holds prose: each is underlined and nothing else is, looking at it changes nothing, and in each of them right-click and Enter write the right word as one Undo step. The menu's order, keys and mouse, also where there is no issue and for a grammar mistake with its reason; the card on hover and at a double-click, in text, callouts and cells; a word that is still being typed, in the text and in a cell; a change made while the window is hidden; no row chosen without a correction; the next issue from the text into a table, from a cell without prose, past a table that is folded away and into one inside an HTML block; ignoring once and everywhere; the dictionary; every switch. A stock squiggle is captured for comparison. `--case=<part of a name>` runs a part | Runs |
| `scripts/edh-diff-check.mjs` | Forty-one sections in one window, all run and reported together. A driver extension made for the run opens ordinary `vscode.diff` tabs. The rendered comparison takes the tab, title and preview state of the stock one; rows, text edges, line numbers and colors match it, measured in the same window. The section `pixels:` compares pictures of both on text that looks the same in each, side by side and inline: no pixel of a filled area differs, and letters and edges differ in less than 0.2 percent of the area; in high contrast only side by side, because the stock diff moves old lines by the width of their frame in the inline view. A fill is a place where both pictures have one color all around, and it differs by more than 6 of 255 levels. A stripe is too thin for that, so a straight line of 15 differing CSS pixels across, or 60 down, fails as well, and the thin line beside the scrollbar is compared on its own. Left out are the marks of words in the middle of the stock scrollbar and, inline, the red marks; in high contrast up to 200 pixels of fills are allowed, for the empty frames only stock draws. It also shows that rows of changed text in a cell join. The section `pixel states:` does the same with the pointer over the text and over the marks, with the slider and the marks held, and with text selected, side by side; held sliders not in high contrast, where the stock one vanishes. The word at the caret is marked in the side with the focus and not in the other one, in text and in cells. Selected table cells can be read in every theme, measured on the picture. Unchanged lines stand at the same height through the whole document, whichever side leads, and in every frame while the wheel turns. Next and previous stop on the stock diff's lines. The modified side takes edits, Undo and Save; the original takes none. Back to raw and forth with unsaved changes. Find acts on the side that has the focus; a task command there is refused in the original. Undo of a cell edit and next and previous from a cell leave the focus on the modified side. A change in a folded callout or in a table's row of dashes is visible. A changed cell stands out from its neighbors as much as a changed word from its text, by the painted colors, and changed characters from their cell as much as a changed word from its line. Tables show added, removed and edited rows, columns and cells, with their rows level, also when cells wrap and while one is typed in, and next and previous go through the rows of a table higher than the window. Hatched rows select nothing, and go when the table they were made for does. The arrows between the sides have the place, size, colors and labels of the stock ones, and a mouse press on one brings over a changed line, removed and added lines, table rows, a selected word, two words, selected cells, a selected row, text in a cell, and the cells and text of a drag between a table and text, in a CRLF file, each with one Undo. After a short turn of the wheel each arrow is still beside its change. In the inline view numbers, removed and added lines and arrows stand where the stock ones do, every line both sides have has its two numbers at one height, also in tables, removed lines can be selected and copied, and keys stay in them. A comparison without much room is inline until it gets some, and the view commands do what the stock ones do. Unchanged regions have their bars, lines, headings and shading where the stock diff has them, side by side and inline; bars open by click, drag, icon, double click, heading, a caret and Find, also inside a table; keys pass over them; a table that lies in one as a whole is not drawn until a caret gets there; none of several carets stays in hidden lines; what Replace All changes in hidden rows shows. Backspace and Delete join lines over a gap, removed lines and a bar and lose nothing hidden. The original keeps its code colors when a setting changes. Both texts show and take edits while a slow comparison runs. CRLF against LF is no change and is kept on save. A comparison another extension waits on keeps its tab and takes the rendered one with it when it closes, and a provided document is read-only and has no arrows. In a repository made for the run, the comparison Source Control opens is replaced with its title, and the staged version is read-only. With the setting for it on, comparisons open rendered by themselves: from a command, from the Source Control list with one and two clicks, several faster than a page loads, with unsaved changes, and beside a group that has the keyboard. Going back does not get stuck. Left alone are a comparison read raw while the setting was off, one of a file that is rendered in another group, and one of `git difftool`. The keyboard stays where it was, the first change is in view, and one switched to raw stays raw, also over a reload. The other sections turn the setting off, because they measure the stock diff first. The button for choosing what to compare with is there for a file without changes, in the text editor, the live editor, a rendered comparison and a stock diff; through it a branch, the start of a branch, a typed commit, a tag, the text on disk, a save, another file and a version without the file are chosen, by mouse and keyboard. A link to a missing note, in the text and in a cell, is reported and creates nothing. A comparison returns after a window reload, also when its original is gone. Focused runs: `--only=<part of a section name>`, several with commas; `--theme=<name>`. `--measure` adds numbers for a document of 18,000 lines, beside the ordinary live editor on the same document, for 5,000 lines with small edits everywhere, for a table of 2,000 rows, side by side and inline, and for what shows until a comparison is there | Passes since 2026-12-29 |
| `scripts/edh-selection-parity.mjs` | Captures stock and live selection screenshots side by side, made with trusted mouse input. It asserts nothing: the screenshots are the result | Runs |
| `scripts/edh-markdown-release-check.mjs --live-preview-only` | Live Preview interactions. Add `--case=<part of a check name>` to run one check | Checks pass; console warning, see below |
| `scripts/edh-markdown-release-check.mjs` | The rendering surface: source, code, tables inside rendering, themes, links, scrolling. Focused runs: `--code-only`, `--scroll-only`; `--fence-navigation-only` runs one of the Live Preview checks, and `--paint-only` adds a measurement. Three groups run only with their flag, and so in no gate: `--properties-only`, `--lists-only`, `--interaction-bugs-only` | Passes; the three groups: on macOS on 2026-12-30 properties 5 of 5, lists 12 of 12, interaction bugs 23 of 23, which exits 1 on the console warning of Q10 |
| `scripts/edh-markdown-rendering-check.mjs` | Marker interactions. Focused runs: `--geometry-only`, `--mixed-only`, `--lifecycle-only` | Passes |
| `scripts/render-live-editor-harness.mjs` | The standalone browser harness (`npm run harness`). Obvious regressions only; never evidence of parity | Not a test |
| `scripts/check-extension-bundle.mjs` | The host bundle and the diff worker load with only `vscode` and Node built-ins | Passes, in `npm test` |
| `scripts/check-markdown-host-lifecycle.mjs` | Provider callbacks under reordered permission queries, no document snapshot for a change event without content changes, an edit and an Undo refused for a document that is read-only by its file system, by `files.readonlyInclude` or because an extension only provides its text, and the session of a comparison: a stale edit refused, an original that VS Code released or that is missing, nothing remembered, closed ones forgotten, no listener left; without a VS Code process | Passes, in `npm test` |
| `scripts/record-markdown-bundle-impact.mjs` | Inventories what esbuild bundled, preserves license notices, records sizes locally | Tool |
| `scripts/benchmark-markdown-rendering.mjs`, `scripts/benchmark-markdown-release.mjs` | CPU cost of classification, without an editor | Not run since 0.1.174 |

`scripts/edh-isolation.mjs` holds what every host check shares. It finds the VS Code executable:
`MLRT_CODE_BIN` if set, then a copy under `.vscode-test/isolated-code`, then the standard install
locations, and it turns updates off so a test window never starts an installer.
`MLRT_EDH_SOFTWARE_RENDERING=1` runs the visual check without the GPU.

## Suite status

Recorded on Windows from 2026-11-13 to 2026-11-16. No host check has run there since milestone 8, so
editor state and comparisons never have.

| Suite | Status | Evidence |
| --- | --- | --- |
| Visual check | Gate. Passes | Every run that day |
| Structure controls | Gate. Passes | Every run |
| Toggle | Gate. Passes | Every run with the committed launch settings |
| Save and typing | Gate since 2026-11-13. Passes | Failed on the unfixed build, first on the snapshot a save sent, then on the edit left rolled back; the composition and table cell cases, added after a review, each failed before their fix. Passes since, also with `--crlf` |
| Editing surface | Gate since 2026-11-13. Passes, 7 of 7 sections | All seven sections failed on the build without the corrections, each on the defect it covers; they pass with them |
| Find and replace, multiple cursors | Gate since 2026-11-15. Passes, 22 of 22 sections since the review of 2026-11-16, also with `--crlf`. The sections added for the review failed on the build before its fixes: Undo in the find box, the composing Enter, and the host's answer to a large replace all, which took 4.5 s | Written with the features. The thirteen find sections passed three consecutive runs, one under the high-contrast theme; all twenty passed six runs, two of them inside `npm run test:all` and two under the light theme |
| Rendering check | Gate since 2026-11-13. Passes, 25 of 25 | Three consecutive runs after the repair |
| Release check, whole surface | Gate since 2026-11-13. Passes, 17 of 17 | Three consecutive runs after the repair |
| Release check, Live Preview only | Not a gate. All 15 checks pass, but the run exits 1 | It reports one console warning from the editor (question Q10) |
| Code highlighting | Not a gate. Intermittent | Passed 4 of 6 runs; the others timed out. The same on the last commit: 4 of 5 |

### On macOS, recorded 2026-12-30

VS Code 1.150 on macOS. The last complete run is the one of milestone 21.

| Suite | Status on macOS | Evidence |
| --- | --- | --- |
| Visual check | Passes | Both screenshots opened |
| Editor state | Passes, 12 of 12 sections | Written with milestone 10; seven of the eight sections it had first failed on the build before |
| Wikilinks | Passes, 18 of 18 sections | Twelve written with milestone 8, six with milestone 9 |
| Find and replace, multiple cursors | Passes, 22 of 22 sections | The first complete run on macOS |
| Titles, dates, links in cells, new notes | Passes | Written with milestone 24 |
| Spelling and grammar | Passes, 48 of 48 cases | Written with milestone 28. The place of the underline is measured in pixels against a stock squiggle in the same window |
| Rendered comparisons | Passes, 41 of 41 sections | Default theme; the sections about looks also in a light and a high-contrast theme |
| Rendering check | Passes, 27 of 27 | |
| Release check, whole surface | Passes, 17 of 17 | |
| Structure controls, toggle, save and typing, editing surface | Pass | Every complete run since milestone 10 |
| Release check, Live Preview only | 15 of 15, exits 1 | The console warning of Q10 and nothing else, as on Windows. It needs a window with the focus, which this run does not emulate. On 2026-11-16 three runs of six failed other checks as well |
| Code highlighting | Passes, not a gate | Four runs of four, the last on 2026-12-30 |

Until 2026-12-29 the rendering, release and find checks could not pass on macOS, for reasons of
their own. Two expected the line height of Windows and Linux: 18.9 px for a 14 px font, where
the stock editor has 21 px on macOS. They now compute the stock value for the platform. The find
check pressed the Windows keys, and the code-highlighting check pressed `Cmd+G` for Go to Line,
which is `Ctrl+G` on every platform; both now press the right ones.

**Keep the test window in front.** VS Code draws a notification toast on an animation frame, and
several checks wait for one. A window that another window covers draws no frames. One run of
the visual check stalled after its geometry checks and passed when run again; one run of the
wikilink check found its report in the status bar, where VS Code puts a notification whose
toast it cannot draw. The wikilink check now reads the report from either place.

### What was repaired on 2026-11-13

Before the repair the three Live Preview suites failed, on the last commit as well: 24 of 25,
16 of 20, and between 7 and 10 of 16. Under decision A24:

- **An editor defect was fixed.** Tab on a list item that is its parent's first child adds
  indentation; Shift+Tab then moved the item to its parent's level instead of undoing the Tab.
  Shift+Tab now removes indentation beyond the parent's content column first. Unit tests cover
  bullets, numbers, quotes and tasks. This was the root failure of the preview-only run.
- **A failed check no longer fails the checks after it.** The release check reverts the document
  to its saved state after a failure. Three checks used to time out for that reason alone.
- **Two expectations were out of date and were corrected**, each traced to a deliberate later
  change: the code-block language control is one pixel smaller than the code, and a bullet or
  rule keeps its text in place when its source is revealed. A third now states its intent
  directly: no block or preview decoration may appear inside a table, while cells keep their own
  inline formatting.

### Removed checks

Three checks were removed from the whole-surface release check, not repaired:

- quote guides and alert labels occupy source rows;
- code token foreground wins over identical-range source wrappers;
- nested quote and alert code retain guides without horizontal borders.

Each asserted how the stylesheet drew something: the text of a `box-shadow` value, or one exact
color. The stylesheet has since been rewritten to draw quote guides with background gradients
and to restyle properties, so the checks failed while the editor looked right. A check like
that cannot tell a regression from a refactoring. What they were meant to protect, visible
guides and correct colors, should be measured in pixels; that is proposal P10. Until then, quote
guides and callout accents are covered by screenshots a person looks at, not by an assertion.

### Still open

- **Question Q10.** Rendering the constructs fixture logs CodeMirror's "Measure loop restarted
  more than 5 times" once. It needs the fixture's Tables section, and the larger sample document
  does not trigger it. The preview-only run fails on any console warning, which is the right
  policy, so that run stays out of the gates until the cause is found.
- **One unexplained failure of the visual check.** On 2026-11-16 its reverse drag from the
  text up across a table selected six cells where fifteen are expected, in one run of four on
  the same tree; the other three passed. It has not been run on the tree before find and
  multiple cursors were added, so it is not known whether that work made it possible.
- **Intermittent timeouts.** The code-highlighting check sometimes times out waiting for the
  live webview or for token colors; when it does not, every language in every theme matches with
  zero mismatches. Before the repair, several Live Preview checks also failed on some runs only.
  The cause is not established. One guess was tested and rejected: turning off background
  throttling and Command Palette closing in the shared launch settings did not stop the timeouts
  and made the toggle check fail, so it was reverted.

## Fixtures and samples

| Folder | Purpose | Rule |
| --- | --- | --- |
| `test/fixtures/` | Documents written only to be test input | Purpose-built and frozen (decision A23). Each fixture has case identifiers and a stated contract; `src/test/fixtures.test.ts` asserts the contract and compares every file with its hash in `test/fixtures/manifest.json`. Change one only together with the tests that depend on it, then run `npm run fixtures:manifest`. The stress document is generated: `npm run fixtures:gutter` |
| `samples/` | Documents to open and edit while trying the editor by hand | Free to change at any time. They are never test input: the fixtures test fails if a test or script refers to this folder |

The fixtures and what reads each are listed in `test/fixtures/README.md`. Checks find their
input by case identifier or section heading, never by line number.

Host checks never open a fixture in place. They copy its text into a document in a temporary
profile, so a check that edits its document cannot damage the fixture.

## Unit tests

Plain Node scripts under `src/test/`, one file per area, compiled to `dist/test/` and run by
Node's test runner, which continues after a failure. Most files are plain scripts: each reports as
one test and fails when any top-level assertion throws. The others have named tests of their own.

| Area | Files |
| --- | --- |
| Table model, structure edits, column sizing, manifest and source contracts | `src/test/smoke.test.ts`, `src/test/tableColumnSizing.test.ts` |
| Table parsing, editing and integrity | `src/test/tableParserReliability.test.ts`, `src/test/tableEditingReliability.test.ts` (10,000-operation fuzz, deletion, mixed selections), `src/test/tableIntegrity.test.ts`, `src/test/tableCellInput.test.ts`, `src/test/sourceProtection.test.ts` |
| Table keyboard navigation | `src/test/tableKeyboardNavigation.test.ts` |
| Host edit validation and history | `src/test/documentChangeValidation.test.ts`, `src/test/historyAvailability.test.ts` |
| Read-only documents, and the values written into the page | `src/test/readOnlyDocument.test.ts`, `src/test/editorHtml.test.ts` |
| Clipboard, paste escaping, what Automatic paste takes and which positions are inside code | `src/test/clipboard.test.ts`, `src/test/markdownEscape.test.ts`, `src/test/clipboardPasteSource.test.ts`, `src/test/markdownCodeContext.test.ts` |
| The typing resize delay | `src/test/tableResizeDelay.test.ts` |
| Selection state, painting and occurrence highlight | `src/test/selection.test.ts`, `src/test/highlighting.test.ts`, `src/test/markdownSelectionWrapping.test.ts` |
| Find and replace: matching, the search domain, scans that pause, replace plans; the query state and the match counter | `src/test/findModel.test.ts`, `src/test/findState.test.ts` |
| Multiple cursors: the table source guard with several cursors, typing as one transaction, the occurrence commands, copy and paste | `src/test/multiCursor.test.ts` |
| The transactions of a replace, judged by the table guard: one cell, several cells, prose with tables, insertions beside a table, tables at the ends of a document, a refused or stale plan; the find widget's own Undo history | `src/test/findReplace.test.ts` |
| Mapping an edit's changes to lines and columns for the host, also with CRLF, and that 20,000 changes do not cost one pass over the text each | `src/test/documentChangeMapping.test.ts` |
| Live Preview classification and plans | `src/test/markdownRendering.test.ts`, `src/test/markdownPresentation.test.ts`, `src/test/markdownBlocks.test.ts`, `src/test/markdownLivePreview.test.ts`, `src/test/markdownConstructs.test.ts` |
| Work on every edit: how often the lists, the document index and the list markers look at a table, counted instead of timed, and that the table lookup agrees with looking at every table | `src/test/markdownClassificationWork.test.ts` |
| The preview an edit keeps: equal to a whole projection after scripted and random edits, and how many syntax nodes one letter projects again, counted instead of timed | `src/test/markdownPreviewUpdates.test.ts` |
| Lists, properties, links | `src/test/markdownListStructure.test.ts`, `src/test/markdownProperties.test.ts`, `src/test/markdownLinks.test.ts` |
| Wikilinks: every lookup rule over a listing of file names, the shape of a status request and of its answer, and the answers an editor keeps, which stay painted until replaced and stay bounded; in the bundled host with mocked VS Code APIs, which file opens, in which editor and at which position, what a missing note reports, that no text from the document can form a link in a notification, a link into the same note, a note that is already open, a link followed before the folder is listed with an edit queued behind it, a note beside the linking one opening without a listing, a file search that never answers, a listing that was cut off or failed and the notice once one works, the answers about which names exist, one listing for several file events and no notice for an unchanged one, an editor that never asked not being told, and the watcher kept for the newer of two editors of one document and released when the last closes | `src/test/wikiLinkResolution.test.ts`, `src/test/markdownLinks.test.ts` |
| Suggestions: `[[` adding `]]`, `]` and Backspace, which link or tag the caret is typing, what a choice writes, the completion sources; what a note declares, matching and ranking, the shortest link text that opens a note, tag counts, the shape of a request and of its answer; in the bundled host, notes and aliases from the folder, tags from saved notes and from an open editor, a note over the size limit and other files left unread, one reading for many questions, a saved note read again, and nothing read outside a folder | `src/test/inlineSuggestionEditing.test.ts`, `src/test/inlineSuggestions.test.ts`, `src/test/markdownSuggestions.test.ts`, `src/test/noteSuggestions.test.ts`, `src/test/markdownLinks.test.ts` |
| Dates: what a phrase names from a fixed day, week starts, month ends, leap days, a change of the clocks, formats, what is offered, what a choice, a command and the picker write in text and in a cell | `src/test/naturalDates.test.ts`, `src/test/naturalDatesClockChange.test.ts`, `src/test/dateSuggestions.test.ts` |
| Titles and new notes: every variable, counting, names a link or a file cannot hold, where a note goes, what is refused, the name box; a followed link that creates, opens a file the listing missed, never overwrites, and creates nothing from a comparison | `src/test/noteTitles.test.ts`, `src/test/newNotes.test.ts`, `src/test/noteCreation.test.ts`, `src/test/markdownLinks.test.ts` |
| Links in cells and the lists' positions: where links are in a cell's text, `\|` before an alias, the lists beside the caret and at the window's edges, which answers about missing notes are kept | `src/test/markdownCellLinks.test.ts`, `src/test/suggestionLayout.test.ts`, `src/test/wikiLinkAnswers.test.ts` |
| Comparisons: the change model and its verification, the diff engine's wrapper, colors and gaps in the editor state, leveling two sides, next and previous, the marks beside the scrollbar, syntax a change reveals, which tabs may be replaced, which comparisons open rendered by themselves, and in tables which rows, columns and cells belong together and how high rows are, what an arrow brings over, what the inline view shows, and which unchanged lines are left out and how keys and deletions treat them | `src/test/diffModel.test.ts`, `src/test/diffRevert.test.ts`, `src/test/selectedSource.test.ts`, `src/test/diffComputer.test.ts`, `src/test/diffService.test.ts`, `src/test/tableMatch.test.ts`, `src/test/tableDiff.test.ts`, `src/test/tableLeveling.test.ts`, `src/test/comparisonField.test.ts`, `src/test/alignment.test.ts`, `src/test/inlineLayout.test.ts`, `src/test/inlineView.test.ts`, `src/test/wovenTables.test.ts`, `src/test/regions.test.ts`, `src/test/comparisonNavigation.test.ts`, `src/test/sourceReveal.test.ts`, `src/test/comparison.test.ts`, `src/test/automaticComparisons.test.ts`, `src/test/comparisonChoices.test.ts`, `src/test/savedVersions.test.ts` |
| Spelling and grammar: which text of each construct is prose and where a correction lands in the source, the order of corrections, what the engine marks, accepts and refuses in its worker, the messages, what a selection asks for | `src/test/proseBlocks.test.ts`, `src/test/proofingRanking.test.ts`, `src/test/proofingService.test.ts`, `src/test/proofingMessages.test.ts` |
| Two editors on one page: selection, clipboard and page-wide listeners stay apart | `src/test/editorScope.test.ts` |
| Code highlighting | `src/test/codeHighlighting.test.ts` |
| Fixtures | `src/test/gutterFixture.test.ts` (the stress document keeps its promised shape), `src/test/fixtures.test.ts` (hashes, each fixture's contract, and no reference to the samples) |

Adding a test: put it in the file for its area, or add `src/test/<area>.test.ts`; any file
named `*.test.ts` there is picked up automatically. Read fixtures from `test/fixtures/` by a path
built from `__dirname`, never from the working directory and never from `samples/`.

## Writing a host check

Follow "Writing or changing a host check" in [ENGINEERING](ENGINEERING.md#visual-parity). In
short: measure in the real window, measure pixels when the question is what a person sees,
restore the document even when an assertion fails, and do not depend on the window keeping
focus.

## Known gaps

- The preview-only host run is not a gate until the console warning is explained (Q10).
- Quote guides, callout accents and code token precedence have no assertion in the real editor
  since three stylesheet-bound checks were removed (P10).
- Some host checks time out intermittently; the cause is unknown.
- The host checks run only when someone runs them; GitHub runs the rest on every push (A34).
- The comparison check compares rows with the stock diff on the first screen only, which has no
  table: rendered tables are taller than their source. Further down it compares the two sides
  with each other.
- No linter (Q06).
- OS input methods and screen readers are covered only by synthetic checks.
- The paste cases use rich content written for the check, in the shapes a VS Code editor, a
  bare preformatted block and a Markdown editor's rendering take. What the real applications
  put on the clipboard has not been captured.
- An editor that stays blank after its window was minimized is not reproduced, so nothing
  checks it. The fallback that shows the editor when its first frame never comes has no check
  either. See known gaps in [PROGRESS](PROGRESS.md).
- `scripts/edh-diff-check.mjs` and `scripts/edh-markdown-rendering-check.mjs` also run behind a locked
  screen, where their window never gets the focus: they then have Chromium act as if the page had it,
  and say so.
- A host check's window takes whatever is typed on the keyboard while it has the foreground.
  Stray characters reached a check's document once without failing it; a run that fails on
  unexpected text should be repeated before it is believed.
- The find check sets a document read-only by sending the webview the option the host would
  send, not by opening a file the system reports as read-only.
- Find has no check with a real input method. Composition is stood in for by a key press marked as composing and by a cell marked as composing.
- A key press a host check sends does not run the browser's own editing commands. Whether the
  page's Undo, run from the find box, would reach text typed into the document was therefore
  not reproduced; the widget cancels that key and keeps its own history instead.
- Nothing checks that a match found by a search that outlasted its first slice leaves the caret
  alone once the query has changed or the document has been edited. The rule is in the code
  only: it needs a search slow enough to be interrupted.
- Text composition with several cursors is not checked. The multiple-cursor clipboard sections
  build their own copy and paste events; the system clipboard is not involved. The section on
  the find box's clipboard in the editor-state check does the same.
- Three rules of milestone 10 have no check: focus waits for the end of the press that brought
  it, the focus that returns to a cell after Undo yields to the find box and to composition, and a
  remembered copied line is forgotten at the next copy.
- Of large-document performance, typing, searching and the opening and scrolling of comparisons have
  been measured since version 0.1.174, with `--measure` of the find and comparison checks and by hand
  (milestones 7 and 15 to 21 in PROGRESS). No gate times it; two unit tests count the work.
- Most unit test files report as one test: a failing one names its first failed assertion only.
- The property, list and interaction-bug groups of the release check run in no gate.
- Nothing checks the keys held while a suggestion list waits for the host: the host answers
  faster than a check can press a key, and the plugin that holds them needs a real view. Their
  rules are in `src/editor/markdown/markdownSuggestions.ts` only.

## Recording results

At a milestone, record commands, counts, exit codes, the date and the extension version in
[PROGRESS](PROGRESS.md), and update the status table above when a suite's status changes. An
investigation worth keeping becomes a dated report in `docs/reports/`. Raw logs, screenshots and
result files stay in `qa/`: they are local and are never committed.
