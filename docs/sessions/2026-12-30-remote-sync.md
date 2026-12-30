# Session 2026-12-30: working from several computers

Status: closed · Updated: 2026-12-30

## State now

- Working on: nothing; the synchronization with the remote is built and documented.
- Next step: see the SessionStart report and the Stop check once in a live session, then correct the
  status line in `.claude/README.md`.
- Waiting on a decision: nothing.
- Uncommitted: clean.
- Installed: not part of this session's change; nothing that ships was touched.

## Direction

- 2026-12-30 → A49: a session starts from the newest code on the remote and ends with all of its work
  there, on every computer and for every agent.
- 2026-12-30 → A50: GitHub deletes merged branches and refuses force pushes on every branch.

## Checkpoints

### 1. Synchronization with the remote

- Decided (agent): only fast-forwards happen by themselves; everything that needs judgment is named.
  Unfinished work is pushed at the end of a turn too.
- Learned: a local branch from before the history rewrite (A25) shares no commit with `main`. A rule
  to push everything would have published it, so such a branch is recognized and never offered.
- Learned: after an update from the remote, file times no longer tell which journal is newest. The
  start of a session now goes by the date in the header.
- Rejected: letting a hook commit and push by itself, because it cannot tell whose changes they are.
- Rejected: joining lines of DECISIONS and PROGRESS automatically with git's union merge, because two
  edits of one line would both stay without a conflict to show it.
- Checks: in PROGRESS, milestone 23.
- Open: nothing; P15 was carried out under A50.
