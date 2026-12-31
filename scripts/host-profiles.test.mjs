import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { sweepProfiles } from './host-profiles.mjs';

const root = mkdtempSync(join(tmpdir(), 'mlrt-sweeptest-'));
after(() => rmSync(root, { recursive: true, force: true }));
const gonePid = spawnSync(process.execPath, ['-e', '']).pid;
const make = (directory, name, owner, ageHours = 0) => {
  const folder = join(directory, name);
  mkdirSync(folder, { recursive: true });
  if (owner) writeFileSync(join(folder, '.mlrt-owner'), String(owner));
  const time = new Date(Date.now() - ageHours * 3_600_000);
  utimesSync(folder, time, time);
  return folder;
};

test('a sweep takes the folders of ended checks and nothing else', () => {
  const directory = join(root, 'a');
  const ended = make(directory, 'mlrt-host-find-abc123', gonePid);
  const active = make(directory, 'mlrt-host-find-abc124', process.pid, 100);
  const old = make(directory, 'mlrt-diff-abc125', null, 100);
  const others = ['mlrt-sync-abc126', 'mlrt-host-find', 'other-abc127', 'x-mlrt-diff-abc128'].map(name => make(directory, name, gonePid, 100));
  assert.equal(sweepProfiles({ directory }).removed, 1);
  assert.equal(existsSync(ended), false);
  for (const folder of [active, old, ...others]) assert.ok(existsSync(folder), folder);
});

test('folders without an owner go only when asked for, and only old ones', () => {
  const directory = join(root, 'b');
  const old = make(directory, 'mlrt-diff-abc125', null, 30), fresh = make(directory, 'mlrt-diff-abc126', null, 1);
  assert.deepEqual(sweepProfiles({ directory, unowned: true }), { removed: 1, kept: 1 });
  assert.equal(existsSync(old), false);
  assert.ok(existsSync(fresh));
});

test('a link inside a folder is removed without touching what it points to', () => {
  const directory = join(root, 'c'), checkout = make(root, 'checkout');
  writeFileSync(join(checkout, 'keep.txt'), 'x');
  symlinkSync(checkout, join(make(directory, 'mlrt-host-find-abc123', gonePid), 'link'), 'junction');
  assert.equal(sweepProfiles({ directory }).removed, 1);
  assert.ok(existsSync(join(checkout, 'keep.txt')));
});
