# Session 2026-12-31: host checks without a window

Status: open · Updated: 2026-12-31

## State now

- Working on: the trial of P16, finished and recorded in milestone 28
- Next step: a shared driver for the host checks, starting with the code-highlighting check
- Waiting on a decision: P16, whether the hidden runs become gates
- Uncommitted: clean
- Installed: unchanged

## Direction

- 2026-12-31: host checks stay off GitHub; A34 is unchanged
- 2026-12-31 → P16: host checks should not take over the desktop while they run

## Checkpoints

### 1. The save and typing check runs without a window

- Learned: a released VS Code server ignores the development path of an extension; a link in its extensions folder works
- Learned: the server starts in Restricted Mode, which turns the extension off
- Learned: ten host checks choose a random port without checking that it is free, although `freePort` exists
- Checks: recorded in milestone 28
- Open: whether the other checks pass without a window
