// Tests for scripts/shared-lock.mjs. They use free ports, never the real locks.
//   node --test scripts/shared-lock.test.mjs

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';
import { acquireLock, LOCK_PORTS } from './shared-lock.mjs';

const moduleUrl = new URL('./shared-lock.mjs', import.meta.url).href;

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function holder(port, after) {
  const code = `import { acquireLock } from ${JSON.stringify(moduleUrl)};
    await acquireLock('desktop', { port: ${port} }); console.log('held'); ${after}`;
  return spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
}

describe('the shared lock', () => {
  it('makes a second run wait, says so once, and hands over on release', async () => {
    const port = await freePort();
    const messages = [];
    const order = [];
    const release = await acquireLock('desktop', { port });
    const second = acquireLock('desktop', { port, pollMs: 10, log: (line) => messages.push(line) })
      .then((give) => { order.push('second'); return give; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    order.push('first released');
    await release();
    await (await second)();
    assert.deepEqual(order, ['first released', 'second']);
    assert.equal(messages.length, 1);
  });

  it('is free again when the process that held it was killed', async () => {
    const port = await freePort();
    const child = holder(port, 'setInterval(() => {}, 1000);');
    await once(child.stdout, 'data');
    await assert.rejects(acquireLock('desktop', { port, waitMs: 0, log: () => {} }), /was not free/);
    child.kill('SIGKILL');
    await once(child, 'exit');
    await (await acquireLock('desktop', { port, waitMs: 5000, pollMs: 20, log: () => {} }))();
  });

  it('does not keep a finished script running', async () => {
    const child = holder(await freePort(), '');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  });

  it('has a port of its own for each lock and refuses an unknown name', async () => {
    assert.equal(new Set(Object.values(LOCK_PORTS)).size, Object.keys(LOCK_PORTS).length);
    await assert.rejects(acquireLock('other'), /Unknown lock/);
  });
});
