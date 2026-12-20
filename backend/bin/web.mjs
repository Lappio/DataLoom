import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";

function buildIfMissing(output, cwd, entry, args, component) {
  if (existsSync(output)) return;
  if (!existsSync(entry)) throw new Error(`Install ${component} dependencies with npm install first.`);
  console.log(`[DataLoom] Building ${component}…`);
  const result = spawnSync(process.execPath, [entry, ...args], { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0 || !existsSync(output)) {
    throw new Error(`${component} build failed.`);
  }
}

async function checkPort(host, port) {
  const probe = net.createServer();
  try {
    await new Promise((resolve, reject) => {
      probe.once("error", reject);
      probe.listen(port, host, resolve);
    });
  } catch (error) {
    if (error.code === "EADDRINUSE") {
      throw new Error(`${host}:${port} is already in use. Stop the existing server before running dataloom web.`);
    }
    throw error;
  } finally {
    if (probe.listening) await new Promise((resolve) => probe.close(resolve));
  }
}

export async function runWeb(backendDir, args) {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log("Usage: dataloom web\nStarts the local production workbench at http://127.0.0.1:3000 (override with PORT).");
    return;
  }
  if (args.length) throw new Error(`Unknown web option "${args[0]}". Run dataloom web --help.`);

  const frontendDir = path.resolve(backendDir, "..", "frontend");
  const backendEntry = path.join(backendDir, "dist", "server.js");
  const nextEntry = path.join(frontendDir, "node_modules", "next", "dist", "bin", "next");
  const frontendPort = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(frontendPort) || frontendPort < 1 || frontendPort > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535.");
  }
  await checkPort("127.0.0.1", frontendPort);

  buildIfMissing(backendEntry, backendDir, path.join(backendDir, "node_modules", "typescript", "bin", "tsc"), [], "backend");
  const { loadConfig } = await import(pathToFileURL(path.join(backendDir, "dist", "config.js")).href);
  const { backendHost, backendPort } = loadConfig();
  if (frontendPort === backendPort) throw new Error("The frontend and backend need different ports.");
  await checkPort(backendHost, backendPort);
  if (!existsSync(nextEntry)) throw new Error("Install frontend dependencies with npm install first.");
  buildIfMissing(path.join(frontendDir, ".next", "BUILD_ID"), frontendDir, nextEntry, ["build"], "frontend");

  const { createBackendServer } = await import(pathToFileURL(backendEntry).href);
  const { server, shutdownAll } = createBackendServer();
  let frontend;
  let shuttingDown = false;
  const stop = () => {
    shuttingDown = true;
    frontend?.kill();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(backendPort, backendHost, resolve);
    });
    if (shuttingDown) return;
    frontend = spawn(process.execPath, [nextEntry, "start", "--hostname", "127.0.0.1", "--port", String(frontendPort)], {
      cwd: frontendDir,
      stdio: "inherit",
      env: { ...process.env, NODE_ENV: "production" },
    });
    console.log(`[DataLoom] Backend listening at http://${backendHost}:${backendPort}`);
    const code = await new Promise((resolve, reject) => {
      frontend.once("error", reject);
      frontend.once("exit", resolve);
    });
    if (!shuttingDown && code !== 0) throw new Error(`Web frontend exited (${code ?? "signal"}).`);
  } finally {
    try {
      await shutdownAll();
    } finally {
      if (server.listening) await new Promise((resolve) => server.close(resolve));
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
}
