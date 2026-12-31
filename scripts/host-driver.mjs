// Starts VS Code for a host check, in one of two ways:
//  - hidden, the default: Microsoft's VS Code server with this checkout linked as an installed
//    extension, opened in headless Chrome. Nothing appears on the desktop and nothing takes the
//    keyboard, so checks can run beside other work and beside each other. The workbench, the
//    extension host, the webview and the files are real; the shell around them is a browser.
//  - `--desktop`: the installed desktop application, one check at a time, in the foreground.
//
//   const host = await createHost("find");        // makes host.profile, with an empty User folder
//   ... write settings and documents into it ...
//   await host.launch([file]);                    // then connect through host.port
//   ... finally: await host.stop();               // ends VS Code and deletes the profile
//
// `--screen=mac` or `--screen=4k` gives the window the size and pixel density of a maximized one on that
// screen, and keeps the pictures in a folder of their own. Only without a window: on the desktop the
// screen is the one there is. Fonts and text smoothing are those of the system the check runs on.
//
// The server comes from `code serve-web`; see "Without a window" in docs/TESTING.md.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "undici";
import { edhLaunchFlags, freePort, resolveEdhExecutable } from "./edh-isolation.mjs";
import { makeProfile, removeProfile } from "./host-profiles.mjs";
import { acquireLock } from "./shared-lock.mjs";

const checkout = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
export const hidden = !process.argv.includes("--desktop") && process.env.MLRT_HOST !== "desktop";

/** What a maximized window has on two screens it must look right on, in CSS pixels. */
export const SCREENS = {
  /** MacBook Pro 16-inch, 3456 x 2234 at 2, below the menu bar. */
  mac: { width: 1728, height: 1084, scale: 2 },
  /** 3840 x 2160 with Windows scaling at 125 %, above the task bar. */
  "4k": { width: 3072, height: 1680, scale: 1.25 },
};
const screenName = process.argv.find(argument => argument.startsWith("--screen="))?.slice("--screen=".length) ?? process.env.MLRT_SCREEN;
if (screenName && !Object.hasOwn(SCREENS, screenName)) throw new Error(`Unknown screen: ${screenName}. Known: ${Object.keys(SCREENS).join(", ")}`);
if (screenName && !hidden) throw new Error("--screen is for runs without a window. A desktop run has the screen it is on.");
const screen = screenName ? SCREENS[screenName] : null;
/** The width of the window in CSS pixels, for documents that have to be wider. A desktop run has the screen it is on, for which the largest is taken. */
export const widestWindow = screen?.width ?? (hidden ? 1440 : SCREENS["4k"].width);
/** Where a check keeps its pictures and results. */
export const qaFolder = path.join(checkout, "qa", ...(screenName ? [screenName] : []));

function findServer() {
  if (process.env.MLRT_CODE_SERVER) return process.env.MLRT_CODE_SERVER;
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: checkout, encoding: "utf8" }).trim();
  for (const root of [checkout, path.dirname(common)]) {
    const versions = path.join(root, ".vscode-test", "web-server", "cli", "serve-web");
    if (!existsSync(versions)) continue;
    const found = readdirSync(versions).map(name => path.join(versions, name))
      .filter(folder => existsSync(path.join(folder, "out", "server-main.js")))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    if (found) return found;
  }
  throw new Error("No VS Code server found for a run without a window. docs/TESTING.md says how to get it; --desktop runs in a window instead.");
}

function findChrome() {
  const found = [process.env.MLRT_CHROME_BIN,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
  if (!found) throw new Error("No Chrome found. Set MLRT_CHROME_BIN, or use --desktop.");
  return found;
}

function hostEnvironment() {
  const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: "1" };
  for (const key of Object.keys(env)) if (key.startsWith("npm_") || ["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"].includes(key)) delete env[key];
  if (env.PATH) env.PATH = env.PATH.split(path.delimiter)
    .filter(segment => !segment.endsWith(path.join("node_modules", ".bin")) && !segment.endsWith("node-gyp-bin")).join(path.delimiter);
  return env;
}

