// Tests for scripts/sync.mjs. A bare repository stands in for the remote and two clones for two
// computers. Nothing here touches this repository or the network.
//   node --test scripts/sync.test.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeUnsaved, startSync, unsavedWork } from './sync.mjs';

const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'mlrt-sync-')));
after(() => rmSync(temp, { recursive: true, force: true }));

// The computer's own git settings must not decide a test.
writeFileSync(join(temp, 'gitconfig'), '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n');
process.env.GIT_CONFIG_GLOBAL = join(temp, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(cwd, file, text = `${file}\n`) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), text);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', `Change ${file}`);
}

const head = (cwd, ref = 'HEAD') => git(cwd, 'rev-parse', ref);

// Prepared once and copied for each case, because starting git is most of the time a case takes.
const prepared = join(temp, 'prepared');
mkdirSync(prepared);
git(prepared, 'init', '-q', '--bare', 'remote.git');
git(prepared, 'clone', '-q', 'remote.git', 'a');
commit(join(prepared, 'a'), 'one.txt');
git(join(prepared, 'a'), 'push', '-q', '-u', 'origin', 'main');
git(prepared, 'clone', '-q', 'remote.git', 'b');

let count = 0;
function computers() {
  const dir = join(temp, `case-${(count += 1)}`);
  cpSync(prepared, dir, { recursive: true });
  const [remote, a, b] = ['remote.git', 'a', 'b'].map((name) => join(dir, name));
  for (const clone of [a, b]) git(clone, 'remote', 'set-url', 'origin', remote);
  return { a, b };
}

const report = (root) => startSync(root).join('\n');

describe('at the start of a session', () => {
  it('brings main up to date with what another computer merged', () => {
    const { a, b } = computers();
    commit(a, 'two.txt');
    commit(a, 'three.txt');
    git(a, 'push', '-q');
    assert.match(report(b), /`main`: brought up to date with origin\/main, 2 new commits/);
    assert.equal(head(b), head(a));
    assert.match(report(b), /`main`: up to date with origin\/main/);
  });

  it('says when the locked packages changed', () => {
    const { a, b } = computers();
    commit(a, 'package-lock.json', '{}\n');
    git(a, 'push', '-q');
    assert.match(report(b), /npm ci/);
  });

  it('never touches uncommitted changes', () => {
    const { a, b } = computers();
    commit(a, 'one.txt', 'from a\n');
    git(a, 'push', '-q');
    writeFileSync(join(b, 'one.txt'), 'from b, not committed\n');
    const before = head(b);
    assert.match(report(b), /`main`: 1 commit behind origin\/main, not updated because of uncommitted changes/);
    assert.equal(head(b), before);
    assert.equal(readFileSync(join(b, 'one.txt'), 'utf8'), 'from b, not committed\n');
  });

  it('leaves a file alone that git does not know and an update would overwrite', () => {
    const { a, b } = computers();
    commit(a, 'new.txt', 'from a\n');
    git(a, 'push', '-q');
    writeFileSync(join(b, 'new.txt'), 'from b\n');
    assert.match(report(b), /`main`: 1 commit behind origin\/main, and git could not update it/);
    assert.equal(readFileSync(join(b, 'new.txt'), 'utf8'), 'from b\n');
  });

  it('reports commits made on both sides and joins nothing by itself', () => {
    const { a, b } = computers();
    commit(a, 'from-a.txt');
    git(a, 'push', '-q');
    commit(b, 'from-b.txt');
    const before = head(b);
    assert.match(report(b), /`main`: 1 commit here and 1 on origin\/main that the other side does not have/);
    assert.equal(head(b), before);
  });

  it('continues a branch where another computer left it', () => {
    const { a, b } = computers();
    git(a, 'switch', '-qc', 'task');
    commit(a, 'task.txt');
    git(a, 'push', '-q', '-u', 'origin', 'task');
    git(b, 'fetch', '-q');
    git(b, 'switch', '-q', 'task');
    commit(a, 'more.txt');
    git(a, 'push', '-q');
    assert.match(report(b), /`task`: brought up to date with origin\/task, 1 new commit/);
    assert.equal(head(b), head(a));
  });

  it('starts a branch without work of its own from the newest main', () => {
    const { a, b } = computers();
    git(b, 'switch', '-qc', 'fresh');
    commit(a, 'two.txt');
    git(a, 'push', '-q');
    assert.match(report(b), /`fresh`: brought up to date with origin\/main, 1 new commit/);
    assert.equal(head(b), head(a));
  });

  it('says how far main moved past a branch with work, and does not merge it', () => {
    const { a, b } = computers();
    git(b, 'switch', '-qc', 'task');
    commit(b, 'task.txt');
    git(b, 'push', '-q', '-u', 'origin', 'task');
    commit(a, 'two.txt');
    git(a, 'push', '-q');
    const before = head(b);
    assert.match(report(b), /`task`: up to date with origin\/task; origin\/main has 1 newer commit/);
    assert.equal(head(b), before);
  });

  it('updates the main checkout too when the session is in a worktree', () => {
    const { a, b } = computers();
    git(b, 'worktree', 'add', '-q', '--no-track', '-b', 'task', join(b, 'wt'), 'origin/main');
    commit(a, 'two.txt');
    git(a, 'push', '-q');
    const text = report(join(b, 'wt'));
    assert.match(text, /`task`: brought up to date/);
    assert.match(text, /main checkout, `main`: brought up to date/);
    assert.equal(head(b), head(a));
  });

  it('names the unfinished work on the remote and the files it changes', () => {
    const { a, b } = computers();
    git(a, 'switch', '-qc', 'elsewhere');
    commit(a, 'src/editor.ts');
    git(a, 'push', '-q', '-u', 'origin', 'elsewhere');
    assert.match(report(b), /Unmerged branches on the remote[\s\S]*`elsewhere`: 1 commit, .*src\/editor\.ts/);
    git(a, 'switch', '-q', 'main');
    git(a, 'merge', '-q', '--no-ff', '--no-edit', 'elsewhere');
    git(a, 'push', '-q');
    assert.doesNotMatch(report(b), /Unmerged branches/);
  });

  it('names work that exists on this computer only', () => {
    const { b } = computers();
    git(b, 'worktree', 'add', '-q', '--no-track', '-b', 'forgotten', join(b, '.claude', 'worktrees', 'x'), 'origin/main');
    commit(join(b, '.claude', 'worktrees', 'x'), 'x.txt');
    writeFileSync(join(b, '.claude', 'worktrees', 'x', 'y.txt'), 'y\n');
    writeFileSync(join(b, '.git', 'info', 'exclude'), '.claude/worktrees/\n');
    assert.match(report(b), /this computer only[\s\S]*`forgotten` in \.claude\/worktrees\/x: 1 commit not pushed, 1 uncommitted file/);
  });

  it('names what this checkout itself holds and the remote does not', () => {
    const { b } = computers();
    writeFileSync(join(b, 'left.txt'), 'left\n');
    assert.match(report(b), /this checkout holds work that is not on the remote: `main`: 1 uncommitted file \(left\.txt\)/);
  });

  it('goes on without the remote and says that it did', () => {
    const { b } = computers();
    git(b, 'remote', 'set-url', 'origin', join(temp, 'missing.git'));
    assert.match(report(b), /could not be reached/);
  });

  it('is silent outside a repository and without a remote', () => {
    const bare = join(temp, 'no-git');
    mkdirSync(bare);
    assert.deepEqual(startSync(bare), []);
    git(bare, 'init', '-q');
    assert.deepEqual(startSync(bare), []);
  });
});

