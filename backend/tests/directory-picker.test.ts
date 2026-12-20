import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildLinuxPickerCommands,
  buildMacOsPickerCommand,
  buildWindowsPickerCommand,
  type CommandRunError,
  type CommandRunner,
  DEFAULT_PICKER_TIMEOUT_MS,
  escapePowerShellSingleQuoted,
  normalizePickedPath,
  pickLocalDirectory,
} from "../src/core/directory-picker.js";
import { createBackendServer } from "../src/server.js";

function makeError(
  message: string,
  extra: Partial<Pick<CommandRunError, "code" | "killed" | "stdout" | "stderr">> = {},
): CommandRunError {
  const err = new Error(message) as CommandRunError;
  Object.assign(err, extra);
  return err;
}

test("command builders generate expected platform arguments and escape prompts", () => {
  const macDefault = buildMacOsPickerCommand();
  assert.equal(macDefault.command, "osascript");
  assert.deepEqual(macDefault.args, [
    "-e",
    'POSIX path of (choose folder with prompt "选择工作目录")',
  ]);

  const macEscaped = buildMacOsPickerCommand('Pick "Data"\\Dir\nNow');
  assert.deepEqual(macEscaped.args, [
    "-e",
    'POSIX path of (choose folder with prompt "Pick \\"Data\\"\\\\Dir Now")',
  ]);

  const winPrompt = "User's \u2018smart\u2019 \u201Aquotes\u201B $(calc) 项目";
  const win = buildWindowsPickerCommand(winPrompt);
  assert.equal(win.command, "pwsh.exe");
  assert.equal(win.args[0], "-NoProfile");
  assert.equal(win.args[1], "-STA");
  assert.equal(win.args[2], "-Command");
  const script = win.args[3];
  assert.match(script, /System\.Windows\.Forms\.FolderBrowserDialog/);
  assert.match(script, /AutoUpgradeEnabled = \$true/);
  assert.match(
    script,
    /if \(\$dialog\.PSObject\.Properties\['UseDescriptionForTitle'\]\) \{ \$dialog\.UseDescriptionForTitle = \$true \}/,
  );
  assert.match(script, /\$owner\.TopMost\s*=\s*\$true/);
  assert.match(script, /ShowDialog\(\$owner\)/);
  assert.match(script, /\[System\.Text\.Encoding\]::UTF8/);
  assert.match(script, /\$dialog\.Description\s*=\s*\$env:PILAB_PICKER_PROMPT/);
  assert.ok(!script.includes("$(calc)"));
  assert.deepEqual(win.env, { PILAB_PICKER_PROMPT: winPrompt });

  assert.equal(
    escapePowerShellSingleQuoted("a'b\u2018c\u2019d\u201Ae\u201Bf"),
    "a''b\u2018\u2018c\u2019\u2019d\u201A\u201Ae\u201B\u201Bf",
  );

  const linux = buildLinuxPickerCommands();
  assert.equal(linux.length, 2);
  assert.deepEqual(linux[0], {
    command: "zenity",
    args: ["--file-selection", "--directory", "--title=选择工作目录"],
  });
  assert.deepEqual(linux[1], {
    command: "kdialog",
    args: ["--title", "选择工作目录", "--getexistingdirectory"],
  });
});

test("normalizePickedPath trims newlines, preserves roots, and strips trailing slashes", () => {
  assert.equal(normalizePickedPath("/\n", "darwin"), "/");
  assert.equal(normalizePickedPath("///\n", "linux"), "/");
  assert.equal(normalizePickedPath("/Users/alice/My Project/\n", "darwin"), "/Users/alice/My Project");
  assert.equal(normalizePickedPath("   \n", "darwin"), null);
  assert.equal(normalizePickedPath("/tmp/bad\0path", "darwin"), null);

  assert.equal(normalizePickedPath("C:\\\r\n", "win32"), "C:\\");
  assert.equal(normalizePickedPath("\uFEFFC:\\Users\\Alice\\数据分析\\\r\n", "win32"), "C:\\Users\\Alice\\数据分析");
  assert.equal(normalizePickedPath("", "win32"), null);
});

