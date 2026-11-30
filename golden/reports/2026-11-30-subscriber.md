# Golden Agreement Report: subscriber (2026-11-30)

- Status: **PASS**
- Tier: `subscriber`
- Runs: 3 (median)
- Models used: google/gemini-4-argon
- Prompts evaluated: 34 per run (worked examples skipped)
- Pass rule: every criterion median >= 80.0% exact and <= 5.0% off by two

## Median Results

| Criterion | Median Exact | Median Off by 2 | Pass |
| --- | --- | --- | --- |
| goal | 85.3% | 0.0% | PASS |
| context | 91.2% | 0.0% | PASS |
| constraints | 85.3% | 0.0% | PASS |
| verification | 88.2% | 0.0% | PASS |
| steps | 85.3% | 2.9% | PASS |
| **overall** | **87.1%** | **0.6%** | **PASS** |

## Run 1

- Models used: google/gemini-4-argon

| Criterion | Exact | Off by 1 | Off by 2 | Pass |
| --- | --- | --- | --- | --- |
| goal | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| context | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| constraints | 30/34 (88.2%) | 3/34 (8.8%) | 1/34 (2.9%) | PASS |
| verification | 30/34 (88.2%) | 4/34 (11.8%) | 0/34 (0.0%) | PASS |
| steps | 30/34 (88.2%) | 3/34 (8.8%) | 1/34 (2.9%) | PASS |
| **overall** | **152/170 (89.4%)** | **16/170 (9.4%)** | **2/170 (1.2%)** | **PASS** |

## Run 2

- Models used: google/gemini-4-argon

| Criterion | Exact | Off by 1 | Off by 2 | Pass |
| --- | --- | --- | --- | --- |
| goal | 29/34 (85.3%) | 5/34 (14.7%) | 0/34 (0.0%) | PASS |
| context | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| constraints | 27/34 (79.4%) | 7/34 (20.6%) | 0/34 (0.0%) | FAIL |
| verification | 30/34 (88.2%) | 4/34 (11.8%) | 0/34 (0.0%) | PASS |
| steps | 29/34 (85.3%) | 4/34 (11.8%) | 1/34 (2.9%) | PASS |
| **overall** | **146/170 (85.9%)** | **23/170 (13.5%)** | **1/170 (0.6%)** | **FAIL** |

## Run 3

- Models used: google/gemini-4-argon

| Criterion | Exact | Off by 1 | Off by 2 | Pass |
| --- | --- | --- | --- | --- |
| goal | 29/34 (85.3%) | 5/34 (14.7%) | 0/34 (0.0%) | PASS |
| context | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| constraints | 29/34 (85.3%) | 5/34 (14.7%) | 0/34 (0.0%) | PASS |
| verification | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| steps | 28/34 (82.4%) | 6/34 (17.6%) | 0/34 (0.0%) | PASS |
| **overall** | **148/170 (87.1%)** | **22/170 (12.9%)** | **0/170 (0.0%)** | **PASS** |

## Models by Batch

| Run | Batch | Prompt indices | Model |
| --- | --- | --- | --- |
| 1 | 1 | 0, 1 | google/gemini-4-argon |
| 1 | 2 | 2, 3 | google/gemini-4-argon |
| 1 | 3 | 4, 5 | google/gemini-4-argon |
| 1 | 4 | 6, 7 | google/gemini-4-argon |
| 1 | 5 | 8, 9 | google/gemini-4-argon |
| 1 | 6 | 10, 11 | google/gemini-4-argon |
| 1 | 7 | 12, 13 | google/gemini-4-argon |
| 1 | 8 | 14, 15 | google/gemini-4-argon |
| 1 | 9 | 16, 17 | google/gemini-4-argon |
| 1 | 10 | 18, 19 | google/gemini-4-argon |
| 1 | 11 | 20, 21 | google/gemini-4-argon |
| 1 | 12 | 22, 23 | google/gemini-4-argon |
| 1 | 13 | 24, 25 | google/gemini-4-argon |
| 1 | 14 | 26, 27 | google/gemini-4-argon |
| 1 | 15 | 28, 29 | google/gemini-4-argon |
| 1 | 16 | 30, 31 | google/gemini-4-argon |
| 1 | 17 | 32, 33 | google/gemini-4-argon |
| 2 | 1 | 0, 1 | google/gemini-4-argon |
| 2 | 2 | 2, 3 | google/gemini-4-argon |
| 2 | 3 | 4, 5 | google/gemini-4-argon |
| 2 | 4 | 6, 7 | google/gemini-4-argon |
| 2 | 5 | 8, 9 | google/gemini-4-argon |
| 2 | 6 | 10, 11 | google/gemini-4-argon |
| 2 | 7 | 12, 13 | google/gemini-4-argon |
| 2 | 8 | 14, 15 | google/gemini-4-argon |
| 2 | 9 | 16, 17 | google/gemini-4-argon |
| 2 | 10 | 18, 19 | google/gemini-4-argon |
| 2 | 11 | 20, 21 | google/gemini-4-argon |
| 2 | 12 | 22, 23 | google/gemini-4-argon |
| 2 | 13 | 24, 25 | google/gemini-4-argon |
| 2 | 14 | 26, 27 | google/gemini-4-argon |
| 2 | 15 | 28, 29 | google/gemini-4-argon |
| 2 | 16 | 30, 31 | google/gemini-4-argon |
| 2 | 17 | 32, 33 | google/gemini-4-argon |
| 3 | 1 | 0, 1 | google/gemini-4-argon |
| 3 | 2 | 2, 3 | google/gemini-4-argon |
| 3 | 3 | 4, 5 | google/gemini-4-argon |
| 3 | 4 | 6, 7 | google/gemini-4-argon |
| 3 | 5 | 8, 9 | google/gemini-4-argon |
| 3 | 6 | 10, 11 | google/gemini-4-argon |
| 3 | 7 | 12, 13 | google/gemini-4-argon |
| 3 | 8 | 14, 15 | google/gemini-4-argon |
| 3 | 9 | 16, 17 | google/gemini-4-argon |
| 3 | 10 | 18, 19 | google/gemini-4-argon |
| 3 | 11 | 20, 21 | google/gemini-4-argon |
| 3 | 12 | 22, 23 | google/gemini-4-argon |
| 3 | 13 | 24, 25 | google/gemini-4-argon |
| 3 | 14 | 26, 27 | google/gemini-4-argon |
| 3 | 15 | 28, 29 | google/gemini-4-argon |
| 3 | 16 | 30, 31 | google/gemini-4-argon |
| 3 | 17 | 32, 33 | google/gemini-4-argon |

