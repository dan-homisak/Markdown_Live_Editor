import { copyFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
await copyFile(require.resolve("vscode-oniguruma/release/onig.wasm"),
  fileURLToPath(new URL("../dist/onig.wasm", import.meta.url)));
// The spelling and grammar engine. The smaller of its two builds finds the same issues.
await copyFile(fileURLToPath(new URL("../node_modules/harper.js/dist/harper_wasm_slim_bg.wasm", import.meta.url)),
  fileURLToPath(new URL("../dist/harper.wasm", import.meta.url)));
