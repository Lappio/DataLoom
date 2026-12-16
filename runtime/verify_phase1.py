"""End-to-end HTTP verification script for Phase 1 runtime server.

Starts uvicorn on a local port, executes the Phase 1 acceptance checks over real HTTP:
1. `x = 42` followed by `print(x)` (state persistence)
2. Matplotlib inline chart (`plt.show()`) + saved chart (`plt.savefig(...)`) capture
3. Session isolation across two independent session IDs
4. Clean shutdown
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
from pathlib import Path

import httpx

PORT = 18765
BASE_URL = f"http://127.0.0.1:{PORT}"


def wait_for_server(client: httpx.Client, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            resp = client.get(f"{BASE_URL}/health")
            if resp.status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(0.3)
    raise RuntimeError("Runtime FastAPI server failed to start in time.")


def main() -> None:
    runtime_dir = Path(__file__).resolve().parent
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "api_server:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(PORT),
        ],
        cwd=str(runtime_dir),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        with httpx.Client(timeout=60.0, trust_env=False) as client:
            try:
                wait_for_server(client)
            except RuntimeError:
                proc.terminate()
                out, err = proc.communicate(timeout=5)
                print("SERVER STDOUT:\n", out.decode("utf-8", errors="replace"))
                print("SERVER STDERR:\n", err.decode("utf-8", errors="replace"))
                raise
            print("[1/5] Health check:", json.dumps(client.get(f"{BASE_URL}/health").json(), ensure_ascii=False))

            # 1. Stateful execution: x = 42 -> print(x)
            r1 = client.post(
                f"{BASE_URL}/execute",
                json={"session_id": "phase1_demo", "code": "x = 42"},
            ).json()
            r2 = client.post(
                f"{BASE_URL}/execute",
                json={"session_id": "phase1_demo", "code": "print(x)"},
            ).json()
            print("[2/5] Stateful execute x=42 -> print(x):")
            print(f"      step1 status={r1['status']}, exec_count={r1['execution_count']}")
            print(f"      step2 status={r2['status']}, exec_count={r2['execution_count']}, stdout={r2['stdout']!r}")
            assert r1["status"] == "ok" and r2["status"] == "ok" and r2["stdout"].strip() == "42"

            # 2. Inline chart capture (plt.show) + saved chart capture (plt.savefig)
            chart_code = """
import numpy as np
import matplotlib.pyplot as plt

t = np.linspace(0, 2 * np.pi, 100)
plt.figure(figsize=(5, 3))
plt.plot(t, np.sin(t), label="sin(t)")
plt.title("Phase 1 Inline Sine Wave")
plt.legend()
plt.show()

plt.figure(figsize=(5, 3))
plt.plot(t, np.cos(t), color="orange", label="cos(t)")
plt.title("Phase 1 Saved Cosine Wave")
plt.legend()
plt.savefig("figures/phase1_cos.png", dpi=120, bbox_inches="tight")
plt.close()
"""
            r3 = client.post(
                f"{BASE_URL}/execute",
                json={"session_id": "phase1_demo", "code": chart_code},
            ).json()
            print(f"[3/5] Chart capture status={r3['status']}, captured={len(r3['images'])} images:")
            for img in r3["images"]:
                print(
                    f"      - [{img['source']}] {img['relative_path']} "
                    f"({img['size_bytes']} bytes, {img['mime_type']})"
                )
            assert r3["status"] == "ok" and len(r3["images"]) == 2

            # Verify HTTP file download of the first captured chart
            img_url = f"{BASE_URL}/sessions/phase1_demo/files/{r3['images'][0]['relative_path']}"
            img_resp = client.get(img_url)
            assert img_resp.status_code == 200 and len(img_resp.content) > 0
            print(f"[4/5] Static image endpoint OK: GET {img_url} -> {len(img_resp.content)} bytes")

            # 3. Session isolation check
            r_iso = client.post(
                f"{BASE_URL}/execute",
                json={"session_id": "phase1_other", "code": "print(x)"},
            ).json()
            print(
                f"[5/5] Session isolation check (phase1_other accessing x): "
                f"status={r_iso['status']}, error={r_iso['error']['ename']}: {r_iso['error']['evalue']}"
            )
            assert r_iso["status"] == "error" and r_iso["error"]["ename"] == "NameError"

            # Shutdown demo sessions cleanly
            client.delete(f"{BASE_URL}/sessions/phase1_demo")
            client.delete(f"{BASE_URL}/sessions/phase1_other")
            print("\nALL PHASE 1 CHECKS PASSED!")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    main()
