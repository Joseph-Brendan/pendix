import { Resend } from "resend"
import type { Logger } from "pino"

export interface EmailMessage {
  readonly to: string
  readonly subject: string
  readonly text: string
  readonly html: string
  readonly marketing?: boolean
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

export function buildSkillRecordApprovalEmail(input: {
  readonly to: string
  readonly teenName: string
  readonly approvalUrl: string
}): EmailMessage {
  const text = [
    "Hello,",
    "",
    `${input.teenName} wants to share a public Pendix skill record.`,
    "It shows weekly prompt scores, understanding scores and approved mentor feedback.",
    "Review and approve the link here:",
    input.approvalUrl,
    "",
    "This link expires in 7 days.",
  ].join("\n")
  const html = `<p>Hello,</p><p>${escapeHtml(input.teenName)} wants to share a public Pendix skill record.</p><p>It shows weekly prompt scores, understanding scores and approved mentor feedback.</p><p><a href="${escapeHtml(input.approvalUrl)}">Review and approve the link</a></p><p>This link expires in 7 days.</p>`
  return {
    to: input.to,
    subject: `${input.teenName} wants to share a Pendix skill record`,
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

export function buildMentorReviewReadyEmail(input: {
  readonly to: string
  readonly mentorName: string
  readonly learnerName: string
  readonly promptCount: number
  readonly dueAt: Date
}): EmailMessage {
  const text = [
    `Hi ${input.mentorName},`,
    "",
    `Your weekly review for ${input.learnerName} is ready.`,
    `${input.promptCount} prompts need a score and one feedback paragraph of at least 40 words.`,
    `Due by ${input.dueAt.toISOString().slice(0, 10)}.`,
    "Open your Pendix dashboard to start the review.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.mentorName)},</p><p>Your weekly review for ${escapeHtml(input.learnerName)} is ready.</p><p>${input.promptCount} prompts need a score and one feedback paragraph of at least 40 words.</p><p>Due by ${escapeHtml(input.dueAt.toISOString().slice(0, 10))}.</p><p>Open your Pendix dashboard to start the review.</p>`
  return { to: input.to, subject: "Your Pendix weekly review is ready", text, html }
}

export function buildMentorReviewReminderEmail(input: {
  readonly to: string
  readonly mentorName: string
  readonly learnerName: string
  readonly dueAt: Date
}): EmailMessage {
  const text = [
    `Hi ${input.mentorName},`,
    "",
    `Your weekly review for ${input.learnerName} is due tomorrow, ${input.dueAt.toISOString().slice(0, 10)}.`,
    "Open your Pendix dashboard to finish it.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.mentorName)},</p><p>Your weekly review for ${escapeHtml(input.learnerName)} is due tomorrow, ${escapeHtml(input.dueAt.toISOString().slice(0, 10))}.</p><p>Open your Pendix dashboard to finish it.</p>`
  return { to: input.to, subject: "Pendix weekly review reminder", text, html }
}

export function buildMentorReviewMissedEmail(input: {
  readonly to: string
  readonly mentorName: string
  readonly learnerName: string
}): EmailMessage {
  const text = [
    `Hi ${input.mentorName},`,
    "",
    `The weekly review for ${input.learnerName} was not submitted by the deadline and is marked missed.`,
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.mentorName)},</p><p>The weekly review for ${escapeHtml(input.learnerName)} was not submitted by the deadline and is marked missed.</p>`
  return { to: input.to, subject: "Pendix weekly review missed", text, html }
}

export function buildMentorReviewCompletedLearnerEmail(input: {
  readonly to: string
  readonly learnerName: string
  readonly mentorName: string
}): EmailMessage {
  const text = [
    `Hi ${input.learnerName},`,
    "",
    `Your mentor ${input.mentorName} finished your weekly review.`,
    "Open your Pendix session page to see the reviewed grades and feedback.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.learnerName)},</p><p>Your mentor ${escapeHtml(input.mentorName)} finished your weekly review.</p><p>Open your Pendix session page to see the reviewed grades and feedback.</p>`
  return { to: input.to, subject: "Your mentor reviewed your week", text, html }
}

export function buildSpotCheckAssignedEmail(input: {
  readonly to: string
  readonly mentorName: string
  readonly learnerName: string
}): EmailMessage {
  const text = [
    `Hi ${input.mentorName},`,
    "",
    `A blind spot check for ${input.learnerName} is ready.`,
    "The original mentor scores are hidden. Review the prompt and submit your own scores.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.mentorName)},</p><p>A blind spot check for ${escapeHtml(input.learnerName)} is ready.</p><p>The original mentor scores are hidden. Review the prompt and submit your own scores.</p>`
  return { to: input.to, subject: "Pendix blind spot check", text, html }
}

export function buildMessageDigestEmail(input: {
  readonly to: string
  readonly displayName: string
  readonly unreadCount: number
  readonly url: string
}): EmailMessage {
  const noun = input.unreadCount === 1 ? "message" : "messages"
  const text = [
    `Hi ${input.displayName},`,
    "",
    `You have ${input.unreadCount} unread ${noun} on Pendix.`,
    "",
    input.url,
    "",
    "Open your dashboard to reply.",
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>You have ${input.unreadCount} unread ${noun} on Pendix.</p><p><a href="${escapeHtml(input.url)}">Open your messages</a></p><p>Open your dashboard to reply.</p>`
  return { to: input.to, subject: "You have new Pendix messages", text, html }
}

export function buildPayoutFailedEmail(input: {
  readonly to: string
  readonly displayName: string
  readonly periodKey: string
  readonly reason: string
  readonly earningsUrl: string
}): EmailMessage {
  const text = [
    `Hi ${input.displayName},`,
    "",
    `Your Pendix payout for ${input.periodKey} could not be sent.`,
    `Reason: ${input.reason}`,
    "Check your bank details in Pendix. The amount will roll into next month's payout.",
    "",
    input.earningsUrl,
  ].join("\n")
  const html = `<p>Hi ${escapeHtml(input.displayName)},</p><p>Your Pendix payout for ${escapeHtml(input.periodKey)} could not be sent.</p><p>Reason: ${escapeHtml(input.reason)}</p><p>Check your bank details in Pendix. The amount will roll into next month's payout.</p><p><a href="${escapeHtml(input.earningsUrl)}">Open earnings</a></p>`
  return { to: input.to, subject: "Pendix payout needs your attention", text, html }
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
