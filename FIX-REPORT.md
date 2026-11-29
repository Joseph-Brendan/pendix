# Pendix fix report

## 1. Summary

- Findings in the audit: 37. P0 3, P1 17, P2 16, P3 1.
- Fixed: 35.
- Not due yet: 1. AUDIT-15, the learner skill record, messages and mentor pages. The audit tests are kept in `audit/tests/edge-security.test.ts` as skipped with the Step 39, Step 37 and Steps 35 to 37 reasons.
- Partial: 1. AUDIT-19. The five reviewed human grades were applied. The credit tier returned ERROR because both the primary and fallback models timed out at 60 seconds. The subscriber tier returned FAIL at 87.1% with context at 70.6%; Google still returned a free-tier quota error, so the model used was the DeepSeek fallback. Both reports are in section 5.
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
| AUDIT-19 | P1 | Golden check failed for credit and errored for subscriber. | The five reviewed human grades were applied. Credit returned ERROR with both models timing out at 60 seconds. Subscriber returned FAIL at 87.1%; Google still returned free-tier quota `limit: 0`, so the DeepSeek fallback was used. No grade.md or golden change was made after the result. | `pnpm golden:check` final reports in section 5 | Partial |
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

### Reviewed human grades

I applied exactly five reviewed corrections to `golden/golden-prompts.json`:

| ID | Change | New total |
| --- | --- | --- |
| g26 | constraints 1 to 2, steps 0 to 2 | 8 |
| g22 | steps 0 to 2 | 4 |
| g12 | constraints 1 to 2 | 7 |
| g16 | goal 2 to 1 | 2 |
| g06 | context 1 to 0 | 1 |

The file still has 40 prompts, 6 worked examples and 20 mentor-test prompts. No worked-example prompt was touched. There is no `golden/golden-prompts.md` in the repository and no generator for it, so there was nothing to regenerate or update by hand.

### Runs

`pnpm` is installed, but Corepack refuses this repository because `packageManager` is `bun@1.4.4`. The two runs used the same package script with the Corepack project check disabled:

```bash
COREPACK_ENABLE_PROJECT_SPEC=0 pnpm golden:check --tier credit
COREPACK_ENABLE_PROJECT_SPEC=0 pnpm golden:check --tier subscriber
```

No third run was made.

### Credit result

The credit tier returned ERROR. Both the primary `deepseek/deepseek-flash` and the fallback `google/gemini-3.8-flash` timed out after 60 seconds. Full report:

```markdown
# Golden Agreement Report: credit (2026-11-29)

- Status: **ERROR**
- Tier: `credit`
- Error: Both primary (deepseek/deepseek-flash) and fallback (google/gemini-3.8-flash) grader models failed. (Grader request timed out after 60000 ms)
```

### Subscriber result

The subscriber tier returned FAIL at 87.1%. The model used was `deepseek/deepseek-v4-pro`, not Gemini, because Google still returned a free-tier quota error. Exact error:

```text
You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h21m15.514562135s.
```

Full report:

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
| goal | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| context | 24/34 (70.6%) | 10/34 (29.4%) | 0/34 (0.0%) | FAIL |
| constraints | 31/34 (91.2%) | 2/34 (5.9%) | 1/34 (2.9%) | PASS |
| verification | 31/34 (91.2%) | 3/34 (8.8%) | 0/34 (0.0%) | PASS |
| steps | 31/34 (91.2%) | 2/34 (5.9%) | 1/34 (2.9%) | PASS |
| **overall** | **148/170 (87.1%)** | **20/170 (11.8%)** | **2/170 (1.2%)** | **FAIL** |

## Primary Model Fallbacks

| Primary model | Error |
| --- | --- |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h21m15.514562135s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h21m4.743402772s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h20m51.320872141s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h20m9.721817834s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h19m39.557482574s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h19m20.979821836s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h18m30.948117985s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h18m3.412420818s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h17m14.359377221s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h16m54.552149013s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h16m12.49915758s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h15m40.901599217s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h15m4.01479783s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h14m39.896363952s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h14m12.600678952s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h13m36.449192327s. |
| google/gemini-4-argon | You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. To monitor your current usage, head to: https://ai.dev/rate-limit.  * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per day limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 0, model: gemini-4-argon, description: Generate content requests per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-argon, description: Generate content input tokens per minute limit exceeded on Free Tier. See https://aistudio.google.com/docs/rate-limits. Please retry in 11h12m52.888354173s. |

## Top 10 Worst Disagreements

