import { connection, NextResponse } from "next/server";
import {
  buildAttachmentContentDisposition,
  FILE_PROXY_CSP,
  getBackendBaseUrl,
  readLocalServerToken,
  validateLocalRequest,
} from "@/lib/server-local-token";

const SESSION_ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;

function isSafePathSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === "..") return false;
  if (segment.includes("\0") || segment.includes("/") || segment.includes("\\")) {
    return false;
  }
  return true;
}

/**
 * Same-origin authenticated proxy for backend `/api/sessions/:id/files/*`.
 * Allows `<img src>` and browser file downloads to load protected workspace
 * files without exposing `X-PiLab-Token` in URLs.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ id: string; path: string[] }> }
) {
  await connection();

  const validation = validateLocalRequest(req);
  if (!validation.ok) {
    return NextResponse.json(
      { error: validation.error },
      { status: validation.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { id, path: rawSegments } = await context.params;
  if (!id || !SESSION_ID_REGEX.test(id)) {
    return NextResponse.json(
      { error: "Invalid session id." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (
    !Array.isArray(rawSegments) ||
    rawSegments.length === 0 ||
    !rawSegments.every(isSafePathSegment)
  ) {
    return NextResponse.json(
      { error: "Invalid file path." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const reqUrl = new URL(req.url);
  const forwardQuery = new URLSearchParams();
  const workspaceDir = reqUrl.searchParams.get("workspaceDir");
  if (workspaceDir !== null && workspaceDir.trim() !== "") {
    forwardQuery.set("workspaceDir", workspaceDir);
  }
  const download = reqUrl.searchParams.get("download");
  if (download !== null && download.trim() !== "") {
    forwardQuery.set("download", download);
  }

  const encodedPath = rawSegments.map((seg) => encodeURIComponent(seg)).join("/");
  const qs = forwardQuery.toString();
  const upstreamUrl = `${getBackendBaseUrl()}/api/sessions/${encodeURIComponent(id)}/files/${encodedPath}${qs ? `?${qs}` : ""}`;

  const fetchUpstream = (token: string | null) =>
    fetch(upstreamUrl, {
      method: "GET",
      cache: "no-store",
      headers: token ? { "X-PiLab-Token": token } : undefined,
      signal: req.signal,
    });

  let token = readLocalServerToken();
  let upstreamResp: Response;
  try {
    upstreamResp = await fetchUpstream(token);
    if (upstreamResp.status === 401) {
      const refreshedToken = readLocalServerToken();
      if (refreshedToken && refreshedToken !== token) {
        token = refreshedToken;
        upstreamResp = await fetchUpstream(token);
      }
    }
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Failed to reach DataLoom backend: ${err.message}`
            : "Failed to reach DataLoom backend.",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const responseHeaders = new Headers();
  responseHeaders.set(
    "Content-Type",
    upstreamResp.headers.get("content-type") || "application/octet-stream"
  );
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set("Content-Security-Policy", FILE_PROXY_CSP);

  const upstreamDisposition = upstreamResp.headers.get("content-disposition");
  if (upstreamDisposition) {
    responseHeaders.set("Content-Disposition", upstreamDisposition);
  } else if (download === "1" || download === "true") {
    responseHeaders.set(
      "Content-Disposition",
      buildAttachmentContentDisposition(rawSegments[rawSegments.length - 1])
    );
  }

  const contentLength = upstreamResp.headers.get("content-length");
  if (contentLength) {
    responseHeaders.set("Content-Length", contentLength);
  }

  return new Response(upstreamResp.body, {
    status: upstreamResp.status,
    headers: responseHeaders,
  });
}
