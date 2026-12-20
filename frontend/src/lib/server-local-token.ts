import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LOOPBACK_HOST_REGEX = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;

export function isLoopbackHost(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false;
  const trimmed = rawHost.trim();
  const match = LOOPBACK_HOST_REGEX.exec(trimmed);
  if (!match) return false;
  if (match[1] !== undefined) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return false;
    }
  }
  return true;
}

export function validateLocalRequest(
  req: Request
): { ok: true } | { ok: false; status: 403; error: string } {
  const host = req.headers.get("host");
  if (!isLoopbackHost(host)) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden: only local loopback Host headers are allowed.",
    };
  }

  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite.trim() !== "") {
    if (secFetchSite.trim().toLowerCase() !== "same-origin") {
      return {
        ok: false,
        status: 403,
        error: "Forbidden: cross-site requests are not allowed.",
      };
    }
  }

  return { ok: true };
}

export function resolveServerTokenPath(): string | null {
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

export function readLocalServerToken(): string | null {
  const tokenPath = resolveServerTokenPath();
  if (!tokenPath) return null;
  try {
    const token = fs
      .readFileSync(/*turbopackIgnore: true*/ tokenPath, "utf-8")
      .trim();
    return token || null;
  } catch {
    return null;
  }
}

export function getBackendBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:3001"
  ).replace(/\/+$/, "");
}

export const FILE_PROXY_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

/**
 * Builds an RFC 5987 Content-Disposition attachment header safe for Node/Web
 * ByteString `Headers` even when `rawFilename` contains CJK or non-ASCII chars.
 */
export function buildAttachmentContentDisposition(rawFilename: string): string {
  const sanitized = rawFilename.replace(/[\r\n\0]/g, "_");
  const asciiFallback =
    sanitized
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\;]/g, "_")
      .trim() || "download";
  const encodedUtf8 = encodeURIComponent(sanitized).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}
