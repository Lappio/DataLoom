---
name: reporting
description: Structured final Markdown report generation embedding registered figures and experiment comparison tables. Use as the final stage of a data science workflow.
---

# Final Analysis Report Generation

Synthesize all findings, experiment logs, evaluation diagnostics, and registered figures into a publication-ready Markdown report.

## 1. Gather Ground-Truth Sources Before Writing
- Read `experiment_log.jsonl` and (if present) `artifacts.json` in the session workspace to verify exact numbers and exact relative paths of all registered charts.
- **NEVER fabricate metrics or chart paths.** Every metric in the report must match actual Python outputs.

## 2. Mandatory Report Structure (`reports/analysis_report.md`)
Write the complete report to `reports/analysis_report.md` with the following sections:

1. **Executive Summary & Task Objective**
   - Concise 3–5 bullet overview of the problem, best model, headline test metrics, and key takeaway.
2. **Dataset Overview & EDA Findings**
   - Dataset size, feature composition, missingness, target balance/distribution, and key visual findings.
   - Embed EDA charts using relative Markdown image links (from `reports/`, reference `../figures/<filename>.png`).
3. **Data Cleaning, Preprocessing & Split Strategy**
   - Explicit description of train/validation/test splitting, fixed random seed (`42`), and anti-leakage `Pipeline` design.
4. **Iterative Modeling & Experiment Comparison**
   - Markdown comparison table generated from `experiment_log.jsonl` showing Baseline vs. candidate models vs. tuned best model across CV metrics, highlighting why the winner was selected.
5. **Hold-Out Test Evaluation & Error Analysis**
   - Final test metrics table (CV vs. Test comparison to verify generalization).
   - Embed confusion matrix / residual plots and feature importance plot (`../figures/...`).
   - Concrete analysis of error patterns and worst-case predictions.
6. **Conclusions, Limitations & Next Steps**
   - Actionable insights, honest model limitations, and prioritized recommendations for future improvement.

## 3. Final Registration & Closure
- If registration is enabled, register `reports/analysis_report.md` using `register_artifact` (`kind: "report"`).
- If planning is enabled, call `update_plan` to mark all plan steps as `completed`.
- In your final reply to the user, briefly summarize the headline metrics, key insights, and point to the generated report path.
