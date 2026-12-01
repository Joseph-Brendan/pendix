import {
  MENTOR_MISSED_REVIEW_DEDUCTION_CENTS,
  MENTOR_MONTHLY_EARNING_CENTS,
  mentorCountryByCode,
} from "@pendix/shared/mentors"
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm"
import type { Logger } from "pino"
import { writeAuditLog } from "./audit.js"
import type { FlutterwaveClient } from "./billing/flutterwave.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import { AppError } from "./errors.js"
import { buildPayoutFailedEmail, type Mailer } from "./mailer.js"
import {
  decryptPayoutDetails,
  encryptPayoutDetails,
  maskedPayoutDetails,
  maskAccountNumber,
  type PayoutDetails,
} from "./payout-encryption.js"

const DAY_MS = 24 * 60 * 60 * 1000
const RESERVED_PAYOUT_STATUSES = ["pending", "approved", "processing", "paid"]
const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

export interface MentorPayoutDeps {
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly mailer?: Mailer
  readonly payoutEncryptionKey: string
  readonly webUrl: string
  readonly now?: () => number
  readonly logger?: Logger
}

export interface PeriodBounds {
  readonly periodKey: string
  readonly start: Date
  readonly end: Date
  readonly days: number
}

export function periodBounds(periodKey: string): PeriodBounds {
  if (!PERIOD_PATTERN.test(periodKey)) {
    throw new AppError(400, "INVALID_PERIOD", "Use a month in YYYY-MM format.")
  }
  const [yearPart, monthPart] = periodKey.split("-")
  const year = Number(yearPart)
  const month = Number(monthPart)
  const start = new Date(Date.UTC(year, month - 1, 1))
  const end = new Date(Date.UTC(year, month, 1))
  return {
    periodKey,
    start,
    end,
    days: Math.round((end.getTime() - start.getTime()) / DAY_MS),
  }
}

export function previousMonthKey(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString()
    .slice(0, 7)
}

export function currentMonthKey(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString()
    .slice(0, 7)
}

export function matchOverlapDays(
  match: { readonly matched_at: Date; readonly ended_at: Date | null },
  bounds: PeriodBounds,
): number {
  const start = match.matched_at > bounds.start ? match.matched_at : bounds.start
  const end = match.ended_at && match.ended_at < bounds.end ? match.ended_at : bounds.end
  if (start >= end) return 0
  const days = Math.ceil((end.getTime() - start.getTime()) / DAY_MS)
  return Math.max(1, Math.min(days, bounds.days))
}

export function proratedEarningCents(daysMatched: number, daysInMonth: number): number {
  if (!Number.isInteger(daysMatched) || !Number.isInteger(daysInMonth) || daysInMonth <= 0) return 0
  if (daysMatched <= 0) return 0
  return Math.floor((MENTOR_MONTHLY_EARNING_CENTS * daysMatched) / daysInMonth)
}

export async function generateMonthlyMentorEarnings(deps: {
  readonly db: CloudDatabase
  readonly periodKey: string
  readonly now?: () => number
}): Promise<{ readonly earnings: number; readonly deductions: number }> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const bounds = periodBounds(deps.periodKey)
  const matches = await deps.db
    .select()
    .from(schema.matches)
    .where(
      and(
        lt(schema.matches.matched_at, bounds.end),
        or(isNull(schema.matches.ended_at), gt(schema.matches.ended_at, bounds.start)),
        isNull(schema.matches.refund_flagged_at),
      ),
    )
  if (matches.length === 0) return { earnings: 0, deductions: 0 }

  const matchIds = matches.map((match) => match.id)
  const missedReviews = await deps.db
    .select()
    .from(schema.reviews)
    .where(
      and(
        inArray(schema.reviews.match_id, matchIds),
        eq(schema.reviews.status, "missed"),
        gte(schema.reviews.due_at, bounds.start),
        lt(schema.reviews.due_at, bounds.end),
      ),
    )
  const missedByMatch = new Map<string, (typeof schema.reviews.$inferSelect)[]>()
  for (const review of missedReviews) {
    const list = missedByMatch.get(review.match_id) ?? []
    list.push(review)
    missedByMatch.set(review.match_id, list)
  }

  let earnings = 0
  let deductions = 0
  for (const match of matches) {
    const days = matchOverlapDays(match, bounds)
    if (days === 0) continue
    const amount = proratedEarningCents(days, bounds.days)
    if (amount > 0) {
      const inserted = await deps.db
        .insert(schema.earningsLedger)
        .values({
          mentor_user_id: match.mentor_user_id,
          match_id: match.id,
          period_key: deps.periodKey,
          delta_cents: amount,
          reason: "monthly_earning",
          reference_id: match.id,
          created_at: nowDate,
        })
        .onConflictDoNothing()
        .returning({ id: schema.earningsLedger.id })
      earnings += inserted.length
    }
    for (const review of missedByMatch.get(match.id) ?? []) {
      const inserted = await deps.db
        .insert(schema.earningsLedger)
        .values({
          mentor_user_id: match.mentor_user_id,
          match_id: match.id,
          period_key: deps.periodKey,
          delta_cents: -MENTOR_MISSED_REVIEW_DEDUCTION_CENTS,
          reason: "missed_review",
          reference_id: review.id,
          created_at: nowDate,
        })
        .onConflictDoNothing()
        .returning({ id: schema.earningsLedger.id })
      deductions += inserted.length
    }
  }
  return { earnings, deductions }
}

