import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { acquireLock } from "./shared-lock.mjs";

const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extensionId = "dan-homisak.markdown-live-render-tables";
const vsixPath = path.join(projectDir, "markdown-live-render-tables-latest.vsix");
const npmCommand = findNpmCommand();
const codeCli = findCodeCli();

function log(message) {
  console.log(`\n==> ${message}`);
}

function run(command, args, options = {}) {
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command)) {
    const commandLine = ["call", quoteForCmd(command), ...args.map(quoteForCmd)].join(" ");
    return execFileSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", commandLine], {
      cwd: projectDir,
      encoding: "utf8",
      stdio: ["inherit", "pipe", "pipe"],
      windowsVerbatimArguments: true,
      ...options,
    });
  }

  return execFileSync(command, args, {
    cwd: projectDir,
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
    ...options,
  });
}

function quoteForCmd(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function tryRun(command, args) {
  try {
    return run(command, args);
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join("\n").trim();
    if (output) console.warn(output);
    return undefined;
  }
}

function findNpmCommand() {
  if (process.platform !== "win32") return "npm";

  const bundledNpm = path.join(path.dirname(process.execPath), "npm.cmd");
  if (existsSync(bundledNpm)) return bundledNpm;
  return "npm.cmd";
}

function findCodeCli() {
  const candidates = process.platform === "win32"
    ? [
        process.env.VSCODE_CLI,
        "code.cmd",
        path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "bin", "code.cmd"),
        path.join(process.env.ProgramFiles ?? "", "Microsoft VS Code", "bin", "code.cmd"),
        path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft VS Code", "bin", "code.cmd"),
      ]
    : [
        process.env.VSCODE_CLI,
        "code",
        "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
        "/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code",
  ];

  for (const candidate of candidates.filter(Boolean)) {
    if (path.isAbsolute(candidate) && existsSync(candidate)) return candidate;

    try {
      run(candidate, ["--version"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try the next standard VS Code CLI location.
    }
  }

  throw new Error(
    "Could not find the VS Code CLI. Install VS Code, then add its 'code' command to PATH.",
  );
}

function git(...args) {
  try {
    return execFileSync("git", args, { cwd: projectDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

// VS Code holds one build of the extension, so by default it gets finished work only: exactly
// what `main` is on the remote, as last fetched. Anything else needs --try.
function assertFinishedWork() {
  const remoteMain = git("rev-parse", "--verify", "--quiet", "origin/main");
  if (!remoteMain) return;
  const problems = [];
  if (git("rev-parse", "HEAD") !== remoteMain) problems.push("this checkout is not at origin/main");
  if (git("status", "--porcelain")) problems.push("it has uncommitted changes");
  if (problems.length) {
    throw new Error(`Not installed: ${problems.join(", and ")}.\n`
      + "Only finished work is installed. Fetch, switch to origin/main and run this again,\n"
      + "or pass --try to install this unfinished build on purpose.");
  }
}

// The version is counted, not stored: the one in package.json plus the commits made on this line
// of history since it was last changed there. A stored build number changed the same two lines
// on every branch, so that any two branches conflicted.
function buildVersion() {
  const base = JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8")).version;
  const changed = git("log", "-1", "--format=%H", '-G^  "version":', "--", "package.json");
  const commits = Number(changed && git("rev-list", "--count", "--first-parent", `${changed}..HEAD`));
  const [major, minor, patch] = base.split(".").map(Number);
  return `${major}.${minor}.${patch + (commits || 0)}`;
}

async function removeStaleExtensions() {
  const extensionsDir = path.join(os.homedir(), ".vscode", "extensions");
  if (!existsSync(extensionsDir)) return 0;

  const prefix = `${extensionId}-`;
  const entries = await readdir(extensionsDir, { withFileTypes: true });
  const stale = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix));
  await Promise.all(stale.map((entry) => rm(path.join(extensionsDir, entry.name), { recursive: true, force: true })));
  return stale.length;
}

function installedVersion() {
  const output = run(codeCli, ["--list-extensions", "--show-versions"]);
  const match = output.split(/\r?\n/).find((line) => line.startsWith(`${extensionId}@`));
  return match?.slice(extensionId.length + 1);
}

async function verifyInstalledPayload(version) {
  const installedDir = path.join(os.homedir(), ".vscode", "extensions", `${extensionId}-${version}`);
  if (!existsSync(installedDir)) {
    throw new Error(`Expected installed extension directory was not found: ${installedDir}`);
  }

  // The installed files must be byte for byte what this build produced. Comparing bytes needs
  // no upkeep; a list of marker strings used here before broke whenever a symbol was renamed.
  const media = (await readdir(path.join(projectDir, "media"))).map((name) => `media/${name}`);
  for (const relativePath of [...media, "dist/extension.js", "dist/diffWorker.js", "dist/proofingWorker.js", "dist/harper.wasm", "dist/onig.wasm"]) {
    const built = await readFile(path.join(projectDir, relativePath));
    let installed;
    try {
      installed = await readFile(path.join(installedDir, relativePath));
    } catch {
      throw new Error(`Installed extension is missing ${relativePath}. Is it in the .vscodeignore allowlist?`);
    }
    if (!installed.equals(built)) {
      throw new Error(`Installed ${relativePath} differs from the build.`);
    }
  }
  const installedManifest = JSON.parse(await readFile(path.join(installedDir, "package.json"), "utf8"));
  if (installedManifest.version !== version) {
    throw new Error(`Installed manifest reports ${installedManifest.version}, expected ${version}.`);
  }
  if (installedManifest.contributes.configuration.find(section => section.properties["markdownLiveRenderTables.markdownRendering.enabled"])
    ?.properties["markdownLiveRenderTables.markdownRendering.enabled"].default !== true) {
    throw new Error("Installed extension must enable the completed Markdown rendering by default.");
  }
}

const tryUnfinished = process.argv.includes("--try");
await acquireLock("install");
if (!tryUnfinished) assertFinishedWork();

log("Using VS Code CLI");
console.log(run(codeCli, ["--version"]).trim());

log("Cleaning generated build outputs");
await rm(path.join(projectDir, "dist"), { recursive: true, force: true });
await rm(vsixPath, { force: true });

const expectedVersion = buildVersion();
log(`Building version ${expectedVersion}${tryUnfinished ? " from unfinished work" : ""}`);

log("Installing dependencies from package-lock.json");
run(npmCommand, ["ci"]);

log("Building and packaging extension");
run(npmCommand, ["run", "package", "--", expectedVersion, "--no-update-package-json", "--no-git-tag-version"]);
if (!existsSync(vsixPath)) throw new Error(`Expected package was not created: ${vsixPath}`);

log("Preparing Windows transfer bundle");
run(process.execPath, ["scripts/prepare-windows-install-bundle.mjs"]);

log("Uninstalling previously installed extension, if present");
tryRun(codeCli, ["--uninstall-extension", extensionId]);

log("Removing stale installed extension directories");
const staleCount = await removeStaleExtensions();
console.log(staleCount ? `Removed ${staleCount} stale extension directorie(s).` : "No stale extension directories found.");

log("Installing latest VSIX into VS Code");
run(codeCli, ["--install-extension", vsixPath, "--force"]);

log("Verifying installed extension version and payload");
const foundVersion = installedVersion();
if (foundVersion !== expectedVersion) {
  throw new Error(`Expected ${extensionId}@${expectedVersion} but found ${foundVersion ?? "not installed"}.`);
}
await verifyInstalledPayload(expectedVersion);
console.log(`Verified: ${extensionId}@${foundVersion}`);

log("Done");
console.log(`Installed: ${vsixPath}`);
console.log("Reload VS Code with 'Developer: Reload Window' to activate this build.");
