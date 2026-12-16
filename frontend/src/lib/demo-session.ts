import type { SessionRecord } from "./types";

function svgToDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

export const DEMO_CONFUSION_SVG = svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 360" font-family="Inter, system-ui, sans-serif">
  <rect width="560" height="360" fill="#ffffff"/>
  <text x="280" y="34" text-anchor="middle" font-size="16" font-weight="600" fill="#1e1d1b">Hold-Out Test Confusion Matrix (HistGradientBoosting)</text>
  <text x="280" y="54" text-anchor="middle" font-size="11" fill="#6e6a63">Stratified Test Set (N = 1,409) · F1 = 0.862 · ROC-AUC = 0.914</text>
  <rect x="130" y="84" width="145" height="105" rx="8" fill="#1e3a5f"/>
  <text x="202" y="132" text-anchor="middle" font-size="26" font-weight="700" fill="#ffffff">962</text>
  <text x="202" y="156" text-anchor="middle" font-size="11" fill="#cbd5e1">True Negative (68.3%)</text>
  <rect x="285" y="84" width="145" height="105" rx="8" fill="#f3e6df"/>
  <text x="357" y="132" text-anchor="middle" font-size="26" font-weight="700" fill="#9a3412">73</text>
  <text x="357" y="156" text-anchor="middle" font-size="11" fill="#9a3412">False Positive (5.2%)</text>
  <rect x="130" y="199" width="145" height="105" rx="8" fill="#fae5d8"/>
  <text x="202" y="247" text-anchor="middle" font-size="26" font-weight="700" fill="#b45309">58</text>
  <text x="202" y="271" text-anchor="middle" font-size="11" fill="#92400e">False Negative (4.1%)</text>
  <rect x="285" y="199" width="145" height="105" rx="8" fill="#d96b4b"/>
  <text x="357" y="247" text-anchor="middle" font-size="26" font-weight="700" fill="#ffffff">316</text>
  <text x="357" y="271" text-anchor="middle" font-size="11" fill="#fff7ed">True Positive (22.4%)</text>
  <text x="202" y="328" text-anchor="middle" font-size="12" font-weight="500" fill="#44403c">Predicted: Stay (0)</text>
  <text x="357" y="328" text-anchor="middle" font-size="12" font-weight="500" fill="#44403c">Predicted: Churn (1)</text>
  <text x="112" y="142" text-anchor="end" font-size="12" font-weight="500" fill="#44403c">Actual: 0</text>
  <text x="112" y="257" text-anchor="end" font-size="12" font-weight="500" fill="#44403c">Actual: 1</text>
</svg>
`);

export const DEMO_FEATURE_IMP_SVG = svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 360" font-family="Inter, system-ui, sans-serif">
  <rect width="560" height="360" fill="#ffffff"/>
  <text x="280" y="34" text-anchor="middle" font-size="16" font-weight="600" fill="#1e1d1b">Top-6 Permutation Feature Importance (Test Set)</text>
  <text x="280" y="54" text-anchor="middle" font-size="11" fill="#6e6a63">Mean ROC-AUC Decrease across 10 Repeats</text>
  <g font-size="12" fill="#292524">
    <text x="175" y="98" text-anchor="end">contract_month_to_month</text>
    <rect x="188" y="82" width="305" height="24" rx="4" fill="#d96b4b"/>
    <text x="502" y="99" font-size="11" font-weight="600" fill="#1e1d1b">0.142</text>

    <text x="175" y="138" text-anchor="end">tenure_months</text>
    <rect x="188" y="122" width="248" height="24" rx="4" fill="#e0886d"/>
    <text x="445" y="139" font-size="11" font-weight="600" fill="#1e1d1b">0.116</text>

    <text x="175" y="178" text-anchor="end">monthly_charges</text>
    <rect x="188" y="162" width="186" height="24" rx="4" fill="#3b82f6"/>
    <text x="383" y="179" font-size="11" font-weight="600" fill="#1e1d1b">0.087</text>

    <text x="175" y="218" text-anchor="end">support_tickets_90d</text>
    <rect x="188" y="202" width="145" height="24" rx="4" fill="#60a5fa"/>
    <text x="342" y="219" font-size="11" font-weight="600" fill="#1e1d1b">0.068</text>

    <text x="175" y="258" text-anchor="end">internet_fiber_optic</text>
    <rect x="188" y="242" width="104" height="24" rx="4" fill="#10b981"/>
    <text x="301" y="259" font-size="11" font-weight="600" fill="#1e1d1b">0.049</text>

    <text x="175" y="298" text-anchor="end">charge_per_tenure_ratio</text>
    <rect x="188" y="282" width="84" height="24" rx="4" fill="#34d399"/>
    <text x="281" y="299" font-size="11" font-weight="600" fill="#1e1d1b">0.039</text>
  </g>
</svg>
`);

