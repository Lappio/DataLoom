#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, "..");
const distEntry = path.join(backendRoot, "dist", "tui.js");

if (fs.existsSync(distEntry)) {
  const mod = await import(pathToFileURL(distEntry).href);
  await mod.runTui(process.argv.slice(2));
} else {
  const tsxBin =
    process.platform === "win32"
      ? path.join(backendRoot, "node_modules", ".bin", "tsx.cmd")
      : path.join(backendRoot, "node_modules", ".bin", "tsx");
  const srcEntry = path.join(backendRoot, "src", "tui.ts");
  const result = spawnSync(tsxBin, [srcEntry, ...process.argv.slice(2)], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(result.status ?? 1);
}
