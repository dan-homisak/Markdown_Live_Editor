// VS Code without a window: Microsoft's VS Code server with this extension, opened in headless
// Chrome. The workbench, the extension host, the webview and the files are real. The shell around
// them is a browser instead of the desktop application.
//
// The server comes from `code serve-web` and is looked for in MLRT_CODE_SERVER, then under
// .vscode-test/web-server in this checkout or in the main checkout of a worktree.
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function findServer(repo) {
  if (process.env.MLRT_CODE_SERVER) return process.env.MLRT_CODE_SERVER;
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repo, encoding: "utf8" }).trim();
  for (const root of [repo, path.dirname(common)]) {
    const versions = path.join(root, ".vscode-test", "web-server", "cli", "serve-web");
    if (!existsSync(versions)) continue;
    const found = readdirSync(versions).map(name => path.join(versions, name))
      .filter(folder => existsSync(path.join(folder, "out", "server-main.js")))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    if (found) return found;
  }
  throw new Error("No VS Code server found. Set MLRT_CODE_SERVER to its folder.");
}

function findChrome() {
  const found = [process.env.MLRT_CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
  if (!found) throw new Error("No Chrome found. Set MLRT_CHROME_BIN to its executable.");
  return found;
}

function ended(child) {
  return child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once("exit", resolve));
}

async function stop(child) {
  const gone = ended(child);
  child.kill();
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  await gone;
  clearTimeout(timer);
}

/** Opens `file` with the extension of `repo`. Returns Chrome's debugging port and what ends the run. */
export async function launchHidden({ repo, profile, file, settings }) {
  const server = findServer(repo), chrome = findChrome();
  const serverPort = await freePort(), port = await freePort(), token = randomUUID();
  const data = path.join(profile, "server");
  await mkdir(path.join(data, "data", "Machine"), { recursive: true });
  await writeFile(path.join(data, "data", "Machine", "settings.json"), JSON.stringify(settings));
  // A released server ignores `extensionDevelopmentPath`, so the checkout is linked where it looks for
  // installed extensions. The extension does not ask in which mode it runs.
  const { publisher, name, version } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
  const extensions = path.join(profile, "extensions");
  await mkdir(extensions, { recursive: true });
  await symlink(path.resolve(repo), path.join(extensions, `${publisher}.${name}-${version}`), "junction");
  const children = [], log = [];
  const stopAll = async () => { await Promise.all(children.map(stop)); };
  process.once("exit", () => children.forEach(child => child.kill("SIGKILL")));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const nodeBin = path.join(server, process.platform === "win32" ? "node.exe" : "node");
  const host = spawn(nodeBin, [path.join(server, "out", "server-main.js"), "--host", "127.0.0.1", "--port", String(serverPort),
    "--connection-token", token, "--accept-server-license-terms", "--telemetry-level", "off", "--disable-workspace-trust",
    "--server-data-dir", data, "--extensions-dir", extensions], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  children.push(host);
  for (const stream of [host.stdout, host.stderr]) stream.on("data", chunk => { log.push(String(chunk)); if (log.length > 400) log.shift(); });
  try {
    const deadline = Date.now() + 30000;
    while (!(await fetch(`http://127.0.0.1:${serverPort}/version`).then(answer => answer.ok, () => false))) {
      if (host.exitCode !== null || Date.now() > deadline) throw new Error(`The VS Code server did not start.\n${log.join("")}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const remote = target => `vscode-remote://127.0.0.1:${serverPort}${encodeURI(target.replace(/\\/g, "/").replace(/^(?!\/)/, "/"))}`;
    const payload = [["openFile", remote(file)], ["skipWelcome", "true"], ["skipReleaseNotes", "true"]];
    const url = `http://127.0.0.1:${serverPort}/?${new URLSearchParams({ tkn: token, ew: "true", payload: JSON.stringify(payload) })}`;
    children.push(spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(profile, "chrome")}`,
      "--window-size=1400,1000", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
      "--disable-background-networking", "--use-mock-keychain", "--password-store=basic", url], { stdio: "ignore", windowsHide: true }));
  } catch (error) { await stopAll(); throw error; }
  return { port, isWorkbench: target => target.type === "page" && target.url.startsWith(`http://127.0.0.1:${serverPort}/`), log, stop: stopAll };
}
