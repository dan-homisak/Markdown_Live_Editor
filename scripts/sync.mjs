#!/usr/bin/env node
// Keeps the checkouts of several computers and several agents in step through the remote.
// Dependency-free; needs only Node.js and git. The procedure is in docs/ENGINEERING.md, "Branches
// and parallel work".
//
//   node scripts/sync.mjs           fetch, bring this checkout up to date, report work elsewhere
//   node scripts/sync.mjs --check   exit 1 when this checkout holds work the remote does not have
//
// It only ever moves a branch forward to commits that already contain it (a fast-forward), and
// only without uncommitted changes to tracked files. It never merges, rebases, commits, pushes,
// stashes or deletes: those need judgment, so it names them instead.
//
// The history was rewritten once, to remove files from it. A branch from before that shares no
// commit with origin/main, and pushing it would publish what was removed. It is never offered
// for pushing.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = 'main';
const REMOTE_MAIN = `origin/${MAIN}`;
const FETCH_TIMEOUT_MS = 25_000;
const MAX_LISTED = 8;
const MAX_FILES = 5;

// Nothing here may wait for a password: hooks have no terminal to ask in.
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

function run(root, args, timeout = 10_000) {
  // --no-optional-locks: reading the status must not get in the way of another agent's commit.
  const result = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd: root,
    encoding: 'utf8',
    env,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? '').trimEnd(),
    err: (result.stderr || result.error?.message || '').trim(),
  };
}

const read = (root, ...args) => {
  const result = run(root, args);
  return result.ok ? result.out : '';
};
const lines = (text) => text.split('\n').filter(Boolean);
const count = (root, ...range) => Number(read(root, 'rev-list', '--count', ...range)) || 0;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const some = (list, max) =>
  list.slice(0, max).join(', ') + (list.length > max ? ` and ${list.length - max} more` : '');

const hasRemote = (root) => read(root, 'remote').split('\n').includes('origin');
const branchOf = (root) => read(root, 'symbolic-ref', '--short', '-q', 'HEAD');
const hasRemoteMain = (root) => run(root, ['rev-parse', '--verify', '--quiet', REMOTE_MAIN]).ok;
const isUnrelated = (root, ref = 'HEAD') =>
  hasRemoteMain(root) && run(root, ['rev-parse', '--verify', '--quiet', ref]).ok
  && !run(root, ['merge-base', ref, REMOTE_MAIN]).ok;
const UNRELATED = `shares no history with ${REMOTE_MAIN}: never push or merge it`;

function changedFiles(root) {
  // With -z a renamed file is followed by its old name, which has no status in front.
  const entries = read(root, 'status', '--porcelain', '-z').split('\0');
  const files = [];
  for (let index = 0; index < entries.length; index += 1) {
    if (!entries[index]) continue;
    files.push(entries[index].slice(3));
    if (/^[RC]/.test(entries[index])) index += 1;
  }
  return files;
}

function worktrees(root) {
  return read(root, 'worktree', 'list', '--porcelain')
    .split('\n\n')
    .map((block) => ({
      path: /^worktree (.+)$/m.exec(block)?.[1],
      branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? '',
      usable: !/^(bare|prunable)/m.test(block),
    }))
    .filter((tree) => tree.path && tree.usable)
    .map((tree) => ({ ...tree, path: resolve(tree.path) }));
}

const topLevel = (root) => {
  const path = read(root, 'rev-parse', '--show-toplevel');
  return path && resolve(path);
};

// ---------- At the start ----------

