# PiLab 数据科学智能体：总体架构与核心设计思想

> 适用于 PiLab 0.2.0。其他 Phase 文档保留早期实现背景，当前运行方式以本文与 README 为准。

---

## 1. 项目目标与定位

构建一个能够自主完成 **数据理解 → 数据清洗 → 探索性分析（EDA）→ 特征工程与建模 → 误差评估 → 带图分析报告生成** 全流程闭环的通用数据科学智能体（Data Science Agent）。

- **演进策略**：一期（MVP）采用单智能体跑通完整闭环并完成严谨消融实验；二期通过 `spawn_subagent` 扩展为 **Swarm 多智能体并行建模**（多路独立 Kernel 同时探索不同模型家族）。

---

## 2. 三大核心设计哲学（PPT 核心卖点）

### 2.1 控制层与计算层分离（Control Plane vs. Compute Plane）
- **控制层（Node.js / TypeScript + Pi Coding Agent SDK）**：负责大模型交互、会话生命周期、规划记忆、工具调度与 SSE 事件推送。
- **计算层（Python `uv` + FastAPI + `jupyter_client`）**：独立进程维护按 `session_id` 隔离的有状态 Jupyter Kernel，保证大型 `DataFrame`、特征矩阵与训练好的模型常驻内存。
- **工程收益**：跨语言解耦；Python 科学计算崩溃不会拖垮 Node.js 应用服务；`kernel_manager.py` 零框架耦合，后期仅需约 30 行胶水代码即可包装为标准 **MCP Server**。

### 2.2 不重造 Agent Loop 轮子，基于 Harness 做 Code-as-Action
- 直接以 **Pi Coding Agent SDK** 作为底层执行支架（Harness），复用其成熟的模型路由、流式事件循环、上下文管理与 4 个基础工具（`read` / `write` / `edit` / `bash`）。
- 采用 **Code-as-Action** 范式：不把清洗、绘图、调参硬编码成一个个僵硬的 API，而是让模型在有状态 Python Kernel 中自由编写和纠错代码，极大提升对未知数据集的泛化能力。

### 2.3 大脑与能力解耦：Tool vs. Skill 的黄金划分标准
遵循一条清晰边界：
> **能靠写代码解决的领域方法论写 Skill（`SKILL.md`）；需要保持状态、卡死安全边界或触发系统副作用的才写 Tool。**

| 维度 | Tools（系统边界与状态载体） | Skills（领域方法论与防翻车红线） |
| :--- | :--- | :--- |
| **表现形式** | TypeScript + TypeBox 强类型函数 | 带 YAML Frontmatter 的 `SKILL.md` |
| **核心职责** | 跨轮状态保持、防上下文爆炸、前端状态联动 | 编码规范、防数据泄漏红线、轻量实验记忆约束 |
| **MVP 清单** | 4 内置（`read/write/edit/bash`）+ 4 自定义（`execute_python`, `inspect_dataset`, `update_plan`, `register_artifact`） | 4 核心技能（`eda`, `modeling`, `evaluation`, `reporting`） |
| **可插拔性** | 通过 `PILAB_ENABLE_CUSTOM_TOOLS` 一键启停 | 通过 `PILAB_ENABLE_SKILLS` 一键启停 |

### 2.4 核心抽象：`sessionId` 与 `workspaceDir` 正交解耦（统一全入口）
将“会话隔离”与“文件目录”彻底拆为两个独立维度，并用 `~/.pilab/` 集中存放全局配置与认证状态，让源码仓库保持彻底干净：
- **`sessionId`**：来自 Pi SessionManager，标识原生对话和私有计划；
- **`kernelId` 和 `generation`**：前者作为 Runtime 的 `session_id`，后者由 Jupyter 启动时分配，每次重启均改变；
- **`runId`**：标识一次分析请求，指标只计算本次新增用量；
- **`workspaceId`**：工作区的真实路径，多个会话可共享；
- **`workspaceDir`**：只负责文件读写与 Python `os.getcwd()` 工作目录。

| 入口形态 | `workspaceDir` 来源 | 体验效果 |
| :--- | :--- | :--- |
| **本地 TUI (`pilab`)** | 默认取 `process.cwd()`（支持 `-w/--dir` 或 `--isolated`） | 和 Codex / Pi 一样，在哪敲就在哪干活 |
| **Phase 4 网页前端 (`server.ts`)** | `POST /api/sessions { workspaceDir }` 选定本地目录；未传时回退默认临时会话目录 | 和 Antigravity 一样：既能打开本地数据项目，也能随手拖个 CSV 立即分析 |
| **Phase 3 消融实验 (`cli.ts`)** | 显式传 `--dir evals/runs/group2_bare` 与 `--dir evals/runs/group3_full` | 两组实验物理隔离、互不污染 |
| **全局配置 (`~/.pilab/`)** | 统一存放 `agent/auth.json`、`runtime/`、`metrics/` | `PiLab/` 源码仓库保持彻底干净 |

---

## 3. 五层系统总体架构图

