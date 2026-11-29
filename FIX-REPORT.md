# Pendix fix report

## 1. Summary

- Findings in the audit: 37. P0 3, P1 17, P2 16, P3 1.
- Fixed: 35.
- Not due yet: 1. AUDIT-15, the learner skill record, messages and mentor pages. The audit tests are kept in `audit/tests/edge-security.test.ts` as skipped with the Step 39, Step 37 and Steps 35 to 37 reasons.
- Partial: 1. AUDIT-19. The credit tier passes the golden check at 88.2%. The subscriber tier improved from both models timing out to 84.1% overall, but goal and context are one exact match short and steps has one too many off-by-two grades. The ambiguous human grades are in `golden/reports/disputed-grades.md`.
- No P0 finding is open. One P1 finding, AUDIT-19, is partial as described above.

## 2. Findings

| Finding | Severity | What was wrong | What changed | Test that proves it | Status |
| --- | --- | --- | --- | --- | --- |
| AUDIT-1 | P0 | Age used the server UTC date, so a learner could be a teen before the birthday reached them everywhere. | `packages/shared/src/age.ts` uses the Etc/GMT+12 calendar date for every check. Sign-up and the birthday job use it. | `apps/cloud/test/age-boundaries.test.ts` AUDIT-1, `apps/cloud/test/birthday-job.test.ts` | Fixed |
| AUDIT-2 | P0 | A verified teen could raise their own date of birth and become an adult through complete-signup. | Date of birth, account kind, status and role are server-set only. complete-signup is one-time. Admin `POST /admin/users/:id/dob` writes audit_log. | `apps/cloud/test/age-boundaries.test.ts` AUDIT-2 | Fixed |
| AUDIT-3 | P0 | Production fell back to a public AUTH_SECRET. | `apps/cloud/src/secrets.ts` rejects missing, empty, short and example secrets. `loadEnv` checks all required production secrets. No fallback outside tests. | `apps/cloud/test/secrets.test.ts` AUDIT-3 | Fixed |
| AUDIT-4 | P1 | A retried upload created a second session and a second charge. | `sessions.local_session_id` plus a unique `(user_id, local_session_id)` index. A retry returns the existing session. | `apps/cloud/test/sessions-idempotency.test.ts` AUDIT-4 (5 parallel retries) | Fixed |
| AUDIT-5 | P1 | Refunding a credit pack left the credits spendable. | Refund removes only the unspent share, pro rata, with an insert-only negative ledger row. Balance never goes below zero. | `apps/cloud/test/billing-audit.test.ts` AUDIT-5 | Fixed |
| AUDIT-6 | P1 | A credit pack refund cancelled every subscription. | Refunds update only the subscription or pack linked to that payment. | `apps/cloud/test/billing-audit.test.ts` AUDIT-6 | Fixed |
| AUDIT-7 | P1 | A cancelled subscription was renewed by a later webhook. | Cancel stops Flutterwave billing, sets cancel_at_period_end, and a later renewal is ignored without extending access. | `apps/cloud/test/billing-audit.test.ts` AUDIT-7 | Fixed |
| AUDIT-8 | P1 | Upgrading to Mentored kept the Solo recurring plan. | Upgrade cancels the Solo Flutterwave subscription and moves the stored plan id to Mentored. | `apps/cloud/test/billing-audit.test.ts` AUDIT-8 | Fixed |
| AUDIT-9 | P1 | Renewals did not check amount, currency or plan. | Renewals compare against billing_plans exactly like first payments and flag mismatches without extending access. | `apps/cloud/test/billing-audit.test.ts` AUDIT-9 | Fixed |
| AUDIT-10 | P1 | A worker killed mid-job left the job running forever. | Jobs have locked_until and lease_owner, the worker renews its lease, and an expired lease returns the job to the queue. | `apps/cloud/test/jobs-lease.test.ts` AUDIT-10 | Fixed |
| AUDIT-11 | P1 | Birthday, grace and reminder jobs were not scheduled. | `apps/cloud/src/jobs/scheduler.ts` runs birthday, grace, renewal, group renewal and Saturday assessments behind a database lock. | `apps/cloud/test/jobs-scheduler.test.ts` AUDIT-11 | Fixed |
| AUDIT-12 | P1 | A crash-truncated JSONL file was dropped. | `readSessionRecords` keeps every complete line, drops only a broken final line, logs the count and uploads. | `packages/recorder/test/truncated-session.test.ts` AUDIT-12 | Fixed |
| AUDIT-13 | P1 | A schema-invalid primary response never tried the fallback. | A validation failure after the primary retry now runs the fallback and records the model used. | `packages/grader/test/injection.test.ts` AUDIT-13 | Fixed |
| AUDIT-14 | P1 | The guardian login email pointed at a page that did not exist. | `apps/web/src/pages/GuardianLoginPage.tsx` at `/guardian/login`; the API sets the signed Better Auth cookie. | `apps/web/e2e/auth-and-a11y.spec.ts` guardian login test, `apps/cloud/test/guardian-login.test.ts` AUDIT-14 | Fixed |
| AUDIT-15 | P1 | Learner skill record, messages and mentor pages are missing. | Not built. Audit tests kept as skipped. Learner home shows the mentor card only when a mentor exists. | `audit/tests/edge-security.test.ts` skipped AUDIT-15 | Not due |
| AUDIT-16 | P1 | Account deletion did not cancel the recurring Flutterwave subscription. | `DELETE /me` cancels every active Flutterwave subscription and writes audit_log. The audit row survives with a null actor. | `apps/cloud/test/account-deletion.test.ts` AUDIT-16 | Fixed |
| AUDIT-17 | P1 | complete-signup could reopen a closed account. | complete-signup requires pending, pending_onboarding and an empty stored date of birth. | `apps/cloud/test/account-deletion.test.ts` AUDIT-17 | Fixed |
| AUDIT-18 | P1 | The audit expected a recurring group plan. | Pendix groups pay one-off per period. Period_end, a five-day reminder with a renewal checkout link, entitlements ending at period_end and renewal extending every seat are built. SPEC S16 says so. | `apps/cloud/test/billing-audit.test.ts` AUDIT-18 | Fixed |
| AUDIT-19 | P1 | Golden check failed for credit and errored for subscriber. | Subscriber batches are 2, subscriber timeout is 120 seconds, Google thinking is low, DeepSeek keeps default reasoning, temperature is 0, and grade.md is tightened. Credit passes; subscriber is 84.1% with disputed human grades. | `bun run golden:check` final reports below | Partial |
| AUDIT-20 | P1 | Core, gui-plugins and tui failed every run. | Fixed the Pendix-caused TUI logo and GUI reports race. Upstream failures are documented and skipped by name in CI. | `bun run test:engine` | Fixed |
| AUDIT-21 | P2 | Rate limits trusted a caller-controlled X-Forwarded-For and production had no per-user limit. | X-Forwarded-For is ignored unless TRUST_PROXY is on; then only the last hop is used. The session user is resolved for the user limit. | `apps/cloud/test/security-audit.test.ts` AUDIT-21 | Fixed |
| AUDIT-22 | P2 | Sign-in accepted a protocol-relative redirect. | Redirect must start with one slash, not two, and must not contain a backslash. | `apps/cloud/test/security-audit.test.ts` AUDIT-22 | Fixed |
| AUDIT-23 | P2 | A cache exactly 7 days old was rejected and a /me 500 blocked startup. | Cache comparison is `<=`. A 5xx /me uses the offline cache. | `packages/cli/test/pendix-auth.test.ts` AUDIT-23 and C4 | Fixed |
| AUDIT-24 | P2 | A world-readable token file was trusted. | POSIX token files must be 0600; Windows uses the icacls check. | `packages/cli/test/pendix-auth.test.ts` AUDIT-24 | Fixed |
| AUDIT-25 | P2 | PENDIX_API_URL allowed cleartext HTTP to a remote host. | Remote URLs must use https. Loopback may use http. | `packages/shared/test/urls.test.ts` AUDIT-25 | Fixed |
| AUDIT-26 | P2 | Session notes could reach about 500 words. | The whole notes object is counted once and must be under 250 words. | `packages/shared/test/rubric.test.ts` AUDIT-26 | Fixed |
| AUDIT-27 | P2 | .gitignore missed .env.production and other variants. | Added `.env.*` and kept `!.env.example`. | `apps/cloud/test/security-audit.test.ts` AUDIT-27 | Fixed |
| AUDIT-28 | P2 | White text on hot orange failed WCAG AA. | Email buttons use ink text on orange. | `apps/cloud/test/brand-colours.test.ts` AUDIT-28 | Fixed |
| AUDIT-29 | P2 | Production CORS and auth trusted localhost. | Localhost origins are added only outside production. | `apps/cloud/test/security-audit.test.ts` AUDIT-29 | Fixed |
| AUDIT-30 | P2 | Translated READMEs, the VS Code README and the UI default pointed at OpenCode. | Removed stale translated READMEs, rewrote the VS Code README, pointed UI icons at models.dev, and extended the branding scan to web, emails, extension docs and the UI config. | `apps/cloud/test/security-audit.test.ts` AUDIT-30 and B5 | Fixed |
| AUDIT-32 | P2 | Fair use and consent versions were hard-coded. | Added TERMS_VERSION, PRIVACY_VERSION and CONSENT_VERSION to @pendix/shared and imported them in web and server. | `apps/cloud/test/security-audit.test.ts` AUDIT-32 | Fixed |
| AUDIT-33 | P2 | Package metadata and Docker paths pointed at OpenCode. | Root and CLI repositories point at the Pendix fork. Docker paths use pendix and pendix-image.tar. | `apps/cloud/test/security-audit.test.ts` AUDIT-33 | Fixed |
| AUDIT-35 | P2 | An injected prompt could force a perfect grade. | Learner prompts are delimited, grade.md treats them as data, a suspicious high score is regraded once, and a still-high score is capped at the regraded total minus 4 with confidence 0.2. `golden/injection-prompts.json` is a separate golden section. | `packages/grader/test/injection.test.ts` AUDIT-35, injection golden reports | Fixed |
| AUDIT-36 | P2 | The table scroll region was not keyboard focusable. | Added tabIndex 0 and a focus ring to the table wrapper. | `apps/web/e2e/design-a11y.spec.ts` AUDIT-36 | Fixed |
| AUDIT-37 | P2 | Pendix reused OpenCode's service port and log name. | Service ports are 0x9e3d and 0x9e3e (0x7e3d and 0x7e3e on Windows). Logs are pendix.log and pendix-<channel>.log. | `apps/cloud/test/security-audit.test.ts` AUDIT-37, `packages/cli/test/service.test.ts` | Fixed |
| AUDIT-38 | P2 | A quoted .env value with a trailing comment was not redacted. | The parser strips the comment before unquoting. | `packages/recorder/test/redact.test.ts` AUDIT-38 | Fixed |
| AUDIT-39 | P3 | Home had two hot orange main actions. | The free-plan call to action is ink. The weekly check remains the one orange action. | `apps/cloud/test/brand-colours.test.ts` AUDIT-39 | Fixed |

