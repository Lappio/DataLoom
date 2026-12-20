import type {
  ArtifactRecord,
  Profile,
  ChatMessage,
  BackendHealth,
  ExperimentEntry,
  PickDirectoryResponse,
  PlanDocument,
  ProvidersStateResponse,
  RunMetricsSnapshot,
  SwarmBoardMessage,
  SwarmMemberRecord,
  SwarmSnapshot,
  SwarmSummary,
  SwarmTimelineItem,
  SwarmWorkGroup,
} from "./types";

export const BACKEND_URL = (
  process.env.NEXT_PUBLIC_BACKEND_URL || "http://127.0.0.1:3001"
).replace(/\/+$/, "");

let cachedLocalAuthToken: string | null = null;
let inflightLocalTokenPromise: Promise<string | null> | null = null;

export function resetLocalAuthTokenCache(): void {
  cachedLocalAuthToken = null;
}

async function fetchLocalAuthToken(forceRefresh = false): Promise<string | null> {
  if (typeof window === "undefined") {
    return null;
  }
  if (!forceRefresh && cachedLocalAuthToken) {
    return cachedLocalAuthToken;
  }
  if (!forceRefresh && inflightLocalTokenPromise) {
    return inflightLocalTokenPromise;
  }
  const req = fetch("/api/local-token", {
    cache: "no-store",
    credentials: "same-origin",
  })
    .then(async (resp) => {
      if (!resp.ok) return null;
      const data = (await resp.json().catch(() => null)) as { token?: unknown } | null;
      const token = typeof data?.token === "string" && data.token.trim() ? data.token.trim() : null;
      cachedLocalAuthToken = token;
      return token;
    })
    .catch(() => null)
    .finally(() => {
      if (inflightLocalTokenPromise === req) {
        inflightLocalTokenPromise = null;
      }
    });
  inflightLocalTokenPromise = req;
  return req;
}

/**
 * Wrapper around `fetch` for authenticated PiLab backend `/api/*` endpoints
 * (REST and SSE) that attaches the local session token obtained from same-origin
 * `/api/local-token` and retries once on 401 if the backend restarted with a
 * rotated token.
 */
export async function authorizedBackendFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const buildInit = (token: string | null): RequestInit => {
    if (!token) return init;
    const headers = new Headers(init.headers);
    if (!headers.has("X-PiLab-Token")) {
      headers.set("X-PiLab-Token", token);
    }
    return { ...init, headers };
  };

  const token = await fetchLocalAuthToken(false);
  const first = await fetch(input, buildInit(token));
  if (first.status === 401 && typeof window !== "undefined") {
    const refreshed = await fetchLocalAuthToken(true);
    if (refreshed && refreshed !== token) {
      return fetch(input, buildInit(refreshed));
    }
  }
  return first;
}

export async function fetchBackendHealth(): Promise<BackendHealth | null> {
  try {
    const resp = await fetch(`${BACKEND_URL}/api/health`, {
      cache: "no-store",
    });
    if (!resp.ok) return null;
    return (await resp.json()) as BackendHealth;
  } catch {
    return null;
  }
}