export async function mentorEarningsSummary(
  db: CloudDatabase,
  mentorUserId: string,
  periodKey: string,
): Promise<{
  readonly period_key: string
  readonly gross_cents: number
  readonly deductions_cents: number
  readonly net_cents: number
  readonly entries: readonly (typeof schema.earningsLedger.$inferSelect)[]
}> {
  periodBounds(periodKey)
  const entries = await db
    .select()
    .from(schema.earningsLedger)
    .where(
      and(
        eq(schema.earningsLedger.mentor_user_id, mentorUserId),
        eq(schema.earningsLedger.period_key, periodKey),
      ),
    )
    .orderBy(desc(schema.earningsLedger.created_at))
  const gross = entries
    .filter((entry) => entry.reason === "monthly_earning")
    .reduce((sum, entry) => sum + Math.max(0, entry.delta_cents), 0)
  const deductions = entries
    .filter((entry) => entry.reason === "missed_review")
    .reduce((sum, entry) => sum + Math.abs(Math.min(0, entry.delta_cents)), 0)
  const net = entries.reduce((sum, entry) => sum + entry.delta_cents, 0)
  return {
    period_key: periodKey,
    gross_cents: gross,
    deductions_cents: deductions,
    net_cents: net,
    entries,
  }
}

async function unpaidBeforePeriod(
  db: CloudDatabase,
  mentorUserId: string,
  periodKey: string,
): Promise<number> {
  const [ledger] = await db
    .select({ total: sql<number>`coalesce(sum(${schema.earningsLedger.delta_cents}), 0)::int` })
    .from(schema.earningsLedger)
    .where(
      and(
        eq(schema.earningsLedger.mentor_user_id, mentorUserId),
        lt(schema.earningsLedger.period_key, periodKey),
      ),
    )
  const [reserved] = await db
    .select({ total: sql<number>`coalesce(sum(${schema.payouts.amount_cents}), 0)::int` })
    .from(schema.payouts)
    .where(
      and(
        eq(schema.payouts.mentor_user_id, mentorUserId),
        lt(schema.payouts.period_key, periodKey),
        inArray(schema.payouts.status, RESERVED_PAYOUT_STATUSES),
      ),
    )
  return Number(ledger?.total ?? 0) - Number(reserved?.total ?? 0)
}

