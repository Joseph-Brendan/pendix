import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "../..")
const HEAD = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim()
const BASE = execFileSync("git", ["merge-base", "HEAD", "upstream/dev"], { cwd: ROOT, encoding: "utf8" }).trim()
const status = execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" }).trimEnd()
const coverage = JSON.parse(readFileSync(path.join(import.meta.dirname, "coverage.json"), "utf8")) as Record<
  string,
  { statements: number; branches: number; functions: number; lines: number }
>
const quality = JSON.parse(readFileSync(path.join(import.meta.dirname, "quality.json"), "utf8"))
const nonmechanical = JSON.parse(readFileSync(path.join(import.meta.dirname, "nonmechanical.json"), "utf8")) as Array<{
  file: string
  added: number
  removed: number
  new: boolean
}>
const complexity = JSON.parse(readFileSync(path.join(import.meta.dirname, "complexity.json"), "utf8"))
const imports = JSON.parse(readFileSync(path.join(import.meta.dirname, "imports.json"), "utf8"))
const scan = JSON.parse(readFileSync(path.join(import.meta.dirname, "quality-scan.json"), "utf8"))

const repo = (file: string) => path.join(ROOT, file)
const read = (file: string) => readFileSync(repo(file), "utf8")
const exists = (file: string) => existsSync(repo(file))

function walk(directory: string): string[] {
  if (!exists(directory)) return []
  const full = repo(directory)
  if (statSync(full).isFile()) return [directory]
  return readdirSync(full).flatMap((entry) => {
    const child = path.join(directory, entry)
    if (entry === "node_modules" || entry === "dist" || entry === ".turbo") return []
    return statSync(repo(child)).isDirectory() ? walk(child) : [child]
  })
}

const changed = execFileSync("git", ["diff", "--name-status", `${BASE}..HEAD`], { cwd: ROOT, encoding: "utf8" })
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [status, ...parts] = line.split("\t")
    return { status, file: parts.join("\t") }
  })
const numstat = new Map(
  execFileSync("git", ["diff", "--numstat", `${BASE}..HEAD`], { cwd: ROOT, encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...parts] = line.split("\t")
      return [parts.join("\t"), { added: Number(added) || 0, removed: Number(removed) || 0 }]
    }),
)

const OWNED_PREFIXES = [
  "apps/cloud/",
  "apps/web/",
  "packages/shared/",
  "packages/recorder/",
  "packages/grader/",
  "scripts/",
  "golden/",
  "audit/",
  "docker-compose.dev.yml",
  "SPEC.md",
  "AGENTS.md",
  "ENGINE-NOTES.md",
  "UPSTREAM.md",
  "README.md",
  "LICENSE",
]
const owned = changed.filter((entry) => OWNED_PREFIXES.some((prefix) => entry.file === prefix || entry.file.startsWith(prefix)))
const mechanical = changed.filter((entry) => !owned.includes(entry))