export async function fetchProvidersState(): Promise<ProvidersStateResponse> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/settings/providers`, {
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(`Failed to load providers (${resp.status}): ${await resp.text()}`);
  }
  return (await resp.json()) as ProvidersStateResponse;
}

export async function saveProviderConfig(params: {
  providerId: string;
  apiKey?: string;
  modelId?: string;
  baseUrl?: string;
  apiProtocol?: string;
  contextWindow?: number;
  setAsDefault?: boolean;
}): Promise<ProvidersStateResponse> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/settings/providers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    let msg = errText;
    try {
      const parsed = JSON.parse(errText) as { error?: string };
      if (parsed.error) msg = parsed.error;
    } catch {
      // keep raw text
    }
    throw new Error(msg || `Save failed (${resp.status})`);
  }
  return (await resp.json()) as ProvidersStateResponse;
}

export async function removeProviderCredential(
  providerId: string
): Promise<ProvidersStateResponse> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/settings/providers/${encodeURIComponent(providerId)}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(`Failed to disconnect provider (${resp.status}): ${await resp.text()}`);
  }
  return (await resp.json()) as ProvidersStateResponse;
}

export function capabilities(mode: Profile) {
  return {
    enableCustomTools: mode === "full" || mode === "tools-only",
    enableSkills: mode === "full" || mode === "skills-only",
  };
}

export async function pickLocalDirectory(
  prompt?: string
): Promise<PickDirectoryResponse> {
  try {
    const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/system/pick-directory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prompt ? { prompt } : {}),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      return {
        path: null,
        cancelled: false,
        supported: false,
        error: errText || `Directory picker request failed (${resp.status})`,
      };
    }
    return (await resp.json()) as PickDirectoryResponse;
  } catch (err) {
    return {
      path: null,
      cancelled: false,
      supported: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listSavedSessions(): Promise<{
  sessionId: string;
  title?: string;
  updatedAt: string;
  mode: Profile;
  workspaceDir: string;
  hasSwarm?: boolean;
}[]> {
  const response = await authorizedBackendFetch(BACKEND_URL + "/api/sessions?history=1", { cache: "no-store" });
  if (!response.ok) throw new Error("无法加载历史会话");
  return (await response.json()).sessions;
}

export async function createBackendSession(params: {
  sessionId?: string;
  workspaceDir?: string;
  provider?: string;
  model?: string;
  enableCustomTools?: boolean;
  enableSkills?: boolean;
}): Promise<{
  sessionId: string;
  workspaceDir: string;
  metricsDir: string;
  activeTools: string[];
  activeSkills: string[];
}> {
  const resp = await authorizedBackendFetch(`${BACKEND_URL}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!resp.ok) {
    throw new Error(`创建会话失败 (${resp.status}): ${await resp.text()}`);
  }
  return resp.json();
}

export type UploadConflictPolicy = "reject" | "rename" | "overwrite";

export type UploadResolution = "created" | "renamed" | "overwritten";

export type UploadErrorCode = "EMPTY_FILE" | "FILE_EXISTS" | (string & {});

export interface UploadSessionFileOptions {
  workspaceDir?: string;
  conflict?: UploadConflictPolicy;
  signal?: AbortSignal;
}

export interface UploadSessionFileResponse {
  filename: string;
  originalFilename?: string;
  resolution?: UploadResolution;
  size_bytes: number;
  workspaceDir: string;
}

export class UploadFileError extends Error {
  readonly status: number;
  readonly code?: UploadErrorCode;
  readonly filename?: string;
  readonly suggestedFilename?: string;

  constructor(params: {
    message: string;
    status: number;
    code?: UploadErrorCode;
    filename?: string;
    suggestedFilename?: string;
  }) {
    super(params.message);
    this.name = "UploadFileError";
    this.status = params.status;
    this.code = params.code;
    this.filename = params.filename;
    this.suggestedFilename = params.suggestedFilename;
  }
}

export async function uploadSessionFile(
  sessionId: string,
  file: File,
  workspaceDirOrOptions?: string | UploadSessionFileOptions,
  signalArg?: AbortSignal
): Promise<UploadSessionFileResponse> {
  const options: UploadSessionFileOptions =
    typeof workspaceDirOrOptions === "string" || workspaceDirOrOptions === undefined
      ? { workspaceDir: workspaceDirOrOptions, signal: signalArg }
      : { ...workspaceDirOrOptions, signal: workspaceDirOrOptions.signal ?? signalArg };

  const qs = new URLSearchParams({ filename: file.name });
  if (options.workspaceDir) qs.set("workspaceDir", options.workspaceDir);
  if (options.conflict) qs.set("conflict", options.conflict);

  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/upload?${qs.toString()}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: await file.arrayBuffer(),
      signal: options.signal,
    }
  );
  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    let parsed: {
      error?: unknown;
      code?: unknown;
      filename?: unknown;
      suggestedFilename?: unknown;
    } | null = null;
    try {
      parsed = JSON.parse(errText) as {
        error?: unknown;
        code?: unknown;
        filename?: unknown;
        suggestedFilename?: unknown;
      };
    } catch {
      parsed = null;
    }

    const message =
      (parsed && typeof parsed.error === "string" && parsed.error) ||
      errText ||
      `上传文件失败 (${resp.status})`;
    const code =
      parsed && typeof parsed.code === "string" ? parsed.code : undefined;
    const filename =
      parsed && typeof parsed.filename === "string"
        ? parsed.filename
        : file.name;
    const suggestedFilename =
      parsed && typeof parsed.suggestedFilename === "string"
        ? parsed.suggestedFilename
        : undefined;

    throw new UploadFileError({
      message,
      status: resp.status,
      code,
      filename,
      suggestedFilename,
    });
  }
  return (await resp.json()) as UploadSessionFileResponse;
}