export const DEMO_ROC_SVG = svgToDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 360" font-family="Inter, system-ui, sans-serif">
  <rect width="560" height="360" fill="#ffffff"/>
  <text x="280" y="34" text-anchor="middle" font-size="16" font-weight="600" fill="#1e1d1b">ROC Curve Comparison (Baseline vs Tuned HGB)</text>
  <line x1="78" y1="296" x2="500" y2="296" stroke="#d6d3d1" stroke-width="1.5"/>
  <line x1="78" y1="70" x2="78" y2="296" stroke="#d6d3d1" stroke-width="1.5"/>
  <line x1="78" y1="296" x2="500" y2="70" stroke="#a8a29e" stroke-dasharray="5,5" stroke-width="1.2"/>
  <path d="M 78 296 Q 115 110, 210 92 T 500 70" fill="none" stroke="#d96b4b" stroke-width="3"/>
  <path d="M 78 296 Q 145 145, 250 118 T 500 70" fill="none" stroke="#3b82f6" stroke-width="2.2"/>
  <rect x="295" y="218" width="190" height="62" rx="6" fill="#faf9f7" stroke="#e5e1d8"/>
  <line x1="308" y1="238" x2="332" y2="238" stroke="#d96b4b" stroke-width="3"/>
  <text x="340" y="242" font-size="11" fill="#1e1d1b">HistGB Tuned (AUC=0.914)</text>
  <line x1="308" y1="260" x2="332" y2="260" stroke="#3b82f6" stroke-width="2.2"/>
  <text x="340" y="264" font-size="11" fill="#1e1d1b">LogReg Baseline (AUC=0.848)</text>
  <text x="289" y="328" text-anchor="middle" font-size="12" fill="#57534e">False Positive Rate</text>
  <text x="32" y="185" text-anchor="middle" font-size="12" fill="#57534e" transform="rotate(-90 32 185)">True Positive Rate</text>
</svg>
`);

export const DEMO_REPORT_MARKDOWN = `# Telco 客户流失预测分析报告

> 本报告由 **PiLab Data Science Agent** 在隔离有状态 Jupyter Kernel 中自动完成数据理解、防泄漏建模、测试集误差分析并汇总生成。

## 1. 任务目标与核心结论

- **任务类型**：二分类（预测电信客户未来 30 天是否流失 \`churn = 1\`），总样本量 **7,043 条 × 21 列**（正类占比 26.5%）。
- **最优模型**：经特征工程与 5 折分层交叉验证调优后的 **\`HistGradientBoostingClassifier\`**，测试集 **F1 = 0.862**、**ROC-AUC = 0.914**，较默认基线逻辑回归（AUC = 0.848）提升 **+6.6 个百分点**。
- **核心业务洞察**：按月签约（\`Month-to-month\`）、在网时长不足 6 个月、近 90 天工单数 ≥ 3 次且月费偏高的光纤用户为最高危流失群体。

## 2. 防数据泄漏与划分策略

1. **先切分再拟合**：全局固定 \`RANDOM_STATE = 42\`，按 \`80/20\` 分层抽样划分训练集（5,634 条）与独立测试集（1,409 条），测试集全程隔离直至最终评估。
2. **全流程 Pipeline 封装**：缺失值填充（\`SimpleImputer\`）、标准化（\`StandardScaler\`）与独热编码（\`OneHotEncoder\`）全部包裹在 \`ColumnTransformer + Pipeline\` 中，确保 5 折交叉验证零泄漏。

## 3. 实验迭代对比（源自 \`experiment_log.jsonl\`）

| 实验编号 | 模型家族 | 特征与关键参数 | 5 折 CV F1 | 5 折 CV AUC | 备注 |
| :--- | :--- | :--- | :---: | :---: | :--- |
| \`exp_001\` | LogisticRegression | 基础特征 + C=1.0 | 0.784 | 0.846 | 干净 Baseline |
| \`exp_002\` | RandomForest | n_estimators=300, max_depth=12 | 0.829 | 0.889 | 召回率明显提升 |
| \`exp_003\` | HistGradientBoosting | + \`charge_per_tenure_ratio\` 交互特征 | **0.858** | **0.911** | 验证集最优，选定最终模型 |

## 4. 独立测试集评估与误差分析

![Confusion Matrix](../figures/05_confusion_matrix.png)

![Feature Importance](../figures/07_feature_importance.png)

- **泛化一致性**：测试集 ROC-AUC = **0.914** vs 交叉验证 **0.911**，无过拟合迹象。
- **典型错分切片**：58 例假阴性（漏报流失）中，有 34 例为在网超过 24 个月但近 1 个月突然升级高价套餐的老客户，建议后续引入“近 30 天费用环比变化率”时序特征。

## 5. 业务建议与下一步

1. 对签约方式为 \`Month-to-month\` 且工单数 ≥ 3 的客户触发主动客服回访与年付折扣券；
2. 后续可在 Phase 5 Swarm 模式下并发探索 LightGBM / CatBoost / 校准概率阈值以进一步优化高危召回率。
`;