function updateCheckout(root) {
  const branch = branchOf(root);
  if (!branch) {
    const behind = count(root, `HEAD..${REMOTE_MAIN}`);
    return `no branch (detached HEAD), ${behind ? `${plural(behind, 'commit')} behind ${REMOTE_MAIN}` : `nothing of ${REMOTE_MAIN} is missing`}.`;
  }
  const name = `\`${branch}\``;
  if (isUnrelated(root)) return `${name}: ${UNRELATED}.`;

  const upstream = branch === MAIN ? REMOTE_MAIN : read(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}');
  const target = upstream || REMOTE_MAIN;
  const behind = count(root, `HEAD..${target}`);
  const ahead = count(root, `${target}..HEAD`);
  const newer = target === REMOTE_MAIN ? 0 : count(root, `HEAD..${REMOTE_MAIN}`);
  const mainMoved = newer ? `; ${REMOTE_MAIN} has ${plural(newer, 'newer commit')}, to be merged before the pull request` : '';

  if (!behind) {
    const own = ahead ? `${plural(ahead, 'commit')} ahead of ${target}` : `up to date with ${target}`;
    return `${name}: ${own}${mainMoved}.`;
  }
  if (ahead) {
    return `${name}: ${plural(ahead, 'commit')} here and ${behind} on ${target} that the other side does not have. `
      + (branch === MAIN
        ? 'Nothing is committed on main directly: move the commits here to a branch.'
        : `Run \`git merge ${target}\`; never rebase or force-push.`);
  }
  if (read(root, 'status', '--porcelain', '--untracked-files=no')) {
    return `${name}: ${plural(behind, 'commit')} behind ${target}, not updated because of uncommitted changes.`;
  }
  const before = read(root, 'rev-parse', 'HEAD');
  const merge = run(root, ['merge', '--ff-only', '--quiet', target], 30_000);
  // A session that started at the same moment may have done it first.
  if (!merge.ok && count(root, `HEAD..${target}`)) {
    return `${name}: ${plural(behind, 'commit')} behind ${target}, and git could not update it: ${merge.err.split('\n')[0]}`;
  }
  const lockChanged = read(root, 'diff', '--name-only', before, 'HEAD', '--', 'package-lock.json');
  return `${name}: brought up to date with ${target}, ${plural(behind, 'new commit')}${mainMoved}.`
    + (lockChanged ? ' The locked packages changed: run `npm ci`.' : '');
}

function remoteWork(root) {
  const current = branchOf(root);
  const found = lines(read(root, 'for-each-ref', '--sort=-committerdate', `--no-merged=${REMOTE_MAIN}`,
    '--format=%(refname:lstrip=3)%09%(committerdate:relative)', 'refs/remotes/origin'))
    .map((line) => line.split('\t'))
    .filter(([branch]) => branch !== 'HEAD' && branch !== current);
  if (!found.length) return [];
  const out = ['Unmerged branches on the remote, which another agent or computer may be working on:'];
  for (const [branch, when] of found.slice(0, MAX_LISTED)) {
    const files = lines(read(root, 'diff', '--name-only', `${REMOTE_MAIN}...origin/${branch}`));
    out.push(`- \`${branch}\`: ${plural(count(root, `${REMOTE_MAIN}..origin/${branch}`), 'commit')}, last ${when}; `
      + `${plural(files.length, 'file')}: ${some(files, MAX_FILES)}`);
  }
  if (found.length > MAX_LISTED) out.push(`- and ${found.length - MAX_LISTED} more`);
  return out;
}

