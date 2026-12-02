# Teen safety audit (SPEC S6)

This audit maps every S6 rule to the code that enforces it and the test that proves it end to end. The Playwright tests use the real HTTP app and the test-only fixtures in `apps/cloud/test/helpers/e2e-server.ts`. The audit script creates a test teen, calls every mentor-readable endpoint, and fails if any response contains the teen's real name, email, date of birth, city, school or photo URL.

Run the proof:

```bash
cd apps/web && bunx playwright test e2e/teen-safeguards.spec.ts
bun scripts/audit-teen-data.ts
```

## Rule map

| S6 rule | Enforced in | Proof |
| --- | --- | --- |
| 1. Guardian approval is required before the account works. The guardian email must differ from the teen email. The link expires in 7 days. Decline deletes the teen data. | `apps/cloud/src/routes/auth.ts` `createGuardianApproval` and teen signup validation; `apps/cloud/src/routes/guardian.ts` `loadPendingApproval`; `apps/cloud/src/middleware/auth.ts` `requireActiveAccount`; decline deletion in `apps/cloud/src/routes/guardian.ts` guardian approval POST | `apps/web/e2e/teen-safeguards.spec.ts` `S6.1 guardian approval gates the account, expires after seven days, and decline deletes the teen` |
| 2. A guardian pays for anything paid. Teens see no purchase buttons. | `apps/cloud/src/billing/subscriptions.ts` `resolveBeneficiaryForPurchase`; `apps/cloud/src/billing/credits-checkout.ts` `createCreditPackCheckout`; `apps/web/src/pages/BillingPage.tsx` teen branch and `apps/web/src/components/AppShell.tsx` teen billing navigation | `apps/web/e2e/teen-safeguards.spec.ts` `S6.2 a guardian pays and the teen sees no purchase buttons` |
| 3. Mentors see only the teen display name and time zone. Never real name, email, photo, date of birth, school or city. | `apps/cloud/src/routes/me.ts` `/me/dashboard` mentee projection; `apps/cloud/src/messages.ts` `threadSummaries`; `apps/cloud/src/routes/mentor-reviews.ts` `serializeReview` and `reviewItems`; `apps/cloud/src/routes/calls.ts` `serializeCall` | `apps/web/e2e/teen-safeguards.spec.ts` `S6.3 a mentor sees only the teen display name, even across every mentor endpoint` and `scripts/audit-teen-data.ts` |
| 4. Messages are text only and stay inside Pendix. Phone numbers, emails, URLs, domains and social handles, including spelled-out numbers, are blocked, not delivered, and flagged. | `packages/shared/src/communication.ts` `detectContactDetails`; `apps/cloud/src/messages.ts` `sendThreadMessage`; `apps/cloud/src/routes/messages.ts` text-only message schema | `apps/web/e2e/teen-safeguards.spec.ts` `S6.4 teen contact details are blocked, stored nowhere, and flagged to admin` |
| 5. All teen threads are stored. A guardian can read them but cannot post. | `apps/cloud/src/messages.ts` `ensureThreadsForUser`, `listThreadsForTeen`, `getThreadForGuardian`, `listMessagesForThread`; `apps/cloud/src/routes/messages.ts` guardian thread read and `GUARDIAN_READ_ONLY` POST | `apps/web/e2e/teen-safeguards.spec.ts` `S6.5 every teen thread is stored, and a guardian can read but cannot post` |
| 6. No one-to-one live calls for teens. Mentors send recorded feedback. A guardian may request a call that the guardian attends. | `apps/cloud/src/calls.ts` `bookLearnerCall` and `requestGuardianCall`; `apps/cloud/src/feedback.ts` `createFeedbackFile` and `assertFeedbackAccess`; `apps/cloud/src/routes/calls.ts` and `apps/cloud/src/routes/feedback.ts` | `apps/web/e2e/teen-safeguards.spec.ts` `S6.6 teens cannot book live calls, guardians can attend a call, and recorded feedback is available` |
| 7. Only mentors with the teen badge are matched with teens. | `apps/cloud/src/matching.ts` `chooseMentor`; `apps/cloud/src/routes/mentors.ts` teen badge grant route | `apps/web/e2e/teen-safeguards.spec.ts` `S6.7 a teen is matched only to a mentor with the teen badge` |
| 8. A public skill record requires guardian approval and shows display name only. | `apps/cloud/src/skill-record.ts` `publishSkillRecord` and `getPublicSkillRecord`; `apps/cloud/src/guardian-dashboard.ts` `approveGuardianSkillRecord`; `apps/cloud/src/routes/guardian-dashboard.ts` skill record approval | `apps/web/e2e/teen-safeguards.spec.ts` `S6.8 a public teen skill record stays hidden until guardian approval and shows display name only` |
| 9. No marketing emails to teens. | `apps/cloud/src/mailer-guard.ts` `createGuardedMailer`; wrappers in `apps/cloud/src/app.ts` and `apps/cloud/src/worker.ts`; blocked flags listed by `apps/cloud/src/routes/admin.ts` | `apps/web/e2e/teen-safeguards.spec.ts` `S6.9 marketing email to a teen is dropped and logged, while adult marketing is delivered` |
| 10. Guardians can pause or close the account and withdraw consent. | `apps/cloud/src/guardian-dashboard.ts` `pauseGuardianTeen` and `resumeGuardianTeen`; `apps/cloud/src/account-deletion.ts` `deleteUserAccount`; `apps/cloud/src/routes/guardian-dashboard.ts` pause, close and withdraw routes; pause checks in `apps/cloud/src/messages.ts`, `apps/cloud/src/matching.ts` and `apps/cloud/src/mentor-reviews.ts` | `apps/web/e2e/teen-safeguards.spec.ts` `S6.10 a guardian can pause and resume, close an account, and withdraw consent` |
| 11. Teen data is excluded from grader training exports. | `apps/cloud/src/corrections-export.ts` `buildCorrectionsExport`; `scripts/export-corrections.ts` | `apps/web/e2e/teen-safeguards.spec.ts` `S6.11 teen data is excluded from grader training exports` |

## Supporting tests

These existing tests cover the same rules at the service level and remain part of the proof:

- `apps/cloud/test/guardian.test.ts` for guardian approval, expiry and decline deletion.
- `apps/cloud/test/billing-credits.test.ts` and `apps/cloud/test/guardian-dashboard.test.ts` for teen payments and guardian billing.
- `apps/cloud/test/communication.test.ts` for blocked teen messages, guardian read-only threads, calls and recorded feedback.
- `apps/cloud/test/matching.test.ts` and `apps/cloud/test/admin.test.ts` for teen badge matching and badge granting.
- `apps/cloud/test/skill-record.test.ts` and `apps/cloud/test/guardian-dashboard.test.ts` for public record approval.
- `apps/cloud/test/guardian-dashboard.test.ts` for marketing email blocking.
- `apps/cloud/test/mentor-reviews.test.ts` for training export exclusion.
