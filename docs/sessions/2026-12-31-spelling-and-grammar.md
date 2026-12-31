# Session 2026-12-31: spelling and grammar

Status: closed · Updated: 2026-12-31

## State now

- Working on: nothing. Spelling and grammar are finished on `spelling-and-grammar` (milestone 28, A57).
- Next step: the pull request, the merge once its checks are green, and `./Build_and_Install` at `origin/main`.
- Waiting on a decision: nothing.
- Uncommitted: clean.
- Installed: unchanged until the merge.

## Direction

- 2026-12-31 → A57: `harper.js` 3.2.0 (Apache-2.0, offline, English) is approved as a bundled
  runtime dependency for spelling and grammar. It brings `fflate` (MIT).
- 2026-12-31 → A57: corrections are the first rows of the right-click menu itself, never in a
  submenu, with the best one highlighted; dictionary and ignore rows follow, then the existing rows.
- 2026-12-31 → A57: checking covers prose in every Markdown construct: callouts (title and body),
  quotes, lists, tasks, table cells, footnotes, link labels, HTML text and sentences in properties.
- 2026-12-31 → A57: underlines and hover corrections each have a switch, also at the end of the
  menu; selecting or double-clicking an underlined word opens the corrections at the word.
- 2026-12-31 → A57: custom words are a user setting, with a workspace list that counts as well.
- 2026-12-31 → A57: settings under `markdownLiveRenderTables.proofing.`: `spelling`, `grammar`,
  `underlines`, `suggestOnHover`, `suggestOnSelection` on; `style` off; `dialect` American;
  `customWords`, `disabledRules` empty. Alt+F7 goes to the next issue.
- 2026-12-31 → A57: automatic correction while typing and languages other than English are left out.

## Checkpoints

### 1. Engine measured, rendering read

- Learned: the engine's own loader breaks on `file://` paths with spaces and on Windows. Reading the
  bytes and passing a `blob:` URL works and needs no network. The slim WebAssembly file (20.3 MB)
  gives the same results as the full one.
- Learned: start-up takes about 0.45 s and 400 MB, up to 600 MB after a long document, so it belongs
  in a worker thread that ends when no live editor needs it. A paragraph takes 1 to 8 ms, unknown
  words more the first time. Very long letter runs blow up its memory: mask words over 60 letters.
- Learned: the rule `SplitWords` hijacks misspellings and must stay off. With it off, corrections
  re-ranked by weighted edit distance, and swaps of neighboring letters verified by the engine, the
  right word came first for 65 of 70 common misspellings, against 52 as delivered. A first-letter
  penalty must not apply when the first two letters are swapped.
- Learned: many rules are advice and noisy on ordinary notes (title case, Oxford comma, long
  sentences, `Expand*`, dashes, spaces, compound nouns): they belong under `style`.
  `SentenceCapitalization` does not apply to fragments such as cells, list items and headings.
- Learned: an accepted lower-case word also accepts its capitalized form, not the other way round.
- Learned: only a callout title at rest is drawn by a widget (`PreviewWidget`), so a CodeMirror mark
  cannot show there. Its underline is a CSS highlight over the widget's text node, and hit testing
  maps it back to source. Links, emphasis, HTML text and properties keep their real text.
- Learned: tables parse as plain paragraphs, so their ranges come from `getParsedTables`.
- Decided (agent): underlines use `text-decoration: underline wavy`, in marks and in `::highlight()`,
  because the page's policy allows no `data:` images. Nothing in the policy changes.
- Decided (agent): a correction changes only the letters that differ, and is not offered when it
  would cross hidden syntax.
- Checks: `npm ci` and `npm run compile` completed. No unit, host or documentation check has run for
  this feature.
- Open: another branch, `hidden-host-checks`, changes how host checks start. If it merges first, the
  new check uses its driver.

### 2. Engine, page and wiring written

- Decided (agent): `src/shared/proseBlocks.ts` finds the prose and maps it back; `src/host/proofreader.ts`
  runs in `dist/proofingWorker.js` through `src/host/proofingService.ts`; `src/editor/proofing/` holds the
  controller, the card and the menu rows. Settings and ignored issues are in `src/host/proofingSettings.ts`.
- Learned: a pattern with nested repeats, and reading the last character of a string that is still being
  joined, each made one screen of a large document cost over a second. Both have a speed test now.
