import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import Module from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// What an editor starts with, from a stand-in for the parts of VS Code that the class reads.
test("the first code colors of an editor", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mlrt-initial-highlighting-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "markdown.json"), JSON.stringify({ scopeName: "text.html.markdown", patterns: [] }));
  await writeFile(path.join(directory, "dark.json"), JSON.stringify({ colors: { "editor.background": "#101112" }, tokenColors: [] }));
  let colorTheme = "Dark Modern";
  const themes = ["Dark Modern", "Dark+", "Default High Contrast"].map(id => ({ id, label: id, uiTheme: "vs-dark", path: "dark.json" }));
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (name: string, fallback: unknown) => name === "colorTheme" ? colorTheme : fallback }) },
    extensions: { all: [{ extensionPath: directory, packageJSON: { contributes: { themes,
      grammars: [{ scopeName: "text.html.markdown", path: "markdown.json", language: "markdown" }] } } }] },
  };
  const loader = Module as unknown as { _load(request: string, ...rest: unknown[]): unknown };
  const load = loader._load;
  // The bundle takes the parser's ES modules, which Node does not load by itself. This is the same parser.
  const bundledParser = "jsonc-parser/lib/esm/main.js";
  loader._load = function (request, ...rest) {
    return request === "vscode" ? vscode : load.call(this, request === bundledParser ? "jsonc-parser" : request, ...rest);
  };
  t.after(() => { loader._load = load; });
  const { VscodeCodeHighlighting } = require("../highlighting/vscodeCodeHighlighting") as typeof import("../highlighting/vscodeCodeHighlighting");
  const context = { asAbsolutePath: (file: string) => path.resolve(__dirname, "../..", file) };
  const create = () => new VscodeCodeHighlighting(context as never, {} as never);

  await t.test("a theme under the name it had before is found", async () => {
    for (const name of ["Dark Modern", "Default Dark Modern", "Default Dark+", "Default High Contrast"]) {
      colorTheme = name;
      const highlighting = create();
      assert.equal((await highlighting.initialConfiguration())?.theme.settings[0].settings.background, "#101112", name);
      highlighting.dispose();
    }
    colorTheme = "Dark Modern";
  });
  await t.test("a change while they load does not leave the editor without them", async () => {
    const highlighting = create(), pending = highlighting.initialConfiguration();
    highlighting.invalidate();
    assert.ok(await pending);
    highlighting.dispose();
  });
  await t.test("an editor that closes meanwhile gets none", async () => {
    const highlighting = create(), pending = highlighting.initialConfiguration();
    highlighting.dispose();
    assert.equal(await pending, null);
  });
});