export async function preparePayoutRun(deps: {
  readonly db: CloudDatabase
  readonly periodKey: string
  readonly payoutEncryptionKey: string
  readonly now?: () => number
  readonly logger?: Logger
}): Promise<{
  readonly run: typeof schema.payoutRuns.$inferSelect
  readonly payouts: readonly (typeof schema.payouts.$inferSelect)[]
}> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  periodBounds(deps.periodKey)
  if (!deps.payoutEncryptionKey.trim()) {
    throw new AppError(500, "PAYOUT_ENCRYPTION_NOT_CONFIGURED", "Payout encryption is not configured.")
  }
  const [existingRun] = await deps.db
    .select()
    .from(schema.payoutRuns)
    .where(eq(schema.payoutRuns.period_key, deps.periodKey))
  if (existingRun) {
    return {
      run: existingRun,
      payouts: await deps.db
        .select()
        .from(schema.payouts)
        .where(eq(schema.payouts.run_id, existingRun.id))
        .orderBy(schema.payouts.mentor_user_id),
    }
  }

  const mentors = await deps.db
    .select({ mentor: schema.mentors, user: schema.users })
    .from(schema.mentors)
    .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
    .where(
      and(
        inArray(schema.mentors.status, ["probation", "active"]),
        isNotNull(schema.mentors.payout_details_encrypted),
      ),
    )

  const candidates: Array<{
    readonly mentorUserId: string
    readonly summary: Awaited<ReturnType<typeof mentorEarningsSummary>>
    readonly rollover: number
    readonly amount: number
    readonly details: PayoutDetails
    readonly encrypted: string
  }> = []
  for (const row of mentors) {
    const summary = await mentorEarningsSummary(deps.db, row.user.id, deps.periodKey)
    const rollover = await unpaidBeforePeriod(deps.db, row.user.id, deps.periodKey)
    const amount = summary.gross_cents + rollover - summary.deductions_cents
    if (amount <= 0) continue
    let details: PayoutDetails
    try {
      details = decryptPayoutDetails(row.mentor.payout_details_encrypted!, deps.payoutEncryptionKey)
    } catch (error) {
      deps.logger?.warn({ err: error, mentorUserId: row.user.id }, "payout details could not be decrypted")
      continue
    }
    candidates.push({
      mentorUserId: row.user.id,
      summary,
      rollover,
      amount,
      details,
      encrypted: row.mentor.payout_details_encrypted!,
    })
  }

  const result = await deps.db.transaction(async (tx) => {
    const [run] = await tx
      .insert(schema.payoutRuns)
      .values({
        period_key: deps.periodKey,
        status: "prepared",
        prepared_at: nowDate,
        created_at: nowDate,
      })
      .onConflictDoNothing()
      .returning()
    if (!run) return null
    const createdPayouts: (typeof schema.payouts.$inferSelect)[] = []
    for (const candidate of candidates) {
      const [payout] = await tx
        .insert(schema.payouts)
        .values({
          run_id: run.id,
          mentor_user_id: candidate.mentorUserId,
          period_key: deps.periodKey,
          gross_cents: candidate.summary.gross_cents,
          deductions_cents: candidate.summary.deductions_cents,
          rollover_cents: candidate.rollover,
          amount_cents: candidate.amount,
          currency: candidate.details.currency,
          reference: `payout-${deps.periodKey}-${candidate.mentorUserId}`,
          status: "pending",
          account_name: candidate.details.account_name,
          bank_name: candidate.details.bank_name,
          bank_code: candidate.details.bank_code,
          bank_country: candidate.details.country,
          account_number_masked: maskAccountNumber(candidate.details.account_number),
          payout_details_encrypted: candidate.encrypted,
          created_at: nowDate,
        })
        .returning()
      if (payout) createdPayouts.push(payout)
    }
    return { run, payouts: createdPayouts }
  })
  if (result) return result

  const [fallback] = await deps.db
    .select()
    .from(schema.payoutRuns)
    .where(eq(schema.payoutRuns.period_key, deps.periodKey))
  return {
    run: fallback!,
    payouts: await deps.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.run_id, fallback!.id))
      .orderBy(schema.payouts.mentor_user_id),
  }
}

async function mentorContact(db: CloudDatabase, mentorUserId: string) {
  const [row] = await db
    .select({ email: schema.users.email, display_name: schema.users.display_name })
    .from(schema.users)
    .where(eq(schema.users.id, mentorUserId))
  return row ?? null
}

async function notifyPayoutFailed(
  deps: {
    readonly db: CloudDatabase
    readonly mailer?: Mailer
    readonly webUrl: string
  },
  payout: typeof schema.payouts.$inferSelect,
  reason: string,
) {
  if (!deps.mailer) return
  const contact = await mentorContact(deps.db, payout.mentor_user_id)
  if (!contact) return
  await deps.mailer.send(
    buildPayoutFailedEmail({
      to: contact.email,
      displayName: contact.display_name,
      periodKey: payout.period_key,
      reason,
      earningsUrl: `${deps.webUrl.replace(/\/$/, "")}/earnings`,
    }),
  )
}