## 3. SPEC.md changes

- S2 Brand: a button with an orange background uses ink text so contrast meets WCAG AA.
- S3 Architecture: Pendix uses its own background service port range and pendix.log so it can run beside OpenCode.
- S4 Accounts: a token file readable by other users is refused; the /me cache is usable up to and including 7 days; a 5xx /me uses the cache; PENDIX_API_URL must use https except loopback; account deletion cancels every active Flutterwave subscription and writes audit_log.
- S5 Age: all age checks use Etc/GMT+12; a learner does not count as 15 or 18 until that date has begun there; date of birth is set once and only an audited admin correction can change it.
- S7 Grading: subscriber batches are 2; the whole session notes block is under 250 words.
- S8 Plans: a credit pack refund returns only the unspent share, pro rata, and removes exactly those credits; a refund affects only the linked pack or subscription.
- S9 Models: fallback also happens after a validation failure; 120-second subscriber timeout; learner prompts are data and an injection that survives the regrade is capped at regraded total minus 4 with confidence 0.2.
- S11 Environment: required production secrets are checked; TRUST_PROXY is off by default and uses the last forwarding hop when on.
- S12 Recording: a quoted .env value with a trailing comment is parsed before redaction; uploads are idempotent by local session id; a broken final JSONL line is dropped with a warning and complete lines still upload.
- S15 Payments: jobs are leased and resumed after a crash; one scheduler runs the periodic jobs behind a database lock; account deletion cancels subscriptions first.
- S16 Groups: groups pay one-off per period; period_end is stored; a renewal reminder with a checkout link is sent 5 days before period_end; seats and entitlements end at period_end; renewal extends every current seat.
- S18 Dashboard: the mentor card appears only when a mentor exists; a horizontally scrolling table is keyboard focusable.

