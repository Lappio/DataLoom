---
name: eda
description: Exploratory Data Analysis and data cleaning workflow for tabular datasets. Use at the start of any data science task to inspect schema, check missing values, outliers, class imbalance, target distribution, and save standardized EDA plots.
---

# Data Understanding & Exploratory Data Analysis (EDA)

Follow this disciplined workflow whenever exploring a dataset.

## 1. Safe Inspection First (Never Blow Up Context)
- Inspect CSV/Excel schema first using the available inspection tool or a small pandas sample.
- **NEVER** read an entire large CSV/Excel file with `read` or print full DataFrames to stdout.
- Use a persistent DataFrame when a kernel is available; otherwise run a Python script via bash.

## 2. Systematic Data Quality Checks
Run structured Python checks and report exact numbers:
1. **Shape & Schema**: Row count, column count, numeric vs. categorical vs. datetime vs. ID columns. Identify obvious identifier columns (e.g., `id`, `PassengerId`, `Name`) that must be dropped or engineered carefully.
2. **Missing Values**: Missing count and percentage per column; inspect whether missingness correlates with the target.
3. **Duplicates & Constant Columns**: Exact duplicate rows and zero-variance columns.
4. **Target Distribution**:
   - Classification: class counts, class ratios, and whether class imbalance exists (e.g., minority class < 20%).
   - Regression: mean, median, std, skewness, min/max, and extreme outliers.
5. **Outliers & Feature Distributions**: Use IQR (`Q1 - 1.5*IQR`, `Q3 + 1.5*IQR`) or quantiles (`1%`, `99%`) to check numeric extremes; check cardinality of categorical columns.
6. **Relationships**: Feature-target associations and feature-feature correlation matrix (watch for multicollinearity or suspicious target-leakage proxy columns).

## 3. Standardized Plotting & Artifact Registration
- Save all EDA plots under `figures/` with numbered, descriptive filenames:
  - `figures/01_target_distribution.png`
  - `figures/02_missing_and_quality.png` (if missing values exist)
  - `figures/03_feature_distributions.png`
  - `figures/04_correlation_heatmap.png`
- Plotting standards:
  - Set clear titles, axis labels, and legends.
  - Reserve top headroom whenever adding bar/point value annotations (e.g., `ax.margins(y=0.15)` or `ax.set_ylim(top=max_val * 1.15)`) so labels never collide with borders or subplot titles.
  - Use `layout="constrained"` (or generous `wspace`/`hspace`) on multi-panel figures so adjacent axis labels and ticks never overlap.
  - Save with `plt.savefig("figures/...", dpi=120, bbox_inches="tight")` and call `plt.close()` to avoid figure overlap.
- If the registration tool is enabled: After saving each meaningful chart, call `register_artifact` with `kind: "figure"`, its workspace-relative `path`, a concise `title`, and a 1-sentence `description` summarizing the insight.

## 4. Handoff to Modeling
Summarize concrete cleaning & preprocessing decisions (which columns to drop, how to impute missing values, skewness/scaling needs, and potential engineered features), then update progress via `update_plan` if enabled.