export async function sendApprovedPayoutRun(deps: MentorPayoutDeps & {
  readonly runId: string
}): Promise<{
  readonly run: typeof schema.payoutRuns.$inferSelect
  readonly payouts: readonly (typeof schema.payouts.$inferSelect)[]
  readonly sent: number
}> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  if (!deps.payoutEncryptionKey.trim()) {
    throw new AppError(500, "PAYOUT_ENCRYPTION_NOT_CONFIGURED", "Payout encryption is not configured.")
  }
  const [run] = await deps.db
    .select()
    .from(schema.payoutRuns)
    .where(eq(schema.payoutRuns.id, deps.runId))
  if (!run) {
    throw new AppError(404, "PAYOUT_RUN_NOT_FOUND", "Payout run not found.")
  }
  if (run.status !== "approved") {
    throw new AppError(409, "PAYOUT_NOT_APPROVED", "Approve the payout run before sending.")
  }
  const payouts = await deps.db
    .select()
    .from(schema.payouts)
    .where(eq(schema.payouts.run_id, run.id))
    .orderBy(schema.payouts.mentor_user_id)
  let sent = 0
  for (const payout of payouts) {
    if (payout.status !== "pending" && payout.status !== "approved") continue
    await deps.db
      .update(schema.payouts)
      .set({
        status: "processing",
        approved_by_user_id: run.approved_by_user_id,
        approved_at: run.approved_at ?? nowDate,
        failure_reason: null,
      })
      .where(eq(schema.payouts.id, payout.id))
    try {
      const details = decryptPayoutDetails(payout.payout_details_encrypted, deps.payoutEncryptionKey)
      const transfer = await deps.flutterwave.createTransfer({
        account_bank: details.bank_code,
        account_number: details.account_number,
        amount_cents: payout.amount_cents,
        currency: payout.currency,
        narration: `Pendix mentor payout ${payout.period_key}`,
        reference: payout.reference,
        beneficiary_name: details.account_name,
      })
      await deps.db
        .update(schema.payouts)
        .set({
          status: "processing",
          transfer_id: transfer.id,
          failure_reason: null,
        })
        .where(eq(schema.payouts.id, payout.id))
      sent += 1
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Transfer failed"
      await deps.db
        .update(schema.payouts)
        .set({
          status: "failed",
          failure_reason: reason.slice(0, 500),
        })
        .where(eq(schema.payouts.id, payout.id))
      await notifyPayoutFailed(deps, payout, reason)
    }
  }
  const [updatedRun] = await deps.db
    .update(schema.payoutRuns)
    .set({ sent_at: nowDate })
    .where(eq(schema.payoutRuns.id, run.id))
    .returning()
  return {
    run: updatedRun ?? run,
    payouts: await deps.db
      .select()
      .from(schema.payouts)
      .where(eq(schema.payouts.run_id, run.id))
      .orderBy(schema.payouts.mentor_user_id),
    sent,
  }
}

export async function approvePayoutRun(deps: MentorPayoutDeps & {
  readonly runId: string
  readonly adminUserId: string
}): Promise<{
  readonly run: typeof schema.payoutRuns.$inferSelect
  readonly payouts: readonly (typeof schema.payouts.$inferSelect)[]
  readonly sent: number
}> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const [run] = await deps.db
    .select()
    .from(schema.payoutRuns)
    .where(eq(schema.payoutRuns.id, deps.runId))
  if (!run) {
    throw new AppError(404, "PAYOUT_RUN_NOT_FOUND", "Payout run not found.")
  }
  if (run.status === "prepared") {
    await deps.db
      .update(schema.payoutRuns)
      .set({
        status: "approved",
        approved_by_user_id: deps.adminUserId,
        approved_at: nowDate,
      })
      .where(eq(schema.payoutRuns.id, run.id))
    await writeAuditLog(deps.db, {
      actorUserId: deps.adminUserId,
      action: "payout.run_approve",
      targetType: "payout_run",
      targetId: run.id,
      before: { status: "prepared" },
      after: { status: "approved", period_key: run.period_key },
      createdAt: nowDate,
    })
  } else if (run.status !== "approved") {
    throw new AppError(409, "PAYOUT_RUN_NOT_APPROVABLE", "This payout run cannot be approved.")
  }
  return sendApprovedPayoutRun(deps)
}

