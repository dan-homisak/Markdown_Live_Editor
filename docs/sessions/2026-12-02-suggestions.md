# Session 2026-12-02: suggestions while typing

Status: closed · Updated: 2026-12-29

## State now

- Working on: suggestions after `[[` and in the `tags` property (A32): built, reviewed,
  corrected and verified; milestone 9 in PROGRESS.
- Next step: use it in a real folder of notes. Later P12 steps each need their own approval.
- Waiting on a decision: nothing. Q12 and Q13 stay open.
- Uncommitted: nothing; the feature is on the branch `suggestions-fixes-and-checks`.
- Installed: 0.1.247, the working tree with milestone 9.

## Direction

- 2026-12-02 → A32: typing `[[` adds `]]` and lists the folder's notes; arrows or a click
  choose; a chosen note leaves the caret after `]]`; the `tags` property lists the tags used in
  the folder's notes; the list is drawn like VS Code's suggest widget in the active theme.

## Checkpoints

### 1. Built and checked

- Decided (agent): the host ranks and answers each request (`requestSuggestions`); notes and
  tags never travel to the webview as a whole list. Choices are listed in A32.
- Learned: CodeMirror shows a list it is waiting on as disabled, and the arrows and Enter then
  fall through to the editor. In a wikilink they are held and replayed when the answer arrives.
- Learned: the stock suggest widget in VS Code 1.146 is rounded by the workbench's
  `--vscode-cornerRadius-large` (8 px), rounds its chosen row the same way, starts its label
  23 px in, and opens with its left edge at the caret. Measured in the host check, then matched.
- Learned: Monaco renders spaces in a view line as no-break spaces, and focus reaches the stock
  editor by a click, not by focusing a textarea.
- Checks: unit tests and the wikilink host check, 18 of 18; rendering, release and properties
  runs as recorded in PROGRESS once it is written.

### 2. Review and corrections

- Learned: the review found no blocker. Corrected after it: held keys replayed out of order,
  Backspace inside code, a YAML comment lost when a tag was chosen, the edited note's stale
  tags, aliases that break a link, an uncapped tag query, a wait on every keystroke in a large
  folder, dependent host-check sections, and three missing license notices. Details in the
  milestone 9 review section of PROGRESS.
- Learned: at 50,000 files a query costs the host 9 to 22 ms.
- Open: three gaps recorded in PROGRESS known gaps, none blocking.
- Checks: unit tests, wikilink check 18 of 18 and property cases 5 of 5 on the final tree.