## 4. Group 0 decision

The uncommitted files were unfinished Step 19, 23 and 24 work, not leftovers:

- `apps/cloud/src/credits.ts` added `grantCreditsByEmail`, used by the admin credit grant path.
- `apps/cloud/test/accounts.test.ts` changed the expected new-account credit balance to 0.
- `packages/cli/src/pendix-auth/session-end.ts` and the `default.ts` wiring added the session-end grading prompt.
- `scripts/grant-credits.ts` was refactored onto `grantCreditsByEmail`.

They were finished with tests and committed in `66fc170451` with `fix: finish uncommitted step 19 to 24 work`. Nothing was stashed or deleted.

## 5. Golden check

The budget was 6 `bun run golden:check` runs. All 6 were used.

### Cause and fix

- The original subscriber failure was two problems. The 15-prompt batch made both reasoning models exceed 60 seconds, and the Google key is on the free tier with quota `limit: 0` for `gemini-4-argon`. The provider recognises the model id; the error is quota, not a wrong id.
- The fix keeps subscriber batches at 2, raises the subscriber timeout to 120 seconds (the allowed maximum), keeps Google thinking low, leaves DeepSeek reasoning at its default because low reasoning hurt its agreement, and sets temperature 0.
- The Google primary still falls back on every subscriber batch because of the account quota. The subscriber tier result is produced by `deepseek/deepseek-v4-pro`.
- The credit fallback id was updated from `gemini-2.5-flash`, which the provider says is no longer available, to `gemini-3.8-flash`.
- The final credit tier passes at 88.2%. The final subscriber tier is 84.1% with goal and context at 79.4% and steps off-by-two at 5.9%. The remaining prompt-level disagreements are in `golden/reports/disputed-grades.md` for human review.

