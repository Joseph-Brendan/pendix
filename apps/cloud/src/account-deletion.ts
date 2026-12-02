import { and, eq, isNotNull } from "drizzle-orm"
import type { FlutterwaveClient } from "./billing/flutterwave.js"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"

export async function deleteUserAccount(input: {
  readonly db: CloudDatabase
  readonly flutterwave: FlutterwaveClient
  readonly user: typeof schema.users.$inferSelect
  readonly actorUserId: string | null
  readonly action: string
  readonly nowDate: Date
}): Promise<{ readonly deleted: true; readonly cancelled: readonly string[] }> {
  const subscriptions = await input.db
    .select()
    .from(schema.subscriptions)
    .where(
      and(
        eq(schema.subscriptions.user_id, input.user.id),
        isNotNull(schema.subscriptions.flutterwave_subscription_id),
      ),
    )

  const cancelled: string[] = []
  for (const subscription of subscriptions) {
    if (!subscription.flutterwave_subscription_id) continue
    await input.flutterwave.cancelSubscription(subscription.flutterwave_subscription_id)
    cancelled.push(subscription.flutterwave_subscription_id)
  }

  await input.db.insert(schema.auditLog).values({
    actor_user_id: input.actorUserId,
    action: input.action,
    target_type: "user",
    target_id: input.user.id,
    before: { subscription_ids: subscriptions.map((subscription) => subscription.id) },
    after: {
      cancelled_flutterwave_subscription_ids: cancelled,
      account_kind: input.user.account_kind,
    },
    created_at: input.nowDate,
  })

  await input.db
    .delete(schema.authVerifications)
    .where(eq(schema.authVerifications.identifier, input.user.email))
  await input.db.delete(schema.users).where(eq(schema.users.id, input.user.id))
  return { deleted: true, cancelled }
}