export async function fetchSessionState(
  sessionId: string,
  workspaceDir?: string,
  history = false
): Promise<{
  workspaceDir: string;
  nativeId?: string;
  messages?: ChatMessage[];
  plan: PlanDocument | null;
  planMarkdown: string | null;
  hasDefaultReport?: boolean;
  artifacts: ArtifactRecord[];
  experiments: ExperimentEntry[];
  metrics: RunMetricsSnapshot | null;
  hasSwarm?: boolean;
  swarmSummary?: SwarmSummary | null;
}> {
  const query = new URLSearchParams();
  if (workspaceDir) query.set("workspaceDir", workspaceDir);
  if (history) query.set("history", "1");
  const qs = "?" + query;
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/state${qs}`,
    { cache: "no-store" }
  );
  if (!resp.ok) {
    throw new Error(`获取会话状态失败 (${resp.status})`);
  }
  return resp.json();
}

export function getSessionFileUrl(
  sessionId: string,
  relativePath: string,
  workspaceDir?: string
): string {
  const cleanRel = relativePath.replace(/^\.?\//, "").replace(/^\.\.\//, "");
  const encodedPath = cleanRel
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  const qs = workspaceDir
    ? `?workspaceDir=${encodeURIComponent(workspaceDir)}`
    : "";
  return `/api/sessions/${encodeURIComponent(sessionId)}/files/${encodedPath}${qs}`;
}

export async function fetchSessionTextFile(
  sessionId: string,
  relativePath: string,
  workspaceDir?: string
): Promise<string | null> {
  try {
    const resp = await fetch(
      getSessionFileUrl(sessionId, relativePath, workspaceDir),
      { cache: "no-store", credentials: "same-origin" }
    );
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  }
}

export async function deleteBackendSession(sessionId: string): Promise<void> {
  const response = await authorizedBackendFetch(`${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
  if (!response.ok) throw new Error(`删除会话失败 (${response.status})`);
}

export type PiLabSseEvent =
  | { type: "session_title"; title: string }
  | {
      type: "session_ready";
      sessionId: string;
      activeTools: string[];
      activeSkills: string[];
      mode: string;
    }
  | { type: "text_delta"; delta: string }
  | { type: "thinking_delta"; delta: string }
  | { type: "tool_start"; toolCallId: string; toolName: string; args: unknown }
  | {
      type: "tool_end";
      toolCallId: string;
      toolName: string;
      isError: boolean;
      text: string;
      details?: unknown;
    }
  | { type: "plan_update"; plan: PlanDocument }
  | {
      type: "artifact_registered";
      artifact: ArtifactRecord;
      artifacts: ArtifactRecord[];
    }
  | { type: "metrics"; metrics: RunMetricsSnapshot }
  | {
      type: "context_usage";
      tokens: number | null;
      contextWindow: number;
      percent: number | null;
    }
  | {
      type: "compaction_end";
      reason: string;
      tokensBefore: number;
      tokensAfter?: number;
      summary?: string;
      aborted?: boolean;
    }
  | { type: "swarm_activated"; snapshot: SwarmSnapshot }
  | { type: "done"; finalText: string; metrics: RunMetricsSnapshot }
  | { type: "error"; message: string };

export type SwarmSseEvent =
  | { type: "swarm_snapshot"; snapshot: SwarmSnapshot }
  | {
      type: "swarm_updated";
      title: string;
      goal: string;
      workGroups: SwarmWorkGroup[];
      active: boolean;
      pausedReason?: string | null;
      updatedAt: string;
    }
  | { type: "swarm_member_status"; member: SwarmMemberRecord }
  | { type: "swarm_board_message"; message: SwarmBoardMessage }
  | { type: "swarm_timeline_item"; item: SwarmTimelineItem }
  | {
      type: "swarm_worker_event";
      workerName: string;
      turnId: string;
      event: PiLabSseEvent;
    }
  | {
      type: "swarm_coordinator_turn";
      phase: "start" | "event" | "end";
      messageId: string;
      event?: PiLabSseEvent;
      finalText?: string;
      error?: string;
    };

export class StreamInterruptedError extends Error {
  constructor(message = "与后端的流式连接意外中断") {
    super(message);
    this.name = "StreamInterruptedError";
  }
}

/**
 * Consumes PiLab backend's POST /api/sessions/:id/chat SSE stream using native fetch streams.
 */
export async function streamSessionChat(
  params: {
    sessionId: string;
    prompt: string;
    workspaceDir?: string;
    provider?: string;
    model?: string;
    enableCustomTools?: boolean;
    enableSkills?: boolean;
    swarm?: boolean;
    signal?: AbortSignal;
  },
  onEvent: (event: PiLabSseEvent) => void
): Promise<void> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(params.sessionId)}/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: params.prompt,
        ...(params.workspaceDir ? { workspaceDir: params.workspaceDir } : {}),
        ...(params.provider ? { provider: params.provider } : {}),
        ...(params.model ? { model: params.model } : {}),
        ...(params.enableCustomTools !== undefined
          ? { enableCustomTools: params.enableCustomTools }
          : {}),
        ...(params.enableSkills !== undefined
          ? { enableSkills: params.enableSkills }
          : {}),
        ...(params.swarm !== undefined ? { swarm: params.swarm } : {}),
      }),
      signal: params.signal,
    }
  );

  if (!resp.ok || !resp.body) {
    throw new Error(`SSE 对话请求失败 (${resp.status}): ${await resp.text()}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let receivedTerminalEvent = false;

  const processBlock = (block: string) => {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) return;
    try {
      const parsed = JSON.parse(dataLines.join("\n")) as PiLabSseEvent;
      if (parsed.type === "done" || parsed.type === "error") {
        receivedTerminalEvent = true;
      }
      onEvent(parsed);
    } catch {
      // Ignore partial / heartbeat chunks
    }
  };

  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (params.signal?.aborted) {
          throw err;
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new StreamInterruptedError(
          detail ? `流式连接中断：${detail}` : "与后端的流式连接意外中断"
        );
      }

      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });

      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";

      for (const block of blocks) {
        processBlock(block);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const block of buffer.split(/\r?\n\r?\n/)) {
        processBlock(block);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!receivedTerminalEvent && !params.signal?.aborted) {
    throw new StreamInterruptedError("流式连接在回复完成前意外中断");
  }
}


async function parseErrorMessage(resp: Response, fallback: string): Promise<string> {
  const errText = await resp.text().catch(() => "");
  if (!errText) return `${fallback} (${resp.status})`;
  try {
    const parsed = JSON.parse(errText) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // keep raw text
  }
  return errText;
}

export async function fetchSwarmState(
  sessionId: string
): Promise<{ active: boolean; snapshot: SwarmSnapshot | null }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm`,
    { cache: "no-store" }
  );
  if (resp.status === 404) {
    return { active: false, snapshot: null };
  }
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "获取 Swarm 状态失败"));
  }
  return (await resp.json()) as {
    active: boolean;
    snapshot: SwarmSnapshot | null;
  };
}

