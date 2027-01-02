# Architecture

Updated: 2026-12-30. A map for finding code and for knowing which side owns what. When it
disagrees with the code, the code is right and this file needs fixing. Behavior is described in
the [README](../README.md) and the [design spec](DESIGN_SPEC.md).

## Repository layout

| Path | Holds |
| --- | --- |
| `src/` | Extension source and unit tests |
| `media/` | Stylesheets and the generated webview bundle; shipped |
| `scripts/` | Build, install, host-check and benchmark scripts, and the two repository checkers |
| `test/fixtures/` | Frozen test inputs with a hash manifest |
| `samples/` | Documents for trying the editor by hand; read by no test |
| `docs/` | Design spec, decisions, architecture, testing, workflow, progress, session journals, plans and dated reports |
| `.claude/` | Agent skills, hooks and the reviewer subagent |
| `qa/` | Local output of host checks and benchmarks; ignored by git |
| `dist/` | Compiler and bundler output; ignored by git |

## Two processes, one document

```text
VS Code extension host (Node)                  Webview (browser sandbox)
src/extension.ts  ->  dist/extension.js        src/webview/liveEditor.ts  ->  media/liveEditor.js
  CustomTextEditorProvider                       CodeMirror 6 EditorView
  owns the TextDocument, Undo, files, links      owns presentation, input and table widgets
            |                                              |
            +--------------- postMessage -----------------+
```

- The **VS Code `TextDocument` is the only content model**. The webview holds a working copy and
  proposes changes; the host decides.
- The live editor is a custom text editor with view type `markdownLiveRenderTables.liveEditor`
  and priority `option`, so the stock editor stays the default and
  `markdownLiveRenderTables.toggleEditor` switches between the two for the same file.
