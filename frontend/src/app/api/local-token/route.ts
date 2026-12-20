import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connection, NextResponse } from "next/server";

function resolveServerTokenPath(): string | null {
  const candidates: string[] = [];
  if (process.env.PILAB_HOME?.trim()) {
    candidates.push(
      path.join(path.resolve(process.env.PILAB_HOME.trim()), "runtime", "server-token")
    );
  }
  candidates.push(path.join(os.homedir(), ".pilab", "runtime", "server-token"));
  candidates.push(
    path.resolve(process.cwd(), "..", "workspace", ".pilab", "runtime", "server-token")
  );

  for (const candidate of candidates) {
    if (fs.existsSync(/*turbopackIgnore: true*/ candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Strictly same-origin endpoint (no CORS wildcard) that provides the local
 * PiLab backend session token to the Next.js workbench UI.
 */
export async function GET() {
  await connection();
  const tokenPath = resolveServerTokenPath();
  if (!tokenPath) {
    return NextResponse.json(
      { token: null },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const token = fs.readFileSync(/*turbopackIgnore: true*/ tokenPath, "utf-8").trim();
    return NextResponse.json(
      { token: token || null },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { token: null },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}