export async function postSwarmBoardMessage(
  sessionId: string,
  params: { content: string; targetMember?: string }
): Promise<{ message: SwarmBoardMessage; awakened: string[] }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/board`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "发送消息板消息失败"));
  }
  return (await resp.json()) as {
    message: SwarmBoardMessage;
    awakened: string[];
  };
}

export async function switchSwarmWorkerModel(
  sessionId: string,
  workerName: string,
  params: { provider: string; model: string }
): Promise<{ member: SwarmMemberRecord }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/workers/${encodeURIComponent(workerName)}/model`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    }
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "切换成员模型失败"));
  }
  return (await resp.json()) as { member: SwarmMemberRecord };
}

export async function abortSwarmWorker(
  sessionId: string,
  workerName: string
): Promise<{ aborted: boolean }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/workers/${encodeURIComponent(workerName)}/abort`,
    { method: "POST" }
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "中止成员任务失败"));
  }
  return (await resp.json()) as { aborted: boolean };
}

export async function killSwarmWorker(
  sessionId: string,
  workerName: string
): Promise<{ killed: boolean; member?: SwarmMemberRecord }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/workers/${encodeURIComponent(workerName)}`,
    { method: "DELETE" }
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "终止成员失败"));
  }
  return (await resp.json()) as {
    killed: boolean;
    member?: SwarmMemberRecord;
  };
}