## Worst Disagreements Across Runs

| Run | ID | Human vs Model Scores | Human Reason | Model Reason |
| --- | --- | --- | --- | --- |
| 1 | g22 | Human 4 (G:1 Ctx:1 Con:0 V:0 S:2) vs Model 2 (G:1 Ctx:1 Con:0 V:0 S:0) | One small, focused diagnostic question with the symptom and the value pasted, but no file or runtime. | steps (0 vs 2): It is a diagnostic question without naming the file or code where DATABASE_URL is read. |
| 2 | g22 | Human 4 (G:1 Ctx:1 Con:0 V:0 S:2) vs Model 2 (G:1 Ctx:1 Con:0 V:0 S:0) | One small, focused diagnostic question with the symptom and the value pasted, but no file or runtime. | steps (0 vs 2): This is a diagnostic question without enough file or code detail to make it a bounded step. |
| 1 | g25 | Human 9 (G:2 Ctx:1 Con:2 V:2 S:2) vs Model 7 (G:2 Ctx:1 Con:0 V:2 S:2) | Precise rules, a cap, and concrete test cases. The only gap is where the function should live. | constraints (0 vs 2): The formula rules are part of the goal, and no extra technical limits are given. |
| 2 | g34 | Human 8 (G:2 Ctx:2 Con:2 V:0 S:2) vs Model 4 (G:1 Ctx:1 Con:1 V:0 S:1) | Points at the rules file and the page, scoped to one task. No check of the result. | goal (1 vs 2): It asks to build a contact form on the about page, which states the general outcome but leaves out the fields and submission behavior. \| context (1 vs 2): It names the skill file path and the about page, but does not give the about page file path, stack, or form fields. \| constraints (1 vs 2): Asking to follow the referenced skill file exactly sets a style and pattern limit, though specific field rules are missing. \| steps (1 vs 2): Building a single contact form on one page is a medium task, though the fields, validation, and submit action are not broken down. |
| 3 | g34 | Human 8 (G:2 Ctx:2 Con:2 V:0 S:2) vs Model 5 (G:2 Ctx:1 Con:1 V:0 S:1) | Points at the rules file and the page, scoped to one task. No check of the result. | context (1 vs 2): It names the skill file and the about page, but gives no form fields, submission target, or about page file path. \| constraints (1 vs 2): Following the skill file rules is a partial constraint, though no specific form requirements or limits are stated. \| steps (1 vs 2): Building a full contact form is a medium task that is not broken into smaller steps. |
| 3 | g12 | Human 7 (G:2 Ctx:1 Con:2 V:0 S:2) vs Model 5 (G:2 Ctx:1 Con:1 V:0 S:1) | Specific outcome in one step with an exact uniqueness rule. Postgres named but not the ORM or migration tool. No verification. | constraints (1 vs 2): Requiring a unique email is one schema constraint, while exact column types and nullability are left open. \| steps (1 vs 2): Creating the table is a moderate task, but the migration tool, file location, and column types are not broken down. |
| 2 | g23 | Human 9 (G:2 Ctx:2 Con:2 V:1 S:2) vs Model 7 (G:2 Ctx:2 Con:1 V:0 S:2) | Clear deliverable, full stack context, firm rules, single step. The test rule is for future work, not a check of this file. | constraints (1 vs 2): It specifies content rules to include in the file, though it sets few limits on the file format or length itself. \| verification (0 vs 1): It asks to put a test rule inside AGENTS.md, not to verify the creation of AGENTS.md itself. |
| 1 | g26 | Human 8 (G:2 Ctx:1 Con:2 V:1 S:2) vs Model 6 (G:2 Ctx:1 Con:1 V:1 S:1) | Clear look limit and a checkable 200 KB target, scoped to one bounded task. | constraints (1 vs 2): Asking not to change how the images look is a loose visual constraint. \| steps (1 vs 2): Optimizing all landing page images is a medium task without an ordered breakdown. |
| 2 | g26 | Human 8 (G:2 Ctx:1 Con:2 V:1 S:2) vs Model 6 (G:2 Ctx:1 Con:1 V:1 S:1) | Clear look limit and a checkable 200 KB target, scoped to one bounded task. | constraints (1 vs 2): Asking not to change how the images look is a partial visual constraint. \| steps (1 vs 2): Optimizing the landing page images is a medium task without an ordered breakdown of steps. |
| 3 | g26 | Human 8 (G:2 Ctx:1 Con:2 V:1 S:2) vs Model 6 (G:2 Ctx:1 Con:1 V:1 S:1) | Clear look limit and a checkable 200 KB target, scoped to one bounded task. | constraints (1 vs 2): It asks not to change how the images look. \| steps (1 vs 2): It is a medium optimisation task across multiple images with no breakdown of steps. |