test("pickLocalDirectory macOS success, root, cancel, and invalid path", async () => {
  const calls: Array<{ command: string; args: string[]; timeoutMs: number }> = [];
  const runner: CommandRunner = async (command, args, opts) => {
    calls.push({ command, args, timeoutMs: opts.timeoutMs });
    return { stdout: "/Users/test/workspace/\n", stderr: "" };
  };

  const ok = await pickLocalDirectory({
    platform: "darwin",
    runCommand: runner,
    validateDirectory: (p) => p === "/Users/test/workspace",
  });
  assert.deepEqual(ok, {
    path: "/Users/test/workspace",
    cancelled: false,
    supported: true,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "osascript");
  assert.deepEqual(calls[0].args, [
    "-e",
    'POSIX path of (choose folder with prompt "选择工作目录")',
  ]);
  assert.equal(calls[0].timeoutMs, DEFAULT_PICKER_TIMEOUT_MS);

  const rootOk = await pickLocalDirectory({
    platform: "darwin",
    runCommand: async () => ({ stdout: "/\n", stderr: "" }),
    validateDirectory: (p) => p === "/",
  });
  assert.deepEqual(rootOk, { path: "/", cancelled: false, supported: true });

  const cancelCode = await pickLocalDirectory({
    platform: "darwin",
    runCommand: async () => {
      throw makeError("Command failed", {
        code: 1,
        stderr: "execution error: 用户已取消。 (-128)\n",
      });
    },
  });
  assert.deepEqual(cancelCode, { path: null, cancelled: true, supported: true });

  const cancelText = await pickLocalDirectory({
    platform: "darwin",
    runCommand: async () => {
      throw makeError("osascript: User canceled.");
    },
  });
  assert.deepEqual(cancelText, { path: null, cancelled: true, supported: true });

  const nonExistent = await pickLocalDirectory({
    platform: "darwin",
    runCommand: async () => ({ stdout: "/nonexistent/dir/\n", stderr: "" }),
    validateDirectory: () => false,
  });
  assert.equal(nonExistent.path, null);
  assert.equal(nonExistent.cancelled, false);
  assert.equal(nonExistent.supported, true);
  assert.match(nonExistent.error ?? "", /not an accessible directory/i);
});

test("pickLocalDirectory Windows success, cancel, and missing PowerShell", async () => {
  const winOk = await pickLocalDirectory({
    platform: "win32",
    prompt: "Pick \u2018Project\u2019 'Dir'",
    runCommand: async (command, args, opts) => {
      assert.equal(command, "pwsh.exe");
      assert.equal(args[0], "-NoProfile");
      assert.equal(args[1], "-STA");
      assert.equal(opts.env?.PILAB_PICKER_PROMPT, "Pick \u2018Project\u2019 'Dir'");
      return { stdout: "D:\\Projects\\实验目录\\\r\n", stderr: "" };
    },
    validateDirectory: (p) => p === "D:\\Projects\\实验目录",
  });
  assert.deepEqual(winOk, {
    path: "D:\\Projects\\实验目录",
    cancelled: false,
    supported: true,
  });

  const tried: string[] = [];
  const fallback = await pickLocalDirectory({
    platform: "win32",
    runCommand: async command => {
      tried.push(command);
      if (command === "pwsh.exe") throw makeError("missing pwsh", { code: "ENOENT" });
      return { stdout: "D:\\Sample Project", stderr: "" };
    },
    validateDirectory: () => true,
  });
  assert.deepEqual(tried, ["pwsh.exe", "powershell.exe"]);
  assert.equal(fallback.path, "D:\\Sample Project");

  const winCancel = await pickLocalDirectory({
    platform: "win32",
    runCommand: async () => ({ stdout: "", stderr: "" }),
  });
  assert.deepEqual(winCancel, { path: null, cancelled: true, supported: true });

  const winUnsupported = await pickLocalDirectory({
    platform: "win32",
    runCommand: async () => {
      throw makeError("spawn powershell.exe ENOENT", { code: "ENOENT" });
    },
  });
  assert.deepEqual(winUnsupported, {
    path: null,
    cancelled: false,
    supported: false,
    error: "No native directory picker available",
  });
});

test("pickLocalDirectory Linux zenity, kdialog fallback, cancel, and unsupported", async () => {
  const zenityOk = await pickLocalDirectory({
    platform: "linux",
    runCommand: async (command) => {
      assert.equal(command, "zenity");
      return { stdout: "/home/dev/project/\n", stderr: "" };
    },
    validateDirectory: (p) => p === "/home/dev/project",
  });
  assert.deepEqual(zenityOk, {
    path: "/home/dev/project",
    cancelled: false,
    supported: true,
  });

  const triedOnCancel: string[] = [];
  const zenityCancel = await pickLocalDirectory({
    platform: "linux",
    runCommand: async (command) => {
      triedOnCancel.push(command);
      throw makeError("zenity exited with 1", { code: 1, stderr: "" });
    },
  });
  assert.deepEqual(triedOnCancel, ["zenity"]);
  assert.deepEqual(zenityCancel, { path: null, cancelled: true, supported: true });

  const fallbackOrder: string[] = [];
  const kdialogOk = await pickLocalDirectory({
    platform: "linux",
    runCommand: async (command) => {
      fallbackOrder.push(command);
      if (command === "zenity") {
        throw makeError("spawn zenity ENOENT", { code: "ENOENT" });
      }
      return { stdout: "/home/dev/kde-proj\n", stderr: "" };
    },
    validateDirectory: (p) => p === "/home/dev/kde-proj",
  });
  assert.deepEqual(fallbackOrder, ["zenity", "kdialog"]);
  assert.deepEqual(kdialogOk, {
    path: "/home/dev/kde-proj",
    cancelled: false,
    supported: true,
  });

  const neitherInstalled = await pickLocalDirectory({
    platform: "linux",
    runCommand: async (command) => {
      throw makeError(`spawn ${command} ENOENT`, { code: "ENOENT" });
    },
  });
  assert.deepEqual(neitherInstalled, {
    path: null,
    cancelled: false,
    supported: false,
    error: "No native directory picker available",
  });

  const headlessLinux = await pickLocalDirectory({
    platform: "linux",
    runCommand: async () => {
      throw makeError("Gtk-WARNING", {
        code: 1,
        stderr: "(zenity:123): Gtk-WARNING **: cannot open display:",
      });
    },
  });
  assert.deepEqual(headlessLinux, {
    path: null,
    cancelled: false,
    supported: false,
    error: "No native directory picker available",
  });

  const timedOut = await pickLocalDirectory({
    platform: "darwin",
    runCommand: async () => {
      throw makeError("timed out", { killed: true });
    },
  });
  assert.deepEqual(timedOut, {
    path: null,
    cancelled: false,
    supported: true,
    error: "Directory picker timed out",
  });

  const unknownPlatform = await pickLocalDirectory({
    platform: "freebsd",
  });
  assert.equal(unknownPlatform.supported, false);
  assert.equal(unknownPlatform.cancelled, false);
  assert.equal(unknownPlatform.path, null);
});

test("POST /api/system/pick-directory handles CORS, success, cancel, and unexpected errors", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-picker-http-"));
  let mode: "ok" | "cancel" | "throw" = "ok";
  let seenPrompt: string | undefined;

  const backend = createBackendServer(
    {
      pilabHomeDir: path.join(root, "home"),
      workspaceRoot: root,
    },
    {
      pickDirectory: async (opts) => {
        seenPrompt = opts?.prompt;
        if (mode === "ok") {
          return { path: root, cancelled: false, supported: true };
        }
        if (mode === "cancel") {
          return { path: null, cancelled: true, supported: true };
        }
        throw new Error("unexpected picker crash");
      },
    },
  );

  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const base = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;

  t.after(async () => {
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const authHeaders = { "X-PiLab-Token": backend.authToken };

  const preflight = await fetch(`${base}/api/system/pick-directory`, {
    method: "OPTIONS",
    headers: { Origin: "http://localhost:3000" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /POST/);

  const okRes = await fetch(`${base}/api/system/pick-directory`, {
    method: "POST",
    headers: { Origin: "http://localhost:3000", ...authHeaders },
  });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.deepEqual(await okRes.json(), { path: root, cancelled: false, supported: true });
  assert.equal(seenPrompt, undefined);

  mode = "cancel";
  const cancelRes = await fetch(`${base}/api/system/pick-directory`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders },
    body: JSON.stringify({ prompt: "Choose project folder" }),
  });
  assert.equal(cancelRes.status, 200);
  assert.deepEqual(await cancelRes.json(), { path: null, cancelled: true, supported: true });
  assert.equal(seenPrompt, "Choose project folder");

  mode = "throw";
  const errRes = await fetch(`${base}/api/system/pick-directory`, {
    method: "POST",
    headers: authHeaders,
  });
  assert.equal(errRes.status, 500);
  assert.deepEqual(await errRes.json(), { error: "unexpected picker crash" });
});

test("POST /api/system/pick-directory coalesces concurrent requests into a single dialog", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pilab-picker-coalesce-"));
  let invocations = 0;
  let release!: () => void;
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const backend = createBackendServer(
    {
      pilabHomeDir: path.join(root, "home"),
      workspaceRoot: root,
    },
    {
      pickDirectory: async () => {
        invocations += 1;
        if (invocations === 1) {
          started();
          await gate;
        }
        return { path: root, cancelled: false, supported: true };
      },
    },
  );

  backend.server.listen(0, "127.0.0.1");
  await once(backend.server, "listening");
  const base = `http://127.0.0.1:${(backend.server.address() as AddressInfo).port}`;

  t.after(async () => {
    release();
    backend.server.close();
    await backend.shutdownAll();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const authHeaders = { "X-PiLab-Token": backend.authToken };
  const req1 = fetch(`${base}/api/system/pick-directory`, { method: "POST", headers: authHeaders });
  await startedPromise;
  const req2 = fetch(`${base}/api/system/pick-directory`, { method: "POST", headers: authHeaders });
  const req3 = fetch(`${base}/api/system/pick-directory`, { method: "POST", headers: authHeaders });
  // Give req2 & req3 a moment to enter the handler while req1 is still in flight
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(invocations, 1);

  release();
  const [res1, res2, res3] = await Promise.all([req1, req2, req3]);
  assert.equal(invocations, 1);
  for (const res of [res1, res2, res3]) {
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { path: root, cancelled: false, supported: true });
  }

  // After completion, a subsequent request invokes pickDirectory again
  const res4 = await fetch(`${base}/api/system/pick-directory`, { method: "POST", headers: authHeaders });
  assert.equal(res4.status, 200);
  assert.equal(invocations, 2);
});