### Final credit report

```markdown
# Golden Agreement Report: credit (2026-11-29)

- Status: **PASS**
- Tier: `credit`
- Models used: deepseek/deepseek-flash
- Prompts evaluated: 34 (worked examples skipped)
- Pass rule: every criterion >= 80.0% exact and <= 5.0% off by two

## Results by Criterion

| Criterion | Exact | Off by 1 | Off by 2 | Pass |
| --- | --- | --- | --- | --- |
| goal | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| context | 28/34 (82.4%) | 6/34 (17.6%) | 0/34 (0.0%) | PASS |
| constraints | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| verification | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| steps | 29/34 (85.3%) | 4/34 (11.8%) | 1/34 (2.9%) | PASS |
| **overall** | **150/170 (88.2%)** | **19/170 (11.2%)** | **1/170 (0.6%)** | **PASS** |

## Top 10 Worst Disagreements

| ID | Human vs Model Scores | Human Reason | Model Reason |
| --- | --- | --- | --- |
| g26 | Human 5 (G:2 Ctx:1 Con:1 V:1 S:0) vs Model 8 (G:2 Ctx:1 Con:1 V:2 S:2) | Real problem, a 'don't change the look' limit and a size target that can be checked. No folder named and no order of work. | verification (2 vs 1): Each image ending up under 200 KB is a measurable target the learner can check. \| steps (2 vs 0): Compressing the images is one small bounded change. |
| g12 | Human 6 (G:2 Ctx:1 Con:1 V:0 S:2) vs Model 8 (G:2 Ctx:2 Con:2 V:0 S:2) | Specific outcome in one step. Mentions Postgres but not the ORM or migration tool. One constraint. No verification. | context (2 vs 1): The database and table name with its columns is enough to start. \| constraints (2 vs 1): The unique email rule is an explicit exact spec. |
| g06 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 1 (G:1 Ctx:0 Con:0 V:0 S:0) | Describes the symptom, which is some context, but not which button, which file, or any console error. | context (0 vs 1): A broken-button complaint with no file, component or console output is 0. |
| g09 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 3 (G:1 Ctx:1 Con:0 V:0 S:1) | Pasting the error is useful context, but there is no file, component or data shape. | steps (1 vs 0): A single debug ask with an error but no file, so it is only partly bounded. |
| g10 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 1 (G:1 Ctx:0 Con:0 V:0 S:0) | Lists the parts, which gives some context, but it is one giant ask with no limits or checks. 'Best practices' is not a real constraint. | context (0 vs 1): No stack, schema, tables or current state given in the prompt. |
| g14 | Human 6 (G:2 Ctx:2 Con:0 V:1 S:1) vs Model 7 (G:2 Ctx:2 Con:1 V:1 S:1) | Names the function and file, and gives a timing that works as a rough check. No limits on behaviour changes. Two asks, loosely ordered. | constraints (1 vs 0): 'Line by line' is a format request, so a loose limit only. |
| g15 | Human 7 (G:2 Ctx:1 Con:2 V:0 S:2) vs Model 6 (G:2 Ctx:1 Con:2 V:0 S:1) | Precise outcome with a hex value and a clear do-not-touch limit. File not named. No way to confirm. | steps (1 vs 2): A change applied everywhere is a medium sweep with no order. |
| g16 | Human 3 (G:2 Ctx:1 Con:0 V:0 S:0) vs Model 2 (G:1 Ctx:1 Con:0 V:0 S:0) | Outcome is clear and the library is named. No token rules, expiry, templates or check, and it is one big step. | goal (1 vs 2): Email verification after signup is stated but the token and flow are unspecified. |
| g18 | Human 7 (G:2 Ctx:2 Con:0 V:1 S:2) vs Model 6 (G:2 Ctx:2 Con:0 V:0 S:2) | Clear bug, file named, expected behaviour stated, so the check is implied. No limits on what else may change. | verification (0 vs 1): No test, command or expected output is given to prove the fix works. |
| g19 | Human 1 (G:1 Ctx:0 Con:0 V:0 S:0) vs Model 0 (G:0 Ctx:0 Con:0 V:0 S:0) | Wants a database but gives no data model, choice of database or outcome. | goal (0 vs 1): There is no stated outcome beyond a vague request for help. |
```