export async function settleTransferWebhook(deps: {
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly mailer?: Mailer
  readonly webUrl: string
  readonly transferId: string
  readonly now?: () => number
}): Promise<{
  readonly status: "paid" | "failed" | "processing" | "ignored" | "mismatch"
  readonly payoutId?: string
}> {
  const nowDate = new Date(deps.now?.() ?? Date.now())
  const transfer = await deps.flutterwave.getTransfer(deps.transferId)
  const [payout] = await deps.db
    .select()
    .from(schema.payouts)
    .where(
      or(
        eq(schema.payouts.reference, transfer.reference),
        eq(schema.payouts.transfer_id, transfer.id),
      ),
    )
  if (!payout) return { status: "ignored" }
  if (transfer.amount_cents !== payout.amount_cents || transfer.currency !== payout.currency) {
    await deps.db
      .insert(schema.adminFlags)
      .values({
        type: "payout_mismatch",
        target_type: "payout",
        target_id: payout.id,
        reason: "transfer_verification_mismatch",
        details: {
          expected_amount_cents: payout.amount_cents,
          expected_currency: payout.currency,
          transfer_amount_cents: transfer.amount_cents,
          transfer_currency: transfer.currency,
          transfer_id: transfer.id,
        },
        created_at: nowDate,
      })
      .onConflictDoNothing()
    return { status: "mismatch", payoutId: payout.id }
  }

  const status = transfer.status.toUpperCase()
  if (payout.status === "paid" && status !== "SUCCESSFUL" && status !== "SUCCESS") {
    return { status: "paid", payoutId: payout.id }
  }
  if (status === "SUCCESSFUL" || status === "SUCCESS") {
    if (payout.status !== "paid") {
      await deps.db
        .update(schema.payouts)
        .set({
          status: "paid",
          transfer_id: transfer.id,
          paid_at: nowDate,
          failure_reason: null,
        })
        .where(eq(schema.payouts.id, payout.id))
      await writeAuditLog(deps.db, {
        action: "mentor.payout_paid",
        targetType: "payout",
        targetId: payout.id,
        before: { status: payout.status },
        after: { status: "paid", transfer_id: transfer.id },
        createdAt: nowDate,
      })
    }
    return { status: "paid", payoutId: payout.id }
  }
  if (status === "FAILED") {
    if (payout.status !== "failed") {
      const reason = transfer.complete_message || "Transfer failed"
      await deps.db
        .update(schema.payouts)
        .set({
          status: "failed",
          transfer_id: transfer.id,
          failure_reason: reason.slice(0, 500),
        })
        .where(eq(schema.payouts.id, payout.id))
      await writeAuditLog(deps.db, {
        action: "mentor.payout_failed",
        targetType: "payout",
        targetId: payout.id,
        before: { status: payout.status },
        after: { status: "failed", reason },
        createdAt: nowDate,
      })
      await notifyPayoutFailed(
        { db: deps.db, mailer: deps.mailer, webUrl: deps.webUrl },
        payout,
        reason,
      )
    }
    return { status: "failed", payoutId: payout.id }
  }
  if (status === "NEW" || status === "PENDING" || status === "PROCESSING") {
    if (payout.status === "paid" || payout.status === "failed") {
      return { status: payout.status === "paid" ? "paid" : "failed", payoutId: payout.id }
    }
    await deps.db
      .update(schema.payouts)
      .set({ status: "processing", transfer_id: transfer.id })
      .where(eq(schema.payouts.id, payout.id))
    return { status: "processing", payoutId: payout.id }
  }
  return { status: "ignored", payoutId: payout.id }
}

export async function listMentorPayoutBanks(
  deps: { readonly flutterwave: FlutterwaveClient },
  country: string,
) {
  const mentorCountry = mentorCountryByCode(country)
  if (!mentorCountry) {
    throw new AppError(400, "PAYOUT_COUNTRY_NOT_SUPPORTED", "Flutterwave cannot pay mentors in that country.")
  }
  return deps.flutterwave.listBanks(mentorCountry.code)
}