export async function createHost(name) {
  if (!hidden) await acquireLock("desktop");
  const profile = makeProfile(name), user = path.join(profile, "User"), extensionsFolder = path.join(profile, "extensions");
  await mkdir(user, { recursive: true });
  await mkdir(extensionsFolder, { recursive: true });
  const port = await freePort(), children = [];
  let output = "", exit = null, origin = null, stopped = null, driverPage = null;
  const isWorkbench = target => target.type === "page" && (origin ? target.url.startsWith(origin) : /workbench\.html/.test(target.url));

  function run(command, args) {
    const child = spawn(command, args, { env: hostEnvironment(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
    const keep = chunk => { output = (output + chunk).slice(-60_000); };
    child.stdout.on("data", keep); child.stderr.on("data", keep);
    child.on("error", error => { keep(String(error)); exit ??= { error: String(error) }; });
    child.on("exit", (code, signal) => { exit ??= { code, signal }; });
    children.push(child);
    return child;
  }
  // Each process leads a group of its own, and the group is ended: the server's extension host waits hours for
  // its client to come back, and holds the output open.
  function signal(child, name) {
    if (child.pid === undefined) return;
    try {
      if (process.platform !== "win32") process.kill(-child.pid, name);
      else if (child.exitCode === null) execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
    } catch { /* It is gone already. */ }
  }
  async function end(child) {
    const ended = child.exitCode !== null || child.signalCode !== null || child.pid === undefined
      ? Promise.resolve() : new Promise(resolve => child.once("exit", resolve));
    signal(child, "SIGTERM");
    // A window with unsaved changes asks about them instead of closing, and would stay for good.
    const timer = setTimeout(() => signal(child, "SIGKILL"), 3000);
    await ended;
    clearTimeout(timer);
    signal(child, "SIGKILL");
    child.stdout?.destroy(); child.stderr?.destroy();
  }
  /** A connection of the driver's own to the workbench, beside the ones of the check. */
  async function connectWorkbench(patience) {
    const deadline = Date.now() + patience;
    let target;
    while (!(target = (await fetch(`http://127.0.0.1:${port}/json`).then(answer => answer.json(), () => [])).find(isWorkbench))) {
      if (exit || Date.now() > deadline) return null;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const socket = new WebSocket(target.webSocketDebuggerUrl), pending = new Map();
    let id = 0;
    socket.addEventListener("message", event => { const message = JSON.parse(event.data); pending.get(message.id)?.(message.result); pending.delete(message.id); });
    socket.addEventListener("close", () => { for (const answer of pending.values()) answer(undefined); pending.clear(); });
    await new Promise(resolve => { for (const event of ["open", "error", "close"]) socket.addEventListener(event, resolve, { once: true }); });
    return { close: () => socket.close(), send: (method, params = {}) => new Promise(resolve => {
      if (socket.readyState !== WebSocket.OPEN) { resolve(undefined); return; }
      pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params }));
    }) };
  }
  /** What the window showed last and what VS Code printed, in `qa/`: the evidence when a check failed. */
  async function keepEvidence() {
    const qa = qaFolder;
    await mkdir(qa, { recursive: true });
    await writeFile(path.join(qa, `last-${name}.log`), output);
    const page = await connectWorkbench(500);
    const shot = await Promise.race([page?.send("Page.captureScreenshot", { format: "png" }), new Promise(resolve => setTimeout(resolve, 2000))]);
    if (shot?.data) await writeFile(path.join(qa, `last-${name}.png`), Buffer.from(shot.data, "base64"));
    page?.close();
  }
  /** Ends VS Code and deletes the profile. MLRT_KEEP_PROFILE=1 keeps it, to look into a failure. */
  const stop = () => stopped ??= (async () => {
    if (children.length) await keepEvidence().catch(() => {});
    driverPage?.close();
    await Promise.all(children.map(end));
    if (process.env.MLRT_KEEP_PROFILE === "1") { console.log(`Kept ${profile}`); return; }
    // Helper processes write for a moment after the main one ended. What is left is swept by a later run.
    try { removeProfile(profile); } catch (error) { console.error(`The temporary folder is not deleted yet: ${error.code}`); }
  })();
  // A run that is stopped, or fails before its own cleanup, leaves nothing behind.
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(name, () => void stop().finally(() => process.exit(1)));
  process.once("exit", () => { if (!stopped) { for (const child of children) signal(child, "SIGKILL"); if (process.env.MLRT_KEEP_PROFILE !== "1") try { removeProfile(profile); } catch { /* Swept later. */ } } });

  async function launchDesktop(open, extensions, scale) {
    const code = resolveEdhExecutable(checkout);
    if (!code) throw new Error("VS Code executable not found; set MLRT_CODE_BIN.");
    run(code, [...edhLaunchFlags, ...extensions.map(folder => `--extensionDevelopmentPath=${folder}`), `--user-data-dir=${profile}`,
      `--extensions-dir=${extensionsFolder}`, `--remote-debugging-port=${port}`,
      ...(scale === undefined ? [] : [`--force-device-scale-factor=${scale}`]),
      ...(process.env.MLRT_EDH_SOFTWARE_RENDERING === "1" ? ["--disable-gpu", "--no-sandbox"] : []),
      "--new-window", "--disable-workspace-trust", "--skip-release-notes", "--skip-welcome", ...open]);
    const page = await connectWorkbench(60000);
    if (!page) throw new Error(`VS Code did not open its window.\n${output}`);
    page.close();
  }

  async function launchHidden(open, extensions, scale) {
    const server = findServer(), chrome = findChrome(), serverPort = await freePort(), token = randomUUID();
    const data = path.join(profile, "server");
    await mkdir(path.join(data, "data"), { recursive: true });
    // The server reads the machine's settings from its own folder: let it find the ones of the check,
    // so that a check changes settings the same way in both kinds of run.
    await symlink(user, path.join(data, "data", "Machine"), "junction");
    // A released server ignores `extensionDevelopmentPath`: link the folders where it looks for extensions.
    const ids = [], ready = path.join(profile, ".ready");
    for (const folder of extensions) {
      const manifest = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
      ids.push(`${manifest.publisher}.${manifest.name}`);
      await symlink(path.resolve(folder), path.join(extensionsFolder, `${manifest.publisher}.${manifest.name}-${manifest.version}`), "junction");
    }
    // The address can open one file, and the server has no key bindings of a user. A small extension does both.
    const [folders, files] = [open.filter(item => statSync(item).isDirectory()), open.filter(item => !statSync(item).isDirectory())];
    const helper = path.join(extensionsFolder, "local-test.host-helper-0.0.1"), bindings = path.join(user, "keybindings.json");
    await mkdir(helper);
    await writeFile(path.join(helper, "package.json"), JSON.stringify({ name: "host-helper", publisher: "local-test", version: "0.0.1",
      engines: { vscode: "^1.90.0" }, main: "./extension.js", activationEvents: ["onStartupFinished"],
      // Two defaults differ in a browser: it saves by itself, and it starts in the light theme.
      contributes: { configurationDefaults: { "files.autoSave": "off", "workbench.colorTheme": "Dark 2026" }, keybindings: existsSync(bindings) ? JSON.parse(readFileSync(bindings, "utf8")) : [] } }));
    await writeFile(path.join(helper, "extension.js"), `const vscode = require("vscode");
exports.activate = async () => { for (const file of ${JSON.stringify(files)}) await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file), { preview: false });
  // The extensions under test are ready when they have activated, which the workbench does not show.
  await Promise.all(${JSON.stringify(ids)}.map(id => vscode.extensions.getExtension(id)?.activate()));
  require("fs").writeFileSync(${JSON.stringify(ready)}, ""); };`);

    run(path.join(server, process.platform === "win32" ? "node.exe" : "node"), [path.join(server, "out", "server-main.js"),
      "--host", "127.0.0.1", "--port", String(serverPort), "--connection-token", token, "--accept-server-license-terms",
      "--telemetry-level", "off", "--disable-workspace-trust", "--server-data-dir", data, "--extensions-dir", extensionsFolder]);
    origin = `http://127.0.0.1:${serverPort}/`;
    const deadline = Date.now() + 30000;
    while (!(await fetch(`${origin}version`).then(answer => answer.ok, () => false))) {
      if (exit || Date.now() > deadline) throw new Error(`The VS Code server did not start.\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const query = { tkn: token, payload: JSON.stringify([["skipWelcome", "true"], ["skipReleaseNotes", "true"]]) };
    if (folders[0]) query.folder = folders[0].replace(/\\/g, "/").replace(/^(?!\/)/, "/"); else query.ew = "true";
    const size = screen ?? (folders[0] ? { width: 1440, height: 900 } : { width: 1200, height: 800 });
    run(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(profile, "chrome")}`,
      // The sizes the desktop application opens with. An app window has a title bar of 32 pixels.
      `--window-size=${size.width},${size.height + 32}`, `--force-device-scale-factor=${scale ?? screen?.scale ?? 2}`,
      "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking",
      "--use-mock-keychain", "--password-store=basic", `--app=${origin}?${new URLSearchParams(query)}`]);
    // No window ever has the focus here. The page acts as if it had, as long as this connection stays open.
    driverPage = await connectWorkbench(30000);
    if (!driverPage) throw new Error(`Chrome did not open VS Code.\n${output}`);
    await driverPage.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    // The desktop application may always read the clipboard. A page asks first, and nobody is there to answer.
    await driverPage.send("Browser.grantPermissions", { origin: origin.slice(0, -1), permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
    for (const end = Date.now() + 30000; !existsSync(ready);) {
      if (exit || Date.now() > end) throw new Error(`The extensions did not start.\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  return {
    hidden, profile, port, stop,
    /** Opens a folder, files, or both; the last file is in front. */
    async launch(open, { extensions = [checkout], scale } = {}) {
      try { await (hidden ? launchHidden : launchDesktop)(open, extensions, scale); } catch (error) { await stop(); throw error; }
    },
    isWorkbench,
    /** The page of an editor of the extension. Its address is another one in a browser. */
    isWebview: target => target.type !== "service_worker" && !!target.webSocketDebuggerUrl && (origin ? target.type === "iframe" : /vscode-webview/.test(target.url)),
    get output() { return output; },
    get exit() { return exit; },
  };
}