function localWork(root) {
  const here = topLevel(root);
  const main = worktrees(root)[0]?.path ?? here;
  const trees = worktrees(root).filter((tree) => tree.path !== here);
  const out = [];
  const add = (branch, path, commits, files) => {
    if (!commits && !files) return;
    const where = path ? ` in ${relative(main, path).split(sep).join('/') || 'the main checkout'}` : '';
    const what = [commits && `${plural(commits, 'commit')} not pushed`, files && plural(files, 'uncommitted file')];
    out.push(`- ${branch ? `\`${branch}\`` : 'no branch'}${where}: ${what.filter(Boolean).join(', ')}`);
  };
  for (const branch of lines(read(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'))) {
    if (branch === branchOf(root) || isUnrelated(root, branch)) continue;
    const tree = trees.find((candidate) => candidate.branch === branch);
    add(branch, tree?.path, count(root, branch, '--not', '--remotes=origin'), tree ? changedFiles(tree.path).length : 0);
  }
  for (const tree of trees.filter((candidate) => !candidate.branch)) {
    add('', tree.path, count(tree.path, 'HEAD', '--not', '--remotes=origin'), changedFiles(tree.path).length);
  }
  if (!out.length) return [];
  if (out.length > MAX_LISTED) out.splice(MAX_LISTED, out.length, `- and ${out.length - MAX_LISTED} more`);
  return ['Work on this computer only. Another agent may be in the middle of it: leave it alone, and '
    + 'mention it when it looks abandoned:', ...out];
}

/** Fetches, moves this checkout and the main checkout forward where that is safe, and reports. */
export function sync(root) {
  if (!topLevel(root) || !hasRemote(root)) return { lines: [], fetched: true };
  let fetch = run(root, ['fetch', '--prune', '--quiet', 'origin'], FETCH_TIMEOUT_MS);
  // Two sessions that start together fetch together, and one of them finds the refs locked.
  if (!fetch.ok && /lock/i.test(fetch.err)) fetch = run(root, ['fetch', '--prune', '--quiet', 'origin'], FETCH_TIMEOUT_MS);
  const out = [];
  if (fetch.ok) {
    out.push('Checked against the remote:');
  } else {
    out.push(`The remote could not be reached (${fetch.err.split('\n')[0] || 'no answer in time'}). What follows is as of `
      + 'the last fetch and may be out of date: say so, and fetch again before building on it or merging.');
  }
  if (!hasRemoteMain(root)) return { lines: out, fetched: fetch.ok };

  out.push(`- ${updateCheckout(root)}`);
  const own = unsavedWork(root);
  if (own && !own.unrelated) out.push(`- this checkout holds work that is not on the remote: ${describeUnsaved(own)}`);
  const main = worktrees(root)[0];
  if (main && main.path !== topLevel(root) && main.branch === MAIN) out.push(`- main checkout, ${updateCheckout(main.path)}`);
  out.push(...remoteWork(root), ...localWork(root));
  return { lines: out, fetched: fetch.ok };
}

export const startSync = (root) => sync(root).lines;

// ---------- At the end ----------

/**
 * What the checkout at `root` holds that the remote does not have, as last fetched; null when nothing.
 * `root` comes back as it was given: git may spell the same folder differently, on Windows above all.
 */
export function unsavedWork(root) {
  const top = topLevel(root);
  if (!top || !hasRemote(root)) return null;
  const files = changedFiles(top);
  const commits = count(top, 'HEAD', '--not', '--remotes=origin');
  if (!files.length && !commits) return null;
  const hash = createHash('sha256').update(read(top, 'rev-parse', 'HEAD'));
  hash.update(read(top, 'status', '--porcelain', '-z'));
  for (const file of files) {
    try {
      const { size, mtimeMs } = statSync(join(top, file));
      hash.update(`${file}:${size}:${mtimeMs}\n`);
    } catch {
      // Deleted; the status already says so.
    }
  }
  return { root, branch: branchOf(top), files, commits, unrelated: isUnrelated(top), fingerprint: hash.digest('hex') };
}

export function describeUnsaved({ branch, files, commits, unrelated }) {
  const name = branch ? `\`${branch}\`` : 'no branch (detached HEAD)';
  if (unrelated) return `${name} ${UNRELATED}. Start a new branch from ${REMOTE_MAIN} for this work.`;
  const what = [
    files.length && `${plural(files.length, 'uncommitted file')} (${some(files, MAX_FILES)})`,
    commits && `${plural(commits, 'commit')} not pushed`,
  ];
  return `${name}: ${what.filter(Boolean).join(', ')}`;
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  // The checkout the command was called in, so that one copy serves every worktree.
  const root = topLevel(process.cwd()) || resolve(dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--check')) {
    const work = unsavedWork(root);
    if (work) {
      console.error(`Not on the remote yet: ${describeUnsaved(work)}`);
      process.exit(1);
    }
    const open = hasRemoteMain(root) ? count(root, `${REMOTE_MAIN}..HEAD`) : 0;
    console.log('Everything in this checkout is on the remote.'
      + (open ? ` \`${branchOf(root) || 'HEAD'}\` has ${plural(open, 'commit')} not in ${REMOTE_MAIN} yet.` : ''));
  } else {
    const result = sync(root);
    console.log(result.lines.join('\n') || 'No remote named origin: nothing to compare with.');
    if (!result.fetched) process.exit(1);
  }
}
