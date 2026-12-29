// One holder at a time on this computer, across every checkout and worktree.
//
// Agents work in parallel in worktrees, but there is one desktop and one installed extension.
// Two host checks at once take the foreground from each other and fail for no real reason, and
// two installs at once overwrite each other. The lock is a listening port on the loopback
// address: the operating system lets one process hold it and frees it when that process ends,
// however it ends, so a lock is never left behind.
import { createServer } from "node:net";

export const LOCK_PORTS = { desktop: 47831, install: 47832 };

function tryListen(port) {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error) => (error.code === "EADDRINUSE" ? resolve(null) : reject(error)));
    // Unreferenced, so that holding the lock never keeps a finished script running.
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(server.unref()));
  });
}

/** Waits until the named lock is free, takes it, and returns a function that gives it back. */
export async function acquireLock(name, {
  port = LOCK_PORTS[name], waitMs = 30 * 60_000, pollMs = 500, log = console.error,
} = {}) {
  if (port === undefined) throw new Error(`Unknown lock: ${name}`);
  const deadline = Date.now() + waitMs;
  for (let announced = false; ; announced = true) {
    const server = await tryListen(port);
    if (server) return () => new Promise((resolve) => server.close(() => resolve()));
    if (Date.now() >= deadline) {
      throw new Error(`The ${name} lock (port ${port} on 127.0.0.1) was not free after ${Math.round(waitMs / 1000)} s.`);
    }
    if (!announced) log(`Waiting for another run to finish (${name} lock, port ${port}).`);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