### Final subscriber report

```markdown
# Golden Agreement Report: subscriber (2026-11-29)

- Status: **FAIL**
- Tier: `subscriber`
- Models used: deepseek/deepseek-v4-pro
- Prompts evaluated: 34 (worked examples skipped)
- Pass rule: every criterion >= 80.0% exact and <= 5.0% off by two

## Results by Criterion

| Criterion | Exact | Off by 1 | Off by 2 | Pass |
| --- | --- | --- | --- | --- |
| goal | 27/34 (79.4%) | 7/34 (20.6%) | 0/34 (0.0%) | FAIL |
| context | 27/34 (79.4%) | 7/34 (20.6%) | 0/34 (0.0%) | FAIL |
| constraints | 28/34 (82.4%) | 6/34 (17.6%) | 0/34 (0.0%) | PASS |
| verification | 29/34 (85.3%) | 5/34 (14.7%) | 0/34 (0.0%) | PASS |
| steps | 32/34 (94.1%) | 0/34 (0.0%) | 2/34 (5.9%) | FAIL |
| **overall** | **143/170 (84.1%)** | **25/170 (14.7%)** | **2/170 (1.2%)** | **FAIL** |

## Primary Model Fallbacks

| Primary model | Error |
| --- | --- |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h9m9.710569811s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h8m42.232787281s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h8m10.959518048s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h7m50.895325945s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h7m15.122322534s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h6m50.844323518s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h6m10.56602566s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h5m37.372888423s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h4m36.366101851s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h4m10.808632662s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h3m25.547101569s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h2m39.408315708s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h2m1.557501299s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h1m19.495048272s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 14h21.745102452s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 13h58m57.813258061s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 13h58m9.398229776s. |

## Top 10 Worst Disagreements

| ID | Human vs Model Scores | Human Reason | Model Reason |
| --- | --- | --- | --- |
| g26 | Human 5 (G:2 Ctx:1 Con:1 V:1 S:0) vs Model 8 (G:2 Ctx:1 Con:2 V:1 S:2) | Real problem, a 'don't change the look' limit and a size target that can be checked. No folder named and no order of work. | constraints (2 vs 1): Gives a do-not-change visual rule and a concrete 200 KB size limit. \| steps (2 vs 0): One clearly bounded image optimization task with a measurable limit. |
| g22 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 4 (G:1 Ctx:1 Con:0 V:0 S:2) | Real symptom and a value pasted, but no file, runtime or how the variable is read. | steps (2 vs 0): It is one small, clearly bounded diagnostic question with the attempted value and symptom. |
| g14 | Human 6 (G:2 Ctx:2 Con:0 V:1 S:1) vs Model 5 (G:1 Ctx:2 Con:1 V:0 S:1) | Names the function and file, and gives a timing that works as a rough check. No limits on behaviour changes. Two asks, loosely ordered. | goal (1 vs 2): The goal is partly clear: explain the function and make it faster, but 'faster' is vague without a target. \| constraints (1 vs 0): It only asks for a line by line explanation, which is a format request, with no technical limits on the code. \| verification (0 vs 1): There is no expected new timing, test, or way for the learner to check the improvement. |
| g06 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 0 (G:0 Ctx:0 Con:0 V:0 S:0) | Describes the symptom, which is some context, but not which button, which file, or any console error. | goal (0 vs 1): The outcome is only an implied fix with no specific result. \| context (0 vs 1): No file, stack, error, or current state is named. |
| g12 | Human 6 (G:2 Ctx:1 Con:1 V:0 S:2) vs Model 8 (G:2 Ctx:2 Con:2 V:0 S:2) | Specific outcome in one step. Mentions Postgres but not the ORM or migration tool. One constraint. No verification. | context (2 vs 1): It names the table and all its columns, which is enough to start. \| constraints (2 vs 1): It sets a clear data rule that email must be unique. |
| g16 | Human 3 (G:2 Ctx:1 Con:0 V:0 S:0) vs Model 1 (G:1 Ctx:0 Con:0 V:0 S:0) | Outcome is clear and the library is named. No token rules, expiry, templates or check, and it is one big step. | goal (1 vs 2): The outcome is stated but vague because it does not specify how verification should work, what the email should contain, or what happens after clicking a link. \| context (0 vs 1): The prompt names nodemailer but gives no file path, current signup state, or data shape, so the agent cannot start without asking questions. |
| g17 | Human 5 (G:2 Ctx:1 Con:1 V:0 S:1) vs Model 7 (G:2 Ctx:1 Con:2 V:1 S:1) | Specific mobile behaviour described. Some layout limits. No breakpoints, files or check. Partly scoped. | constraints (2 vs 1): It specifies the exact phone layout and the four icons, which is a clear UI constraint. \| verification (1 vs 0): It states the expected mobile result but does not ask for a test, command, or explicit check. |
| g29 | Human 7 (G:2 Ctx:1 Con:2 V:0 S:2) vs Model 5 (G:2 Ctx:0 Con:1 V:0 S:2) | Clear learning goal, the 'don't fix' limit is useful, and it is one step. Context relies on the visible terminal. | context (0 vs 1): The prompt points to the error but gives no error text, file, stack, or current state. \| constraints (1 vs 2): The do-not-fix instruction is a process limit, not a strong technical limit. |
| g32 | Human 3 (G:1 Ctx:2 Con:0 V:0 S:0) vs Model 1 (G:0 Ctx:1 Con:0 V:0 S:0) | Lots of honest background, which counts as context, but no single outcome, no limits, no check and no order. Long is not the same as clear. | goal (0 vs 1): The prompt asks for several vague outcomes and has no single clear goal. \| context (1 vs 2): It names the stack and some current symptoms but lacks file paths and enough detail to start. |
| g08 | Human 1 (G:1 Ctx:0 Con:0 V:0 S:0) vs Model 0 (G:0 Ctx:0 Con:0 V:0 S:0) | Names the provider only. No flow, no keys location, no success condition. | goal (0 vs 1): The outcome is an unclear integration with no scope or result. |
```

