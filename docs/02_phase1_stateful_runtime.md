# Phase 1 核心设计解析：有状态 Python 计算底座

> 对应代码：[kernel_manager.py](../runtime/kernel_manager.py)、[api_server.py](../runtime/api_server.py)、[pyproject.toml](../runtime/pyproject.toml)

---

## 1. 为什么必须使用“有状态 Jupyter Kernel”？

传统 Coding Agent 如果只用 `bash` 反复调用 `python script.py` 来做数据科学，会遇到三个典型痛点：
1. **重复加载开销**：每次都要重新读取 CSV、重新特征工程、重新训练模型，耗时且极易前后不一致。
2. **上下文割裂**：探索性数据分析本质是交互式增量试错（看一眼分布 → 处理缺失值 → 验证效果 → 建模），无状态执行迫使模型不断重写完整脚本。
3. **图表难以自动捕获**：纯命令行执行很难区分“代码里画了图但没保存”与“保存到非预期路径”的情况。

因此，Phase 1 采用 **`jupyter_client` + `ipykernel`** 实现按 `session_id` 隔离的持久化 Python 内核服务：变量、`DataFrame`、预处理器与模型常驻内存，连续执行 `x = 42` 与 `print(x)` 天然共享上下文。

---

## 2. 关键工程实现细节（答辩/报告高频亮点）

### 2.1 显式 `KernelSpec` 与零宿主污染隔离
直接调用 `KernelManager().start_kernel()` 会依赖宿主全局 kernelspec 并读写用户主目录的 `~/.ipython`，容易出现以下问题：
- 启动了系统全局 Python 而非 `runtime/.venv` 里的科学计算环境，导致 `ModuleNotFoundError: No module named 'pandas'`；
- 在受限沙箱或容器环境下写入宿主目录触发权限错误。

**PiLab 的解法**：构造显式 `KernelSpec` 锁定 `sys.executable`，并将所有运行时目录隔离到 `workspace/.runtime/` 下，同时跨会话共享 `matplotlib_cache` 以避免每次建新 Kernel 重复扫描系统字体（启动耗时大幅下降）：

```python
kernel_spec = KernelSpec(
    argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
    display_name="PiLab Python",
    language="python",
)
env["MPLBACKEND"] = "Agg"
env["IPYTHONDIR"] = str(ipython_dir)
env["JUPYTER_RUNTIME_DIR"] = str(jupyter_dir)
env["MPLCONFIGDIR"] = str(self.runtime_dir.parent / "matplotlib_cache")
```

### 2.2 双路径图表自动捕获机制
大模型写绘图代码有两种习惯：`plt.show()`（内联展示）或 `plt.savefig("figures/xxx.png")`（显式存盘）。`StatefulKernelManager.execute()` 同时覆盖两种路径：
1. **IOPub 捕获（`display_data`）**：监听内核 `iopub` 通道中的 `image/png` Base64 数据，自动解码保存至 `workspace/<session_id>/figures/plot_<count>_<idx>_<ts>.png`。
2. **磁盘增量扫描（`saved_file`）**：在执行前后分别对工作区图片文件做 `(path -> mtime_ns)` 快照对比，精准捕获本次执行新生成或覆盖保存的图片。

```mermaid
sequenceDiagram
    participant Agent as Pi Agent (Node.js)
    participant API as FastAPI (api_server.py)
    participant KM as StatefulKernelManager
    participant Kernel as Isolated IPython Kernel

    Agent->>API: POST /execute {session_id, code}
    API->>KM: execute(session_id, code)
    KM->>KM: 1. 拍摄工作区图片快照 (before_images)
    KM->>Kernel: 2. client.execute(code)
    loop 监听 IOPub 消息直到 idle
        Kernel-->>KM: stream (stdout/stderr)
        Kernel-->>KM: display_data (image/png -> 自动落盘)
        Kernel-->>KM: error (去除 ANSI 颜色码的 traceback)
    end
    KM->>KM: 3. 对比磁盘快照捕获 savefig 新增图片
    KM-->>API: ExecutionResult {status, stdout, error, images, duration_ms}
    API-->>Agent: HTTP 200 JSON
```

### 2.3 并发安全与二期 Swarm / MCP 就绪
- **细粒度锁设计**：全局注册表锁（`_registry_lock`）仅保护会话字典增删，每个 `_KernelSession` 拥有独立 `threading.Lock`。同一会话内请求串行防消息错乱，**不同会话之间完全并行**，直接支持二期 Swarm 多子 Agent 并发建模。
- **防失控保护**：
  - `session_id` 正则白名单（`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`）+ `Path.is_relative_to()` 防止路径穿越。
  - 执行超时自动调用 `km.interrupt_kernel()` 中断死循环。
  - `stdout/stderr` 默认 50,000 字符截断保护，避免撑爆大模型上下文窗口。
- **MCP 平滑演进**：`kernel_manager.py` 不引入任何 FastAPI 依赖，后期新增 `mcp_server.py` 时只需直接实例化 `StatefulKernelManager` 并暴露对应 MCP Tool 即可。

---

## 3. REST 接口一览（`api_server.py`）

| 方法与路径 | 功能 |
| :--- | :--- |
| `GET /health` | 健康检查，返回工作区路径与活跃内核数 |
| `POST /execute` | 在指定 `session_id` 的有状态 Kernel 中执行 Python 代码并返回输出与捕获图片 |
| `GET /sessions` | 列出当前所有活跃内核会话元信息 |
| `POST /sessions` | 预热并启动一个隔离会话内核 |
| `POST /sessions/{session_id}/restart` | 重启内核（清空内存变量，保留工作区文件） |
| `DELETE /sessions/{session_id}` | 优雅关闭并释放内核资源 |
| `GET /sessions/{session_id}/files/{file_path}` | 安全读取会话工作区内的图表、报告等静态产物 |

---

## 4. Phase 1 验收结果摘要
- **有状态持久化**：连续请求 `x = 42` 与 `print(x)`，返回 `stdout: "42\n"`，`execution_count` 由 1 递增至 2；`pandas.DataFrame` 与 `scikit-learn` 模型均在跨请求中保持常驻内存。
- **图表双路径捕获**：单次执行同时捕获 `plt.show()`（`display_data`）与 `plt.savefig()`（`saved_file`）两张 PNG，且静态文件接口可完整拉取。
- **会话强隔离**：`phase1_other` 访问 `phase1_demo` 中定义的变量 `x` 准确抛出清洗后无 ANSI 乱码的 `NameError`。
