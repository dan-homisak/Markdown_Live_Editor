# Session 2026-12-31: host checks without a window

Status: open · Updated: 2026-12-31

## State now

- Working on: moving the host checks to the shared driver, recorded in milestone 29
- Next step: a desktop run of all checks
- Waiting on a decision: none
- Uncommitted: clean
- Installed: unchanged

## Direction

- 2026-12-31: host checks stay off GitHub; A34 is unchanged
- 2026-12-31: the sharp ends of the marks beside the scrollbar stay; the comparison check ignores only the blended row of pixels the stock editor has there
- 2026-12-31 → A57: host checks should not take over the desktop while they run

## Checkpoints

### 1. The save and typing check runs without a window

- Learned: a released VS Code server ignores the development path of an extension; a link in its extensions folder works
- Learned: the server starts in Restricted Mode, which turns the extension off
- Learned: ten host checks choose a random port without checking that it is free, although `freePort` exists
- Checks: recorded in milestone 28
- Open: whether the other checks pass without a window

### 2. A shared driver, two screens, three defects fixed

- Learned: VS Code in a browser saves by itself, starts light and never has the window's focus; the driver evens this out
- Learned: `Runtime.evaluate` needs `userGesture` before a page without focus lets a webview take the keyboard
- Learned: many checks assumed a window of 1200 x 800; text that has to wrap is now measured against the window
- Checks: recorded in milestone 29
- Open: whether each moved check catches a deliberate defect as its desktop run does

### 3. The text edge at 125 %

- Learned: stock paints text from a whole device pixel, the later one at a tie; a page paints from the fraction, so equal layout numbers can still look one pixel apart
- Learned: a check that stops at its first difference hides the later ones; the inline layout and wrapped cells came to light only past it
- Checks: recorded in milestone 29
- Open: the faint lines between rows of changed text in a cell, and whether the sharp marks beside the scrollbar should count as a difference

### 4. The rest of the two screens

- Learned: an underline is painted from a rounded pixel with a rounded thickness, so rows of 22.5 device pixels overlap; backgrounds with shared edges do not
- Learned: letters stand a fraction off the middle of their row, so the middle between two rows of letters is not the edge between the rows
- Learned: VS Code can make a page one CSS pixel higher than its own editor, so a mark beside the scrollbar may round to the next device pixel; the page cannot know
- Learned: the first rule for the blended row let marks pass that were all a pixel off; a deliberate defect showed it, in both directions
- Learned: the stock diff remembers the caret of the original side for a file opened before
- Checks: recorded in milestone 29
- Open: a desktop run of all checks, which takes the foreground