export async function saveMentorPayoutDetails(
  deps: {
    readonly db: CloudDatabase
    readonly flutterwave: FlutterwaveClient
    readonly payoutEncryptionKey: string
    readonly now?: () => number
  },
  input: {
    readonly mentorUserId: string
    readonly country: string
    readonly bankCode: string
    readonly accountNumber: string
  },
) {
  const country = mentorCountryByCode(input.country)
  if (!country) {
    throw new AppError(400, "PAYOUT_COUNTRY_NOT_SUPPORTED", "Flutterwave cannot pay mentors in that country.")
  }
  const accountNumber = input.accountNumber.replace(/\s+/g, "").trim()
  if (!/^[A-Za-z0-9]{4,34}$/.test(accountNumber)) {
    throw new AppError(400, "INVALID_ACCOUNT_NUMBER", "Enter a valid bank account number.")
  }
  const banks = await deps.flutterwave.listBanks(country.code)
  const bank = banks.find((item) => item.code === input.bankCode)
  if (!bank) {
    throw new AppError(400, "BANK_NOT_FOUND", "Choose a bank from the list.")
  }
  const [mentorRow] = await deps.db
    .select({ mentor: schema.mentors, user: schema.users, application: schema.mentorApplications })
    .from(schema.mentors)
    .innerJoin(schema.users, eq(schema.mentors.user_id, schema.users.id))
    .leftJoin(schema.mentorApplications, eq(schema.mentorApplications.user_id, schema.users.id))
    .where(eq(schema.mentors.user_id, input.mentorUserId))
  if (!mentorRow) {
    throw new AppError(404, "MENTOR_NOT_FOUND", "Mentor not found.")
  }
  let accountName: string
  let resolved = false
  if (country.code === "NG") {
    try {
      const resolvedAccount = await deps.flutterwave.resolveAccount({
        account_number: accountNumber,
        account_bank: bank.code,
      })
      accountName = resolvedAccount.account_name
      resolved = true
    } catch {
      throw new AppError(
        400,
        "ACCOUNT_RESOLUTION_FAILED",
        "We could not confirm that account name. Check the bank and account number.",
      )
    }
  } else {
    accountName = mentorRow.application?.legal_name || mentorRow.user.display_name
  }
  let encrypted: string
  try {
    encrypted = encryptPayoutDetails(
      {
        country: country.code,
        currency: country.currency,
        bank_code: bank.code,
        bank_name: bank.name,
        account_number: accountNumber,
        account_name: accountName,
        resolved,
      },
      deps.payoutEncryptionKey,
    )
  } catch {
    throw new AppError(500, "PAYOUT_ENCRYPTION_NOT_CONFIGURED", "Payout encryption is not configured.")
  }
  await deps.db
    .update(schema.mentors)
    .set({ payout_details_encrypted: encrypted })
    .where(eq(schema.mentors.user_id, input.mentorUserId))
  return maskedPayoutDetails(decryptPayoutDetails(encrypted, deps.payoutEncryptionKey))
}

export async function getMentorPayoutDetails(deps: {
  readonly db: CloudDatabase
  readonly mentorUserId: string
  readonly payoutEncryptionKey: string
}) {
  const [row] = await deps.db
    .select({ payout_details_encrypted: schema.mentors.payout_details_encrypted })
    .from(schema.mentors)
    .where(eq(schema.mentors.user_id, deps.mentorUserId))
  if (!row?.payout_details_encrypted) return null
  try {
    return maskedPayoutDetails(
      decryptPayoutDetails(row.payout_details_encrypted, deps.payoutEncryptionKey),
    )
  } catch {
    throw new AppError(500, "PAYOUT_DETAILS_INVALID", "Payout details could not be read.")
  }
}

async function estimateOpenMonth(
  db: CloudDatabase,
  mentorUserId: string,
  nowDate: Date,
): Promise<{ readonly gross_cents: number; readonly deductions_cents: number; readonly net_cents: number }> {
  const bounds = periodBounds(currentMonthKey(nowDate))
  const end = nowDate < bounds.end ? nowDate : bounds.end
  const matches = await db
    .select()
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.mentor_user_id, mentorUserId),
        lt(schema.matches.matched_at, end),
        or(isNull(schema.matches.ended_at), gt(schema.matches.ended_at, bounds.start)),
        isNull(schema.matches.refund_flagged_at),
      ),
    )
  let gross = 0
  let deductions = 0
  for (const match of matches) {
    const start = match.matched_at > bounds.start ? match.matched_at : bounds.start
    const finish = match.ended_at && match.ended_at < end ? match.ended_at : end
    if (start >= finish) continue
    const days = Math.max(1, Math.ceil((finish.getTime() - start.getTime()) / DAY_MS))
    gross += proratedEarningCents(Math.min(days, bounds.days), bounds.days)
    const [reviewRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.reviews)
      .where(
        and(
          eq(schema.reviews.match_id, match.id),
          eq(schema.reviews.status, "missed"),
          gte(schema.reviews.due_at, bounds.start),
          lt(schema.reviews.due_at, end),
        ),
      )
    deductions += Number(reviewRow?.count ?? 0) * MENTOR_MISSED_REVIEW_DEDUCTION_CENTS
  }
  return { gross_cents: gross, deductions_cents: deductions, net_cents: gross - deductions }
}