- A second custom text editor, view type `Markdown Diff Editor`, shows a comparison. VS Code writes
  the view type into the breadcrumbs, hence the readable name. Its selector matches no file, so it
  is never offered for one; only the toggle opens it. See [Comparisons](#comparisons).
- One live editor per document (`supportsMultipleEditorsPerDocument: false`); its webview keeps
  its state while hidden (`retainContextWhenHidden: true`).

## Where code lives

| Path | Role |
| --- | --- |
| `src/extension.ts` | The host side: activation, commands, the editor provider, the edit queue, link opening, settings, and the HTML shell with its Content Security Policy |
| `src/host/` | Host code kept out of the entry file: the listing of a workspace folder's file names that wikilinks are looked up in (`src/host/workspaceNoteIndex.ts`), the tags and aliases read from its notes for suggestions (`src/host/workspaceNoteMetadata.ts`), whether VS Code would refuse to edit a document (`src/host/documentAccess.ts`), the titles written from templates (`src/host/noteTitles.ts`), the creation of notes (`src/host/noteCreation.ts`), the list of what to compare with (`src/host/compareWith.ts`), the saves and the text on disk it offers (`src/host/savedVersions.ts`) and what Git has (`src/host/gitVersions.ts`), which stock comparisons open rendered by themselves (`src/host/automaticComparisons.ts`), the view commands that write the stock diff settings (`src/host/diffSettings.ts`), the original and the changes of an open comparison (`src/host/comparisonSession.ts`), the wrapper around the diff engine (`src/host/diffComputer.ts`), and the worker thread it runs in (`src/host/diffService.ts`, `src/host/diffWorker.ts`) |
| `src/webview/liveEditor.ts` | Webview entry: creates the editor, talks to the host, tracks pending edits and acknowledgements |
| `src/editor/liveEditorExtensions.ts` | Assembles the CodeMirror extension set; the best single file for seeing what is installed and in which order |
| `src/editor/table/` | Rendered table widgets: cell editing, range and multi-selection, clipboard, structure controls, layout, source writes |
| `src/editor/suggest/` | Suggestions at the caret, in the text and in table cells: the controller, the two lists, the sources for links and dates, and the date picker |
| `src/editor/proofing/` | Spelling and grammar in the page: what is asked and when, the underlines, going to the next issue (`src/editor/proofing/proofing.ts`), the card (`src/editor/proofing/proofingCard.ts`) and the rows of the two right-click menus (`src/editor/proofing/proofingMenu.ts`) |
| `src/editor/markdown/` | Live Preview: syntax classification, concealment and reveal, blocks, lists, links, properties, code highlighting in the webview; which blocks an edit changed (`src/editor/markdown/markdownRenderTree.ts`), headings, footnotes and list numbers (`src/editor/markdown/markdownDocumentIndex.ts`), suggestions (`src/editor/markdown/markdownSuggestions.ts`), dimmed wikilinks (`src/editor/markdown/markdownWikiLinkStatus.ts`), and what counts as inside code (`src/editor/markdown/markdownCodeContext.ts`) |
| `src/editor/` (top level) | Document clipboard and selection painting, geometry sync, theme, table boundary navigation, occurrence highlight, what cell highlights share (`src/editor/cellHighlight.ts`), the height of a row around its letters (`src/editor/rowMetrics.ts`), which of two editors on a page an event belongs to (`src/editor/editorScope.ts`), lines left out of view (`src/editor/hiddenLines.ts`), and refusing edits in a read-only document (`src/editor/readOnlyDocument.ts`) |
| `src/editor/find/` | Find and replace: the query state, the controller that searches, highlights, navigates and replaces, and the widget |
| `src/editor/diff/` | A comparison in the page: the two panes (`src/editor/diff/comparisonPanes.ts`), the read-only editor of the original (`src/editor/diff/originalEditor.ts`), the colors and gaps (`src/editor/diff/comparisonField.ts`), what is drawn for each row of a wrapped line (`src/editor/diff/rowEnds.ts`), the line with the caret (`src/editor/diff/caretLine.ts`), the signs beside changed lines (`src/editor/diff/signs.ts`), which heights to level (`src/editor/diff/alignment.ts`), what a rendered table shows of its changes (`src/editor/diff/comparisonTables.ts`), equal row heights (`src/editor/diff/tableLeveling.ts`), the arrows between the sides (`src/editor/diff/comparisonActions.ts`), which source a selection shows (`src/editor/diff/selectedSource.ts`), what each editor shows in the inline view (`src/editor/diff/inlineView.ts`, cut into pieces by `src/editor/diff/inlineLayout.ts`) and the old rows drawn into its tables (`src/editor/diff/wovenTables.ts`), which unchanged lines are left out (`src/editor/diff/regions.ts`, `src/editor/diff/comparisonRegions.ts`), the bars in their place (`src/editor/diff/regionBar.ts`) and opening them (`src/editor/diff/regionHandles.ts`), next and previous and the marks beside the scrollbar (`src/editor/diff/comparisonNavigation.ts`), and the controller that levels, scrolls, navigates and brings changes over (`src/editor/diff/comparisonController.ts`) |
| `src/editor/multiCursor.ts` | Multiple cursors: turning them on, the keys that act while several exist, the occurrence commands, mouse cursors and column selection |
| `src/shared/` | Logic used by both sides and by tests: the table parser (`src/shared/tableModel.ts`), table source protection, change validation and mapping, clipboard model, what Automatic paste takes (`src/shared/clipboardPasteSource.ts`), link validation, which file a wikilink names (`src/shared/wikiLinkResolution.ts`) and the messages about it (`src/shared/wikiLinkStatus.ts`), what a note declares (`src/shared/noteMetadata.ts`) and how notes and tags are ranked for suggestions (`src/shared/noteSuggestions.ts`), column sizing and its typing delay (`src/shared/tableResizeDelay.ts`), key bindings, the find model (`src/shared/findModel.ts`), how several selections are copied and pasted (`src/shared/multiCursorModel.ts`), the changes of a comparison (`src/shared/diffModel.ts`), those in its tables (`src/shared/tableDiff.ts`), the edits that bring them over (`src/shared/diffRevert.ts`, `src/shared/tableRevert.ts`) and which rows and columns belong together (`src/shared/tableMatch.ts`), and which comparisons may lose their tab, with what is stored about them (`src/shared/comparison.ts`); the values written into the page (`src/shared/editorHtml.ts`), and the messages and state for code highlighting, scroll position and Undo (`src/shared/codeHighlighting.ts`, `src/shared/editorViewState.ts`, `src/shared/historyAvailability.ts`) |
| `src/highlighting/` | Host-side grammar and theme collection for code blocks |
| `src/test/` | Node tests, one file per area, run by Node's test runner after compilation |
| `media/` | Stylesheets and the bundled webview script. `media/liveEditor.js` is generated by `npm run compile` and ignored by git |
| `scripts/` | Build, install, host-check and benchmark scripts; see [TESTING](TESTING.md#suites) |

## Messages

There is no single protocol file. Most message shapes are declared in the two entry files; those
for code highlighting, links, wikilinks, suggestions and comparisons are declared in `src/shared/`. Search for a message's `type`
string on both sides before changing it.

| Host to webview | Purpose |
| --- | --- |
| `setDocument` | Authoritative text with a revision number, editor options, and a `source` of `host`, `webviewAck` or `webviewReject` (with the change it answers). A `host` snapshot answers `ready` and follows a content change that did not come from a webview edit; a save that leaves the text as it is sends none |
| `setEditorOptions` | Settings or read-only state changed |
| `editorMetrics` | Line height, letter spacing, padding, caret width, ligatures or font variations changed: the CSS variables to set |
| `captureViewState` | Ask for scroll and caret state before the editor is swapped |
| `historyCommand` | Undo or redo from the title-bar buttons |
| `markdownTaskCommand`, `markdownLinkCommand` | Command Palette actions aimed at the caret |
| `findCommand` | Open find, or find and replace, from the Command Palette |
| `comparison` | The changes between the two sides, with a fingerprint of the modified text they were computed from, and the original when it is new. The page drops one computed from another text |
| `comparisonCommand` | Go to the next or the previous change, collapse or show all unchanged regions, or let the width choose between the two views again |
| `markdownLinkResult` | Outcome of a link request |
| `revealSourcePosition` | Put the caret at a line and column and bring it to the top: a link into this document was followed, here or in another editor |
| `wikiLinkStatus`, `wikiLinksChanged` | Which of the asked wikilink targets exist; and that files were created or deleted, so earlier answers are stale |
| `suggestions` | Notes or tags for a `requestSuggestions`, at most fifty, each with the text to write |
| `codeHighlightingConfiguration`, `codeHighlighting`, `refreshCodeHighlighting` | Grammar and theme data, tokens (no longer asked for), and invalidation |

| Webview to host | Purpose |
| --- | --- |
| `ready` | The webview can receive the document |
| `change` | An edit claim (next section) |
| `editorCommand` | Undo or Redo, which must run against the host document; carries the text and revision it was issued on |
| `viewState` | Scroll and caret state: sent at the start and while scrolling, and as the reply to `captureViewState`, then after pending edits are flushed |
| `openMarkdownLink` | Request to open a link; the host derives the target from source again |
| `resolveWikiLinks` | Ask which wikilink targets in view name an existing file. It changes nothing and does not wait behind edits |
| `requestSuggestions` | Ask for notes matching what is typed after `[[`, for the titles the templates write at a caret, or for tags matching a tag being typed, with the tags the note already lists. It carries no file name, changes nothing and does not wait behind edits |
| `requestCodeHighlightingConfiguration`, `requestCodeHighlighting` | Ask for grammar data; the page no longer sends the second, which asks for tokens |
| `openClipboardSettings`, `debug` | Open the settings page; diagnostics for the output channel |

## The edit path

Every change to the file follows the same route. This is the part of the system that keeps
documents from being corrupted; read it in `src/extension.ts` (`applyFromWebview`) before
touching anything near it.

1. The webview applies the edit optimistically and sends `change` with the full text before and
   after, the source ranges (one group, or several groups applied in sequence), a `changeId` and
   the `baseRevision` it was computed on.
2. The host handles changes one at a time on a promise queue. It drops a change whose base
   revision predates the **conflict floor**, and rejects one from a revision it never sent.
3. The host refuses every edit of a document that VS Code would not let be edited, and drops Undo and
   Redo there (`src/host/documentAccess.ts`). `validateDocumentChangeClaim`
   (`src/shared/documentChangeValidation.ts`) then checks the claim against the live document text. For
   a task toggle the host first asks again whether the document can be edited, and checks that the
   edit is one character.
4. The host applies the ranges with a `WorkspaceEdit`, so the edit enters VS Code's Undo stack,
   and compares the result with the claimed final text. Sequential groups are verified between
   steps.
5. On success the host sends `setDocument` with `webviewAck`. On any mismatch it sends
   `webviewReject`, raises the conflict floor to that revision and shows a warning: the webview
   discards its optimistic state and everything it sent earlier is void.
6. After the snapshot that answers `ready`, the host sends a `host` snapshot only for a change
   event that carries content changes: an external edit, Undo or Redo. A save that leaves the
   text as it is changes only the dirty state and sends nothing; a snapshot of unchanged text
   could cross an edit that is on its way and roll it back. A save that changes the text, by
   trimming or formatting, is a content change like any other.
7. When an acknowledgement leaves no edit unanswered, the webview compares its text with the
   acknowledged text and applies that text if they differ. This restores an edit that a crossing
   snapshot rolled back while the host went on to accept it. In a table cell that still has
   focus the caret is placed at once, and the focus request the rollback left waiting for a
   render is dropped. During a source-editor composition nothing is applied: if a snapshot is
   waiting for the composition to end, the acknowledged text replaces it; a composition that
   began on rolled-back text is sent as it is, and the host rejects it.

Text is normalized to LF between the two sides (`normalizeDocumentText`) and mapped back to the
document's own line endings on apply (`mapNormalizedDocumentChangesToHost`), in one pass over the
text however many changes an edit carries: a replace all or many cursors send thousands.

Undo and Redo run in the host against the real document. CodeMirror's own history is installed
only so positions map correctly; it is not a second Undo stack.

## Tables

`src/shared/tableModel.ts` recognizes tables in the source. Each one is replaced in the editor by
a widget that draws real table DOM, including its row line numbers (decision A07). The source
lines stay in the document but are hidden and protected:

- A transaction that touches table source must carry an intent (`tableEditIntent` in
  `src/shared/tableSourceProtection.ts`): one cell, or a set of whole tables. The change is
  verified against the state it was computed from and dropped if it does not match.
- A change filter and a selection guard keep ordinary typing and the caret out of hidden table
  source. Cell edits go through annotated transactions written by
  `src/editor/table/tableSourceWrite.ts`.
- Refused edits raise an event the editor reports to the user; recent ones are kept for
  diagnostics and tests.
- Live Preview code asks the table model for protected ranges and leaves them alone.

Moving, sorting, aligning and duplicating are planned without an editor in
`src/shared/tableStructureEdits.ts`, as an order of old indexes or a block of rows; the order of a
sort comes from `src/shared/tableSort.ts`. `src/editor/table/tableReordering.ts` applies them as one
edit and takes the caret and the selection along with their cells. A drag
(`src/editor/table/tableReorderDrag.ts`) moves the real cells by transforms and changes no layout and
no text until the drop; where things go while it lasts is arithmetic over the places measured at its
start (`src/shared/tableReorder.ts`). The way from where a cell was seen to its new place is an
animation over a layout that is final already (`src/editor/table/tableReorderMotion.ts`), so the next
key never waits for it; whoever measures a cell takes `cellTravel` off. `src/editor/tableCreation.ts`
makes a table of a typed header row.

Column widths are computed from the text (`src/shared/tableColumnSizing.ts`) on every layout
pass. While a typing resize delay is set, each edit typed into a cell holds the widths the table
has; the hold ends when typing pauses for the delay, or at once when the focused cell, the
table's shape or the width available to it changes (`src/editor/table/tableLayout.ts`). The
setting reaches the layout as a data attribute on the document element, like the clipboard modes.

## Pointer gestures and selection

CodeMirror owns a pointer selection that starts in its content. Two places adjust that:

- The line-number gutter is outside the content, so `src/editor/documentClipboard.ts` owns a
  gesture that starts there, with the drag model it uses for selections that cross tables: the
  selection begins at the text edge of the row under the pointer. Line numbers cannot be selected.
- A transaction filter in `src/editor/markdown/markdownRendering.ts` moves a pointer selection
  that would end inside a concealed task marker to the start of the task's text.

## Selected text

`src/editor/documentSelectionDecorations.ts` paints selections in a layer behind the text, by the rules of
the stock editor: a piece for each row. In a comparison its sides are at whole pixels from the edge of the page, as in stock and
up to a pixel beside the letters; the ordinary live editor keeps them within half a pixel of the letters. The dots and arrows on
selected spaces and tabs are one drawing in a layer above. As marks around each space they cut the text into
pieces, and its letters moved when it was selected. In the high contrast themes selected text has the theme's
`editor.selectionForeground`, by a mark that exists in these themes only. Selected table cells keep the
color of their text, because their fill is a light tint and not the theme's selection color.

## Occurrence highlight

`src/editor/occurrenceHighlight.ts` highlights the word at the caret or the selected text. In
prose the matches are mark decorations. Inside table cells the DOM must not change under the
caret, so the fill is painted through the CSS Custom Highlight API and the border by one
positioned box per match in a layer over the table; that layer exists only while the theme draws
a border. Find paints its matches in cells the same way; the shared parts are in
`src/editor/cellHighlight.ts`. The word at the caret has the theme's `editor.wordHighlightText`
colors and selected text its `editor.selectionHighlight` colors, as in the stock editor, so each has
a highlight name of its own.

A browser works a `::highlight` rule out for every element the rule matches, highlighted or not. With
thousands of cells that was a third of the time of each key. So `setCellHighlight` writes the names of a
cell's highlights on the cell, as `data-mlrt-highlight`, and each rule asks for its name there.

The background of an inline element is only as high as its font, so matches in rows below each
other would be striped. `src/editor/rowMetrics.ts` measures on hidden text how far a row reaches
above and below its letters and sets it as `--mlrt-row-*` on the editor. Marks in prose use it as
padding, which changes no layout. A highlight in a cell has no box to pad, so it is an underline
as thick as the row, below the letters. The query for a focused cell is read from the cell itself, and cells are repainted in a
microtask after the change that moved them, so the highlight is right in the frame the text
changes.

## Find and replace

Decision A28; behavior in section 11 of the [design spec](DESIGN_SPEC.md).

- `src/shared/findModel.ts` is pure. It compiles a query, finds matches in a string, plans the
  search domain of a document (prose segments between tables, then cells in row order), scans
  it in pieces that can pause, and plans a replacement: prose changes, and one edit per changed
  cell, each proved to keep its row's cells.
- `src/editor/find/findState.ts` keeps what was asked (query, options, replacement, whether the
  widget is open) in the editor state. What was found lives in the controller, tied to one
  exact document and one compiled query.
- `src/editor/find/findController.ts` is the view plugin. It searches while the widget is
  open, paints matches on the visible lines and in the mounted cells, moves the current match,
  and writes replacements. A replacement that touches prose and tables is two transactions
  dispatched as one editor update, so the edit path sees one change.
- `src/editor/find/findWidget.ts` is DOM only. The webview entry file mounts it in an element
  beside the editor's root, so the pointer and clipboard handlers bound to that root never see
  it. The Undo listeners there leave the widget's key presses to the widget and cancel the page's
  own Undo when it starts there; the widget keeps a history for each of its boxes.
- `src/editor/find/findReplace.ts` turns a replace plan into its transactions without a view,
  so what the table guard makes of them is unit tested.
- Keys are handled by a capture listener on the document, scoped to events from this editor or
  its widget. That is what lets a table cell, which CodeMirror does not hear, open find.

Nothing in `src/editor/find/` or `src/shared/findModel.ts` refers to VS Code (decision A30).
The host's part is two commands that post `findCommand`.

## Multiple cursors

Decision A29; behavior in section 12 of the [design spec](DESIGN_SPEC.md).

- `src/editor/multiCursor.ts` allows several selections and adds two keymaps. One, at the
  highest precedence, binds the arrow keys, Home, End, Backspace, Delete, Enter and Escape to
  CodeMirror's commands, and each binding declines unless several cursors exist; so with one
  cursor every existing key path is untouched. The other holds the commands that create
  cursors. The occurrence commands are planned by pure functions over the editor state, using
  the find model, and say how many matches lay in table cells.
- `tableSafeSelection` in `src/shared/tableSourceProtection.ts` is what the selection guard
  dispatches: among several cursors it removes any caret in table source; a lone caret is moved
  beside its table as before.
- `src/editor/documentClipboard.ts` branches at the top of copy, cut and paste when several
  selections exist and handles them as plain text; everything below those branches still reads
  one selection.
- Selection painting and the reveal rules already walked every range.

## Live Preview

The CodeMirror Markdown tree (GFM, frontmatter and wikilinks enabled) classifies the document;
there is no second parser. Inline styling uses marks, concealment uses replacement decorations
bound to source ranges, and anything that changes layout is provided by a state field. Reveal
depends on the caret, the selection, focus and composition, in the order the spec's section 3
gives. `markdownRendering.enabled` reconfigures the editor in place through a compartment.

## Wikilinks

Which file a wikilink names is decided by a pure function over a listing of file names
(`src/shared/wikiLinkResolution.ts`); the rules are in section 6 of the spec. The host owns the
listing (`src/host/workspaceNoteIndex.ts`): one per workspace folder, made by one file search
when a live editor in that folder first follows or shows a wikilink or asks for suggestions, held in
memory, made again at most twice a second while files are created or deleted, one search at a time, and dropped
with its watcher when the last editor that used it closes. Editors are counted by their own
session token, so two editors of one document are two users. Opening a link uses the listing
inside the existing link request, after the same session, revision and source checks, so the
webview never names a file to open. That request runs in the edit queue, so it takes the listing
as it is and waits for nothing: not for a first listing, and not for the call that opens the
other editor, which can settle only when VS Code has finished with the tab it replaces. A file
search that fails, or does not answer in thirty seconds, is tried again with a growing delay.

Dimming is separate and cosmetic. A view plugin (`src/editor/markdown/markdownWikiLinkStatus.ts`)
collects the wikilinks in the visible ranges, asks the host about the note paths it has no
answer for, and marks the ones the host says do not exist. Its answers are kept per view, up
to 2,000 of which the oldest go first, by a small class that needs no editor (`WikiLinkAnswers` in
`src/shared/wikiLinkStatus.ts`). When the host reports that a folder's names changed, which it does only to the editors
that asked about that folder, the answers are asked for again and the old ones stay painted
until they are replaced. It adds a mark, which changes no layout. A table draws its links itself
and marks them with the same answers; since it draws all of them, it asks only while there is
room, so a table with more links than are kept cannot ask without end.

A link in a cell is followed by `src/editor/table/tableCellLinks.ts`. The request carries the
table's start, the row and the column besides the range, and the host finds the link again with
its own table parser (`src/shared/tableCellLinks.ts`).

Notes are created by `src/host/noteCreation.ts` alone, for a followed link, the Explorer command
and daily notes. The rules for the path are pure (`src/shared/newNotes.ts`). For a followed link
`findLinkedFile` in `src/host/workspaceNoteIndex.ts` searches the disk for the name first; this
is the one search that a link request, and the edits behind it, wait for, five seconds at most.

Property names and tags are one CodeMirror completion
(`src/editor/markdown/markdownSuggestions.ts`). Notes, titles and dates are not, because
CodeMirror's list follows the text's caret and cannot work in a table cell, which is an editable
element of its own. They belong to one controller (`src/editor/suggest/suggestController.ts`) that
owns up to two lists, the keys while they are open and the keys held while an answer is on its
way. What it needs of the text or a cell goes through one interface with two implementations
(`src/editor/suggest/suggestPlace.ts`): the line and caret, the way back after the focus was
elsewhere, and writing. The text writes one CodeMirror transaction; a cell writes through
`editTableCell`, so the table's claim, its refusal and its single Undo step stay as they are. What
is written is planned by pure functions over a line (`src/shared/inlineSuggestions.ts`,
`src/shared/dateSuggestions.ts`), and each source only says what can be completed and what a row
writes (`src/editor/suggest/linkSuggestions.ts`, `src/editor/suggest/dateSuggestions.ts`). The
folder must not import `src/editor/table/tableCellEditing.ts`, which imports it in turn. Dates are
parsed in the webview, by `chrono-node` behind `src/shared/naturalDates.ts`; titles are written by
the host (`src/host/noteTitles.ts`), which knows the folder. Notes, titles and tags come from a provider the webview supplies, which posts
`requestSuggestions` and resolves on the matching `suggestions` or after five seconds; without a
provider (a document in no folder, rendering off) only property names are offered. The host
answers from the listing and from `WorkspaceNoteMetadata`, which reads the folder's notes when
suggestions are first asked for there, eight at a time, from the open editor's text where there
is one, reads a note again after its watcher reports a save, and is dropped with the listing's
users. For a tag request the note being edited counts by its current text instead, without its
properties. A chosen entry is written by one ordinary transaction, so it reaches the host as an edit
claim like any typing.

## Spelling and grammar

The engine is `harper.js`, WebAssembly that takes about 400 MB once it runs. It runs in a worker thread
of the extension host, from a bundle of its own (`src/host/proofingWorker.ts`), started when a live
editor first asks and ended with the last one (`src/host/proofingService.ts`, after the pattern of
`src/host/diffService.ts`). The worker passes the engine's file, `dist/harper.wasm`, to it as bytes and
refuses every other request, so it cannot reach the network. It is ended when it says nothing for 45
seconds, and after three failures in a row it is not started again. A text that fails is asked about
once more, alone, and then left, so it does not keep the others from being checked.

- **Which text.** `src/shared/proseBlocks.ts` walks the syntax tree the editor already has and returns
  the prose of the visible lines, block by block, each with a map from its letters to the source. Code
  and other parts that are not prose become one stand-in, so that a sentence keeps its shape. A table
  cell is read from its displayed value by the cell parser. The time for it is bounded and has tests.
- **Questions.** The page posts `checkProse` with texts, never positions, and gets `proseIssues`. Both
  sides keep answers by text, so scrolling back and Undo ask nothing. A question does not wait behind
  edits and changes nothing. `rulesKey` names the settings an answer was given under; when they change,
  the page drops its answers.
- **Which issues.** `src/host/proofreader.ts` sorts the engine's rules into spelling, grammar and style,
  leaves out rules that are mostly wrong on Markdown, adds accepted words and ranks the corrections
  (`src/host/proofingRanking.ts`).
- **Underlines.** Marks in the text. In a cell and in a callout's title at rest, which are not the
  editor's text, they are CSS highlights, as occurrences are. Neither changes the layout.
- **Writing.** `proseCorrection` turns a correction into the smallest edit of the source, or into none
  when it would cross concealed syntax. The text writes a CodeMirror transaction, a cell goes through
  `editTableCell`.
- **Settings.** `proofingAction` asks the host to add a word, turn a rule off, ignore an issue or flip a
  switch. `src/host/proofingSettings.ts` writes one after another and reads the lists of the user and of
  the workspace together.

## Comparisons

A comparison is a session like the live editor's, opened by the same `openSession` in
`src/extension.ts` with one more argument, so both editors share the edit path above. State that
belongs to an editor is kept under its view type and document (`editorKey`), because a file can be
open in both.

- **Opening.** The toggle on a stock Markdown diff remembers which original belongs to the file
  (`ComparisonStore`, workspace storage), opens the file with the second view type in the same
  group and closes the stock tab. `vscode.openWith` replaces a preview tab by itself. VS Code asks
  about unsaved changes before it closes a diff tab, except when the group also shows the plain
  file; with unsaved changes the toggle therefore opens the plain file, closes the diff, and turns
  the plain tab into the comparison. That last step takes the focus and works on the active editor, so
  where the focus has to stay elsewhere the comparison opens beside the plain tab instead.
- **Choosing the original.** `compareWith` in the entry file asks `chooseComparison`, which fills one quick pick
  from several sources, each as it answers. What the rows are and in which order is decided in
  `src/shared/comparisonChoices.ts`, without VS Code. Commits and branches come from the API of the built-in
  Git extension, and their texts through its `git:` documents. VS Code has no API for the saves it keeps: the
  folder it has for each file is read from the user data folder, with the listing in it for times and reasons, which
  can be minutes old. The
  texts come through VS Code's own `vscode-local-history` documents. The text on disk is a document of this
  extension (`SavedTextProvider`). It is read again after every save in VS Code, and when the system reports that
  the file changed, which covers other programs. That report alone is not enough: it can come late or never.
- **Opening by itself.** `onDidChangeTabs` reports stock diffs that open or come to the front, and
  `AutomaticComparisons` (`src/host/automaticComparisons.ts`) says which of them to replace. A tab is
  marked while it is replaced, so that events of its own swap start nothing, and when it is read raw;
  that mark goes when the tab closes. Swaps share the queue of the eye button. A swap waits until
  both texts are in the stock diff, because VS Code moves the focus only then, and asks whether the
  diff has it: a dry run of the built-in `diffEditor.switchSide` answers only then, and the active text editor says that it is this diff. No API tells it.
  The extension starts with the window (`onStartupFinished`), or it would miss the first comparison.
- **Changes.** `ComparisonSession` holds the original and compares again shortly after either side
  changed. VS Code releases documents no editor shows, so the original is matched by address and
  read again when it is released. `computeDocumentDiff` runs `@vscode/diff`, the only importer of
  that package, and verifies its result. It runs in a worker thread (`DiffService`), because it may
  take seconds on a long text with small edits everywhere. A session has one comparison under way at
  most. A page that opens waits 250 ms for the changes; after that it shows both texts, and the
  changes follow. When the worker fails, everything counts as changed.
- **Tables.** `withTables` refines the verified result in the worker: it pairs the tables a change
  touches, then columns, rows and cells, and turns rows that differ into changes of their own.
  `coversEveryDifference` checks its answer; when that fails, the engine's stays. Long tables are
  divided at rows that are equal on both sides before rows are aligned, which bounds the time.
- **Drawing in tables** adds to the DOM of the ordinary `TableWidget` and never to its model:
  classes on rows and cells, rows with `mlrt-table-gap`, a least height on the lower row of a pair,
  and a CSS highlight for characters. Code that counts the rows of a table asks `tableBodyRows`,
  which leaves the gaps out.
- **What the page shows** are changes for the text it has: until the answer to an edit arrives, the
  earlier ones are mapped through the edit. New colors and gaps wait while text is composed or a
  table is dragged in. Keys, Undo and commands act on the side that has the focus; commands that
  edit are refused in the original.
- **Two editors on one page.** State that used to be one per page (table selection, selection
  ownership, clipboard) is one per editor. Page-wide listeners ask which editor an element is in.
- **Leveling.** `comparisonMeasuring` runs inside CodeMirror's own measuring round, so gaps and
  the scroll position of the other side are right before the frame is painted. Gaps come from
  lines measured on both sides only; see section 13 of the [design spec](DESIGN_SPEC.md).
- **Bringing changes over.** `Reverts` finds the edits for a block or a selection from the two texts and
  their diff, and `revertInTable` those inside a table compared by cell. `selectedSource` turns a
  selection into the source that is shown as selected. Every row written is parsed again before it is
  used. The controller dispatches the edits as one transaction, with the claim `tables` when they are
  all inside tables, and from there they are an edit like any other. It does so only while the text is the one the diff was made from.
- **Inline view.** Both editors stay in the page and stand in the same box. `inlinePieces` cuts the
  changes into pieces that can stand above each other, `inlineView` says which lines of the original
  show and which arrow they belong to, and leveling makes the room for them as for any gap.
  `wovenTables` finds the old rows a table takes in; they are drawn like the rows for gaps. The view
  commands write the stock settings (`src/host/diffSettings.ts`), and the page follows those.
- **Unchanged regions.** The controller holds them as lines (`Region`): a full extent, and how much of
  it shows above and below. `findRegions` makes them for each new diff and carries over what was on
  show; `cutAtTables` ends them at tables. The state field of each side draws a bar as a block
  replacement of the highest precedence over whole lines, whole tables included, and maps it through
  edits to whole lines. This is the one rendering that covers the source of a table: the table is
  not drawn at all then, and a caret that gets there shows it first (A44). In a table that is only
  partly in a region the rows keep their elements without height, so that Find can reach them.
- **Hidden lines and keys.** `src/editor/hiddenLines.ts` holds what both the text and the tables need to
  know: which lines a comparison leaves out (a facet), where the keys come out beyond them, and how
  lines join. The browser deletes in ordinary text, and beside a gap or a bar it would join whatever it
  finds beyond, so a comparison handles deleting at the ends of a line itself, and refuses typed
  edits that reach over hidden lines nobody selected. An ordinary live editor has none of this.
- **Styles.** `media/liveDiff.css` is added to the page of a comparison only. Lines and cells are
  colored by inset shadows: they lie over any background of their own, and a gradient of one color
  would be drawn with a grain. Changed characters are the outermost mark, so that a change is one box.
  What depends on where a line wraps, the color to the end of a row and the frames of high contrast,
  is drawn by a layer that measures the rows on show (`src/editor/diff/rowEnds.ts`). The line at the left
  of the scrollbar is in that layer too, above the text and below the bars of hidden lines. The images the
  signs are cut from depend on the display alone, so they are a style sheet of the page that
  `src/editor/diff/signs.ts` writes once, and not custom properties, which each row of a table would work out again.

## Paste

`src/editor/documentClipboard.ts` turns the clipboard into Markdown. Rich content is sanitized
and converted. Automatic paste first asks whether the plain text is the source of that content:
text a VS Code editor copied, preformatted text with colors, or Markdown beside its rendering.
The rule is pure and lives in `src/shared/clipboardPasteSource.ts`; the clipboard module only
counts the structure of the sanitized content for it. When the rule says yes, the plain text is
pasted unchanged. The same happens when the caret or the selection is in the text of a code block
or of inline code (A38); `src/editor/markdown/markdownCodeContext.ts` reads that from the syntax
tree, without parsing.

## Code highlighting

Code blocks are colored with VS Code's own grammars and the active theme. The host collects
grammar and theme data (`src/highlighting/`) and hands it to the webview with the Oniguruma
WebAssembly binary from `dist/onig.wasm`; the webview tokenizes
(`src/editor/markdown/browserCodeHighlighting.ts`). The host still answers
`requestCodeHighlighting` with tokens, but the page no longer asks. Nothing is downloaded. Until that engine is ready, and whenever it is unavailable, the six CodeMirror
grammars bundled in `src/editor/markdown/markdownBlocks.ts` color the code instead.

## Build and package

- `npm run compile` type-checks with `tsc` into `dist/` (tests included), bundles the webview with
  esbuild as one IIFE script, bundles the host as CommonJS with `vscode` external and the diff
  worker beside it, and copies the WebAssembly asset.
- The package holds twelve files: the manifest, README, license, third-party notices, the host
  bundle, diff worker and WebAssembly binary from `dist/`, and the five files in `media/`. `.vscodeignore`
  excludes everything, then lets back in the files outside `media/` by name and everything in
  `media/`. A new file in `media/` ships by itself; any other only when it is added there on purpose.
- `scripts/build-and-install.mjs` installs from the lockfile, packages, reinstalls into the local
  VS Code and compares the installed files with the build byte for byte. It refuses anything but a
  clean `origin/main` unless it is given `--try`. The version is the one in `package.json` plus the
  commits on this line of history since it was last changed there; the file is not modified.
- `scripts/shared-lock.mjs` lets one host check, and one install, run at a time on a computer. A
  lock is a loopback port, which the system frees when the process ends.