describe('at the end of a session', () => {
  it('finds uncommitted files and commits that were not pushed', () => {
    const { b } = computers();
    assert.equal(unsavedWork(b), null);
    git(b, 'switch', '-qc', 'task');
    writeFileSync(join(b, 'new.txt'), 'new\n');
    let work = unsavedWork(b);
    assert.deepEqual([work.branch, work.files, work.commits], ['task', ['new.txt'], 0]);
    git(b, 'add', '-A');
    git(b, 'commit', '-qm', 'Add new');
    work = unsavedWork(b);
    assert.deepEqual([work.files, work.commits], [[], 1]);
    assert.match(describeUnsaved(work), /`task`: 1 commit not pushed/);
    git(b, 'push', '-q', '-u', 'origin', 'task');
    assert.equal(unsavedWork(b), null);
  });

  it('gives different work a different fingerprint, also in the same file', () => {
    const { b } = computers();
    writeFileSync(join(b, 'one.txt'), 'first\n');
    const first = unsavedWork(b).fingerprint;
    assert.equal(unsavedWork(b).fingerprint, first);
    writeFileSync(join(b, 'one.txt'), 'second, longer\n');
    assert.notEqual(unsavedWork(b).fingerprint, first);
  });

  it('never asks to push a history that has nothing in common with main', () => {
    const { b } = computers();
    git(b, 'switch', '-q', '--orphan', 'old-history');
    commit(b, 'old.txt');
    const work = unsavedWork(b);
    assert.equal(work.unrelated, true);
    assert.match(describeUnsaved(work), /shares no history with origin\/main: never push or merge it/);
    assert.match(report(b), /shares no history with origin\/main: never push or merge it/);
    git(b, 'switch', '-q', 'main');
    assert.doesNotMatch(report(b), /old-history/);
  });
});

describe('the command', () => {
  const script = fileURLToPath(new URL('./sync.mjs', import.meta.url));
  const run = (cwd, ...args) => spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });

  it('exits 1 with --check until everything is on the remote', () => {
    const { b } = computers();
    git(b, 'switch', '-qc', 'task');
    commit(b, 'task.txt');
    const before = run(b, '--check');
    assert.equal(before.status, 1);
    assert.match(before.stderr, /1 commit not pushed/);
    git(b, 'push', '-q', '-u', 'origin', 'task');
    const pushed = run(b, '--check');
    assert.equal(pushed.status, 0, pushed.stderr);
    assert.match(pushed.stdout, /on the remote[\s\S]*1 commit not in origin\/main yet/);
  });

  it('exits 1 when the remote could not be asked', () => {
    const { b } = computers();
    assert.equal(run(b).status, 0);
    git(b, 'remote', 'set-url', 'origin', join(temp, 'missing.git'));
    assert.equal(run(b).status, 1);
  });
});