const STEPS: Array<[number, string, string, string, string, string]> = [
  [3, "Fork of OpenCode named pendix", "git remote origin", "git remote -v", "done", "origin is github.com/Joseph-Brendan/pendix."],
  [4, "Clone with origin and upstream", "git remote", "git remote -v", "done", "origin and upstream both exist."],
  [5, "AGENTS.md, SPEC.md, golden data, AGENTS.upstream.md", "AGENTS.md, SPEC.md, golden/golden-prompts.json, AGENTS.upstream.md", "bun scripts/check-branding.ts", "done", "Files are committed."],
  [6, "ENGINE-NOTES.md 13 sections with paths", "ENGINE-NOTES.md", "manual check E2", "partial", "13 sections exist but many paths and network facts are stale after the rebrand."],
  [7, "Rebrand and remove OpenCode servers", "packages/cli, packages/tui, packages/core, install, sdks/vscode, README.md, UPSTREAM.md, scripts/check-branding.ts", "scripts/check-branding.ts, AUDIT-30", "partial", "Main surfaces rebranded, but translated READMEs, VS Code README and packages/ui still point at OpenCode."],
  [8, "Pendix terminal theme, dark/light, orange rules, multi-line input", "packages/tui/src/theme/pendix.ts, packages/tui/test/theme/pendix.test.tsx", "packages/tui test/theme/pendix.test.tsx, upstream multiline tests", "done", "Theme tests pass; multi-line input remains covered by upstream tests."],
  [9, "npm name pendix reserved", "npm registry", "npm view pendix", "done", "npm view pendix returns 0.0.1."],
  [10, "packages/shared brand, rubric, plans, models, age, types", "packages/shared/src", "packages/shared test", "done", "All modules exist and tests pass."],
  [11, "apps/cloud Hono, Postgres, Drizzle, health, errors, limits, request IDs, test DB, env", "apps/cloud", "apps/cloud test", "done", "All suites pass; .env.example covers S11."],
  [12, "Resend configured", "apps/cloud/.env", "presence check", "done", "RESEND_API_KEY and EMAIL_FROM are set; no value printed."],
  [13, "Accounts, age, guardian approval, birthday job, /me, delete, consents", "apps/cloud/src/routes/auth.ts, guardian.ts, me.ts, jobs/birthday.ts", "apps/cloud test/accounts, guardian, birthday", "partial", "Birthday job exists but is not scheduled; age uses UTC; teen self-escalation is possible."],
  [14, "Device sign-in API", "apps/cloud/src/routes/device.ts", "apps/cloud test/device-auth", "done", "Happy path, expiry, slow_down and revocation pass."],
  [15, "Terminal sign-in, storage, cache, commands, status", "packages/cli/src/pendix-auth, packages/tui/src/context/account.tsx", "packages/cli/test/pendix-auth, tui account tests", "partial", "7-day boundary is off; token file permissions are not checked; cleartext remote URL allowed."],
  [16, "Recorder local JSON Lines records", "packages/recorder", "packages/recorder test", "done", "Records start, prompts, turns, teach Q&A and end."],
  [17, "Redactor and pendix debug redact", "packages/recorder/src/redact.ts, packages/cli/src/commands/handlers/debug/redact-session.ts", "packages/recorder/test/redact, packages/cli/test/debug-redact", "done", "Pattern tests pass."],
  [18, "Grading keys set", "apps/cloud/.env", "presence check", "done", "DEEPSEEK_API_KEY and GOOGLE_GENERATIVE_AI_API_KEY are set."],
  [19, "Upload with consent, queue, server redaction, 2 MB, pendix sessions", "apps/cloud/src/routes/sessions.ts, packages/recorder/src/uploader.ts, packages/cli sessions handler", "apps/cloud test/sessions-upload, recorder uploader", "partial", "No idempotency key, so a retry double-charges; truncated JSONL is dropped."],
  [20, "Teach mode with self and class locks", "packages/core/src/plugin/teach.ts, packages/tui/src/context/teach.tsx, packages/shared/src/teach.ts", "core plugin/teach, shared teach, tui teach-mode", "done", "Locks resolve and unit tests pass."],
  [21, "packages/grader", "packages/grader/src", "packages/grader test", "partial", "Validation failures do not use the fallback model; injection has no programmatic guard."],
  [22, "golden-check script and reports", "scripts/golden-check.ts, golden/reports", "pnpm golden:check", "partial", "Script runs, but credit agreement fails and subscriber tier errors."],
  [23, "Credits ledger, entitlements, fair use, refunds, grant script", "apps/cloud/src/credits.ts, entitlements.ts, scripts/grant-credits.ts", "apps/cloud test/credits-entitlements", "partial", "Refund does not reverse credits; subscription cancellation is coupled to refunds."],
  [24, "Job queue, grading worker, report email, opt-out, terminal notice", "apps/cloud/src/jobs, worker.ts, emails, cli graded-notice", "apps/cloud test/grading-worker, cli graded-notice", "partial", "Worker has no lease/reaper; report email is not retried."],
  [25, "Flutterwave test keys", "apps/cloud/.env", "presence and prefix check", "done", "FLW public and secret keys are set and have the test prefix."],
  [26, "Credit packs, checkout, verified webhooks, redirect, guardian-pays, replay script", "apps/cloud/src/billing, routes/billing.ts, scripts/replay-webhook.ts", "apps/cloud test/billing-credits", "partial", "Webhook path is idempotent, but guardian login UI is missing and refunds keep credits."],
  [27, "Subscriptions, plans, renewals, grace, cancel, upgrade, admin refunds, groups and seats", "apps/cloud/src/billing/subscriptions.ts, routes/billing.ts", "apps/cloud test/billing-subscriptions", "partial", "Cancelled subscriptions renew; upgrade leaves Solo recurring plan; group billing is one-off; grace expiry is not scheduled."],
  [28, "Weekly assessments", "apps/cloud/src/jobs/weekly-assessments.ts, routes/assessments.ts", "apps/cloud test/assessments", "done", "Scheduler, credit charge, late marking and mentor visibility pass."],
  [29, "Web foundation, auth pages, guardian/device approval, /design, accessibility", "apps/web", "apps/web e2e auth-and-a11y", "partial", "Guardian login page is missing; design table fails axe; no unit tests."],
  [30, "Learner pages from S18", "apps/web/src/router.tsx, pages", "apps/web e2e learner-pages", "partial", "Home, sessions, session detail, assessments and billing exist; skill record, messages and mentor pages are missing."],
]