```mermaid
flowchart TB
    subgraph L1["1. 前端交互层 (Next.js + React + Vercel AI SDK UI)"]
        UI_Chat["左栏：对话流 / 思考过程 / 工具调用卡片"]
        UI_Panel["右栏：任务进度条 (plan.md) / 图表与报告预览"]
    end

    subgraph L2["2. 应用服务层 (Node.js + TS + Pi Coding Agent SDK)"]
        Agent["core/agent-factory.ts：统一创建 SDK Session，装配内部扩展"]
        SSE["server.ts：HTTP & SSE 流式事件推送"]
        CLI["cli.ts：命令行端到端运行入口"]
    end

    subgraph L3["3. 能力插件层 (即插即用，支持零改代码消融)"]
        Tools["4 自定义 Tools\nexecute_python / inspect_dataset\nupdate_plan / register_artifact"]
        Skills["4 核心 SKILL.md\neda / modeling / evaluation / reporting"]
    end

    subgraph L4["4. 计算执行层 (Python uv + FastAPI + jupyter_client)"]
        API["api_server.py (FastAPI)"]
        KM["kernel_manager.py\n按 session_id 隔离多实例 Jupyter Kernel"]
    end

    subgraph L5["5. 会话状态与项目存储"]
        WS["项目数据 / experiment_log.jsonl\nartifacts.json / figures/ / models/ / reports/"]
    end

    L1 <-->|"HTTP / SSE"| L2
    L2 --> L3
    Tools -->|"HTTP JSON"| API
    API --> KM
    KM <--> WS
    Tools <--> WS
```

---

## 4. 轻量记忆机制与消融实验设计（课程评分亮点）

### 4.1 双文件轻量记忆（低成本解决长程遗忘）
1. **`plan.md`（任务规划记忆）**：由 `update_plan` 工具维护结构化任务清单与状态（`pending` / `in_progress` / `completed` / `blocked`），既约束 Agent 不漏步，又直接驱动前端进度条渲染。
2. **`experiment_log.jsonl`（跨轮实验记忆）**：由 `modeling/SKILL.md` 强制要求每次建模后追加一行 JSON（模型、特征、超参、CV 指标、问题备注），以极低 Token 成本防止上下文压缩后重复踩坑。

### 4.2 运行与恢复

三个入口使用同一个工厂。Web 和批处理直接操作 AgentSession，TUI 由 InteractiveMode 维护 AgentSessionRuntime。Pi SDK 负责选择模型、会话历史和上下文压缩。PiLab 的内置扩展注册工具、监听生命周期、生成能力提示并记录指标。普通模式允许 `~/.pilab/skills/` 下的用户技能，正式实验仅加载内置技能。

- **会话**：`~/.pilab/agent/sessions/` 保存原生历史。`~/.pilab/state/sessions/<id>/` 保存计划、内核绑定与 Web 最新指标。用原工作区和旧 ID 打开 0.1 会话时，尝试读取旧目录内最近的匹配历史。只在独占目录或旧指标标识相符时复制旧计划，不删除原文件。
- **内核**：Web 后端共享一个按需启动的 Python 服务，CLI 和 TUI 各自申请空闲端口。连接已有服务可设置 `PILAB_RUNTIME_URL` 和 `PILAB_AUTO_START_RUNTIME=false`，应用退出只回收自己的内核。外部服务应同步升级至 0.2.0。
- **切换**：新建、恢复、分叉和树导航都使用新内核；重载扩展保留同一内核。遇到代次变化，Runtime 拒绝执行依赖旧状态的请求并返回 `KernelReset`。需要重新加载数据。持久内核不提供权限沙箱。
- **Web**：`GET /api/sessions?history=1` 列出已保存记录，`GET /api/sessions/:id/state?history=1` 返回当前分支的用户与助手文本。发送下一条消息时按 ID 恢复。断开 SSE 或 `POST /api/sessions/:id/abort` 会取消计算。`DELETE /api/sessions/:id` 关闭内核并移除侧栏记录，不删除项目或原生历史。
- **归档**：`~/.pilab/metrics/<runId>/` 中的 `run_metrics.json`、`trajectory.jsonl` 是按次记录。旧版 CLI 工作目录的指标文件仍可读取。共享项目的 `artifacts.json` 按路径更新，记录最近登记的会话和运行 ID。多个任务应使用不同产物文件名；共享文件并不随会话隔离。

<a id="experiment"></a>
### 4.3 四组对照

将已有的训练集与测试集放在清单旁，使用支持的模型与推理级别。例如 `experiment.json`：

```json
{
  "provider": "deepseek",
  "model": "deepseek-chat",
  "thinkingLevel": "off",
  "goal": "预测客户是否流失，在独立测试集报告 F1。",
  "train": "train.csv",
  "test": "test.csv",
  "budgetSeconds": 600
}
```

在仓库根目录运行，以下相对路径以 npm 脚本工作目录 `backend/` 为起点：

```bash
npm --prefix backend run cli -- --experiment ../experiment.json --dir runs/bare --bare
npm --prefix backend run cli -- --experiment ../experiment.json --dir runs/tools --no-skills
npm --prefix backend run cli -- --experiment ../experiment.json --dir runs/skills --no-tools
npm --prefix backend run cli -- --experiment ../experiment.json --dir runs/full
```

每组需要空输出目录。CLI 复制指定的两份数据，检查模型和推理级别，按墙钟时间中止超时请求，并将有效清单保存到运行归档的 `experiment.json`。固定输入并不能保证模型遵守划分；仍需核查实际训练代码和结果。实验日志由 Agent 按提示追加，来源字段取决于实际执行。

**指标口径**：`successRate` 为成功次数除以所有已完成的 bash 和 execute_python 调用数。`firstTrySuccessRate` 只统计每轮 Agent 首条代码调用；没有对应执行时返回 null。`selfCorrectionCount` 表示同一工具在本轮失败后再次成功的次数，不能据此认定两次调用解决了同一个问题。
