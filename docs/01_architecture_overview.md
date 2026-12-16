# PiLab 数据科学智能体：总体架构与核心设计思想

> 本文档面向课程报告撰写与 PPT 汇报，系统提炼 PiLab 的设计动机、分层架构、Tool vs Skill 划分原则以及即插即用消融架构。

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
- **`sessionId`**：只负责 Jupyter Kernel 内存隔离、对话历史隔离与指标日志归档；
- **`workspaceDir`**：只负责文件读写与 Python `os.getcwd()` 工作目录。

| 入口形态 | `workspaceDir` 来源 | 体验效果 |
| :--- | :--- | :--- |
| **本地 TUI (`pilab`)** | 默认取 `process.cwd()`（支持 `-w/--dir` 或 `--isolated`） | 和 Codex / Pi 一样，在哪敲就在哪干活 |
| **Phase 4 网页前端 (`server.ts`)** | `POST /api/sessions { workspaceDir }` 选定本地目录；未传时回退默认临时会话目录 | 和 Antigravity 一样：既能打开本地数据项目，也能随手拖个 CSV 立即分析 |
| **Phase 3 消融实验 (`cli.ts`)** | 显式传 `--dir evals/runs/group2_bare` 与 `--dir evals/runs/group3_full` | 两组实验物理隔离、互不污染 |
| **全局配置 (`~/.pilab/`)** | 统一存放 `.env`、`agent/auth.json`、`runtime/`、`metrics/` | `PiLab/` 源码仓库保持彻底干净 |

---

## 3. 五层系统总体架构图

```mermaid
flowchart TB
    subgraph L1["1. 前端交互层 (Next.js + React + Vercel AI SDK UI)"]
        UI_Chat["左栏：对话流 / 思考过程 / 工具调用卡片"]
        UI_Panel["右栏：任务进度条 (plan.md) / 图表与报告预览"]
    end

    subgraph L2["2. 应用服务层 (Node.js + TS + Pi Coding Agent SDK)"]
        Agent["agent.ts：Pi Session / 插件开关 / 指标采集"]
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

    subgraph L5["5. 工作区与存储 (workspace/<session_id>/)"]
        WS["原始数据 / plan.md / experiment_log.jsonl\nartifacts.json / figures/ / models/ / reports/"]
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

### 4.2 零代码修改的三组对照消融架构
通过环境变量/配置文件切换插件组合，**代码零改动**即可复现课程实验所需的 3 组对照：
- **组 1（传统基线）**：手写标准 Python 脚本（零 API 成本性能下限）。
- **组 2（裸奔版 Pi 消融组）**：`PILAB_ENABLE_CUSTOM_TOOLS=false` + `PILAB_ENABLE_SKILLS=false`（仅启用 Pi 内置工具）。
- **组 3（完整版 Agent）**：全部 Tools + Skills + `plan.md` + `experiment_log.jsonl` 启用。
- **零额外开销指标采集**：后端直接在事件订阅循环中统计总耗时、Token 消耗、工具调用次数、代码一次成功率与自主纠错次数，自动落盘 `run_metrics.json`。
