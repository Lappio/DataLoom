# Phase 2 核心设计解析：Pi 后端闭环、即插即用 Tools/Skills 与零开销指标采集

> 对应代码：[agent.ts](../backend/src/agent.ts)、[tui.ts](../backend/src/tui.ts)、[runtime-supervisor.ts](../backend/src/runtime-supervisor.ts)、[tools/index.ts](../backend/src/tools/index.ts)、[metrics.ts](../backend/src/metrics.ts)、[server.ts](../backend/src/server.ts)、[cli.ts](../backend/src/cli.ts)

---

## 1. 为什么采用 Pi Coding Agent SDK 作为 Harness？

如果从零手写一个 Agent Loop，需要重复处理多厂商 API 协议兼容、流式解析、Tool Call 校验、上下文窗口压缩（Compaction）、自动重试与会话树管理等大量基础设施。
PiLab 直接复用 **`@earendil-works/pi-coding-agent`**，将精力 100% 聚焦在**数据科学领域能力**上：
- 通过 `ModelRuntime` 无缝接入高性价比大模型（既支持内置 Provider 如 DeepSeek/OpenAI/Gemini，也支持通过 `PILAB_BASE_URL` 注册任意 OpenAI-compatible 模型端点）。
- 通过 `DefaultResourceLoader` 接管 Skills 与系统提示词注入，并将 `agentDir` 隔离在 `workspace/.pi_agent/` 下，确保每次实验纯净可复现。
- 通过 `session.subscribe(...)` 订阅统一事件流，一套核心同时驱动 **CLI 终端**、**SSE 前端流式推送**与**工程指标采集器**。

---

## 2. 四个自定义 Tool 的设计意图与边界

复用 Pi 内置的 `read` / `write` / `edit` / `bash` 之上，仅新增 4 个强类型自定义 Tool（TypeBox Schema 校验）：

| Tool 名称 | 所在文件 | 解决的核心痛点 | 关键工程防护 |
| :--- | :--- | :--- | :--- |
| `execute_python` | [execute_python.ts](../backend/src/tools/execute_python.ts) | 替代无状态 `bash`，在有状态 Kernel 中保持 `DataFrame` 与模型常驻内存 | 自动格式化 stdout / 清洗后 traceback / 捕获图表清单，并在 `details` 透传结构化数据 |
| `inspect_dataset` | [inspect_dataset.ts](../backend/src/tools/inspect_dataset.ts) | 防止 Agent 用 `read` 直接打开大 CSV 撑爆上下文窗口 | 在隔离脚本中安全提取行列数、类型、缺失率、统计值与前 5 行，`finally` 清理临时变量不污染用户命名空间 |
| `update_plan` | [update_plan.ts](../backend/src/tools/update_plan.ts) | 解决长任务“做到一半忘步骤”的问题，并驱动前端进度条 | 同时生成人类可读 `plan.md` 与结构化 `plan.json`，即时触发 `plan_update` SSE 事件 |
| `register_artifact` | [register_artifact.ts](../backend/src/tools/register_artifact.ts) | 防止报告引用不存在的幻觉图片路径，精准驱动前端产物栏 | 校验文件物理存在 + 防路径穿越，去重写入 `artifacts.json` 并触发 `artifact_registered` 事件 |

> **关键 SDK 细节（写报告的加分点）**：每个自定义 Tool 都声明了 `promptSnippet` 与 `promptGuidelines`。当消融实验关闭该工具时，连同它的系统提示词引导也会自动剥离，避免“工具关了但提示词还残留”的消融污染。

---

## 3. 四份核心 `SKILL.md` 与轻量记忆设计

4 份技能文档与数据科学全流程阶段一一对应，位于 `backend/src/skills/`，通过目录扫描按需加载：

1. **[eda/SKILL.md](../backend/src/skills/eda/SKILL.md)**：强制先调 `inspect_dataset`、系统排查缺失/重复/异常值/类别不平衡，统一 `figures/` 命名与 `dpi=120` 绘图规范并要求登记产物。
2. **[modeling/SKILL.md](../backend/src/skills/modeling/SKILL.md)**：
   - **防数据泄漏红线**：先切分数据集再拟合预处理器，强制 `Pipeline` + `ColumnTransformer`，全局固定 `RANDOM_STATE = 42`。
   - **轻量实验记忆**：强制每次建模迭代向 `experiment_log.jsonl` 追加一行 JSON（模型、特征、超参、CV 指标、问题备注），以极低 Token 成本避免上下文压缩后重复踩坑。
3. **[evaluation/SKILL.md](../backend/src/skills/evaluation/SKILL.md)**：按分类/回归选用指标，要求在独立测试集上输出混淆矩阵 / 残差图、特征重要性与 Top 错误样本切片分析。
4. **[reporting/SKILL.md](../backend/src/skills/reporting/SKILL.md)**：强制从 `experiment_log.jsonl` 与 `artifacts.json` 读取真实数值与路径（严禁编造指标），输出 6 章节标准结构的 `reports/analysis_report.md` 并自动嵌入图表。

---

## 4. 即插即用消融机制与零额外开销指标采集

