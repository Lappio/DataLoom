from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

import api_server
from kernel_manager import StatefulKernelManager


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    manager = StatefulKernelManager(workspace_root=tmp_path)
    monkeypatch.setattr(api_server, "kernel_manager", manager)
    with TestClient(api_server.app) as test_client:
        yield test_client
    manager.shutdown_all()


def test_stateful_execution_x_42(client: TestClient) -> None:
    """Phase 1 acceptance test: x = 42 followed by print(x) preserves state."""
    res1 = client.post("/execute", json={"session_id": "demo_state", "code": "x = 42"})
    assert res1.status_code == 200
    body1 = res1.json()
    assert body1["status"] == "ok"
    assert body1["error"] is None

    res2 = client.post("/execute", json={"session_id": "demo_state", "code": "print(x)"})
    assert res2.status_code == 200
    body2 = res2.json()
    assert body2["status"] == "ok"
    assert body2["stdout"].strip() == "42"
    assert body2["execution_count"] > body1["execution_count"]


def test_chart_capture_inline_and_savefig(client: TestClient) -> None:
    """Phase 1 acceptance test: capture both inline plt.show() and explicit plt.savefig()."""
    sid = "demo_charts"

    inline_code = """
import matplotlib.pyplot as plt
plt.figure(figsize=(4, 3))
plt.plot([1, 2, 3, 4], [1, 4, 9, 16], marker="o")
plt.title("Inline Chart")
plt.show()
"""
    res_inline = client.post("/execute", json={"session_id": sid, "code": inline_code})
    assert res_inline.status_code == 200
    body_inline = res_inline.json()
    assert body_inline["status"] == "ok"
    assert len(body_inline["images"]) == 1
    img1 = body_inline["images"][0]
    assert img1["source"] == "display_data"
    assert img1["size_bytes"] > 0
    assert Path(img1["absolute_path"]).exists()

    # Verify static file retrieval endpoint
    file_resp = client.get(f"/sessions/{sid}/files/{img1['relative_path']}")
    assert file_resp.status_code == 200
    assert file_resp.headers["content-type"].startswith("image/png")

    savefig_code = """
import matplotlib.pyplot as plt
plt.figure(figsize=(4, 3))
plt.bar(["A", "B", "C"], [10, 20, 15])
plt.title("Saved File Chart")
plt.savefig("figures/saved_bar.png", dpi=120, bbox_inches="tight")
plt.close()
"""
    res_save = client.post("/execute", json={"session_id": sid, "code": savefig_code})
    assert res_save.status_code == 200
    body_save = res_save.json()
    assert body_save["status"] == "ok"
    assert any(
        img["source"] == "saved_file" and img["relative_path"] == "figures/saved_bar.png"
        for img in body_save["images"]
    )


def test_dataframe_model_persistence_and_session_isolation(client: TestClient) -> None:
    """Verify pandas/sklearn stay in memory and separate sessions do not leak variables."""
    setup_code = """
import pandas as pd
from sklearn.linear_model import LogisticRegression

df = pd.DataFrame({"x": [0, 1, 2, 3, 4, 5], "y": [0, 0, 0, 1, 1, 1]})
clf = LogisticRegression().fit(df[["x"]], df["y"])
print(len(df))
"""
    r1 = client.post("/execute", json={"session_id": "sess_a", "code": setup_code})
    assert r1.status_code == 200
    assert r1.json()["status"] == "ok"
    assert r1.json()["stdout"].strip() == "6"

    predict_code = "print(int(clf.predict([[5]])[0]))"
    r2 = client.post("/execute", json={"session_id": "sess_a", "code": predict_code})
    assert r2.status_code == 200
    assert r2.json()["status"] == "ok"
    assert r2.json()["stdout"].strip() == "1"

    # Session B must NOT see `df` or `clf` from Session A
    r_iso = client.post("/execute", json={"session_id": "sess_b", "code": "print(df)"})
    assert r_iso.status_code == 200
    body_iso = r_iso.json()
    assert body_iso["status"] == "error"
    assert body_iso["error"]["ename"] == "NameError"
    assert "\x1b[" not in "\n".join(body_iso["error"]["traceback"])


def test_restart_and_shutdown_lifecycle(client: TestClient) -> None:
    sid = "demo_lifecycle"
    client.post("/execute", json={"session_id": sid, "code": "val = 999"})

    restart_res = client.post(f"/sessions/{sid}/restart")
    assert restart_res.status_code == 200
    assert restart_res.json()["alive"] is True

    after_restart = client.post("/execute", json={"session_id": sid, "code": "print(val)"})
    assert after_restart.json()["status"] == "error"
    assert after_restart.json()["error"]["ename"] == "NameError"

    del_res = client.delete(f"/sessions/{sid}")
    assert del_res.status_code == 200
    assert del_res.json()["shutdown"] is True

    sessions = client.get("/sessions").json()["sessions"]
    assert all(s["session_id"] != sid for s in sessions)


def test_custom_workspace_dir_mode(client: TestClient, tmp_path: Path) -> None:
    """Verify /execute honors optional workspace_dir (Codex/Antigravity cwd mode)."""
    external_dir = tmp_path / "external_user_folder"
    external_dir.mkdir(parents=True, exist_ok=True)
    (external_dir / "local_sales.csv").write_text("item,qty\napple,3\nbanana,5\n", encoding="utf-8")

    code = """
import os, pandas as pd
df = pd.read_csv("local_sales.csv")
print(os.getcwd())
print(int(df["qty"].sum()))
"""
    res = client.post(
        "/execute",
        json={
            "session_id": "custom_cwd_sess",
            "code": code,
            "workspace_dir": str(external_dir),
        },
    )
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    lines = [line.strip() for line in body["stdout"].strip().splitlines()]
    assert Path(lines[0]).resolve() == external_dir.resolve()
    assert lines[1] == "8"
    # Runtime metadata must NOT pollute the external user directory
    assert not (external_dir / ".runtime").exists()


def test_generation_guard(client: TestClient, tmp_path: Path) -> None:
    sid = "generation"
    first = client.post("/execute", json={"session_id": sid, "code": "x = 42"}).json()
    second = client.post(f"/sessions/{sid}/restart").json()
    assert first["generation"] != second["generation"]
    stale = client.post("/execute", json={
        "session_id": sid, "code": "x = 1", "expected_generation": first["generation"],
    }).json()
    assert stale["error"]["ename"] == "KernelReset"
    assert client.post("/execute", json={"session_id": sid, "code": "x"}).json()["error"]["ename"] == "NameError"
    assert client.post("/execute", json={
        "session_id": sid, "code": "x = 1", "workspace_dir": str(tmp_path / "wrong"),
    }).status_code == 400
