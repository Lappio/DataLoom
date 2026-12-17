---
name: evaluation
description: Rigorous hold-out test set evaluation, metric selection, confusion matrix or residual diagnostics, feature importance, error case inspection, and limitation analysis. Use after selecting the best model.
---

# Model Evaluation & Error Analysis

Perform unbiased evaluation on the hold-out test set and diagnose where and why the winning model makes mistakes.

## 1. Task-Appropriate Metrics
Compute comprehensive metrics on the untouched hold-out test set (and compare against CV validation scores to detect overfitting):
- **Binary Classification**: Accuracy, Precision, Recall, F1, ROC-AUC, PR-AUC.
- **Multiclass Classification**: Accuracy, Macro-F1, Weighted-F1, per-class classification report.
- **Regression**: MAE, RMSE, $R^2$, MAPE (if target is strictly positive).

## 2. Mandatory Diagnostic Visualizations
Save charts under `figures/` (`dpi=120`, `bbox_inches="tight"`, `layout="constrained"` for multi-panel plots, and at least 15% top/right headroom such as `ax.margins(y=0.15)` when annotating bars so labels never clip or overlap titles) and, if enabled, register every chart with `register_artifact`:
- **Classification**:
  - `figures/05_confusion_matrix.png`: Annotated confusion matrix on the test set.
  - `figures/06_roc_curve.png` (binary) or per-class precision/recall bar chart (multiclass).
- **Regression**:
  - `figures/05_pred_vs_actual.png`: Predicted vs. actual scatter plot with $y=x$ reference line.
  - `figures/06_residual_analysis.png`: Residuals vs. predicted values and residual histogram.
- **Model Interpretability (All Tasks)**:
  - `figures/07_feature_importance.png`: Top-10 most important features (via `permutation_importance` on the test/validation set, tree `feature_importances_`, or standardized linear coefficients).

## 3. Concrete Error Analysis & Limitations
- Inspect the top 5–10 worst errors (highest-confidence misclassifications or largest absolute residuals) in Python and summarize common patterns (e.g., specific subgroups, missing-value rows, extreme ranges, overlapping feature distributions).
- Compare the winning model against the baseline and explain quantitatively where the gain came from.
- Document honest limitations (sample size, potential bias, feature gaps, calibration issues) to feed directly into the final report.
- Update progress via `update_plan` if enabled.