### 4.1 零代码修改切换消融实验组
```ts
// 完整版（组 3）：4 内置 + 4 自定义 Tools + 4 份 SKILL.md
npm --prefix backend run cli -- --dataset data.csv --goal "..."

// 裸奔版 Pi（组 2 消融）：仅保留 4 个 Pi 内置基础工具，关闭所有自定义 Tool 和 Skill
npm --prefix backend run cli -- --dataset data.csv --goal "..." --bare
```

### 4.2 零额外 API 成本的自动指标采集（`metrics.ts`）
`SessionMetricsTracker` 直接挂载在 `session.subscribe(...)` 上，全程不增加任何一次 LLM 调用即可自动产出 `run_metrics.json` 与 `trajectory.jsonl`：
- **效率指标**：总耗时 `durationMs`、Pi 原生聚合的 `tokens`（input / output / cacheRead / total）与估算成本 `estimatedCostUsd`。
- **工程可靠性指标**：工具调用总次数与分类分布 `toolCallsByName`、代码执行总数、**代码一次成功率（`firstTrySuccessRate`）**以及**自主纠错次数（`selfCorrectionCount`：统计代码报错后下一次成功修复的闭环次数）**。
- **定性轨迹证据**：`trajectory.jsonl` 逐条记录每次工具调用入参摘要、是否报错与返回摘要，可直接用于课程报告中“组 2 出现数据泄漏/漏步 vs 组 3 正确规避”的真实案例对比。

---

## 5. HTTP / SSE 流式服务协议（面向 Phase 4 前端对接）

[server.ts](../backend/src/server.ts) 与 TUI/CLI 共用同一套 **`sessionId` / `workspaceDir` 解耦抽象**：
- `POST /api/sessions`：支持前端传入本地目录 `workspaceDir`（如 Antigravity 打开本地项目），不传则自动回退到默认临时会话目录（支持随手拖文件分析）。
- `GET /api/sessions/:id/workspace/files`：列出当前工作区文件树（自动跳过 `.git`、`node_modules`、`.venv` 等重型目录）。
- `POST /api/sessions/:id/chat`：返回标准 `text/event-stream`，推送以下事件类型：
- `session_ready`：会话初始化完成与当前启用的 Tools/Skills 清单
- `thinking_delta` / `text_delta`：实时流式思考与回答增量
- `tool_start` / `tool_end`：工具调用卡片（含代码执行结果与捕获图表）
- `plan_update`：实时驱动右侧任务进度条
- `artifact_registered`：实时刷新右侧图表/模型/报告产物栏
- `metrics` / `done` / `error`：运行结束汇总与异常处理

---

## 6. 全入口统一模型、懒加载底座与官方 Pi TUI（`pilab` 一键唤起）

### 6.1 Python 计算底座按需懒加载（`runtime-supervisor.ts`）
- **零常驻负担**：平时不预先启动 FastAPI / Jupyter 进程；当且仅当 Agent **第一次**调用 `execute_python` 或 `inspect_dataset` 时，由 `PythonRuntimeSupervisor.ensureRunning()` 静默检测本地端口，若未运行则以 `windowsHide: true` + `stdio: "pipe"` 在后台拉起 `runtime/.venv` 中的 `uvicorn api_server:app`（绝不污染 TUI 终端画面）。
- **防重复与外部复用**：通过单飞锁（`startPromise`）防止并发双拉起；若外部已有服务在线则直接复用且退出时不误杀。
- **自动回收防孤儿进程**：会话 `dispose()` / `cleanup()` 及进程 `exit`/`SIGINT`/`SIGTERM` 钩子自动关闭内核并清理拉起的进程树。

### 6.2 统一工作区抽象与 `~/.pilab/` 全局目录
- **全局配置集中收敛**：`.env`、`agent/auth.json`、Jupyter 运行时连接文件与 Matplotlib 字体缓存均默认收敛至 `~/.pilab/`（可通过 `PILAB_HOME` 覆盖），让 `PiLab/` 源码仓库彻底干净。
- **零配置秒开 + TUI 内直接导入 API Key（[tui-auth-extension.ts](../backend/src/tui-auth-extension.ts)）**：
  - 允许未配置 `.env` 直接秒开进入官方 Pi TUI；内嵌 `/apikey` 斜杠命令，支持交互式向导选择服务商/自定义 Base URL 并粘贴 API Key（也支持一行快捷命令 `/apikey deepseek <key>` 或官方 `/login`），自动持久化写入 `~/.pilab/.env` 并**即时热切换模型，无需重启**。
- **四大入口全面统一**：
  ```bash
  # 1. 本地 TUI：默认以当前目录 process.cwd() 为工作区
  pilab
  pilab -d data.csv -g "做EDA和建模"

  # 2. 消融实验 CLI：通过 --dir 物理隔离不同实验组
  npm --prefix backend run cli -- --dir evals/runs/group2_bare -d evals/data/train.csv --bare
  npm --prefix backend run cli -- --dir evals/runs/group3_full -d evals/data/train.csv

  # 3. 网页服务端：POST /api/sessions 传 workspaceDir 打开本地项目，不传则回退临时会话目录
  npm --prefix backend run dev
  ```
