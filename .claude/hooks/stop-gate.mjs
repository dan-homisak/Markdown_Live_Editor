#!/usr/bin/env node
// Stop hook. Before Claude finishes a turn it runs three checks on every checkout the session
// worked in and, when one fails, asks Claude to fix the problem first. Silent when all pass.
//
// 1. Privacy, on every turn: no file git would commit may contain a home-directory path or a
//    privately listed name (scripts/check-privacy.mjs). The repository is public.
// 2. Documentation, when an agent document changed during the turn: scripts/check-docs.mjs.
//    Changes are found by modification time, so shell edits count too. The files in scope come
//    from `scripts/check-docs.mjs --list`, so fixtures and samples never trigger it.
// 3. Remote, on every turn: work the session did is committed and pushed, so that every other
//    computer and agent can see it (scripts/sync.mjs). What was there when the session started,
//    and what Claude left alone after being asked once, is not asked about again until it changes.
//
// It continues at most once per turn (stop_hook_active).
//
//   node .claude/hooks/stop-gate.mjs   (hook input JSON on stdin)

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeUnsaved, unsavedWork } from '../../scripts/sync.mjs';
import { clip, loadState, projectRoot, readInput, relPath, saveState, workingRoot } from './lib.mjs';

export const REASON_LIMIT = 2000;

function runScript(root, name, args, timeout) {
  return spawnSync(process.execPath, [join(root, 'scripts', name), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout,
  });
}

const outcome = (result) => ({
  ok: result.status === 0,
  output: (result.stderr || result.stdout || result.error?.message || '').trim(),
});

export const runCheckDocs = (root) => outcome(runScript(root, 'check-docs.mjs', [], 50_000));
export const runCheckPrivacy = (root) => outcome(runScript(root, 'check-privacy.mjs', [], 50_000));

// Absolute paths of the documents the checker covers; empty when the checker cannot run.
export function listDocs(root) {
  const result = runScript(root, 'check-docs.mjs', ['--list'], 20_000);
  if (result.status !== 0) return [];
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => join(root, line));
}

export function changedDocs(root, sinceMs, list = listDocs) {
  return list(root).filter((path) => {
    try {
      return statSync(path).mtimeMs > sinceMs;
    } catch {
      return false;
    }
  });
}

// Returns the reason to keep working, or null.
export function docsGate({ root, turnStartMs, check = runCheckDocs, list = listDocs }) {
  if (!turnStartMs) return null;
  const changed = changedDocs(root, turnStartMs, list);
  if (!changed.length) return null;
  const result = check(root);
  if (result.ok) return null;
  const files = changed.slice(0, 5).map((path) => relPath(root, path)).join(', ');
  return (
    `Docs check failed after documentation edits in this turn (${files}). ` +
    `Fix these, then rerun node scripts/check-docs.mjs:\n${result.output}`
  );
}

export function privacyGate({ root, check = runCheckPrivacy }) {
  const result = check(root);
  if (result.ok) return null;
  return (
    'Privacy check failed: a file that would be committed to this public repository contains a ' +
    'home-directory path or a privately listed name. Remove it (see "Public repository" in ' +
    `AGENTS.md), then rerun node scripts/check-privacy.mjs:\n${result.output}`
  );
}

// The work in these checkouts that is not on the remote, without what was left alone knowingly.
export function unsavedIn(roots, leftAlone = {}, look = unsavedWork) {
  return roots.map((root) => look(root)).filter((work) => work && work.fingerprint !== leftAlone[work.root]);
}

export function remoteGate({ project, unsaved }) {
  if (!unsaved.length) return null;
  const where = (root) => relPath(project, root) || 'the project folder';
  return [
    'This session\'s work is not on the remote yet, so no other computer or agent can see it:',
    ...unsaved.map((work) => `- in ${where(work.root)}, ${describeUnsaved(work)}`),
    'Once the checks pass, commit what belongs to the task on its own branch, never on main, and push ' +
      'it, unfinished work included. If the task is complete, go on with the pull request (docs/ENGINEERING.md, ' +
      '"Branches and parallel work"). Leave changes this session did not make, and work that is not to be ' +
      'pushed, and tell the user which they are.',
  ].join('\n');
}

// What to remember as left alone when Claude stops after having been asked. Commits that appeared
// since then were made in answer to it and only miss their push, so they are asked about again.
export function rememberLeft(unsaved, asked = {}) {
  return Object.fromEntries(
    unsaved
      .filter((work) => !work.commits || work.fingerprint === asked[work.root])
      .map((work) => [work.root, work.fingerprint]),
  );
}

// Returns the Stop decision to print, or null to let Claude finish.
export function stopGate({ input, root, roots = [root], unsaved = [], turnStartMs, checks = {} }) {
  if (input.stop_hook_active) return null;
  const reasons = [
    ...roots.map((each) => privacyGate({ root: each, check: checks.privacy })),
    ...roots.map((each) => docsGate({ root: each, turnStartMs, check: checks.docs, list: checks.list })),
    remoteGate({ project: root, unsaved }),
  ].filter(Boolean);
  if (!reasons.length) return null;
  return { decision: 'block', reason: clip(reasons.join('\n\n'), REASON_LIMIT) };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const input = await readInput();
    const project = projectRoot(input);
    const state = loadState(project, input.session_id);
    // A worktree that was removed after its merge has nothing left to check.
    const roots = [...new Set([workingRoot(input), ...(state.checkouts ?? [])])].filter((path) => existsSync(path));
    const unsaved = unsavedIn(roots, state.leftAlone);
    const decision = stopGate({ input, root: project, roots, unsaved, turnStartMs: state.turnStartMs });
    if (decision) process.stdout.write(JSON.stringify(decision));
    if (unsaved.length) {
      const change = input.stop_hook_active
        ? { leftAlone: { ...state.leftAlone, ...rememberLeft(unsaved, state.asked) } }
        : { asked: Object.fromEntries(unsaved.map((work) => [work.root, work.fingerprint])) };
      saveState(project, input.session_id, { ...state, ...change });
    }
  } catch (error) {
    process.stderr.write(`stop-gate hook: ${error.message}\n`);
    process.exit(1);
  }
}
