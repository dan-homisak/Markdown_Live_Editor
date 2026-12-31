# Session 2026-12-31: spelling and grammar

Status: open · Updated: 2026-12-31

## State now

- Working on: spelling and grammar checking in the live editor, on branch `spelling-and-grammar`.
- Next step: `scripts/edh-proofing-check.mjs`, a host check of every place, menu, card and switch;
  then README, spec, ARCHITECTURE, TESTING, DECISIONS, PROGRESS, notices, and the pull request.
- Waiting on a decision: nothing.
- Uncommitted: clean. Engine, worker, page, menus, settings and commands are written and compile;
  nothing has run in a VS Code window yet.
- Installed: unchanged by this branch.

## Direction

- 2026-12-31, pending: `harper.js` 3.2.0 (Apache-2.0, offline, English) is approved as a bundled
  runtime dependency for spelling and grammar. It brings `fflate` (MIT).
- 2026-12-31, pending: corrections are the first rows of the right-click menu itself, never in a
  submenu, with the best one highlighted; dictionary and ignore rows follow, then the existing rows.
- 2026-12-31, pending: checking covers prose in every Markdown construct: callouts (title and body),
  quotes, lists, tasks, table cells, footnotes, link labels, HTML text and sentences in properties.
- 2026-12-31, pending: underlines and hover corrections each have a switch, also at the end of the
  menu; selecting or double-clicking an underlined word opens the corrections at the word.
- 2026-12-31, pending: custom words are a user setting, with a workspace list that counts as well.
- 2026-12-31, pending: settings under `markdownLiveRenderTables.proofing.`: `spelling`, `grammar`,
  `underlines`, `suggestOnHover`, `suggestOnSelection` on; `style` off; `dialect` American;
  `customWords`, `disabledRules` empty. Alt+F7 goes to the next issue.
- 2026-12-31, pending: automatic correction while typing and languages other than English are left out.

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
