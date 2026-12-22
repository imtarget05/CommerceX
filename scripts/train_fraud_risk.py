"""Train a synthetic-only temporal fraud model and emit a TypeScript serving artifact."""
from __future__ import annotations
import csv, hashlib, json, random
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, precision_score, recall_score

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / 'fixtures/fraud-risk-synthetic.csv'
ARTIFACT = ROOT / 'app/apps/backend/src/lib/fraud-risk-model.json'
FEATURES = ['amount_minor', 'account_age_days', 'attempts_24h']
CANDIDATE_FEATURES = ['high_amount', 'new_account', 'repeat_attempts', 'amount_attempt_interaction']

def candidate_features(x):
    amount, age, attempts = x[:, 0], x[:, 1], x[:, 2]
    return np.column_stack((amount >= 200_000, age < 14, attempts >= 4, (amount >= 500_000) & (attempts >= 3))).astype(float)

def generate_fixture(path: Path = DATA) -> None:
    rng = random.Random(20261221)
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('w', newline='') as output:
        writer = csv.DictWriter(output, fieldnames=['event_time', *FEATURES, 'label'])
        writer.writeheader()
        for index in range(1800):
            amount = rng.randint(100, 800_000)
            age = rng.randint(0, 1800)
            attempts = min(15, int(rng.expovariate(0.65)))
            logit = -4.0 + 1.5 * (amount >= 200_000) + 1.8 * (age < 14) + 1.6 * (attempts >= 4) + 0.8 * (amount >= 500_000 and attempts >= 3)
            probability = 1 / (1 + np.exp(-logit))
            writer.writerow({'event_time': (start + timedelta(minutes=15 * index)).isoformat(),
                             'amount_minor': amount, 'account_age_days': age,
                             'attempts_24h': attempts, 'label': int(rng.random() < probability)})

def main() -> dict:
    if not DATA.exists():
        generate_fixture()
    raw = DATA.read_bytes()
    with DATA.open(newline='') as source:
        rows = list(csv.DictReader(source))
    rows.sort(key=lambda row: row['event_time'])
    x = np.asarray([[float(row[name]) for name in FEATURES] for row in rows])
    y = np.asarray([int(row['label']) for row in rows])
    split = int(len(rows) * 0.8)
    x_train, x_test, y_train, y_test = x[:split], x[split:], y[:split], y[split:]
    if y_train.min() == y_train.max() or y_test.min() == y_test.max():
        raise ValueError('temporal_split_must_contain_both_classes')
    mean, scale = x_train.mean(axis=0), x_train.std(axis=0)
    scale[scale == 0] = 1
    train_scaled, test_scaled = (x_train - mean) / scale, (x_test - mean) / scale
    baseline = LogisticRegression(max_iter=2000, random_state=23).fit(train_scaled, y_train)
    candidate_x_train, candidate_x_test = candidate_features(x_train), candidate_features(x_test)
    candidate = LogisticRegression(max_iter=2000, class_weight='balanced', random_state=23).fit(candidate_x_train, y_train)
    thresholds = np.linspace(0.05, 0.95, 181)
    def choose_threshold(probs):
        def f1(cutoff):
            precision = precision_score(y_train, probs >= cutoff, zero_division=0)
            recall = recall_score(y_train, probs >= cutoff, zero_division=0)
            return 2 * precision * recall / max(precision + recall, 1e-12)
        return float(max(thresholds, key=f1))
    baseline_train_probs = baseline.predict_proba(train_scaled)[:, 1]
    candidate_train_probs = candidate.predict_proba(candidate_x_train)[:, 1]
    baseline_threshold = choose_threshold(baseline_train_probs)
    candidate_threshold = choose_threshold(candidate_train_probs)
    baseline_train_ap = float(average_precision_score(y_train, baseline_train_probs))
    candidate_train_ap = float(average_precision_score(y_train, candidate_train_probs))
    selected = baseline if baseline_train_ap >= candidate_train_ap else candidate
    selected_name = 'baseline_logistic' if selected is baseline else 'candidate_logistic'
    selected_features = FEATURES if selected is baseline else CANDIDATE_FEATURES
    selected_mean = mean if selected is baseline else np.zeros(len(CANDIDATE_FEATURES))
    selected_scale = scale if selected is baseline else np.ones(len(CANDIDATE_FEATURES))
    selected_threshold = baseline_threshold if selected is baseline else candidate_threshold
    def metric(model, features, cutoff):
        probs = model.predict_proba(features)[:, 1]
        pred = probs >= cutoff
        return {'pr_auc': round(float(average_precision_score(y_test, probs)), 6),
                'threshold': round(float(cutoff), 6),
                'precision': round(float(precision_score(y_test, pred, zero_division=0)), 6),
                'recall': round(float(recall_score(y_test, pred, zero_division=0)), 6),
                'positive_predictions': int(pred.sum())}
    metrics = {'baseline_logistic': metric(baseline, test_scaled, baseline_threshold),
               'candidate_logistic': metric(candidate, candidate_x_test, candidate_threshold),
               'selected_by_training_pr_auc': selected_name,
               'training_pr_auc': {'baseline_logistic': round(baseline_train_ap, 6),
                                   'candidate_logistic': round(candidate_train_ap, 6)},
               'rows': len(rows), 'train_rows': split, 'holdout_rows': len(rows)-split,
               'positive_rate': round(float(y.mean()), 6), 'train_end': rows[split-1]['event_time'],
               'holdout_start': rows[split]['event_time'], 'dataset_sha256': hashlib.sha256(raw).hexdigest(),
               'label_source': 'synthetic'}
    model = {'model_version': f'logistic-{selected_name}-v1', 'feature_version': 'checkout-risk-v1',
             'features': selected_features, 'mean': selected_mean.tolist(), 'scale': selected_scale.tolist(),
             'weights': selected.coef_[0].tolist(), 'bias': float(selected.intercept_[0]),
             'threshold': selected_threshold, 'training': metrics}
    ARTIFACT.write_text(json.dumps(model, indent=2) + '\n')
    print(json.dumps(model, indent=2))
    return model

if __name__ == '__main__':
    generate_fixture()
    main()
