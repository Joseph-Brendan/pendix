import { eq } from "drizzle-orm"
import type { Logger } from "pino"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"
import type { EmailMessage, Mailer } from "./mailer.js"

export interface GuardedMailerOptions {
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly logger?: Logger
  readonly now?: () => number
}

/**
 * Drops marketing email to teen accounts. The drop is recorded as an admin
 * flag and a log line without the recipient email or message body.
 */
export function createGuardedMailer(options: GuardedMailerOptions): Mailer {
  return {
    async send(message: EmailMessage) {
      if (!message.marketing) {
        return options.mailer.send(message)
      }
      const [user] = await options.db
        .select({ id: schema.users.id, account_kind: schema.users.account_kind })
        .from(schema.users)
        .where(eq(schema.users.email, message.to.trim().toLowerCase()))
      if (user?.account_kind !== "teen") {
        return options.mailer.send(message)
      }
      const nowDate = new Date(options.now?.() ?? Date.now())
      options.logger?.warn(
        { userId: user.id, subject: message.subject },
        "marketing email dropped for teen",
      )
      await options.db
        .insert(schema.adminFlags)
        .values({
          type: "marketing_email_blocked",
          target_type: "user",
          target_id: user.id,
          reason: "teen_marketing_email",
          details: { subject: message.subject },
          created_at: nowDate,
        })
        .onConflictDoNothing()
    },
  }
}
