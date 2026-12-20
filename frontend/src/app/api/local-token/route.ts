import { connection, NextResponse } from "next/server";
import {
  readLocalServerToken,
  validateLocalRequest,
} from "@/lib/server-local-token";

/**
 * Strictly same-origin, loopback-only endpoint (no CORS wildcard) that provides
 * the local PiLab backend session token to the Next.js workbench UI.
 */
export async function GET(req: Request) {
  await connection();
  const validation = validateLocalRequest(req);
  if (!validation.ok) {
    return NextResponse.json(
      { error: validation.error },
      { status: validation.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const token = readLocalServerToken();
  return NextResponse.json(
    { token },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
