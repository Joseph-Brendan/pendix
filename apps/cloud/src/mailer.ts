import { Resend } from "resend"
import type { Logger } from "pino"

export interface EmailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
}

export interface Mailer {
  send(message: EmailMessage): Promise<void>
}

export interface FakeMailer extends Mailer {
  readonly sent: EmailMessage[]
  clear(): void
}

export function createFakeMailer(): FakeMailer {
  const sent: EmailMessage[] = []
  return {
    sent,
    async send(message) {
      sent.push(message)
    },
    clear() {
      sent.length = 0
    },
  }
}

export function createResendMailer(options: {
  readonly apiKey: string
  readonly from: string
  readonly logger?: Logger
}): Mailer {
  const key = options.apiKey.trim()
  const from = options.from.trim().replace(/^<([^<>]+)>$/, "$1")
  const resend = key ? new Resend(key) : null

  return {
    async send(message) {
      if (!resend) {
        options.logger?.info({ to: message.to, subject: message.subject }, "email skipped (RESEND_API_KEY not set)")
        return
      }
      const result = await resend.emails.send({
        from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
      })
      if (result.error) {
        throw new Error(`Resend failed: ${result.error.message}`)
      }
    },
  }
}

export function buildVerificationEmail(input: { readonly to: string; readonly displayName: string; readonly url: string }): EmailMessage {
  const text = [
    `Hi ${input.displayName},`,
    "",
    "Verify your email address to activate your Pendix account.",
    "",
    input.url,
    "",
    "If you did not create a Pendix account, you can ignore this email.",
  ].join("\n")

  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>Verify your email address to activate your Pendix account.</p><p><a href="${escapeHtml(input.url)}">Verify your email</a></p><p>If you did not create a Pendix account, you can ignore this email.</p>`

  return {
    to: input.to,
    subject: "Verify your Pendix email",
    text,
    html,
  }
}

export function buildPasswordResetEmail(input: {
  readonly to: string
  readonly displayName: string
  readonly url: string
}): EmailMessage {
  const text = [
    `Hi ${input.displayName},`,
    "",
    "Use this link to reset your Pendix password:",
    "",
    input.url,
    "",
    "If you did not ask for a password reset, you can ignore this email.",
  ].join("\n")

  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>Use this link to reset your Pendix password:</p><p><a href="${escapeHtml(input.url)}">Reset password</a></p><p>If you did not ask for a password reset, you can ignore this email.</p>`

  return {
    to: input.to,
    subject: "Reset your Pendix password",
    text,
    html,
  }
}

export function buildGuardianApprovalEmail(input: {
  readonly to: string
  readonly teenDisplayName: string
  readonly approvalUrl: string
}): EmailMessage {
  const text = [
    "Hello,",
    "",
    `${input.teenDisplayName} asked to create a Pendix teen account (ages 15 to 17).`,
    "Pendix is a coding assistant and learning tool. Teen accounts need guardian approval before they can be used.",
    "",
    "Review and approve or decline within 7 days:",
    input.approvalUrl,
    "",
    "If you decline, the account and its data will be deleted.",
  ].join("\n")

  const html = `<p>Hello,</p><p>${escapeHtml(input.teenDisplayName)} asked to create a Pendix teen account (ages 15 to 17).</p><p>Pendix is a coding assistant and learning tool. Teen accounts need guardian approval before they can be used.</p><p><a href="${escapeHtml(input.approvalUrl)}">Review approval request</a> (expires in 7 days)</p><p>If you decline, the account and its data will be deleted.</p>`

  return {
    to: input.to,
    subject: `Approve ${input.teenDisplayName}'s Pendix account`,
    text,
    html,
  }
}

export function buildGuardianLoginEmail(input: { readonly to: string; readonly loginUrl: string }): EmailMessage {
  const text = [
    "Hello,",
    "",
    "Use this link to sign in to your Pendix guardian account:",
    input.loginUrl,
    "",
    "This link expires in 1 hour.",
  ].join("\n")

  const html = `<p>Hello,</p><p><a href="${escapeHtml(input.loginUrl)}">Sign in to your Pendix guardian account</a></p><p>This link expires in 1 hour.</p>`

  return {
    to: input.to,
    subject: "Sign in to Pendix",
    text,
    html,
  }
}