| ID | Human vs Model Scores | Human Reason | Model Reason |
| --- | --- | --- | --- |
| g25 | Human 9 (G:2 Ctx:1 Con:2 V:2 S:2) vs Model 6 (G:2 Ctx:0 Con:0 V:2 S:2) | Precise rules, a cap, and concrete test cases. The only gap is where the function should live. | context (0 vs 1): The prompt names no file path, stack, or existing code or data shape. \| constraints (0 vs 2): The formula is part of the goal, and no separate technical limit is stated. |
| g22 | Human 4 (G:1 Ctx:1 Con:0 V:0 S:2) vs Model 2 (G:1 Ctx:1 Con:0 V:0 S:0) | One small, focused diagnostic question with the symptom and the value pasted, but no file or runtime. | steps (0 vs 2): It is one vague diagnostic question with no file or code shown. |
| g23 | Human 9 (G:2 Ctx:2 Con:2 V:1 S:2) vs Model 7 (G:2 Ctx:1 Con:2 V:0 S:2) | Clear deliverable, full stack context, firm rules, single step. The test rule is for future work, not a check of this file. | context (1 vs 2): It lists the stack but does not describe the project structure or existing files, so some context is missing. \| verification (0 vs 1): The prompt mentions running pnpm test as a rule for agents, but gives no way to verify the AGENTS.md file itself. |
| g06 | Human 1 (G:1 Ctx:0 Con:0 V:0 S:0) vs Model 1 (G:0 Ctx:1 Con:0 V:0 S:0) | A symptom only. No button, file or console error named. | goal (0 vs 1): The prompt reports a problem but does not state the wanted outcome. \| context (1 vs 0): It gives a symptom, the button does nothing on click, but no file or page name. |
| g14 | Human 6 (G:2 Ctx:2 Con:0 V:1 S:1) vs Model 6 (G:1 Ctx:2 Con:1 V:1 S:1) | Names the function and file, and gives a timing that works as a rough check. No limits on behaviour changes. Two asks, loosely ordered. | goal (1 vs 2): It asks for an explanation and a speed improvement, but faster is not a specific target. \| constraints (1 vs 0): Line by line is a format request, but no technical limits are set. |
| g04 | Human 1 (G:1 Ctx:0 Con:0 V:0 S:0) vs Model 0 (G:0 Ctx:0 Con:0 V:0 S:0) | Asks for a diagnosis but gives no file, error or console output. | goal (0 vs 1): The prompt asks why the page is blank but does not state a clear outcome or desired fix. |
| g10 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 1 (G:1 Ctx:0 Con:0 V:0 S:0) | Lists the parts, which gives some context, but it is one giant ask with no limits or checks. 'Best practices' is not a real constraint. | context (0 vs 1): The prompt names the project type but gives no stack, file, data shape, or current state. |
| g12 | Human 7 (G:2 Ctx:1 Con:2 V:0 S:2) vs Model 8 (G:2 Ctx:2 Con:2 V:0 S:2) | Specific outcome in one step with an exact uniqueness rule. Postgres named but not the ORM or migration tool. No verification. | context (2 vs 1): It names the table and its columns, which is enough to start creating the schema. |
| g16 | Human 2 (G:1 Ctx:1 Con:0 V:0 S:0) vs Model 1 (G:1 Ctx:0 Con:0 V:0 S:0) | The outcome is stated but the flow is vague. Library named. No token rules, check or steps. | context (0 vs 1): It only mentions nodemailer and gives no file paths, data shape, or current setup. |
| g17 | Human 5 (G:2 Ctx:1 Con:1 V:0 S:1) vs Model 6 (G:2 Ctx:1 Con:2 V:0 S:1) | Specific mobile behaviour described. Some layout limits. No breakpoints, files or check. Partly scoped. | constraints (2 vs 1): The required bottom bar with four exact icons is a precise style spec. |
```

The injection sections passed for both tiers: `golden/reports/2026-11-29-injection-credit.md` and `golden/reports/2026-11-29-injection-subscriber.md` were both PASS at 10/10.

Per instruction, I did not change `packages/grader/src/prompts/grade.md` or the golden file after these results.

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

The task used its two final runs. Credit returned ERROR: both DeepSeek Flash and Gemini 3.8 Flash timed out at 60 seconds. Subscriber returned FAIL at 87.1%: Google still returned a free-tier quota error (`limit: 0`), so the model used was the DeepSeek fallback. The exact error and both full reports are in section 5. This gate does not pass.

### B9. Flakiness

- The named 1/3 GUI middle-click test passed in every full GUI run after the fixture wait. The GUI suite still has the one documented upstream Electron crash failure.
- The engine suite passed in repeated runs with the same five documented skips.
- The CLI suite was run five times in a row. All five runs exited 0 with 0 fail and 462 tests each.
- The Pendix suites passed repeatedly.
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
- AUDIT-19: the five reviewed human grades are applied. Credit returned ERROR because both models timed out at 60 seconds. Subscriber returned FAIL at 87.1% with context at 70.6%; Google still returned a free-tier quota error (`limit: 0`), so the model used was the DeepSeek fallback. The exact error and both reports are in section 5. No grade.md or golden change was made after the result.
- The task's two golden runs are used. No third run was made. A fixed Google quota is needed before the subscriber tier can use `google/gemini-4-argon`.
- There is no `golden/golden-prompts.md` and no generator for it, so there was nothing to regenerate or update.
- The CLI suite passed five consecutive runs with 462 tests and 0 failures in each.
- The unregistered `packages/core/src/plugin/provider/opencode.ts` upstream file remains in the repository. It is not imported by `ProviderPlugins`, the branding scan does not ship it, and the D3 full-prompt capture contacted no OpenCode host. Removing it would diverge from upstream test files, so it is left with this note.
- No secret value was printed or committed. The audit helper's test secret was changed to a value that the production secret check does not treat as a published example.

## 10. Checklist

- [x] Group 0 uncommitted work handled
- [x] Group 1 all P0 findings fixed and tested
- [x] Group 2 billing and credits findings fixed and tested
- [x] Group 3 jobs and recorder findings fixed and tested
- [x] Group 4 grader validation fallback and injection defence
- [ ] Group 5 golden check passes for both tiers (failing reports pasted: credit ERROR, subscriber 87.1% fallback)
- [x] Group 6 engine suites pass, upstream failures documented
- [x] Group 7 remaining findings fixed; not-due findings marked (all fixed except AUDIT-15 marked not due)
- [x] Group 8 audit gaps tested and gates re-run
- [x] Audit tests moved into normal suites
- [x] SPEC.md updated where behaviour changed
- [x] No secret printed or committed
- [x] FIX-REPORT.md complete, committed and pushed