const SPEC_TABLES: Record<string, readonly string[]> = {
  users: ["id", "email", "display_name", "dob", "account_kind", "status", "country", "tz", "role", "created_at"],
  consents: ["id", "user_id", "kind", "version", "granted_at", "revoked_at"],
  guardians: ["id", "guardian_user_id", "email", "teen_user_id", "approved_at"],
  devices: ["id", "user_id", "token_hash", "revoked_at", "created_at"],
  sessions: ["id", "user_id", "source", "project_title", "model", "status", "tier", "graded_at", "created_at"],
  session_records: ["id", "session_id", "redacted_json", "created_at"],
  grades: ["id", "session_id", "prompt_index", "scores", "reasons", "total", "improved_prompt", "confidence", "model_used"],
  corrections: ["id", "grade_id", "reviewer_user_id", "scores", "feedback", "created_at"],
  session_notes: ["id", "session_id", "what_was_built", "learned", "to_work_on", "model_used"],
  understanding_scores: ["id", "session_id", "score", "reason", "model_used"],
  assessments: ["id", "user_id", "status", "total_score", "due_at", "created_at"],
  assessment_answers: ["id", "assessment_id", "question_index", "question_kind", "prompt", "answer", "score", "feedback"],
  credit_ledger: ["id", "user_id", "delta", "reason", "reference_id", "created_at"],
  payments: ["id", "user_id", "tx_ref", "flutterwave_tx_id", "flutterwave_flw_ref", "amount_cents", "currency", "status"],
  billing_plans: ["id", "plan", "period", "currency", "amount_cents", "flutterwave_plan_id"],
  subscriptions: ["id", "user_id", "group_id", "plan", "period", "status", "current_period_end"],
  groups: ["id", "owner_user_id", "name", "grade_visibility", "teach_lock", "created_at"],
  group_members: ["id", "group_id", "user_id", "role", "seat_plan", "joined_at"],
  group_invites: ["id", "group_id", "email", "role", "seat_plan", "expires_at", "accepted_at"],
  mentors: ["id", "user_id", "status", "capacity", "teen_badge", "rating", "stacks", "tz", "payout_details_encrypted"],
  mentor_applications: ["id", "user_id", "status", "id_document_key", "created_at"],
  mentor_tests: ["id", "user_id", "attempt", "exact_match_rate", "passed", "completed_at"],
  matches: ["id", "learner_user_id", "mentor_user_id", "status", "matched_at", "ended_at"],
  reviews: ["id", "match_id", "reviewer_user_id", "learner_user_id", "feedback", "due_at", "submitted_at"],
  messages: ["id", "thread_id", "sender_user_id", "recipient_user_id", "body", "created_at"],
  message_flags: ["id", "sender_user_id", "recipient_user_id", "reason", "resolved_at", "created_at"],
  feedback_files: ["id", "review_id", "uploader_user_id", "storage_key", "content_type", "size_bytes"],
  calls: ["id", "match_id", "requested_by_user_id", "guardian_attending", "status", "scheduled_for"],
  ratings: ["id", "match_id", "learner_user_id", "mentor_user_id", "score", "comment", "created_at"],
  earnings_ledger: ["id", "mentor_user_id", "delta_cents", "reason", "reference_id", "created_at"],
  payouts: ["id", "mentor_user_id", "amount_cents", "currency", "reference", "status", "approved_by_user_id", "paid_at"],
  skill_records: ["id", "user_id", "is_public", "public_slug", "guardian_approved_at", "visible_sections"],
  endorsements: ["id", "skill_record_id", "mentor_user_id", "body", "approved_at", "created_at"],
  jobs: ["id", "kind", "payload", "status", "attempts", "run_at", "created_at"],
  audit_log: ["id", "actor_user_id", "action", "target_type", "target_id", "before", "after", "created_at"],
}