export function buildGroupInviteEmail(input: {
  readonly to: string
  readonly groupName: string
  readonly ownerName: string
  readonly inviteUrl: string
  readonly role: string
}): EmailMessage {
  const roleText = input.role === "instructor" ? "an instructor" : "a member"
  const text = [
    `Hi,`,
    "",
    `${input.ownerName} invited you to join ${input.groupName} on Pendix as ${roleText}.`,
    "Your group access includes grading, notes and weekly checks while you are in the group.",
    "Teen accounts need guardian approval before joining.",
    "",
    "Join the group:",
    input.inviteUrl,
    "",
    "This invite expires in 7 days.",
  ].join("\n")

  const html = `<p>Hi,</p><p>${escapeHtml(input.ownerName)} invited you to join ${escapeHtml(input.groupName)} on Pendix as ${escapeHtml(roleText)}.</p><p>Your group access includes grading, notes and weekly checks while you are in the group.</p><p>Teen accounts need guardian approval before joining.</p><p><a href="${escapeHtml(input.inviteUrl)}">Join the group</a></p><p>This invite expires in 7 days.</p>`

  return {
    to: input.to,
    subject: `You are invited to ${input.groupName} on Pendix`,
    text,
    html,
  }
}

export function buildMentorApplicationReceivedEmail(input: {
  readonly to: string
  readonly displayName: string
}): EmailMessage {
  const text = [
    `Hi ${input.displayName},`,
    "",
    "We received your Pendix mentor application.",
    "Next is the grading test. You will grade 20 learner prompts without seeing the human scores.",
    "You need 80% exact agreement to pass.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>We received your Pendix mentor application.</p><p>Next is the grading test. You will grade 20 learner prompts without seeing the human scores.</p><p>You need 80% exact agreement to pass.</p>`
  return { to: input.to, subject: "Your Pendix mentor application", text, html }
}

export function buildMentorTestResultEmail(input: {
  readonly to: string
  readonly displayName: string
  readonly exactMatchRate: number
  readonly passed: boolean
  readonly retakeAvailableAt: Date | null
}): EmailMessage {
  const percent = Math.round(input.exactMatchRate * 100)
  const retakeDate = input.retakeAvailableAt ? input.retakeAvailableAt.toISOString().slice(0, 10) : null
  const text = input.passed
    ? [
        `Hi ${input.displayName},`,
        "",
        `You scored ${percent}% on the Pendix mentor grading test. You passed.`,
        "We will contact you about the interview.",
      ].join("\n")
    : [
        `Hi ${input.displayName},`,
        "",
        `You scored ${percent}% on the Pendix mentor grading test. The pass mark is 80%.`,
        retakeDate
          ? `You can retake the test after ${retakeDate}.`
          : "This was your final attempt.",
      ].join("\n")
  const html = input.passed
    ? `<p>Hi ${escapeHtml(input.displayName)},</p><p>You scored ${percent}% on the Pendix mentor grading test. You passed.</p><p>We will contact you about the interview.</p>`
    : `<p>Hi ${escapeHtml(input.displayName)},</p><p>You scored ${percent}% on the Pendix mentor grading test. The pass mark is 80%.</p><p>${retakeDate ? `You can retake the test after ${escapeHtml(retakeDate)}.` : "This was your final attempt."}</p>`
  return {
    to: input.to,
    subject: input.passed ? "You passed the Pendix mentor test" : "Your Pendix mentor test result",
    text,
    html,
  }
}

export function buildMentorStatusEmail(input: {
  readonly to: string
  readonly displayName: string
  readonly status: string
}): EmailMessage {
  const copy: Readonly<Record<string, string>> = {
    applied: "We received your Pendix mentor application.",
    test_passed: "You passed the Pendix mentor grading test.",
    test_failed: "You did not pass the Pendix mentor grading test this time.",
    interview_scheduled: "Your Pendix mentor interview is scheduled. The team will send the time and link.",
    interview_passed: "You passed the Pendix mentor interview. You are moving to probation.",
    rejected: "We are not moving forward with your Pendix mentor application.",
    probation: "You are on Pendix mentor probation for 30 days with capacity for 5 learners.",
    active: "You are now an active Pendix mentor with capacity for 20 learners.",
    suspended: "Your Pendix mentor account is suspended. Reply if you think this is a mistake.",
    removed: "Your Pendix mentor account has been removed.",
  }
  const message = copy[input.status] ?? `Your Pendix mentor application status is now ${input.status}.`
  const text = [`Hi ${input.displayName},`, "", message].join("\n")
  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>${escapeHtml(message)}</p>`
  return {
    to: input.to,
    subject: "Your Pendix mentor application update",
    text,
    html,
  }
}

export function buildMentorMatchedLearnerEmail(input: {
  readonly to: string
  readonly learnerName: string
  readonly mentorName: string
  readonly mentorBio: string
  readonly stacks: readonly string[]
  readonly rating: number | null
}): EmailMessage {
  const rating = input.rating === null ? "Not rated yet" : `${input.rating.toFixed(1)} out of 5`
  const text = [
    `Hi ${input.learnerName},`,
    "",
    `You have a Pendix mentor: ${input.mentorName}.`,
    input.mentorBio,
    "",
    `Stacks: ${input.stacks.join(", ")}`,
    `Rating: ${rating}`,
    "",
    "Open your Pendix dashboard to see the match and send your mentor a message.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.learnerName)},</p><p>You have a Pendix mentor: ${escapeHtml(input.mentorName)}.</p><p>${escapeHtml(input.mentorBio)}</p><p>Stacks: ${escapeHtml(input.stacks.join(", "))}</p><p>Rating: ${escapeHtml(rating)}</p><p>Open your Pendix dashboard to see the match and send your mentor a message.</p>`
  return { to: input.to, subject: `Your Pendix mentor is ${input.mentorName}`, text, html }
}

export function buildMentorMatchedMentorEmail(input: {
  readonly to: string
  readonly mentorName: string
  readonly learnerDisplayName: string
}): EmailMessage {
  const text = [
    `Hi ${input.mentorName},`,
    "",
    `A learner has been matched to you: ${input.learnerDisplayName}.`,
    "Open your Pendix dashboard to see the match.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.mentorName)},</p><p>A learner has been matched to you: ${escapeHtml(input.learnerDisplayName)}.</p><p>Open your Pendix dashboard to see the match.</p>`
  return { to: input.to, subject: "A learner was matched to you", text, html }
}

export function buildMentorQueuedEmail(input: { readonly to: string; readonly learnerName: string }): EmailMessage {
  const text = [
    `Hi ${input.learnerName},`,
    "",
    "There is no mentor with a free slot right now. You are in the matching queue.",
    "We will extend your plan for every full day you wait without a mentor.",
    "We will email you as soon as a suitable mentor is available.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.learnerName)},</p><p>There is no mentor with a free slot right now. You are in the matching queue.</p><p>We will extend your plan for every full day you wait without a mentor.</p><p>We will email you as soon as a suitable mentor is available.</p>`
  return { to: input.to, subject: "You are in the Pendix mentor queue", text, html }
}

export function buildMentorWaitExtendedEmail(input: {
  readonly to: string
  readonly learnerName: string
  readonly days: number
}): EmailMessage {
  const text = [
    `Hi ${input.learnerName},`,
    "",
    `You waited ${input.days} day${input.days === 1 ? "" : "s"} without a mentor.`,
    `We extended your plan by ${input.days} day${input.days === 1 ? "" : "s"}.`,
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.learnerName)},</p><p>You waited ${input.days} day${input.days === 1 ? "" : "s"} without a mentor.</p><p>We extended your plan by ${input.days} day${input.days === 1 ? "" : "s"}.</p>`
  return { to: input.to, subject: "Your Pendix plan was extended", text, html }
}

export function buildEighteenthBirthdayUserEmail(input: { readonly to: string; readonly displayName: string }): EmailMessage {
  const text = [
    `Happy 18th birthday, ${input.displayName}.`,
    "",
    "Your Pendix account is now an adult account. Teen limits have been removed.",
  ].join("\n")

  const html = `<p>Happy 18th birthday, ${escapeHtml(input.displayName)}.</p><p>Your Pendix account is now an adult account. Teen limits have been removed.</p>`

  return {
    to: input.to,
    subject: "Your Pendix account is now an adult account",
    text,
    html,
  }
}

export function buildEighteenthBirthdayGuardianEmail(input: {
  readonly to: string
  readonly teenDisplayName: string
}): EmailMessage {
  const text = [
    "Hello,",
    "",
    `${input.teenDisplayName} has turned 18. Their Pendix account has switched to an adult account and teen limits have been removed.`,
  ].join("\n")

  const html = `<p>Hello,</p><p>${escapeHtml(input.teenDisplayName)} has turned 18. Their Pendix account has switched to an adult account and teen limits have been removed.</p>`

  return {
    to: input.to,
    subject: `${input.teenDisplayName}'s Pendix account is now an adult account`,
    text,
    html,
  }
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}
