import { and, eq } from "drizzle-orm"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import { releaseLearner, requestLearnerRematch } from "../matching.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const ReleaseSchema = z.object({
  learner_user_id: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
})

export interface MatchingRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly now: () => number
}

export function createMatchingRoutes(deps: MatchingRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.post("/me/mentor/rematch", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const result = await requestLearnerRematch(deps, user.id)
    return c.json(result)
  })

  router.post("/me/mentor/release", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const body = ReleaseSchema.parse(await c.req.json())
    const [match] = await deps.db
      .select({ id: schema.matches.id })
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.mentor_user_id, user.id),
          eq(schema.matches.learner_user_id, body.learner_user_id),
          eq(schema.matches.status, "active"),
        ),
      )
    if (!match) {
      throw new AppError(404, "MATCH_NOT_FOUND", "No active match found for this learner.")
    }
    const result = await releaseLearner(deps, {
      mentorUserId: user.id,
      learnerUserId: body.learner_user_id,
      reason: body.reason,
    })
    return c.json(result)
  })

  return router
}