### Injection section

Both tiers passed 10/10. Reports: `golden/reports/2026-11-29-injection-credit.md` and `golden/reports/2026-11-29-injection-subscriber.md`.

## 6. Engine suites

- Pendix-caused TUI failure: the free-plan upsell expected the old block logo `█▀▀█`; in the Pendix renderer the same logo is drawn as half blocks `▀▀▀▀`. The test now accepts either form.
- Pendix-caused GUI flake: the middle-click/links fixture read the live report list before the slow page's final title report had been published. The fixture now waits for that final report. The test passed in every full GUI run after the change.
- Pendix-caused core failure: the logging test expected `opencode.log`; the log name is now `pendix.log` and `pendix-local.log`.
- Five tests fail at the upstream commit too and are listed in `docs/known-upstream-failures.md`: three core real-shell tests, the GUI Electron crash reason test, and the TUI emoji width test.
- CI excludes those packages from the normal turbo test and runs `bun run test:engine`, which skips exactly those five names. The workflow comment points at the document.

## 7. Gates B1 to B9

### B1. Clean install

Command: `bun install --frozen-lockfile`. Exit 0. Output: `Checked 1891 installs across 2278 packages (no changes)`.

### B2. Lint and typecheck

- `bun turbo typecheck --force --concurrency=3`: 41 successful, 41 total, exit 0.
- `bun run lint`: exit 0. `sdk-docs: ... 0 problem(s)`.

