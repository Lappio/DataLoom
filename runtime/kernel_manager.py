from __future__ import annotations

import base64
import os
import queue
import re
import sys
import threading
import time
from uuid import uuid4
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from jupyter_client import BlockingKernelClient, KernelManager
from jupyter_client.kernelspec import KernelSpec

ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".svg", ".webp"}
IGNORED_SCAN_DIRS = {
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".next",
    "dist",
    "build",
    ".runtime",
    ".pi_agent",
}


def strip_ansi(text: str) -> str:
    """Remove ANSI escape sequences so LLM and logs receive clean text."""
    return ANSI_ESCAPE_RE.sub("", text)


def validate_session_id(session_id: str) -> str:
    if not session_id or not SESSION_ID_RE.match(session_id):
        raise ValueError(
            "Invalid session_id: must be 1-64 characters of letters, digits, '_' or '-', "
            "starting with a letter or digit."
        )
    return session_id


@dataclass
class ExecutionError:
    ename: str
    evalue: str
    traceback: list[str]


@dataclass
class CapturedImage:
    filename: str
    relative_path: str
    absolute_path: str
    mime_type: str
    source: Literal["display_data", "saved_file"]
    size_bytes: int
    base64_data: str | None = None


@dataclass
class ExecutionResult:
    session_id: str
    generation: str
    status: Literal["ok", "error", "timeout"]
    execution_count: int | None = None
    stdout: str = ""
    stderr: str = ""
    result: str | None = None
    error: ExecutionError | None = None
    images: list[CapturedImage] = field(default_factory=list)
    duration_ms: int = 0

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class SessionInfo:
    session_id: str
    generation: str
    alive: bool
    workspace_dir: str
    created_at: str
    last_used_at: str
    execution_count: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class _KernelSession:
    """Internal container for a single isolated Jupyter kernel instance."""

    def __init__(self, session_id: str, workspace_dir: Path, runtime_dir: Path) -> None:
        self.session_id = session_id
        self.generation = ""
        self.workspace_dir = workspace_dir
        self.figures_dir = workspace_dir / "figures"
        self.runtime_dir = runtime_dir
        self.lock = threading.Lock()
        self.km: KernelManager | None = None
        self.client: BlockingKernelClient | None = None
        self.created_at = datetime.now(timezone.utc).isoformat()
        self.last_used_at = self.created_at
        self.execution_count = 0

    @property
    def is_alive(self) -> bool:
        return self.km is not None and self.km.is_alive()

    def start(self, startup_timeout: float = 30.0) -> None:
        self.workspace_dir.mkdir(parents=True, exist_ok=True)
        self.runtime_dir.mkdir(parents=True, exist_ok=True)

        ipython_dir = self.runtime_dir / "ipython"
        jupyter_dir = self.runtime_dir / "jupyter"
        # Share matplotlib font cache across sessions to avoid rebuilding fontlist per kernel
        mpl_dir = self.runtime_dir.parent / "matplotlib_cache"
        for d in (ipython_dir, jupyter_dir, mpl_dir):
            d.mkdir(parents=True, exist_ok=True)

        # Explicitly pin the kernel to the active Python interpreter (uv venv)
        # via an explicit KernelSpec so we never touch host kernelspec dirs.
        kernel_spec = KernelSpec(
            argv=[
                sys.executable,
                "-m",
                "ipykernel_launcher",
                "-f",
                "{connection_file}",
            ],
            display_name="DataLoom Python",
            language="python",
        )
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["MPLBACKEND"] = "Agg"
        env["IPYTHONDIR"] = str(ipython_dir)
        env["JUPYTER_RUNTIME_DIR"] = str(jupyter_dir)
        env["JUPYTER_DATA_DIR"] = str(jupyter_dir)
        env["JUPYTER_CONFIG_DIR"] = str(jupyter_dir)
        env["MPLCONFIGDIR"] = str(mpl_dir)

        conn_file = jupyter_dir / f"kernel-{self.session_id}-{int(time.time() * 1000)}.json"
        km = KernelManager(connection_file=str(conn_file))
        km._kernel_spec = kernel_spec
        km.start_kernel(cwd=str(self.workspace_dir), env=env)

        self.km = km
        try:
            self.client = km.client()
            self.client.start_channels()
            self.client.wait_for_ready(timeout=startup_timeout)
            self._bootstrap()
            self.generation = uuid4().hex
            self.execution_count = 0
        except Exception:
            self.shutdown()
            raise

    def _bootstrap(self) -> None:
        """Configure headless inline matplotlib plotting and UTF-8 / CJK font fallbacks."""
        bootstrap_code = """
import os as _pilab_os
import warnings as _pilab_warnings
import matplotlib as _pilab_mpl

_pilab_mpl.use("Agg")
try:
    get_ipython().run_line_magic("matplotlib", "inline")
except Exception:
    pass

import matplotlib.pyplot as _pilab_plt
_pilab_plt.rcParams["font.sans-serif"] = [
    "Microsoft YaHei",
    "SimHei",
    "Noto Sans CJK SC",
    "Arial Unicode MS",
    "DejaVu Sans",
]
_pilab_plt.rcParams["axes.unicode_minus"] = False
_pilab_plt.rcParams["figure.dpi"] = 120
_pilab_warnings.filterwarnings("ignore", category=UserWarning, module="matplotlib")
del _pilab_os, _pilab_warnings, _pilab_mpl, _pilab_plt
"""
        assert self.client is not None
        msg_id = self.client.execute(bootstrap_code, store_history=False, silent=True)
        deadline = time.monotonic() + 15.0
        while time.monotonic() < deadline:
            try:
                msg = self.client.get_iopub_msg(timeout=1.0)
            except queue.Empty:
                continue
            if msg.get("parent_header", {}).get("msg_id") != msg_id:
                continue
            if msg.get("msg_type") == "status" and msg.get("content", {}).get("execution_state") == "idle":
                break
        # Drain shell reply for bootstrap
        try:
            self.client.get_shell_msg(timeout=2.0)
        except queue.Empty:
            pass

    def shutdown(self) -> None:
        if self.client is not None:
            try:
                self.client.stop_channels()
            except Exception:
                pass
            self.client = None

        if self.km is not None:
            try:
                if self.km.is_alive():
                    self.km.shutdown_kernel(now=False)
            except Exception:
                try:
                    self.km.shutdown_kernel(now=True)
                except Exception:
                    pass
            self.km = None