- Learned: on 440,000 characters of this repository's prose nearly every finding of `MissingPreposition`,
  `MissingTo`, `WrongNegative`, `MassNouns`, `SingleBe`, `OutOfDate` and `DoubleClick` was a false alarm, so
  they count as style, which is off. `SplitWords` is always off.
- Learned: the possessive of a custom word must be added to the engine as a word of its own.
- Checks: unit tests 327 of 329. The README does not list the new settings yet, and one stand-in for
  VS Code lacked `inspect`, as did the one in the lifecycle check; both stand-ins are completed.

### 3. The host check, and what it and its pictures found

- Learned: a `DOMRect` has no properties of its own, so spreading one gives nothing. The card stood at the
  window's left edge because of it, which the types do not show. The check now asserts where the card is.
- Learned: `announceEditorStatus` is a visible message. What only a screen reader needs has its own element.
- Decided (agent): the right-click menus may be as high as the window. With the new rows the table's menu no
  longer fitted into its 430 px, and the switches were out of sight.
- Decided (agent): corrections prefer a word with the same last letter, and count a missing e of `-ed` and a
  silent h as small mistakes. First correction right for 122 of 127 common misspellings, 116 before.
- Learned: the published files of `harper.js` contain copies of `fflate`, `mimic-fn`, `p-lazy` and
  `p-memoize`, which an inventory by package folder does not see. `scripts/record-markdown-bundle-impact.mjs`
  now finds such copies and fails without their notice. It also built the webview without the flags of the
  real build, so its earlier sizes were of a larger file than the one shipped.
- Checks: `scripts/edh-proofing-check.mjs` 41 of 41 in the default theme.
- Learned: the browser draws a wavy underline only in fixed steps: a period of 5.4 px up to a width of 1.3 px,
  then 7.5 px. The stock squiggle is a picture with a period of 6 px, and the page's policy allows none. A cell
  can only have a text decoration, so text and cells share it. Its place is that of the stock one, at the foot
  of the row, within 0.3 px, held by the case `the line stands where a stock editor draws it`. What still
  differs is the period and slightly rounder, thinner strokes.
- Checks: the card and the menu opened in the default, a light and a high-contrast theme. High contrast marks the
  chosen row by a border, which the right-click menus did not draw before.
- Checks: typing in a note of 10,000 lines, 186 keys each: a median of 25.3 ms a key to the next frame with
  checking on and off alike, 28.8 and 29.7 ms at 95 percent, no task over 50 ms.

### 4. Gates

- Checks: after a clean `npm ci`, 329 unit tests, both bundle checks, 75 agent tooling tests, documents and
  privacy pass. Host checks passed so far: visual, keys, structure, toggle, save, editing surface, editor state.
- Open: the review against the invariants had not reported yet at this point.
- Learned: the review against the invariants found one blocker and eight defects, to be fixed before the pull request, a failing
  test first where the logic is pure: (1) `src/shared/proseBlocks.ts` reads a table inside an HTML block or the properties as
  prose, and Alt+F7 then selects hidden table source; (2) `scripts/build-and-install.mjs` does not verify `dist/proofingWorker.js`
  and `dist/harper.wasm`; (3) a word in a cell is marked while it is typed; (4) a change that comes while the page is hidden is
  not checked later; (5) Alt+F7 from a cell without prose starts at the top; (6) Alt+F7 stops at a table in a folded list item;
  (7) three engine failures in all, not in a row, end checking; (8) a late answer is shown during composition; (9) correcting
  `[text][]` breaks its reference. Notes taken up: choose the first menu row only when it is a correction, a short `rulesKey`,
  `titleRanges` once per paint.
- Done: all nine fixed, and the notes taken up; six new host cases, each seen failing on the build before. The engine is also ended when
  checking is switched off.
- Learned: `harper.wasm` names 66 Rust libraries; the npm package carries none of their license texts. The notices list them with
  license and source. Adding the texts is open, and needed before publishing.
- Next step: the whole host series on the fixed build, results into PROGRESS milestone 28, then pull request, merge, install.

### 5. Closed

- Checks: every gate of `test:all` passes on the finished tree; results are in PROGRESS.
- Learned: the rendering check pressed the shortcut after a fixed time and twice found no editor on a very busy computer. `main` and
  this branch open equally fast. It waits for the button and the editor now.
- Open: the license texts of the libraries inside `harper.wasm`, before the extension is published (PROGRESS, known gaps).
- Done afterwards, on branch `engine-licenses`: the license texts of the 66 libraries are in the notices, from the registry's archives,
  and the bundle record fails when one is missing.
