# Phase 4 前端产品化设计解析：Next.js + Vercel AI Elements + 双主题三栏工作台

> 对应代码：[workspace-shell.tsx](../frontend/src/components/pilab/workspace-shell.tsx)、[session-sidebar.tsx](../frontend/src/components/pilab/session-sidebar.tsx)、[chat-pane.tsx](../frontend/src/components/pilab/chat-pane.tsx)、[inspector-pane.tsx](../frontend/src/components/pilab/inspector-pane.tsx)、[api.ts](../frontend/src/lib/api.ts)

---

## 1. 技术选型与组件映射

采用 **Next.js 16 (App Router) + Tailwind CSS v4 + shadcn/ui + Vercel 官方 AI Elements**，源码全部直接安装进 `frontend/src/components/`，完全自主可控：

| PiLab 后端 SSE 事件 / 数据源 | 对应前端组件 | 核心交互体验 |
| :--- | :--- | :--- |
| `thinking_delta` | AI Elements `<Reasoning />` | 流式思考过程卡片，思考时自动展开并计时，结束后自动折叠 |
| `tool_start` / `tool_end` | AI Elements `<Tool />` + `<CodeBlock />` | 展示 4 个自定义 Tool 状态；对 `execute_python` 自动高亮展示 Python 源码与内核输出 |
| `text_delta` | AI Elements `<Conversation />` + `<MessageResponse />` | 自动滚底（`use-stick-to-bottom`）+ `Streamdown` 流式渲染 Markdown/表格/数学公式 |
| `plan_update` | 右栏 `进度 (Plan)` Tab | 实时渲染 `plan.json` 总进度条与分阶段状态卡片 |
| `artifact_registered` | 右栏 `图表产物 (Artifacts)` Tab | 双列图表画廊（支持点击放大灯箱预览）+ 模型/报告清单 |
| `reports/analysis_report.md` | 右栏 `分析报告 (Report)` Tab | `react-markdown` + `remark-gfm` 渲染带图报告（自动解析相对图表路径）+ 一键导出 `.md` |
| `experiment_log.jsonl` + `run_metrics.json` | 右栏 `实验指标 (Experiments)` Tab | 4 张工程指标 KPI 卡片（耗时、Token、代码一次成功率、自主纠错数）+ 模型迭代对比表 |
| `workspaceDir` 文件树 | 左栏「打开本地文件夹」+ 右栏 `文件` Tab | 与 Antigravity 一致：既可绑定任意本地文件夹直接分析，也可随手开临时会话拖拽上传 CSV |

---

## 2. 三栏排版与夜间/白天双主题设计

参考 Antigravity 桌面客户端经典三栏排版，使用 shadcn/ui `<ResizablePanelGroup />` 支持中间与右侧面板自由拖拽调宽：
1. **左栏（会话与项目管理）**：`+ 新建对话`、`打开本地文件夹（workspaceDir）`、`完整插件 Full / 裸奔消融 Bare` 一键切换、按工作区分组的会话列表，以及底部 Backend/Python Kernel 实时健康状态。
2. **中栏（AI 聊天工作区）**：面包屑顶栏 + 流式对话流 + 底部悬浮圆角输入盒（支持拖拽与点击上传 CSV/Excel，底部显示实时 Token 与耗时）。
3. **右栏（Workspace 产物检视区）**：5 个标签页覆盖报告、进度、图表画廊、实验指标与工作区文件。
4. **双主题色板**：
   - **夜间模式（默认）**：温暖炭灰画布（`#151413` 侧栏 / `#1B1A19` 主画布 / `#22211F` 卡片）搭配珊瑚橘强调色（`#E07A5F`）。
   - **白天模式**：清爽暖白象牙色（`#F6F4F0` 侧栏 / `#FFFFFF` 主画布 / `#FAF9F7` 卡片）搭配同色系珊瑚橘强调色（`#D96B4B`），通过顶部太阳/月亮图标一键切换并持久化到 `localStorage`。

---

## 3. 本地一键联调启动方式

```powershell
# 终端 1：启动 Node.js 后端 SSE 服务（Python 计算底座会在首次执行代码时自动懒加载）
npm --prefix backend run dev

# 终端 2：启动 Next.js 前端工作台（默认 http://127.0.0.1:3000）
npm --prefix frontend run dev
```