const envExample = read("apps/cloud/.env.example")
  .split(/\r?\n/)
  .filter((line) => /^[A-Z0-9_]+=/.test(line.trim()))
  .map((line) => line.split("=")[0]!.trim())
const envLive = new Set(
  read("apps/cloud/.env")
    .split(/\r?\n/)
    .filter((line) => /^[A-Z0-9_]+=/.test(line.trim()))
    .filter((line) => line.split("=").slice(1).join("=").trim().length > 0)
    .map((line) => line.split("=")[0]!.trim()),
)
const envSource = walk("apps/cloud/src")
  .concat(walk("packages/grader/src"))
  .concat(walk("packages/shared/src"))
  .map((file) => ({ file, text: read(file) }))
const envRead = (name: string) => envSource.some((entry) => entry.text.includes(name))

const schemaText = read("apps/cloud/src/db/schema.ts")
const tableMatches = [...schemaText.matchAll(/export const (\w+) = pgTable\(\s*"(\w+)",\s*\{/g)]
const schemaTables = tableMatches.map((match) => {
  const start = match.index ?? 0
  const open = schemaText.indexOf("{", start)
  let depth = 0
  let end = open
  for (let index = open; index < schemaText.length; index += 1) {
    if (schemaText[index] === "{") depth += 1
    if (schemaText[index] === "}") {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  const body = schemaText.slice(start, end)
  const columns = [...body.matchAll(/^\s{2,4}([a-z_]+):\s/gm)].map((column) => column[1]!)
  return { exportName: match[1]!, table: match[2]!, columns }
})

const routeFiles = walk("apps/cloud/src/routes").filter((file) => file.endsWith(".ts"))
const routes: Array<{ method: string; path: string; file: string; auth: string; rate: string; zod: string }> = []
for (const file of routeFiles) {
  const text = read(file)
  const lines = text.split("\n")
  const routeLines: Array<{ index: number; match: RegExpExecArray }> = []
  for (const [index, line] of lines.entries()) {
    const match = /(?:router|app)\.(get|post|put|patch|delete|all)\(\s*["']([^"']+)["']/.exec(line)
    if (match) routeLines.push({ index, match })
  }
  for (const [position, entry] of routeLines.entries()) {
    const next = routeLines[position + 1]?.index ?? lines.length
    const declaration = lines.slice(entry.index, Math.min(entry.index + 4, next)).join("\n")
    const block = lines.slice(entry.index, next).join("\n")
    const auth = /requireActiveAccount|activeMiddleware/.test(declaration)
      ? "auth + active"
      : /requireAuth|authMiddleware/.test(declaration)
        ? "auth"
        : "public"
    const zod = /Schema\.parse|safeParse/.test(block) ? "yes" : "no"
    routes.push({ method: entry.match[1]!.toUpperCase(), path: entry.match[2]!, file, auth, rate: "global IP only; per-user not resolved", zod })
  }
}
routes.push({ method: "GET", path: "/health", file: "apps/cloud/src/app.ts", auth: "public", rate: "global IP only; per-user not resolved", zod: "no" })

const sections: Array<[string, string, string, string, string]> = [
  ["S1", "Product and surfaces", "apps/cloud, apps/web, packages/cli, packages/tui", "manual inventory", "partial: terminal, cloud and web exist; extension, MCP and hooks are later steps."],
  ["S2", "Brand colours and orange rules", "packages/shared/src/brand.ts, packages/tui/src/theme/pendix.ts, apps/web/src/styles/app.css", "shared brand tests, tui theme tests, AUDIT-28/32", "partial: two orange primaries on Home; email button contrast fails AA."],
  ["S3", "Architecture", "apps/cloud, packages/grader, packages/recorder, docker-compose.dev.yml", "B7 stack", "partial: Docker Compose only starts Postgres; API/worker/web are manual."],
  ["S4", "Accounts and sign-in", "apps/cloud/src/routes/auth.ts, device.ts, packages/cli/src/pendix-auth", "accounts, device, pendix-auth tests; AUDIT-2/3/17/23/24/25", "partial: security and boundary defects."],
  ["S5", "Age", "packages/shared/src/age.ts, apps/cloud/src/jobs/birthday.ts", "shared age tests, birthday test; AUDIT-1/11", "partial: UTC boundary and unscheduled job."],
  ["S6", "Teen accounts sign-up parts", "apps/cloud/src/routes/auth.ts, guardian.ts, billing", "guardian, billing tests; AUDIT-2/5/6/14", "partial: escalation and guardian login gap."],
  ["S7", "Grading rubric and golden rule", "packages/shared/src/rubric.ts, packages/grader", "grader and golden tests; B8", "partial: golden check fails."],
  ["S8", "Plans, prices and entitlements", "packages/shared/src/plans.ts, entitlements.ts, credits.ts", "plans tests, credits-entitlements; AUDIT-5/6/7/9", "partial: refund and renewal defects."],
  ["S9", "Grading models", "packages/shared/src/models.ts, packages/grader/src/models.ts", "models tests; B8", "partial: subscriber model ids error in real calls."],
  ["S10", "Data model", "apps/cloud/src/db/schema.ts, migrations", "migrations test", "done: all 38 S10 tables and required columns exist."],
  ["S11", "Environment variables", "apps/cloud/.env.example, env.ts", "presence check", "done: example covers S11; some optional values are unset."],
  ["S12", "Recording and privacy", "packages/recorder, routes/sessions.ts", "recorder, redact, sessions-upload; AUDIT-4/12", "partial: idempotency and truncated-file loss."],
  ["S13", "Teach mode", "packages/shared/src/teach.ts, packages/core/src/plugin/teach.ts, tui context", "shared, core, tui teach tests", "done: locks and toggle covered."],
  ["S14", "Emails", "apps/cloud/src/mailer.ts, emails", "grading-worker, birthday, assessments", "partial: no retry for report email; contrast issue."],
  ["S15", "Payments", "apps/cloud/src/billing, routes/billing.ts", "billing-credits, billing-subscriptions; B8", "partial: cancellation, upgrade, group recurrence and grace scheduling defects."],
  ["S16 billing", "Group billing and seats", "apps/cloud/src/billing/subscriptions.ts, routes/billing.ts", "billing-subscriptions; AUDIT-18", "partial: group monthly is one-off; seat removal only records pending."],
  ["S17", "Assessments", "jobs/weekly-assessments.ts, routes/assessments.ts", "assessments; C13", "done: scheduler, credit charge, late marking and visibility pass."],
  ["S18 learner", "Learner pages", "apps/web/src/pages, router.tsx", "web e2e; AUDIT-15/36", "partial: skill record, messages and mentor pages missing; design a11y issue."],
]

const lines: string[] = []
const add = (line = "") => lines.push(line)
add(`# AUDIT-INVENTORY`)
add()
add(`Generated by \`audit/scripts/inventory.ts\` on ${new Date().toISOString()}.`)
add()
add(`- Audited commit: \`${HEAD}\``)
add(`- Upstream merge base: \`${BASE}\``)
add(`- Working tree at audit time: ${status ? "dirty" : "clean"}`)
if (status) {
  add()
  add("Uncommitted working-tree changes at inventory time. The audit did not edit the four product files or the new session-end.ts; the package.json change is the audit test:audit script line:")
  add("```")
  add(status)
  add("```")
}
add()
add("## A1. Step checklist (3 to 30)")
add()
add("| Step | Scope | Implementation | Tests | Status | Reason |")
add("| --- | --- | --- | --- | --- | --- |")
for (const [step, scope, implementation, tests, state, reason] of STEPS) {
  add(`| ${step} | ${scope} | ${implementation} | ${tests} | ${state} | ${reason} |`)
}
add()
add("## A2. Files Pendix added or changed")
add()
add(`\`git diff --name-status ${BASE}..HEAD\` reports ${changed.length} files. ${owned.length} are Pendix-owned; ${mechanical.length} are engine files changed by the fork, mostly mechanical \`@opencode\` to \`@pendix\` and \`opencode\` to \`pendix\` renames.`)
add()
add("### A2a. Pendix-owned files and fresh package coverage")
add()
add("Coverage is from a fresh Vitest v8 run per package on 2026-11-29. `n/a` means the file is not executed by a unit suite (web Playwright is separate) or it is a config/docs file.")
add()
add("| File | Status | + | - | Statements | Branches | Functions | Lines |")
add("| --- | --- | --- | --- | --- | --- | --- | --- |")
for (const entry of owned.sort((a, b) => a.file.localeCompare(b.file))) {
  const stats = numstat.get(entry.file) ?? { added: 0, removed: 0 }
  const cov = coverage[entry.file]
  add(
    `| \`${entry.file}\` | ${entry.status} | ${stats.added} | ${stats.removed} | ${cov ? `${cov.statements}%` : "n/a"} | ${cov ? `${cov.branches}%` : "n/a"} | ${cov ? `${cov.functions}%` : "n/a"} | ${cov ? `${cov.lines}%` : "n/a"} |`,
  )
}
add()
const dirtyEntries = status.split("\n").filter(Boolean).map((line) => ({ code: line.slice(0, 2).trim(), file: line.slice(3).trim() })).filter((entry) => entry.file !== "AUDIT-INVENTORY.md" && !entry.file.startsWith("AUDIT-REPORT") && !entry.file.startsWith("audit/"))
add("### A2a-dirty. Uncommitted working-tree files observed at audit time")
add()
add("These are the uncommitted files measured by the gates. The audit did not edit them; package.json carries only the new test:audit line.")
add()
add("| File | Status | Lines | Statements | Branches | Functions | Lines coverage |")
add("| --- | --- | --- | --- | --- | --- | --- |")
for (const entry of dirtyEntries) {
  const full = path.join(ROOT, entry.file)
  const lineCount = existsSync(full) && statSync(full).isFile() ? readFileSync(full, "utf8").split("\n").length : 0
  const cov = coverage[entry.file]
  add(`| \`${entry.file}\` | ${entry.code} | ${lineCount} | ${cov ? `${cov.statements}%` : "n/a"} | ${cov ? `${cov.branches}%` : "n/a"} | ${cov ? `${cov.functions}%` : "n/a"} | ${cov ? `${cov.lines}%` : "n/a"} |`)
}
add()
add("### A2b. Every changed or added path")
add()
add("```text")
for (const entry of changed) add(`${entry.status}\t${entry.file}`)
add("```")
add()
add("## A3. Engine files changed from upstream")
add()
add(
  `The fork touches ${changed.filter((entry) => !owned.includes(entry)).length} engine paths. ${nonmechanical.length} engine files differ from upstream after normalising the \`@pendix\`/\`opendcode\` and \`pendix\`/\`opencode\` brand rename. These are the substantive engine changes:`,
)
add()
add("| File | + | - | New | Why / flag |")
add("| --- | --- | --- | --- | --- |")
for (const entry of nonmechanical.sort((a, b) => b.added + b.removed - (a.added + a.removed))) {
  const rewrite = entry.added + entry.removed > 100 ? "Large change, review as a rewrite" : "Small hook or brand change"
  add(`| \`${entry.file}\` | ${entry.added} | ${entry.removed} | ${entry.new ? "yes" : "no"} | ${rewrite} |`)
}
add()
add("All other engine files differ only by package scope, config directory, binary name or user-visible brand rename. `git diff --name-only` is in A2b.")
add()
add("## A4. API routes")
add()
add("| Method | Path | File | Auth | Rate limit | Zod |")
add("| --- | --- | --- | --- | --- | --- |")
for (const route of routes.sort((a, b) => a.path.localeCompare(b.path))) {
  add(`| ${route.method} | \`${route.path}\` | \`${route.file}\` | ${route.auth} | ${route.rate} | ${route.zod} |`)
}
add()
add("All routes are under the global in-memory IP rate limiter. The per-user limiter is only active when a caller supplies `resolveUserId`; production does not. See AUDIT-21.")
add()
add("## A5. Database tables against SPEC S10")
add()
add("| Table | Columns found | SPEC columns present | Extra columns |")
add("| --- | --- | --- | --- |")
for (const expected of Object.entries(SPEC_TABLES)) {
  const found = schemaTables.find((table) => table.table === expected[0])
  const columns = found?.columns ?? []
  const missing = expected[1].filter((column) => !columns.includes(column))
  const extra = columns.filter((column) => !expected[1].includes(column))
  add(
    `| \`${expected[0]}\` | ${columns.join(", ") || "MISSING TABLE"} | ${missing.length === 0 ? "yes" : `no (${missing.join(", ")})`} | ${extra.join(", ") || "-"} |`,
  )
}
add()
add("## A6. S11 environment variables")
add()
add("| Variable | In .env.example | Read by code | Set in apps/cloud/.env |")
add("| --- | --- | --- | --- |")
const S11 = [
  "DATABASE_URL","TEST_DATABASE_URL","NODE_ENV","API_URL","WEB_URL","AUTH_SECRET","GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET","RESEND_API_KEY","EMAIL_FROM","FLW_PUBLIC_KEY","FLW_SECRET_KEY","FLW_ENCRYPTION_KEY","FLW_WEBHOOK_HASH","GOOGLE_GENERATIVE_AI_API_KEY","DEEPSEEK_API_KEY","PENDIX_GRADER_CREDIT_PRIMARY","PENDIX_GRADER_CREDIT_FALLBACK","PENDIX_GRADER_SUBSCRIBER_PRIMARY","PENDIX_GRADER_SUBSCRIBER_FALLBACK","STORAGE_ENDPOINT","STORAGE_BUCKET","STORAGE_ACCESS_KEY","STORAGE_SECRET_KEY","PAYOUT_ENCRYPTION_KEY","SENTRY_DSN_API","SENTRY_DSN_WEB","RATE_LIMIT_IP_MAX","RATE_LIMIT_IP_WINDOW_MS","RATE_LIMIT_USER_MAX","RATE_LIMIT_USER_WINDOW_MS","NGN_PRICES_JSON",
]
for (const name of S11) add(`| ${name} | ${envExample.includes(name) ? "yes" : "no"} | ${envRead(name) ? "yes" : "no"} | ${envLive.has(name) ? "yes" : "no"} |`)
add()
add("No values are printed.")
add()
add("## A7. Values that should come from @pendix/shared")
add()
add("| Value | Found outside shared | File |")
add("| --- | --- | --- |")
add("| Fair use cap `100` | Hard-coded fallback (`profile?.fair_use_remaining ?? 100`) and copy | `apps/web/src/pages/HomePage.tsx`, `apps/web/src/pages/BillingPage.tsx`, `apps/web/src/pages/AssessmentsPage.tsx` |")
add("| Consent versions `2026-01` | Repeated in server routes and web forms | `apps/cloud/src/routes/auth.ts`, `guardian.ts`, `sessions.ts`, `me.ts`, `apps/web/src/pages/SignUpPage.tsx`, `SettingsPage.tsx` |")
add("| Theme neutrals and orange scale | Hard-coded hex values in the Pendix theme | `packages/tui/src/theme/pendix.ts` |")
add("| Assessment/credit copy | `2 credits` repeated in web copy | `apps/web/src/pages/DesignPage.tsx`, `AssessmentDetailPage.tsx` |")
add("| Repository and install URLs | Upstream GitHub/npm URLs remain | `package.json`, `packages/cli/package.json`, translated READMEs |")
add()
add("## A8. SPEC sections due by Step 30")
add()
add("| Section | Rule area | Code | Proof | Status |")
add("| --- | --- | --- | --- | --- |")
for (const section of sections) add(`| ${section[0]} | ${section[1]} | ${section[2]} | ${section[3]} | ${section[4]} |`)
add()
add("## A9. Unused code, dependencies and duplication")
add()
add("### knip")
add()
for (const [section, items] of Object.entries(quality.knip as Record<string, string[]>)) {
  add(`**${section}**`)
  add()
  for (const item of items) add(`- ${item}`)
  add()
}
add("### jscpd (10+ line blocks)")
add()
add(`- Sources: ${quality.jscpd.total.sources}; lines: ${quality.jscpd.total.lines}; clones: ${quality.jscpd.total.clones}; duplicated lines: ${quality.jscpd.total.duplicatedLines} (${quality.jscpd.total.percentage}%).`)
add()
add("| Lines | First | Second |")
add("| --- | --- | --- |")
for (const clone of quality.jscpd.clones) add(`| ${clone.lines} | ${clone.first} | ${clone.second} |`)
add()
add("### Circular imports")
add()
add("madge reports: **No circular dependency found** across the five Pendix source roots. Modules importing more than 8 others:")
add()
add("| Imports | File |")
add("| --- | --- |")
for (const item of imports) add(`| ${item.count} | \`${item.file}\` |`)
add()
add("### Function size and branching")
add()
add("Functions over 80 lines or over 15 decision points (TypeScript AST heuristic):")
add()
add("| Lines | Branches | Function | File |")
add("| --- | --- | --- | --- |")
for (const item of complexity) add(`| ${item.length} | ${item.branches} | ${item.name} | \`${item.file}:${item.line}\` |`)
add()
add("### TODO, console.log, any and assertions")
add()
add(`- TODO/FIXME: ${scan.todos.length}`)
add(`- console.log: ${scan.consoleLog.length}`)
add(`- explicit \`any\`: ${scan.any.length}`)
add(`- non-null assertions: ${scan.nonNull.length}`)
add(`- type assertions: ${scan.typeAssertions.length}`)
add()
add("Full locations are in `audit/scripts/quality-scan.json`.")
add()
for (const [label, items] of [
  ["TODO/FIXME", scan.todos],
  ["console.log", scan.consoleLog],
  ["non-null assertions", scan.nonNull],
  ["type assertions", scan.typeAssertions],
  ["orange uses", scan.orange],
  ["em/en dashes", scan.dashes],
] as const) {
  add(`#### ${label}`)
  add()
  if (items.length === 0) {
    add("None.")
    add()
    continue
  }
  add("| File | Line | Text |")
  add("| --- | --- | --- |")
  for (const item of items) add(`| \`${item.file}\` | ${item.line} | ${String(item.text ?? "").replaceAll("|", "\\|").slice(0, 140)} |`)
  add()
}

writeFileSync(path.join(ROOT, "AUDIT-INVENTORY.md"), `${lines.join("\n")}\n`)
console.log(`wrote AUDIT-INVENTORY.md (${lines.length} lines)`)