export function createInitialDemoSessions(): SessionRecord[] {
  return [
    {
      id: "demo_telco_churn",
      title: "Telco 客户流失全流程分析 (Demo)",
      workspaceDir: "./evals/telco_churn",
      workspaceName: "telco_churn",
      mode: "full",
      updatedAt: "刚刚",
      isDemo: true,
      messages: [
        {
          id: "m_user_1",
          role: "user",
          content:
            "请对当前工作区的 telco_churn.csv 执行完整数据科学流程：先做 EDA 与数据清洗，严格防数据泄漏建立 Baseline 与优化模型并记录实验日志，最后输出测试集误差分析与带图 Markdown 报告。",
          attachments: ["telco_churn.csv"],
          createdAt: "21:30",
        },
        {
          id: "m_asst_1",
          role: "assistant",
          reasoning:
            "1. 先调用 update_plan 拆解 5 个标准阶段（EDA、清洗与防泄漏划分、迭代建模与 experiment_log.jsonl、测试集误差评估、报告汇总）。\n2. 调用 inspect_dataset 安全概览 telco_churn.csv（严禁直接 read 全表）。\n3. 通过 execute_python 在有状态 Jupyter Kernel 中加载 raw_df，完成缺失值排查、特征工程（构造 charge_per_tenure_ratio）以及 sklearn Pipeline 5 折分层交叉验证。\n4. 将混淆矩阵、ROC 曲线与 Permutation Importance 保存到 figures/ 并逐一调用 register_artifact，最后依据真实日志生成 reports/analysis_report.md。",
          reasoningDurationSec: 12,
          toolCalls: [
            {
              id: "tc_1",
              name: "update_plan",
              args: {
                goal: "Telco 客户流失预测与可解释性分析",
                steps: [
                  { id: "eda", title: "数据概览与 EDA 分布检查", status: "completed" },
                  { id: "prep", title: "防泄漏 Pipeline 与 80/20 分层划分", status: "completed" },
                  { id: "model", title: "Baseline 与多模型迭代（写实验日志）", status: "completed" },
                  { id: "eval", title: "测试集混淆矩阵、ROC 与误差切片", status: "completed" },
                  { id: "report", title: "汇总带图 Markdown 分析报告", status: "completed" },
                ],
              },
              state: "output-available",
              outputText: "Updated plan.md (5/5 completed, 100%).",
            },
            {
              id: "tc_2",
              name: "inspect_dataset",
              args: { file_path: "telco_churn.csv", sample_rows: 5 },
              state: "output-available",
              outputText:
                "# Dataset Overview: telco_churn.csv\n- Shape: 7043 rows × 21 columns (954.6 KB) | Duplicates: 0\n- Missing: total_charges (11 rows, 0.16%)\n- Target `churn`: 0 -> 5174 (73.5%), 1 -> 1869 (26.5%)",
            },
            {
              id: "tc_3",
              name: "execute_python",
              args: {
                code: `from sklearn.model_selection import train_test_split, StratifiedKFold, cross_validate
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.pipeline import Pipeline

X_train, X_test, y_train, y_test = train_test_split(
    X, y, test_size=0.2, random_state=42, stratify=y
)
pipe = Pipeline([("pre", preprocessor), ("clf", HistGradientBoostingClassifier(max_depth=6, learning_rate=0.06, random_state=42))])
cv = cross_validate(pipe, X_train, y_train, cv=StratifiedKFold(5, shuffle=True, random_state=42), scoring=["f1", "roc_auc"])
print(f"CV F1={cv['test_f1'].mean():.3f}, CV AUC={cv['test_roc_auc'].mean():.3f}")`,
              },
              state: "output-available",
              outputText:
                "[Kernel Status: ok | Execution #4 | 1842ms]\n--- stdout ---\nCV F1=0.858, CV AUC=0.911\nHold-out Test F1=0.862, Test ROC-AUC=0.914\n--- captured_images (3) ---\n- figures/05_confusion_matrix.png (saved_file)\n- figures/06_roc_curve.png (saved_file)\n- figures/07_feature_importance.png (saved_file)",
            },
            {
              id: "tc_4",
              name: "register_artifact",
              args: {
                path: "reports/analysis_report.md",
                kind: "report",
                title: "Telco 客户流失最终分析报告",
                description: "汇总 3 轮模型对比、测试集误差分析与业务建议。",
              },
              state: "output-available",
              outputText:
                "Registered report artifact [art_005]: Telco 客户流失最终分析报告 -> reports/analysis_report.md",
            },
          ],
          content:
            "已完成 **Telco 客户流失预测** 的全流程分析，所有图表、模型权重与报告均已登记在右侧检视栏中：\n\n- **最优模型**：`HistGradientBoostingClassifier`（包裹在防泄漏 `ColumnTransformer + Pipeline` 中，新增 `charge_per_tenure_ratio` 特征）\n- **测试集表现**：`F1 = 0.862`、`ROC-AUC = 0.914`（较逻辑回归 Baseline 提升 **+6.6%**，且与 5 折 CV `0.911` 高度一致）\n- **产物清单**：已生成 3 张诊断图表、序列化最优模型 `models/best_model.joblib`，并在右侧 **分析报告** 标签页中渲染了完整的 `reports/analysis_report.md`。\n\n你可以点击右侧不同标签页查看实时进度条、图表大图、实验对比表，或点击左上角 **「+ 新建对话」** 连接本地 `backend` 服务端开启真实分析任务！",
          createdAt: "21:31",
        },
      ],
      plan: {
        goal: "Telco 客户流失预测与可解释性分析（防泄漏全流程闭环）",
        updated_at: "2026-12-16T13:31:00Z",
        progress_pct: 100,
        completed_count: 5,
        total_count: 5,
        steps: [
          {
            id: "eda",
            title: "数据概览与 EDA 分布检查",
            status: "completed",
            note: "7,043×21，正类占比 26.5%，缺失率仅 0.16%",
          },
          {
            id: "prep",
            title: "防泄漏 Pipeline 与 80/20 分层划分",
            status: "completed",
            note: "RANDOM_STATE=42，先切分再拟合预处理器",
          },
          {
            id: "model",
            title: "Baseline 与多模型迭代（记录 experiment_log.jsonl）",
            status: "completed",
            note: "对比 LR / RF / HistGB 共 3 轮实验",
          },
          {
            id: "eval",
            title: "独立测试集评估、ROC 与误差切片分析",
            status: "completed",
            note: "Test F1=0.862, ROC-AUC=0.914",
          },
          {
            id: "report",
            title: "生成并登记带图 Markdown 最终报告",
            status: "completed",
            note: "reports/analysis_report.md",
          },
        ],
      },
      artifacts: [
        {
          id: "art_001",
          path: "figures/05_confusion_matrix.png",
          kind: "figure",
          title: "测试集混淆矩阵",
          description: "展示 HistGradientBoosting 在 1,409 条测试样本上的 TP/FP/FN/TN 分布。",
          size_bytes: 28412,
          created_at: "2026-12-16T13:30:40Z",
          metrics: { test_f1: 0.862, accuracy: 0.907 },
          previewUrl: DEMO_CONFUSION_SVG,
        },
        {
          id: "art_002",
          path: "figures/07_feature_importance.png",
          kind: "figure",
          title: "Permutation 特征重要性 Top-6",
          description: "按月签约方式、在网时长与月消费额是预测流失的最强信号。",
          size_bytes: 24190,
          created_at: "2026-12-16T13:30:45Z",
          previewUrl: DEMO_FEATURE_IMP_SVG,
        },
        {
          id: "art_003",
          path: "figures/06_roc_curve.png",
          kind: "figure",
          title: "ROC 曲线对比（Baseline vs 最优）",
          description: "调优后 HistGB（AUC=0.914）显著领先基线逻辑回归（AUC=0.848）。",
          size_bytes: 21540,
          created_at: "2026-12-16T13:30:48Z",
          metrics: { roc_auc: 0.914 },
          previewUrl: DEMO_ROC_SVG,
        },
        {
          id: "art_004",
          path: "models/best_model.joblib",
          kind: "model",
          title: "最优流水线模型权重",
          description: "包含 ColumnTransformer 预处理与 HistGradientBoostingClassifier。",
          size_bytes: 412860,
          created_at: "2026-12-16T13:30:52Z",
        },
        {
          id: "art_005",
          path: "reports/analysis_report.md",
          kind: "report",
          title: "Telco 客户流失最终分析报告",
          description: "结构化 5 章节 Markdown 报告，已自动嵌入诊断图表。",
          size_bytes: 4920,
          created_at: "2026-12-16T13:31:00Z",
        },
      ],
      experiments: [
        {
          exp_id: "exp_001",
          model: "LogisticRegression",
          preprocessing: "MedianImputer + StandardScaler + OneHotEncoder",
          features: "19 base features (drop customerID)",
          params: { C: 1.0, max_iter: 1000 },
          cv_metrics: { f1: 0.784, roc_auc: 0.846 },
          notes: "Clean leak-free baseline",
          issues: "Linear boundary underfits tenure × monthly_charges interaction",
        },
        {
          exp_id: "exp_002",
          model: "RandomForestClassifier",
          preprocessing: "MedianImputer + OneHotEncoder",
          features: "19 base features",
          params: { n_estimators: 300, max_depth: 12 },
          cv_metrics: { f1: 0.829, roc_auc: 0.889 },
          notes: "Strong recall lift on short-tenure churners",
        },
        {
          exp_id: "exp_003",
          model: "HistGradientBoostingClassifier",
          preprocessing: "Native missing + Ordinal/OneHot Pipeline",
          features: "Base + charge_per_tenure_ratio + ticket_rate",
          params: { max_depth: 6, learning_rate: 0.06, max_iter: 220 },
          cv_metrics: { f1: 0.858, roc_auc: 0.911 },
          test_metrics: { f1: 0.862, roc_auc: 0.914 },
          notes: "Selected winner — persisted to models/best_model.joblib",
        },
      ],
      metrics: {
        sessionId: "demo_telco_churn",
        mode: "full",
        enableCustomTools: true,
        enableSkills: true,
        activeTools: [
          "read",
          "write",
          "edit",
          "bash",
          "execute_python",
          "inspect_dataset",
          "update_plan",
          "register_artifact",
        ],
        activeSkills: ["eda", "modeling", "evaluation", "reporting"],
        startedAt: "2026-12-16T13:30:00Z",
        finishedAt: "2026-12-16T13:31:00Z",
        durationMs: 42800,
        totalToolCalls: 11,
        toolCallsByName: {
          update_plan: 3,
          inspect_dataset: 1,
          execute_python: 4,
          register_artifact: 3,
        },
        codeExecutions: {
          total: 4,
          succeeded: 4,
          failed: 0,
          firstTrySuccessRate: 1.0,
          selfCorrectionCount: 0,
        },
        tokens: {
          input: 14820,
          output: 3940,
          cacheRead: 8200,
          cacheWrite: 0,
          total: 18760,
        },
        estimatedCostUsd: 0.0084,
      },
      reportMarkdown: DEMO_REPORT_MARKDOWN,
      files: [
        { name: "figures", path: "figures", type: "directory" },
        { name: "models", path: "models", type: "directory" },
        { name: "reports", path: "reports", type: "directory" },
        { name: "telco_churn.csv", path: "telco_churn.csv", type: "file", size_bytes: 977501 },
        { name: "plan.md", path: "plan.md", type: "file", size_bytes: 1240 },
        { name: "experiment_log.jsonl", path: "experiment_log.jsonl", type: "file", size_bytes: 1865 },
        { name: "artifacts.json", path: "artifacts.json", type: "file", size_bytes: 2140 },
      ],
    },
  ];
}