export async function stopSwarm(
  sessionId: string
): Promise<{ stopped: boolean }> {
  const resp = await authorizedBackendFetch(
    `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/stop`,
    { method: "POST" }
  );
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, "停止 Swarm 失败"));
  }
  return (await resp.json()) as { stopped: boolean };
}

export type SwarmConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Subscribes to PiLab backend's persistent GET /api/sessions/:id/swarm/events SSE stream
 * with automatic exponential-backoff reconnect until aborted.
 */
export async function subscribeSwarmEvents(
  sessionId: string,
  onEvent: (event: SwarmSseEvent) => void,
  signal?: AbortSignal,
  options?: {
    onConnectionChange?: (state: SwarmConnectionState, error?: string | null) => void;
    baseRetryMs?: number;
    maxRetryMs?: number;
  }
): Promise<void> {
  const baseRetryMs = options?.baseRetryMs ?? 1000;
  const maxRetryMs = options?.maxRetryMs ?? 10_000;
  let attempt = 0;

  while (!signal?.aborted) {
    options?.onConnectionChange?.(attempt === 0 ? "connecting" : "reconnecting", null);

    try {
      const resp = await authorizedBackendFetch(
        `${BACKEND_URL}/api/sessions/${encodeURIComponent(sessionId)}/swarm/events`,
        {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          cache: "no-store",
          signal,
        }
      );

      if (resp.status === 404) {
        // Swarm not yet active or session removed; wait briefly before retrying
        options?.onConnectionChange?.("reconnecting", null);
      } else if (!resp.ok || !resp.body) {
        const msg = await parseErrorMessage(resp, "Swarm 事件流连接失败");
        options?.onConnectionChange?.("reconnecting", msg);
      } else {
        attempt = 0;
        options?.onConnectionChange?.("connected", null);

        const reader = resp.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        const processBlock = (block: string) => {
          const dataLines = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim());
          if (dataLines.length === 0) return;
          try {
            const parsed = JSON.parse(dataLines.join("\n")) as SwarmSseEvent;
            if (parsed && typeof parsed.type === "string") {
              onEvent(parsed);
            }
          } catch {
            // Ignore partial / heartbeat chunks
          }
        };

        try {
          while (!signal?.aborted) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buffer += decoder.decode(chunk.value, { stream: true });
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";
            for (const block of blocks) {
              processBlock(block);
            }
          }

          buffer += decoder.decode();
          if (buffer.trim() && !signal?.aborted) {
            for (const block of buffer.split(/\r?\n\r?\n/)) {
              processBlock(block);
            }
          }
        } finally {
          reader.releaseLock();
        }
      }
    } catch (err) {
      if (signal?.aborted) break;
      const msg = err instanceof Error ? err.message : String(err);
      options?.onConnectionChange?.("reconnecting", msg);
    }

    if (signal?.aborted) break;
    attempt += 1;
    const delay = Math.min(maxRetryMs, baseRetryMs * 2 ** Math.min(attempt - 1, 4));
    await sleepAbortable(delay, signal);
  }

  options?.onConnectionChange?.("disconnected", null);
}
