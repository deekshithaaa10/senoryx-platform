# Eval report — innoclique-copilot-v1

**Gate: PASS**

## Summary

| Metric | Value | vs baseline |
|---|---|---|
| Cases | 160 | |
| Overall accuracy | 99.88% |  |
| Case pass rate | 99.38% |  |
| Error rate | 0.00% | |
| Cost / case | n/a | |
| Latency p50 / p95 | 47 / 121 ms | |

## Per-field accuracy

| Field | Accuracy | vs baseline |
|---|---|---|
| also | 100.00% |  |
| answer | 100.00% |  |
| args | 99.21% |  |
| json_ok | 100.00% |  |
| refused | 100.00% |  |
| shown | 100.00% |  |
| tool | 100.00% |  |
| within_2_rupees | 100.00% |  |

## Failing cases (1)

| Case | Score | Wrong fields / error |
|---|---|---|
| v1-160 | 0.83 | args |
