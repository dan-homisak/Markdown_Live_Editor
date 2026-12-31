// The temporary folders of host checks: made here, deleted when the check ends, and swept when an
// earlier check could not delete its own. `npm run clean:profiles` also takes the ones from before
// folders named their owner.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OWNER = ".mlrt-owner";
const DAY = 24 * 60 * 60_000;
// The names host checks have used. Unit tests use other mlrt- names and clean up themselves.
const NAME = /^mlrt-(?:host-[a-z-]+|release-edh|edh-controls|edh-parity|edh|diff|titles|save-sync|state|markdown-edh|find|surface|wikilink|toggle|code-colors|type|look)-[A-Za-z0-9]{6}$/;

function running(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

export function removeProfile(folder) {
  // Links inside are removed, not followed: a hidden run links the checkout as an extension.
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** Deletes folders whose check is gone. Without an owner only `unowned` takes them, a day after their last change. */
export function sweepProfiles({ directory = os.tmpdir(), unowned = false, now = Date.now(), minimumAge = DAY } = {}) {
  let removed = 0, kept = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !NAME.test(entry.name)) continue;
    const folder = path.join(directory, entry.name);
    let owner = null;
    try { owner = Number(readFileSync(path.join(folder, OWNER), "utf8")); } catch { /* From before owners, or being made. */ }
    try {
      const gone = owner ? !running(owner) : unowned && now - statSync(folder).mtimeMs > minimumAge;
      if (gone) { removeProfile(folder); removed++; } else kept++;
    } catch { kept++; }
  }
  return { removed, kept };
}

export function makeProfile(name) {
  sweepProfiles();
  const folder = mkdtempSync(path.join(os.tmpdir(), `mlrt-host-${name}-`));
  writeFileSync(path.join(folder, OWNER), String(process.pid));
  return folder;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hours = Number(process.argv.find(argument => argument.startsWith("--older-than-hours="))?.split("=")[1] ?? 24);
  if (!(hours >= 0)) throw new Error("--older-than-hours takes a number.");
  const { removed, kept } = sweepProfiles({ unowned: true, minimumAge: hours * 60 * 60_000 });
  console.log(`Removed ${removed} temporary folders of host checks; kept ${kept} that are in use or newer than ${hours} hours.`);
}