export async function mentorEarningsOverview(
  db: CloudDatabase,
  mentorUserId: string,
  nowDate: Date,
  payoutEncryptionKey: string,
) {
  const current = await estimateOpenMonth(db, mentorUserId, nowDate)
  const payouts = await db
    .select()
    .from(schema.payouts)
    .where(eq(schema.payouts.mentor_user_id, mentorUserId))
    .orderBy(desc(schema.payouts.created_at))
    .limit(24)
  const details = await getMentorPayoutDetails({ db, mentorUserId, payoutEncryptionKey })
  return {
    this_month: current,
    payout_details: details,
    past_payouts: payouts.map((payout) => ({
      id: payout.id,
      period_key: payout.period_key,
      amount_cents: payout.amount_cents,
      currency: payout.currency,
      status: payout.status,
      reference: payout.reference,
      paid_at: payout.paid_at ? payout.paid_at.toISOString() : null,
      created_at: payout.created_at.toISOString(),
    })),
  }
}

function csvCell(value: string | number | null): string {
  const text = value === null ? "" : String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export async function mentorEarningsCsv(
  db: CloudDatabase,
  mentorUserId: string,
): Promise<string> {
  const entries = await db
    .select({
      entry: schema.earningsLedger,
      learner_name: schema.users.display_name,
      match_id: schema.matches.id,
    })
    .from(schema.earningsLedger)
    .leftJoin(schema.matches, eq(schema.earningsLedger.match_id, schema.matches.id))
    .leftJoin(schema.users, eq(schema.matches.learner_user_id, schema.users.id))
    .where(eq(schema.earningsLedger.mentor_user_id, mentorUserId))
    .orderBy(desc(schema.earningsLedger.created_at))
  const payouts = await db
    .select()
    .from(schema.payouts)
    .where(eq(schema.payouts.mentor_user_id, mentorUserId))
    .orderBy(desc(schema.payouts.created_at))
  const lines = [
    "type,period,reason,learner,amount_cents,currency,status,reference,created_at",
  ]
  for (const row of entries) {
    lines.push(
      [
        "earning",
        row.entry.period_key,
        row.entry.reason,
        row.learner_name ?? "",
        row.entry.delta_cents,
        "",
        "",
        row.entry.reference_id ?? "",
        row.entry.created_at.toISOString(),
      ]
        .map(csvCell)
        .join(","),
    )
  }
  for (const payout of payouts) {
    lines.push(
      [
        "payout",
        payout.period_key,
        "",
        "",
        payout.amount_cents,
        payout.currency,
        payout.status,
        payout.reference,
        payout.created_at.toISOString(),
      ]
        .map(csvCell)
        .join(","),
    )
  }
  return lines.join("\n")
}

export async function listPayoutRunsForAdmin(
  db: CloudDatabase,
): Promise<readonly {
  run: typeof schema.payoutRuns.$inferSelect
  payouts: readonly (typeof schema.payouts.$inferSelect)[]
}[]> {
  const runs = await db
    .select()
    .from(schema.payoutRuns)
    .orderBy(desc(schema.payoutRuns.created_at))
    .limit(24)
  if (runs.length === 0) return []
  const payouts = await db
    .select()
    .from(schema.payouts)
    .where(
      inArray(
        schema.payouts.run_id,
        runs.map((run) => run.id),
      ),
    )
    .orderBy(schema.payouts.mentor_user_id)
  return runs.map((run) => ({
    run,
    payouts: payouts.filter((payout) => payout.run_id === run.id),
  }))
}
