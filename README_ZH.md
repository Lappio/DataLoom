<div align="center">

<img src="./assets/banner.jpg" alt="DataLoom 项目横幅" width="100%" />

# DataLoom 0.4.1

**自主数据科学智能体工作台 — 多智能体 Swarm 协作 · 有状态 Jupyter Kernel · 即插即用技能规范 · 夜间/白天三栏工作台**

[English](https://github.com/Lappio/PiLab) · **简体中文**

[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg)](./LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776ab.svg)](./runtime/pyproject.toml)
[![Next.js 16](https://img.shields.io/badge/Next.js-16-000000.svg)](./frontend/package.json)
[![Pi SDK](https://img.shields.io/badge/Harness-Pi%20Coding%20Agent%20SDK-e07a5f.svg)](./backend/package.json)
[![Co-Created with Antigravity](https://img.shields.io/badge/Co--Created%20with-Antigravity-4285F4.svg)](#共创与致谢)

*一个能够自主完成数据理解、清洗、探索性分析（EDA）、防泄漏建模迭代、误差分析与带图 Markdown 报告生成的数据科学智能体 —— 支持秒开 `dataloom` 交互式 TUI、Antigravity 风格三栏网页工作台以及零代码修改消融实验 CLI。*

</div>

---

## 为什么做 DataLoom？

通用 Coding Agent 在真实数据科学任务中常面临三大痛点：
1. **无状态命令行执行**：反复跑 `python script.py` 每次都要重读数据，丢失内存中的 `DataFrame` 与模型，也难以自动捕获可视化图表。
2. **上下文爆炸与数据泄漏**：直接读取大 CSV 极易撑爆上下文；缺乏领域约束时，模型常在切分数据集前 `fit_transform` 造成泄漏，或在上下文压缩后重复做失败实验。
3. **工作区与会话强耦合**：把工作目录写死在临时会话路径里，既不方便直接分析本地项目文件夹，也不利于物理隔离多组消融实验。

**DataLoom** 贯彻**「控制层与计算层分离、大脑与能力解耦」**的设计哲学：以 **Pi Coding Agent SDK** 为控制层支架，以按需懒加载的 **有状态 Jupyter Kernel** 为计算底座，彻底解耦 **`sessionId`** 与 **`workspaceDir`**，并将数据科学方法论沉淀为即插即用的 `SKILL.md`。

---

## 系统架构总览

```mermaid
flowchart TB
    subgraph L1["1. 交互入口层（TUI / Web / CLI 全统一）"]
        Web["Next.js 16 + shadcn/ui + Vercel AI Elements\n三栏双主题网页工作台"]
        TUI["官方 Pi 交互式 TUI（dataloom 一键秒开）\n默认工作区 = 当前目录 process.cwd()"]
        CLI["批量与消融实验 CLI（--dir / --bare）"]
    end

    subgraph L2["2. 控制层（Node.js + TS + Pi SDK）"]
        Agent["core/agent-factory.ts：统一装配与 SDK 模型恢复\nPi 原生 ~/.pilab/agent/{auth,settings,models}.json"]
        Metrics["metrics.ts：分运行指标采集\nrun_metrics.json + trajectory.jsonl"]
        Server["server.ts：HTTP / SSE + Providers 配置接口"]
    end

    subgraph L3["3. 即插即用能力层（支持零改代码消融）"]
        Tools["4 内置 + 4 自定义 Tools\nexecute_python · inspect_dataset\nupdate_plan · register_artifact"]
        Skills["4 份核心 SKILL.md\neda · modeling · evaluation · reporting"]
    end

    subgraph L4["4. 计算执行层（按需懒加载 Python 底座）"]
        Supervisor["runtime-supervisor.ts\n首次调用静默拉起 · 退出自动回收"]
        KM["kernel_manager.py + api_server.py\n按 session_id 隔离的有状态 IPython Kernel"]
    end

    L1 <-->|"HTTP / SSE / 直连"| L2
    L2 --> L3
    Tools --> Supervisor
    Supervisor --> KM
```

### 核心抽象：`sessionId` 与 `workspaceDir` 正交解耦

| 入口形态 | `workspaceDir` 来源 | 使用体验 |
| :--- | :--- | :--- |
| **本地 TUI (`dataloom`)** | 默认取 `process.cwd()`（支持 `-w/--dir` 或 `--isolated`） | 和 Codex / Pi 一样，在哪个数据目录敲就在哪直接分析 |
| **网页工作台 (`server.ts`)** | `POST /api/sessions { workspaceDir }` 或临时会话回退 | 像 Antigravity 一样：既能打开本地文件夹，也能开空白会话随手拖 CSV |
| **消融实验 CLI (`cli.ts`)** | 显式传 `--dir evals/runs/group2_bare` 与 `group3_full` | 两组对照实验物理隔离、互不污染 |
| **全局配置 (`~/.pilab/`)** | 统一存放 Pi 原生 `agent/auth.json`、`settings.json`、`models.json`、`runtime/` | 源码仓库与你的数据目录保持彻底干净 |

---

## 网页工作台实机预览（夜间 & 白天双主题）

<p align="center">
  <img src="./assets/ui-dark.png" alt="DataLoom 夜间模式工作台" width="49%" />
  <img src="./assets/ui-light.png" alt="DataLoom 白天模式工作台" width="49%" />
</p>

截图使用模拟数据展示客户流失分析。

- **左栏（会话与工作区）**：项目会话缩进显示，支持「新建对话」、打开本地目录和切换主题。左下角的 **Settings → Providers** 用于配置模型提供商。
- **中栏（AI Elements 对话区）**：集成 **Vercel 官方 AI Elements**（`<Conversation />`、`<Reasoning />`、`<Tool />`、`<CodeBlock />`、`<MessageResponse />`），支持拖拽与点击上传 CSV/Excel，以及 `/swarm` 一键启动多智能体协作。
- **右栏（可拖拽多模式工作区）**：支持在 **Swarm 协作**（Overview 任务分组与产物时间线、Roster 成员矩阵与单成员模型切换、Board 共享消息板 `@mention` 人工插话、Worker 独立 Jupyter Kernel 实时推理与代码透视）、**产物检视**（5 大实时标签页 —— **分析报告**、**进度**、**图表产物**、**实验指标**、**文件**）与 **上下文洞察**之间一键切换。
- **侧边栏项目三点菜单与上下文洞察删除修复（`0.4.1`）**：侧边栏每个项目新增 Antigravity 风格三点（`⋮`）操作卡片，支持**新建聊天**、**项目设置**（自定义显示别名、默认运行模式、项目级系统指令与备注）、**归档 / 取消归档**（配合可折叠「已归档项目」区块）以及安全**移除项目**（仅清理会话与元数据，绝不删除本地磁盘文件）。同时修复已删除会话/项目在上下文洞察中残留与点击跳转空白会话的问题：彻底清理关联遥测、指标、Swarm 记录与转录文件，过滤孤儿记录，并对已失效会话返回安全提示。
- **扩展插件管理中心与内置上下文洞察（`0.4.0`）**：左侧栏新增 Antigravity 风格「**扩展插件**」区块（支持折叠与 `⋮` 侧边栏固定显隐开关），统一管理**扩展插件**、**技能与规则（`SKILL.md`）**、**自定义子 Agent** 与 Pi SDK 原生 **MCP 服务器**（`~/.pilab/agent/mcp.json`，消融实验模式自动隔离）。内置插件 **`pilab-context`** 提供 90 天跨会话活跃热力图、Provider 锚定六大类上下文构成条、Token/耗时双条带联动高亮、系统提示词 Diff、手动压缩/剪枝与 `/context` 快捷弹窗。

---

## 核心 Tools 与 Skills

### 4 个自定义 Tool（复用 Pi 内置 `read` / `write` / `edit` / `bash`）
- **`execute_python`**：在持久化隔离 Jupyter Kernel 中执行 Python，保持 `DataFrame` 与模型常驻内存；双路径自动捕获 `plt.show()`（`display_data`）与 `plt.savefig()`（磁盘快照），并清洗 Traceback 中的 ANSI 颜色码。
- **`inspect_dataset`**：安全提取 CSV/TSV/Excel/Parquet 的行列数、字段类型、缺失率、统计摘要与前 5 行样本，防止撑爆上下文。
- **`update_plan`**：在会话私有目录同步更新 `plan.md` 与 `plan.json`，实时驱动右侧任务进度条。
- **`register_artifact`**：校验文件真实存在与工作区边界后登记至 `artifacts.json`，防止报告幻觉路径。

### 4 份核心 `SKILL.md` 与轻量记忆机制
- **`eda`**（[SKILL.md](./backend/src/skills/eda/SKILL.md)）：强制先调 `inspect_dataset`，系统检查缺失/异常/类别不平衡，规范 `figures/` 保存与登记。
- **`modeling`**（[SKILL.md](./backend/src/skills/modeling/SKILL.md)）：防数据泄漏红线（先切分再拟合、`ColumnTransformer + Pipeline`、固定种子 `42`）+ 强制写入 `experiment_log.jsonl` 实现低成本跨轮实验记忆。
- **`evaluation`**（[SKILL.md](./backend/src/skills/evaluation/SKILL.md)）：独立测试集指标、混淆矩阵/残差诊断图、特征重要性与典型错分样本分析。
- **`reporting`**（[SKILL.md](./backend/src/skills/reporting/SKILL.md)）：基于真实实验日志与已登记产物输出 6 章节带图报告 `reports/analysis_report.md`。

---

## 快速开始

### 方式一：直接发给你的 AI Agent（推荐）

把下面这段提示词直接复制发给 **Antigravity**、**Claude Code** 或 **Codex**，即可自动完成安装与验证：

```text
请帮我从 https://github.com/Lappio/PiLab 安装并配置 DataLoom：
1. 克隆仓库（如已存在则拉取更新），用 uv 同步 runtime/ 的 Python 依赖，安装并构建 backend/ 与 frontend/，运行后端和计算底座单元测试确认全部通过；
2. 注册全局 dataloom 命令或修改任何本地配置前，先预览变更并征得我的确认；
3. 验证 dataloom --help 与后端 /api/health 接口正常响应。
```

### 方式二：手动安装与运行

**环境要求**：Python 3.11+（`uv`）、Node.js 20+（`npm`）。

```bash
# 1. 克隆仓库
git clone https://github.com/Lappio/PiLab.git
cd PiLab

# 2. 同步 Python 科学计算底座（无需常驻，首次调用代码工具时自动按需懒加载）
uv --directory runtime sync

# 3. 安装并编译 Node.js 后端
npm --prefix backend install
npm --prefix backend run build

# 4. 安装并编译 Next.js 前端工作台
npm --prefix frontend install
npm --prefix frontend run build
```

#### 使用官方 Pi 交互式 TUI（`dataloom`）
```bash
# 可选：全局链接 dataloom 命令
npm --prefix backend link

# 进入任意数据文件夹直接敲 dataloom 秒开
cd /path/to/your/dataset_folder
dataloom
```
进入 TUI 后直接输入 **`/login`** 或 **`/apikey`** 即可把 API Key 保存到 Pi 原生 `~/.pilab/agent/auth.json` 与 `settings.json`（TUI / Web / CLI 全端互通）。

#### 启动三栏网页工作台
```bash
dataloom web
```
Windows 上也可以在仓库根目录运行 `.\dataloom.cmd web`。命令会启动 3001 端口的后端和 3000 端口的生产版前端，首次运行会补齐缺少的构建产物。更新源码后，请先重新执行上面的构建命令，再重启服务。按 Ctrl+C 可同时退出。

打开 `http://127.0.0.1:3000`，点击左下角齿轮 **Settings → Providers** 配置 **OpenCode Go** 或 **DeepSeek (API)**，即可打开任意本地数据目录或拖入 CSV 开始分析。

使用自定义端点时，可在 **Settings → Providers** 中填写该模型的上下文窗口（tokens）。上下文洞察会按当前模型的窗口计算占用率。OpenCode Go 的 DeepSeek V4.1 Flash 和 V4 Pro 如有历史 128K 记录，界面会按模型目录中的窗口重新计算。

#### 运行零代码修改消融对照实验（CLI）

默认 Full；`--no-skills` 只启用专用工具，`--no-tools` 只启用领域技能，`--bare` 两者都关闭。正式对照使用 [固定实验清单](./docs/01_architecture_overview.md#experiment)，每组使用独立空目录。

**升级说明：** 重启后在 Web 侧栏选择历史会话，或在同一工作区用 `dataloom --session <id>` 恢复。对话和计划可以恢复，Python 内存需重新建立。每次运行的指标与轨迹保存在 `~/.pilab/metrics/<runId>/`。
```bash
# 组 2：裸奔版 Pi（关闭全部 4 个自定义 Tool 与 4 份 SKILL.md）
npm --prefix backend run cli -- --dir evals/runs/group2_bare -d evals/data/train.csv --bare

# 组 3：完整版 DataLoom Agent（启用全部 Tools、Skills、plan.md 与 experiment_log.jsonl）
npm --prefix backend run cli -- --dir evals/runs/group3_full -d evals/data/train.csv
```

---

## 常见问题排查

- **网页打开 Settings 报 `404 Route not found: GET /api/settings/providers`**：说明 `3001` 端口仍被旧后端占用。退出旧进程，运行 `dataloom web` 后刷新页面。
- **提示未配置 Provider**：在网页左下角 **Settings → Providers** 或 TUI `/login`、`/apikey` 中添加凭证即可。显式参数优先；未指定模型时由 Pi SDK 恢复会话选择或使用已认证的默认模型。
- **Python 内核缺少科学计算库**：确认已执行 `uv --directory runtime sync`，`runtime/.venv` 中包含 `ipykernel`、`pandas`、`scikit-learn` 与 `matplotlib`。

---

## 开发测试与目录结构

```bash
# 后端测试包含真实 Jupyter 集成；模型请求使用本地模拟服务
uv --directory runtime sync --locked
npm --prefix backend run build
npm --prefix backend test

# Python 底座单元测试（有状态内核、双路径图表捕获、多会话隔离、自定义 workspace_dir）
uv --directory runtime run --locked pytest -q
```

```text
DataLoom/
├── runtime/           # Python uv + FastAPI + StatefulKernelManager（预留 MCP 扩展口）
├── backend/           # Node.js + TypeScript + Pi SDK（agent、4 Tools、4 Skills、TUI、CLI、SSE 服务）
├── frontend/          # Next.js 16 + shadcn/ui + Vercel AI Elements 双主题三栏工作台
├── docs/              # 总体架构、Phase 1~4 源码解析与课程报告/PPT 汇报指南
├── assets/            # 主视觉 Banner 与实机界面截图
└── workspace/         # 默认临时会话根目录（已 .gitignore 仅保留 .gitkeep）
```

更多架构与源码细节可查阅 [`docs/`](./docs/01_architecture_overview.md)。

---

## 共创与致谢

- **与 [Antigravity](https://github.com/antigravity-google-bot) 共同构建** — 架构设计、全栈实现、自动化验证与双语文档。
- **[OpenAI Codex](https://github.com/openai/codex)** 参与 DataLoom 更名、上下文洞察修复、生产版 Web 启动命令与文档更新。
- 基于 [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)、[Vercel AI Elements](https://elements.ai-sdk.dev/)、[shadcn/ui](https://ui.shadcn.com/)、[FastAPI](https://fastapi.tiangolo.com/) 与 [Jupyter Client](https://jupyter-client.readthedocs.io/) 构建。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