class StatefulKernelManager:
    """
    Standalone stateful Jupyter Kernel manager isolated by session_id.

    Designed to have zero web-framework dependencies so it can be wrapped by
    FastAPI (Phase 1) or exposed as an MCP Server (Phase 2+) with minimal glue code.
    """

    def __init__(
        self,
        workspace_root: str | Path | None = None,
        runtime_root: str | Path | None = None,
        max_output_chars: int = 50_000,
    ) -> None:
        explicit_workspace = workspace_root is not None
        if workspace_root is None:
            # Default temporary sessions root: <repo_root>/workspace
            workspace_root = Path(__file__).resolve().parent.parent / "workspace"
        self.workspace_root = Path(workspace_root).resolve()
        self.workspace_root.mkdir(parents=True, exist_ok=True)
        self.runtime_root = self._resolve_runtime_root(runtime_root, explicit_workspace)
        self.max_output_chars = max_output_chars

        self._sessions: dict[str, _KernelSession] = {}
        self._registry_lock = threading.Lock()

    def _resolve_runtime_root(
        self,
        explicit_runtime_root: str | Path | None,
        explicit_workspace: bool,
    ) -> Path:
        """Store kernel metadata & matplotlib cache in ~/.pilab/runtime to keep repo clean,
        with automatic fallback to <workspace_root>/.runtime for isolated tests or sandboxes."""
        if explicit_runtime_root is not None:
            p = Path(explicit_runtime_root).resolve()
            p.mkdir(parents=True, exist_ok=True)
            return p

        if explicit_workspace:
            p = (self.workspace_root / ".runtime").resolve()
            p.mkdir(parents=True, exist_ok=True)
            return p

        pilab_home = os.environ.get("PILAB_HOME", "").strip()
        preferred = (Path(pilab_home) / "runtime") if pilab_home else (Path.home() / ".pilab" / "runtime")
        try:
            preferred.mkdir(parents=True, exist_ok=True)
            probe = preferred / ".write_probe"
            probe.write_text("ok", encoding="utf-8")
            probe.unlink(missing_ok=True)
            return preferred.resolve()
        except OSError:
            fallback = (self.workspace_root / ".runtime").resolve()
            fallback.mkdir(parents=True, exist_ok=True)
            return fallback

    def _get_or_create_session(
        self,
        session_id: str,
        workspace_dir: str | Path | None = None,
    ) -> _KernelSession:
        validate_session_id(session_id)
        with self._registry_lock:
            session = self._sessions.get(session_id)
            if session is None:
                session_dir = (
                    Path(workspace_dir).resolve()
                    if workspace_dir is not None and str(workspace_dir).strip()
                    else (self.workspace_root / session_id).resolve()
                )
                runtime_dir = self.runtime_root / session_id
                session = _KernelSession(
                    session_id=session_id,
                    workspace_dir=session_dir,
                    runtime_dir=runtime_dir,
                )
                self._sessions[session_id] = session
            elif workspace_dir and session.workspace_dir != Path(workspace_dir).resolve():
                raise ValueError("Kernel already bound to a different workspace")
        return session

    def _ensure_started(self, session: _KernelSession) -> None:
        if not session.is_alive:
            session.shutdown()
            session.start()

    def _snapshot_images(self, root: Path) -> dict[Path, int]:
        """Record mtime_ns of existing image files inside workspace while pruning heavy/system dirs."""
        snapshot: dict[Path, int] = {}
        if not root.exists():
            return snapshot
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in IGNORED_SCAN_DIRS]
            for name in filenames:
                suffix = os.path.splitext(name)[1].lower()
                if suffix in IMAGE_EXTENSIONS:
                    p = Path(dirpath) / name
                    try:
                        snapshot[p.resolve()] = p.stat().st_mtime_ns
                    except OSError:
                        continue
        return snapshot

    def _truncate(self, text: str) -> str:
        if len(text) <= self.max_output_chars:
            return text
        omitted = len(text) - self.max_output_chars
        return f"{text[: self.max_output_chars]}\n... [truncated {omitted} chars]"

    def _mime_for_suffix(self, suffix: str) -> str:
        mapping = {
            ".png": "image/png",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".svg": "image/svg+xml",
            ".webp": "image/webp",
        }
        return mapping.get(suffix.lower(), "application/octet-stream")

    def start_session(
        self,
        session_id: str,
        workspace_dir: str | Path | None = None,
    ) -> SessionInfo:
        session = self._get_or_create_session(session_id, workspace_dir=workspace_dir)
        with session.lock:
            self._ensure_started(session)
            session.last_used_at = datetime.now(timezone.utc).isoformat()
            return self._to_session_info(session)

    def execute(
        self,
        session_id: str,
        code: str,
        timeout: float = 60.0,
        include_image_base64: bool = False,
        workspace_dir: str | Path | None = None,
        cancel: threading.Event | None = None,
        expected_generation: str | None = None,
    ) -> ExecutionResult:
        """Execute Python code in the session's persistent kernel and capture outputs & figures."""
        session = self._get_or_create_session(session_id, workspace_dir=workspace_dir)
        start_time = time.perf_counter()

        with session.lock:
            self._ensure_started(session)
            assert session.client is not None and session.km is not None
            if expected_generation and session.generation != expected_generation:
                return ExecutionResult(session_id, session.generation, "error", error=ExecutionError(
                    "KernelReset", "Kernel restarted. No code ran; reload data and rebuild variables.", []))
            if cancel and cancel.is_set():
                return ExecutionResult(session_id, session.generation, "error", error=ExecutionError(
                    "Cancelled", "Cancelled before execution.", []))

            before_images = self._snapshot_images(session.workspace_dir)
            stdout_chunks: list[str] = []
            stderr_chunks: list[str] = []
            result_text: str | None = None
            error_obj: ExecutionError | None = None
            captured_images: list[CapturedImage] = []
            captured_paths: set[Path] = set()
            exec_count: int | None = None
            status: Literal["ok", "error", "timeout"] = "ok"

            msg_id = session.client.execute(code, store_history=True)
            deadline = time.monotonic() + timeout
            inline_idx = 0

            interrupted = False
            while True:
                remaining = deadline - time.monotonic()
                if interrupted and remaining <= 0:
                    # User code can swallow KeyboardInterrupt. Never leave it running.
                    session.km.shutdown_kernel(now=True)
                    session.shutdown()
                    stderr_chunks.append("Kernel stopped; in-memory variables lost.")
                    break
                if not interrupted and (remaining <= 0 or (cancel and cancel.is_set())):
                    interrupted = True
                    status = "timeout" if remaining <= 0 else "error"
                    error_obj = ExecutionError(
                        "Timeout" if status == "timeout" else "Cancelled",
                        f"Execution timed out after {timeout:.1f}s." if status == "timeout" else "Execution cancelled.",
                        [],
                    )
                    session.km.interrupt_kernel()
                    deadline = time.monotonic() + 2.0
                    continue

                try:
                    msg = session.client.get_iopub_msg(timeout=min(remaining, 0.5))
                except queue.Empty:
                    if not session.is_alive:
                        status = "error"
                        error_obj = ExecutionError(
                            ename="KernelDiedError",
                            evalue="Jupyter kernel terminated unexpectedly during execution.",
                            traceback=[],
                        )
                        break
                    continue

                if msg.get("parent_header", {}).get("msg_id") != msg_id:
                    continue

                msg_type = msg.get("msg_type")
                content = msg.get("content", {})

                if msg_type == "stream":
                    stream_name = content.get("name", "stdout")
                    text = content.get("text", "")
                    if stream_name == "stderr":
                        stderr_chunks.append(text)
                    else:
                        stdout_chunks.append(text)

                elif msg_type == "execute_input":
                    exec_count = content.get("execution_count")

                elif msg_type in ("execute_result", "display_data"):
                    data = content.get("data", {})
                    if msg_type == "execute_result":
                        if "execution_count" in content:
                            exec_count = content["execution_count"]
                        if "text/plain" in data:
                            result_text = str(data["text/plain"])

                    if "image/png" in data:
                        inline_idx += 1
                        raw_b64 = data["image/png"]
                        if isinstance(raw_b64, list):
                            raw_b64 = "".join(raw_b64)
                        img_bytes = base64.b64decode(raw_b64)
                        count_tag = exec_count if exec_count is not None else session.execution_count + 1
                        ts_tag = int(time.time() * 1000)
                        filename = f"plot_{session.generation[:10]}_{count_tag}_{inline_idx}_{ts_tag}.png"
                        session.figures_dir.mkdir(parents=True, exist_ok=True)
                        out_path = (session.figures_dir / filename).resolve()
                        out_path.write_bytes(img_bytes)
                        captured_paths.add(out_path)
                        captured_images.append(
                            CapturedImage(
                                filename=filename,
                                relative_path=out_path.relative_to(session.workspace_dir).as_posix(),
                                absolute_path=str(out_path),
                                mime_type="image/png",
                                source="display_data",
                                size_bytes=len(img_bytes),
                                base64_data=raw_b64 if include_image_base64 else None,
                            )
                        )

                elif msg_type == "error" and not interrupted:
                    status = "error"
                    tb_lines = [strip_ansi(line) for line in content.get("traceback", [])]
                    error_obj = ExecutionError(
                        ename=str(content.get("ename", "Error")),
                        evalue=strip_ansi(str(content.get("evalue", ""))),
                        traceback=tb_lines,
                    )

                elif msg_type == "status" and content.get("execution_state") == "idle":
                    break

            # Drain corresponding shell reply to keep shell channel clean
            if session.client is not None and session.is_alive:
                try:
                    reply = session.client.get_shell_msg(timeout=2.0)
                    reply_content = reply.get("content", {})
                    if exec_count is None and "execution_count" in reply_content:
                        exec_count = reply_content.get("execution_count")
                except queue.Empty:
                    pass

            # Detect images saved directly to disk (e.g. plt.savefig(...))
            after_images = self._snapshot_images(session.workspace_dir)
            for path, mtime_ns in sorted(after_images.items()):
                if path in captured_paths:
                    continue
                prev_mtime = before_images.get(path)
                if prev_mtime is None or mtime_ns > prev_mtime:
                    try:
                        img_bytes = path.read_bytes()
                    except OSError:
                        continue
                    captured_images.append(
                        CapturedImage(
                            filename=path.name,
                            relative_path=path.relative_to(session.workspace_dir).as_posix(),
                            absolute_path=str(path),
                            mime_type=self._mime_for_suffix(path.suffix),
                            source="saved_file",
                            size_bytes=len(img_bytes),
                            base64_data=(
                                base64.b64encode(img_bytes).decode("ascii")
                                if include_image_base64
                                else None
                            ),
                        )
                    )

            session.last_used_at = datetime.now(timezone.utc).isoformat()
            if exec_count is not None:
                session.execution_count = exec_count
            else:
                session.execution_count += 1

            duration_ms = int((time.perf_counter() - start_time) * 1000)
            return ExecutionResult(
                session_id=session.session_id,
                generation=session.generation,
                status=status,
                execution_count=exec_count,
                stdout=self._truncate("".join(stdout_chunks)),
                stderr=self._truncate("".join(stderr_chunks)),
                result=self._truncate(result_text) if result_text is not None else None,
                error=error_obj,
                images=captured_images,
                duration_ms=duration_ms,
            )

    def restart_session(self, session_id: str) -> SessionInfo:
        session = self._get_or_create_session(session_id)
        with session.lock:
            session.shutdown()
            session.execution_count = 0
            session.start()
            session.last_used_at = datetime.now(timezone.utc).isoformat()
            return self._to_session_info(session)

    def shutdown_session(self, session_id: str) -> bool:
        validate_session_id(session_id)
        with self._registry_lock:
            session = self._sessions.pop(session_id, None)
        if session is None:
            return False
        with session.lock:
            session.shutdown()
        return True

    def list_sessions(self) -> list[SessionInfo]:
        with self._registry_lock:
            sessions = list(self._sessions.values())
        return [self._to_session_info(s) for s in sessions]

    def get_session_workspace(self, session_id: str) -> Path:
        validate_session_id(session_id)
        with self._registry_lock:
            session = self._sessions.get(session_id)
            if session is not None:
                return session.workspace_dir.resolve()
        return (self.workspace_root / session_id).resolve()

    def shutdown_all(self) -> None:
        with self._registry_lock:
            sessions = list(self._sessions.values())
            self._sessions.clear()
        for session in sessions:
            with session.lock:
                session.shutdown()

    def _to_session_info(self, session: _KernelSession) -> SessionInfo:
        return SessionInfo(
            session_id=session.session_id,
            generation=session.generation,
            alive=session.is_alive,
            workspace_dir=str(session.workspace_dir),
            created_at=session.created_at,
            last_used_at=session.last_used_at,
            execution_count=session.execution_count,
        )