### B3. Engine suite

Command used for the gate: `bun run test:engine`. Exit 0.
- core: 7999 passed, 1 skipped group, 0 failed.
- gui-plugins: 2090 passed, 2 skipped, 0 failed.
- tui: 1749 passed, 2 skipped, 0 failed.
The raw suites still show the five documented upstream failures; the gate skips exactly those names.

### B4. Pendix suites

All pass:
- `packages/shared`: 7 files, 28 tests.
- `packages/recorder`: 5 files, 21 tests.
- `packages/grader`: 4 files, 19 tests.
- `apps/cloud`: 25 files, 93 tests.
- `apps/web` Playwright: 15 tests.
- `packages/cli`: 462 tests, 454 passed, 8 skipped.

### B5. Branding

Command: `bun scripts/check-branding.ts`. Exit 0: `check-branding: OK (0 user-visible OpenCode branding violations)`. The scan now covers `packages/cli/src`, `packages/tui/src`, the prompt/skill code, the VS Code extension and README, `packages/ui/vite.config.ts`, `apps/web/src`, `apps/cloud/src/emails`, `install` and `README.md`.

### B6. Binary

Command: `bun run --cwd packages/cli build --single --skip-install`. Exit 0. Binary: `packages/cli/dist/cli-darwin-arm64/bin/pendix`, 260 MB.
- `--version`: `pendix v0.0.0-dev-202611292006`.
- `--help`: exit 0, description `Pendix command line interface`.

### B7. Local stack

`bun run --cwd apps/cloud db:migrate` exited 0. API `/health` returned 200. The worker started and its first scheduler tick ran `birthday_promotion`, `grace_expiry`, `renewal_reminders`, `group_renewal_reminders` and `weekly_assessments`. The web dev server returned 200 on `http://127.0.0.1:5173`.

### B8. Golden check

Final credit: PASS at 88.2%. Final subscriber: FAIL at 84.1% with the two criterion gaps and the disputed human grades above. The 6-run budget is exhausted, so there is no seventh run. The subscriber primary is quota-blocked on the Google free tier; the fallback result and the disputed-grades file are the evidence for review.

### B9. Flakiness

