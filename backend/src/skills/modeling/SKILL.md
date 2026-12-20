---
name: modeling
description: Feature engineering, leak-free train/validation/test splitting, baseline construction, iterative model improvement, and experiment logging into experiment_log.jsonl. Use when building and tuning predictive models.
---

# Feature Engineering, Modeling & Experiment Memory

Follow these strict engineering guardrails to prevent data leakage and avoid repeating failed experiments.

## 1. Non-Negotiable Anti-Leakage Red Lines
1. **Split BEFORE any fitting**:
   - If separate `train.csv` and `test.csv` are provided, keep `test.csv` completely untouched until final evaluation.
   - Otherwise, split into train and hold-out test sets (`test_size=0.2`, `random_state=42`, with `stratify=y` for classification) **before** fitting any imputer, scaler, encoder, or feature selector.
2. **Use `Pipeline` + `ColumnTransformer`**:
   - Encapsulate ALL preprocessing (imputation, scaling, one-hot/ordinal encoding, feature selection) inside a `sklearn.pipeline.Pipeline` so cross-validation folds never leak statistics from validation folds into training folds.
3. **Fix Random Seeds Everywhere**:
   - Define `RANDOM_STATE = 42` and pass it consistently to splits, CV splitters (`StratifiedKFold` / `KFold`), and models.

## 2. Iterative Modeling Discipline (Baseline -> Improve)
1. **Step 1 — Simple Baseline**:
   - Build a clean, fast baseline first (e.g., `LogisticRegression` for classification or `Ridge` for regression) inside a `Pipeline` and evaluate with 5-fold cross-validation on the training set.
2. **Step 2 — Diverse Model Families**:
   - Compare at least 3 model families (e.g., Linear/Logistic, RandomForest, GradientBoosting / HistGradientBoosting / MLP / SVM as appropriate for dataset size).
3. **Step 3 — Targeted Feature Engineering & Tuning**:
   - Based on EDA insights and validation errors, test meaningful domain/statistical features or hyperparameter adjustments (e.g., `GridSearchCV` / `RandomizedSearchCV` on training folds only).
   - Keep changes only if cross-validation score genuinely improves.

## 3. Lightweight Cross-Turn Experiment Memory (`experiment_log.jsonl`)
- **MANDATORY**: After EVERY modeling experiment, append one JSON object as a single line to `experiment_log.jsonl` in the session workspace (include `web_session_id`, `session_id`, and `run_id` when provided in runtime instructions):
```json
{
  "exp_id": "exp_001",
  "timestamp": "2026-01-01T00:00:00Z",
  "model": "LogisticRegression",
  "preprocessing": "SimpleImputer(median/most_frequent) + StandardScaler + OneHotEncoder",
  "features": "base features minus ID",
  "params": {"C": 1.0, "max_iter": 1000},
  "cv_metrics": {"f1_macro": 0.812, "accuracy": 0.824, "roc_auc": 0.875},
  "notes": "Clean baseline pipeline",
  "issues": "Lower recall on minority class"
}
```
- Before starting a new iteration, inspect `experiment_log.jsonl` so you never repeat previously tried configurations or re-hit resolved bugs after context compaction.

## 4. Persist & Verify Best Model
- **Modularize Custom Transformers**: Never serialize a `Pipeline` containing custom `BaseEstimator`/`TransformerMixin` classes or functions defined inline in `__main__` (kernel globals), as `joblib.load` will fail outside the live kernel. Put custom transformers in an importable workspace module (e.g., `src/transformers.py`), import them from that module (adding workspace root to `sys.path` if needed), and build the final `Pipeline` with the imported class — or use built-in scikit-learn transformers only.
- **Save & Subprocess Verification**: Refit the winning pipeline on the full training set and serialize it to `models/best_model.joblib` using `joblib.dump`. Before registering, verify in a **clean Python subprocess** (outside the interactive kernel, with workspace root on `PYTHONPATH`) that `joblib.load("models/best_model.joblib")` succeeds and runs `.predict()` on a sample row without error.
- If enabled, register the verified model via `register_artifact` (`kind: "model"`), and update `plan.md` via `update_plan`.
