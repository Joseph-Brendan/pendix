import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import {
  assertGuardianOf,
  getThreadForGuardian,
  getThreadForParticipant,
  linkedTeens,
  listMessagesForThread,
  listThreadsForTeen,
  listThreadsForUser,
  markThreadRead,
  reportMentorFromThread,
  sendThreadMessage,
} from "../messages.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"

const SendMessageSchema = z
  .object({
    body: z.string().min(1).max(4000),
  })
  .strict()

const ReportSchema = z
  .object({
    reason: z.string().trim().min(10).max(2000),
  })
  .strict()

export interface MessageRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly now: () => number
}

type MessageRow = typeof schema.messages.$inferSelect

function serializeMessage(message: MessageRow, viewerUserId: string) {
  return {
    id: message.id,
    sender_user_id: message.sender_user_id,
    recipient_user_id: message.recipient_user_id,
    body: message.body,
    read_at: message.read_at ? message.read_at.toISOString() : null,
    created_at: message.created_at.toISOString(),
    mine: message.sender_user_id === viewerUserId,
  }
}

function serializeThreadSummary(
  thread: Awaited<ReturnType<typeof listThreadsForUser>>[number],
  viewerUserId: string,
) {
  return {
    id: thread.id,
    match_id: thread.match_id,
    other_user: thread.other_user,
    unread_count: thread.unread_count,
    teen: thread.teen,
    last_message: thread.last_message ? serializeMessage(thread.last_message, viewerUserId) : null,
  }
}

export function createMessageRoutes(deps: MessageRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/me/messages/threads", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const threads = await listThreadsForUser(deps.db, user.id)
    return c.json({ threads: threads.map((thread) => serializeThreadSummary(thread, user.id)) })
  })

  router.get("/me/messages/threads/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const thread = await getThreadForParticipant(deps.db, id, user.id)
    const messages = await listMessagesForThread(deps.db, thread.id)
    await markThreadRead(deps.db, thread.id, user.id, new Date(deps.now()))
    return c.json({
      thread: {
        id: thread.id,
        match_id: thread.match_id,
        mentor_user_id: thread.mentor_user_id,
        learner_user_id: thread.learner_user_id,
      },
      messages: messages.map((message) => serializeMessage(message, user.id)),
    })
  })

  router.post("/me/messages/threads/:id", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = SendMessageSchema.parse(await c.req.json())
    const result = await sendThreadMessage(
      { db: deps.db, now: deps.now },
      { threadId: id, senderUserId: user.id, body: body.body },
    )
    return c.json(
      {
        message: serializeMessage(result.message, user.id),
        warning: result.warning,
      },
      201,
    )
  })

  router.post("/messages/threads/:id/report", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const id = z.string().uuid().parse(c.req.param("id"))
    const body = ReportSchema.parse(await c.req.json())
    const result = await reportMentorFromThread(
      { db: deps.db, now: deps.now },
      { threadId: id, reporterUserId: user.id, reason: body.reason },
    )
    return c.json({ ok: true, flag_id: result.flagId }, 201)
  })

  router.get("/guardian/teens", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    return c.json({ teens: await linkedTeens(deps.db, user.id) })
  })

  router.get("/guardian/teens/:teenId/threads", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const teenId = z.string().uuid().parse(c.req.param("teenId"))
    await assertGuardianOf(deps.db, user.id, teenId)
    const threads = await listThreadsForTeen(deps.db, teenId)
    return c.json({ threads: threads.map((thread) => serializeThreadSummary(thread, user.id)) })
  })

  router.get(
    "/guardian/teens/:teenId/threads/:threadId/messages",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      const threadId = z.string().uuid().parse(c.req.param("threadId"))
      const thread = await getThreadForGuardian(deps.db, user.id, teenId, threadId)
      const messages = await listMessagesForThread(deps.db, thread.id)
      return c.json({
        thread: {
          id: thread.id,
          match_id: thread.match_id,
          mentor_user_id: thread.mentor_user_id,
          learner_user_id: thread.learner_user_id,
        },
        messages: messages.map((message) => serializeMessage(message, user.id)),
      })
    },
  )

  router.post(
    "/guardian/teens/:teenId/threads/:threadId/messages",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      const teenId = z.string().uuid().parse(c.req.param("teenId"))
      const threadId = z.string().uuid().parse(c.req.param("threadId"))
      await getThreadForGuardian(deps.db, user.id, teenId, threadId)
      throw new AppError(403, "GUARDIAN_READ_ONLY", "Guardians can read teen messages but cannot send them.")
    },
  )

  return router
}