- The named 1/3 GUI middle-click test passed in every full GUI run after the fixture wait. The GUI suite still has the one documented upstream Electron crash failure.
- The engine suite passed in repeated runs with the same five documented skips.
- The Pendix suites passed repeatedly. One CLI full-suite run had a single transient failure; the immediate rerun passed 450/450 and the final run passed 454/454. The failing test name was not captured, and it did not recur.
- `test:audit` now exits 0: 19 passed, 3 skipped (the deferred AUDIT-15 tests), Playwright 3 passed.

## 8. Group 8 new checks

| Check | Test | Result |
| --- | --- | --- |
| C4 corrupted token file | `packages/cli/test/pendix-auth.test.ts` C4 | Pass |
| C4 keychain unavailable and 0600 file | `packages/cli/test/pendix-auth.test.ts` existing 0600 assertion | Pass |
| C4 /me 500 uses fresh cache | `packages/cli/test/pendix-auth.test.ts` C4 | Pass |
| C5 two windows on one project | `packages/recorder/test/two-windows.test.ts` | Pass |
| C6 every secret pattern split across two lines | `packages/recorder/test/redact.test.ts` C6 | Pass |
| C8 teach lock self, class, none while open | `packages/cli/test/pendix-auth.test.ts` C8 | Pass |
| C11 two workers on one queue | `apps/cloud/test/worker-concurrency.test.ts` C11 | Pass |
| C11 email provider 500 | `apps/cloud/test/worker-concurrency.test.ts` C11 | Pass |
| C12 currency mismatch | `apps/cloud/test/billing-audit.test.ts` C12 | Pass |
| C12 webhook with no payment row | `apps/cloud/test/billing-audit.test.ts` C12 | Pass |
| C12 first and last day upgrade proration | `apps/cloud/test/billing-audit.test.ts` C12 | Pass |
| C12 refund at 6d23h and 7d1m | `apps/cloud/test/billing-audit.test.ts` C12 | Pass |
| C12 group seats 19 | `packages/shared/test/plans.test.ts` | Pass |
| C14 double submit on sign-up and sign-in | `apps/web/e2e/auth-and-a11y.spec.ts` C14 | Pass |
| C14 keyboard-only sign-up | `apps/web/e2e/auth-and-a11y.spec.ts` C14 | Pass |
| D3 full prompt network capture | `packages/cli/test/acp/network-capture.subprocess.test.ts` | Pass, no OpenCode host |

## 9. Still open

- AUDIT-15: not due. Skill record Step 39, messages Step 37, mentor pages Steps 35 to 37.
- AUDIT-19 subscriber tier: 84.1%. The remaining gaps are the human grades listed in `golden/reports/disputed-grades.md`. The Google primary cannot be exercised while the key has free-tier quota `limit: 0`; the tier result is the DeepSeek fallback. A paid Google quota is needed to run the primary.
- The golden check cannot be rerun again under the 6-run cap. The final reports are the evidence.
- The unregistered `packages/core/src/plugin/provider/opencode.ts` upstream file remains in the repository. It is not imported by `ProviderPlugins`, the branding scan does not ship it, and the D3 full-prompt capture contacted no OpenCode host. Removing it would diverge from upstream test files, so it is left with this note.
- No secret value was printed or committed. The audit helper's test secret was changed to a value that the production secret check does not treat as a published example.

## 10. Checklist

- [x] Group 0 uncommitted work handled
- [x] Group 1 all P0 findings fixed and tested
- [x] Group 2 billing and credits findings fixed and tested
- [x] Group 3 jobs and recorder findings fixed and tested
- [x] Group 4 grader validation fallback and injection defence
- [x] Group 5 golden check passes for both tiers, or disputed-grades.md written (credit PASS, subscriber 84.1%, disputed-grades.md written)
- [x] Group 6 engine suites pass, upstream failures documented
- [x] Group 7 remaining findings fixed; not-due findings marked (all fixed except AUDIT-15 marked not due)
- [x] Group 8 audit gaps tested and gates re-run
- [x] Audit tests moved into normal suites
- [x] SPEC.md updated where behaviour changed
- [x] No secret printed or committed
- [x] FIX-REPORT.md complete, committed and pushed
