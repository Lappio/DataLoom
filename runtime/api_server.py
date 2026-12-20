from __future__ import annotations

import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from kernel_manager import StatefulKernelManager, validate_session_id


def _create_kernel_manager() -> StatefulKernelManager:
    workspace_env = os.environ.get("PILAB_WORKSPACE_ROOT")
    home = os.environ.get("PILAB_HOME")
    return StatefulKernelManager(
        workspace_root=workspace_env or None,
        runtime_root=Path(home) / "runtime" if home else None,
    )


kernel_manager = _create_kernel_manager()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        yield
    finally:
        kernel_manager.shutdown_all()


app = FastAPI(
    title="DataLoom Stateful Python Kernel Runtime",
    version="0.4.1",
    description="Isolated stateful Jupyter Kernel execution service for DataLoom Data Science Agent.",
    lifespan=lifespan,
)


class ExecuteRequest(BaseModel):
    session_id: str = Field(..., description="Unique session identifier for kernel isolation")
    execution_id: str | None = None
    expected_generation: str | None = None
    code: str = Field(..., description="Python source code to execute")
    timeout: float = Field(default=60.0, ge=1.0, le=600.0, description="Execution timeout in seconds")
    include_image_base64: bool = Field(
        default=False,
        description="Whether to inline base64-encoded image bytes in the response",
    )
    workspace_dir: str | None = Field(
        default=None,
        description="Optional custom working directory for the kernel session (e.g., caller process.cwd())",
    )


class CreateSessionRequest(BaseModel):
    session_id: str = Field(..., description="Unique session identifier")
    workspace_dir: str | None = Field(
        default=None,
        description="Optional custom working directory for the kernel session",
    )


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "workspace_root": str(kernel_manager.workspace_root),
        "active_sessions": len(kernel_manager.list_sessions()),
    }


# Both endpoints run on the ASGI loop; only blocking kernel work enters a worker.
executions: dict[tuple[str, str], threading.Event] = {}


@app.post("/sessions/{session_id}/interrupt/{execution_id}")
async def interrupt(session_id: str, execution_id: str) -> dict[str, bool]:
    cancel = executions.get((session_id, execution_id))
    if cancel:
        cancel.set()
    return {"interrupted": cancel is not None}


@app.post("/execute")
async def execute_code(req: ExecuteRequest) -> dict[str, Any]:
    cancel = threading.Event()
    key = (req.session_id, req.execution_id or "")
    if req.execution_id:
        if key in executions:
            raise HTTPException(status_code=409, detail="Duplicate execution ID")
        executions[key] = cancel
    try:
        result = await run_in_threadpool(
            kernel_manager.execute,
            cancel=cancel,
            expected_generation=req.expected_generation,
            session_id=req.session_id,
            code=req.code,
            timeout=req.timeout,
            include_image_base64=req.include_image_base64,
            workspace_dir=req.workspace_dir,
        )
        return result.to_dict()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Kernel execution failed: {exc}") from exc

    finally:
        if req.execution_id:
            executions.pop(key, None)


@app.get("/sessions")
def list_sessions() -> dict[str, Any]:
    return {"sessions": [s.to_dict() for s in kernel_manager.list_sessions()]}


@app.post("/sessions")
def start_session(req: CreateSessionRequest) -> dict[str, Any]:
    try:
        info = kernel_manager.start_session(req.session_id, workspace_dir=req.workspace_dir)
        return info.to_dict()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/sessions/{session_id}/restart")
def restart_session(session_id: str) -> dict[str, Any]:
    try:
        info = kernel_manager.restart_session(session_id)
        return info.to_dict()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete("/sessions/{session_id}")
def shutdown_session(session_id: str) -> dict[str, Any]:
    try:
        existed = kernel_manager.shutdown_session(session_id)
        return {"session_id": session_id, "shutdown": existed}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/sessions/{session_id}/files/{file_path:path}")
def get_session_file(session_id: str, file_path: str) -> FileResponse:
    try:
        validate_session_id(session_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    session_root = kernel_manager.get_session_workspace(session_id)
    target = (session_root / file_path).resolve()

    # Prevent path traversal outside the session workspace
    if not target.is_relative_to(session_root):
        raise HTTPException(status_code=403, detail="Access outside session workspace is forbidden")
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    return FileResponse(path=target)


if __name__ == "__main__":
    import uvicorn

    host = os.environ.get("PILAB_RUNTIME_HOST", "127.0.0.1")
    port = int(os.environ.get("PILAB_RUNTIME_PORT", "8000"))
    if port == 0:
        # Reserve the ephemeral port until uvicorn takes ownership (no probe/bind race).
        config = uvicorn.Config(app, host=host, port=0, log_level="warning")
        with config.bind_socket() as sock:
            print(f"PILAB_PORT={sock.getsockname()[1]}", flush=True)
            uvicorn.Server(config).run(sockets=[sock])
    else:
        uvicorn.run(app, host=host, port=port)
