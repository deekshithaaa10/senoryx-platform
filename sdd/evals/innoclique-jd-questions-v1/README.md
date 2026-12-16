# Eval suite innoclique-jd-questions-v1

Checks spec S2, AC-4 and the limits in section 11. Each case is one invented job description (JD) file. The app's real
pipeline reads it (`jd_parse`), improves the description (`jd_enhance`), then writes questions, sample answers and a
pass mark for the case's round (`question_gen`), all through llm-router. A judge model from another AI company checks
the improvement and the questions against an expert's list of the job's requirements.

| Field | A case passes it when | Needed share |
|---|---|---|
| `json_valid` | every AI answer of the 3 steps passed the app's schema check, and no step fell back to rules | 99% |
| `rubric_relevant` | the judge says every question and its rubric fits the job and the round | 90% |
| `requirements_kept` | the judge says the improved description added or dropped none of the expert's requirements | 95% |
| `pass_mark` | the suggested pass mark is within 10 points of the expert's | 80% |
| `within_3_rupees` | the JD's AI cost, improvement included, is INR 3.00 or less | every case |
| `judge_checked` | a person checked 20 of this judge's verdicts and disagreed with at most 2 | every case |

Also: the slowest AI step of each case, p95 over the cases, at most 8 s, and no field drops more than 2 points below
the baseline. No AI key, or `JD_EVAL_MODEL=stand-in`, means the run does not measure a model. It only checks the
plumbing, and it fails.

## Files

- `inputs/jds/` holds 112 JDs (100 `.txt`, 6 `.pdf`, 6 `.docx`). `inputs/manifest.json` has each JD's round, family,
  seniority, style, length, edge case and tags. 23 are tagged `holdout`: do not read them while changing prompts.
- `scripts/make_inputs.py` wrote them (seeded, so they are always the same). `--check` confirms the files match it.
- `labelling/jd-labels.xlsx` is the workbook for the expert. `scripts/make_workbook.py` makes a fresh one.
- `scripts/import_labels.py` turns the filled workbook into `cases.jsonl`.
- `scripts/check_run.py` prints the spec's exact figures for a run, and handles the person's check of the judge.
- The adapter is `tests/evals/predict-jd.mjs`, with `jd-server.ts`, `jd-questions.ts` and `jd-settings.mjs`.

The Python scripts need `openpyxl` (`pip install openpyxl`), except `make_inputs.py`. On Windows, set
`PYTHONUTF8=1` first.

## 1. The expert fills in the workbook

Send `labelling/jd-labels.xlsx` to someone who hires for a living. The Instructions sheet explains it in plain words. For
each JD they write its requirements, one per line, and the pass mark (0 to 100) they would set for the round shown.
They may skip a JD that cannot be labelled, as long as at least 100 have answers. Nobody else fills in answers, and
an AI never does.

## 2. Import the answers

```
python sdd/evals/innoclique-jd-questions-v1/scripts/import_labels.py --out draft-cases.jsonl   # look first
python sdd/evals/innoclique-jd-questions-v1/scripts/import_labels.py                           # then into cases.jsonl
```

It lists every row that still needs an answer and writes nothing until all are fixed. Each case gets the tags
`S2.AC-4` (and `holdout` where it applies) and a `source` naming the expert and the date. The other expected values
(`json_valid` and the rest set to true) are fixed by the spec and are not anyone's judgment. A case already in
`cases.jsonl` is changed only with `--replace`, and only with evidence and a person's agreement. Never change a label to
make a run pass.

## 3. Set the models, in your own terminal

Set these yourself as environment variables. Never write a key in a file, a commit or a chat.

| Variable | What |
|---|---|
| `JD_EVAL_MODEL` | The model under test, as the router names it (empty: no AI; `stand-in`: the local example answers) |
| `JD_EVAL_PROVIDER` | `anthropic`, `openai`, `gemini` or `bedrock` |
| `JD_EVAL_INPUT_INR`, `JD_EVAL_OUTPUT_INR` | Its price in rupees for a million input and output tokens. The cost check uses these, so take them from the provider's current price list |
| `JD_EVAL_REGION` | Optional, default `global`. The test company is allowed AI outside India for the run |
| `JD_EVAL_EFFORT` | Optional thinking effort |
| `JD_EVAL_JUDGE_PROVIDER`, `JD_EVAL_JUDGE_MODEL` | The judge. Its company must differ from the model under test (AC-4) |
| `JD_EVAL_JUDGE_EFFORT` | Optional |
| The provider keys | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` (or `GOOGLE_CLOUD_PROJECT`), or AWS credentials for Bedrock |
| `JD_EVAL_PORT` | Optional, default 47915 |

Try one JD first. It prints the case's JSON, with notes on anything that is missing:

```
node tests/evals/predict-jd.mjs jd-001
```

## 4. Run the suite

S2's AI is switched off on a server until this suite passes (S2 BR-11). The eval turns `AI_JOBS=on` for its own
copy of the app, so there is nothing to set. Once the gate passes, Suhas sets `AI_JOBS=on` on the servers and writes
the date in the S2 spec's change log.

```
python tools/sdd-aidlc/plugins/sdd/scripts/sdd.py eval run innoclique-jd-questions-v1
python sdd/evals/innoclique-jd-questions-v1/scripts/check_run.py summary
```

The first case starts a copy of the app that answers one case at a time. It stops 30 seconds after the last case, or as
soon as code or settings change. The gate checks two things more strictly than the spec states them: every JD must cost
INR 3.00 or less (the spec limits the average), and a case's time is its slowest step. `summary` shows the exact
figures. The judge's own cost is not counted.

## 5. A person checks the judge (AC-4)

After the first full run with a judge:

```
python sdd/evals/innoclique-jd-questions-v1/scripts/check_run.py judge-sheet
```

This writes `labelling/judge-check-<run>.xlsx` with 20 of the judge's verdicts, picked from outside the holdout. A
person marks each one yes or no. Then:

```
python sdd/evals/innoclique-jd-questions-v1/scripts/check_run.py judge-score sdd/evals/innoclique-jd-questions-v1/labelling/judge-check-<run>.xlsx
```

That records the result in `labelling/judge-check.json`. More than 2 disagreements fails. Run the suite again so
`judge_checked` is scored. The check holds only for the judge model and the judge version (`JUDGE_VERSION` in
`tests/evals/jd-questions.ts`) that were checked, so change that version whenever a judge prompt changes.

## 6. Gate and baseline

A person runs `sdd gate eval S2`. It runs the whole suite again with the settings in the terminal. Only after a
passing run does a person run `sdd eval promote innoclique-jd-questions-v1` to set the baseline. Nobody edits
`baseline.json` by hand.
