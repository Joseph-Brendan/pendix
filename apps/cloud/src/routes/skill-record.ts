import { SKILL_RECORD_SECTIONS } from "@pendix/shared/skill-record"
import { Hono } from "hono"
import { z } from "zod"
import type { CloudAuth } from "../auth.js"
import type { CloudDatabase } from "../db/index.js"
import { AppError } from "../errors.js"
import type { Mailer } from "../mailer.js"
import { requireActiveAccount, requireAuth, type AuthVariables } from "../middleware/auth.js"
import {
  approveEndorsement,
  approveSkillRecord,
  buildPublicSkillRecordHtml,
  buildRubricHtml,
  buildSkillRecordOgSvg,
  createEndorsement,
  getPublicSkillRecord,
  getSkillRecordData,
  guardSkillRecordApproval,
  publishSkillRecord,
  revokeSkillRecord,
  updateSkillRecordSettings,
  type SkillRecordData,
} from "../skill-record.js"

const SectionSchema = z.enum(SKILL_RECORD_SECTIONS)
const ProjectOverrideSchema = z
  .object({
    title: z.string().trim().max(120).optional(),
    hidden: z.boolean().optional(),
  })
  .strict()
const UpdateSkillRecordSchema = z
  .object({
    visible_sections: z.array(SectionSchema).max(SKILL_RECORD_SECTIONS.length).optional(),
    project_overrides: z.record(z.string().uuid(), ProjectOverrideSchema).optional(),
  })
  .strict()
const EndorsementSchema = z
  .object({
    learner_user_id: z.string().uuid(),
    body: z.string().trim().min(10).max(1000),
  })
  .strict()
const ApprovalSchema = z
  .object({
    token: z.string().trim().min(1),
  })
  .strict()

export interface SkillRecordRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly authSecret: string
  readonly webUrl: string
  readonly now: () => number
}

function publicRecord(
  data: SkillRecordData,
  webUrl: string,
) {
  const base = webUrl.replace(/\/$/, "")
  const publicUrl = data.record.public_slug
    ? `${base}/public/skill/${data.record.public_slug}`
    : null
  const guardianRequired = data.user.account_kind === "teen"
  return {
    ...data,
    record: {
      ...data.record,
      public_url: publicUrl,
      public_visible:
        data.record.is_public &&
        Boolean(data.record.public_slug) &&
        (!guardianRequired || Boolean(data.record.guardian_approved_at)),
      guardian_required: guardianRequired,
      pending_guardian_approval:
        guardianRequired && data.record.is_public && !data.record.guardian_approved_at,
    },
  }
}

function notFoundHtml(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Skill record not found</title></head><body style="font-family:Inter,Arial,sans-serif;padding:40px"><h1>Skill record not found</h1><p>This link is private, revoked or waiting for approval.</p></body></html>`
}

function requireLearner(user: { readonly role: string }) {
  if (user.role !== "learner") {
    throw new AppError(403, "LEARNER_ONLY", "Only learners have a skill record.")
  }
}

export function createSkillRecordRoutes(deps: SkillRecordRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)
  const activeMiddleware = requireActiveAccount()

  router.get("/me/skill-record", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    requireLearner(user)
    const data = await getSkillRecordData(deps.db, user.id, new Date(deps.now()))
    return c.json(publicRecord(data, deps.webUrl))
  })

  router.patch("/me/skill-record", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    requireLearner(user)
    const body = UpdateSkillRecordSchema.parse(await c.req.json())
    await updateSkillRecordSettings({
      db: deps.db,
      userId: user.id,
      visibleSections: body.visible_sections,
      projectOverrides: body.project_overrides,
    })
    const data = await getSkillRecordData(deps.db, user.id, new Date(deps.now()))
    return c.json(publicRecord(data, deps.webUrl))
  })

  router.post("/me/skill-record/publish", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    requireLearner(user)
    await publishSkillRecord({
      db: deps.db,
      userId: user.id,
      mailer: deps.mailer,
      authSecret: deps.authSecret,
      webUrl: deps.webUrl,
      now: new Date(deps.now()),
    })
    const data = await getSkillRecordData(deps.db, user.id, new Date(deps.now()))
    return c.json(publicRecord(data, deps.webUrl))
  })

  router.post("/me/skill-record/revoke", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    requireLearner(user)
    await revokeSkillRecord(deps.db, user.id)
    const data = await getSkillRecordData(deps.db, user.id, new Date(deps.now()))
    return c.json(publicRecord(data, deps.webUrl))
  })

  router.post(
    "/me/skill-record/endorsements/:id/approve",
    authMiddleware,
    activeMiddleware,
    async (c) => {
      const user = c.get("user")!
      requireLearner(user)
      const id = z.string().uuid().parse(c.req.param("id"))
      const endorsement = await approveEndorsement({
        db: deps.db,
        userId: user.id,
        endorsementId: id,
        now: new Date(deps.now()),
      })
      return c.json({ endorsement })
    },
  )

  router.post("/me/mentor/endorsements", authMiddleware, activeMiddleware, async (c) => {
    const user = c.get("user")!
    const body = EndorsementSchema.parse(await c.req.json())
    const endorsement = await createEndorsement({
      db: deps.db,
      mentorUserId: user.id,
      learnerUserId: body.learner_user_id,
      body: body.body,
      now: new Date(deps.now()),
    })
    return c.json({ endorsement }, 201)
  })

  router.get("/guardian/skill-record/approval", async (c) => {
    const token = c.req.query("token") ?? ""
    const result = await guardSkillRecordApproval(
      deps.db,
      token,
      deps.authSecret,
      new Date(deps.now()),
    )
    return c.json({
      teen_display_name: result.teen.display_name,
      status: result.record.guardian_approved_at ? "approved" : "pending",
    })
  })

  router.post("/guardian/skill-record/approval", async (c) => {
    const body = ApprovalSchema.parse(await c.req.json())
    const result = await guardSkillRecordApproval(
      deps.db,
      body.token,
      deps.authSecret,
      new Date(deps.now()),
    )
    await approveSkillRecord(deps.db, result.record.id, new Date(deps.now()))
    return c.json({ ok: true })
  })

  router.get("/public/skill/:slug/og.svg", async (c) => {
    const slug = c.req.param("slug")
    const data = await getPublicSkillRecord(deps.db, slug, new Date(deps.now()))
    if (!data) {
      throw new AppError(404, "SKILL_RECORD_NOT_FOUND", "Skill record not found.")
    }
    return new Response(buildSkillRecordOgSvg(data), {
      status: 200,
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "public, max-age=300",
      },
    })
  })

  router.get("/public/skill/:slug", async (c) => {
    const slug = c.req.param("slug")
    const data = await getPublicSkillRecord(deps.db, slug, new Date(deps.now()))
    if (!data) return c.html(notFoundHtml(), 404)
    return c.html(buildPublicSkillRecordHtml(data, deps.webUrl))
  })

  router.get("/public/rubric", async (c) => {
    return c.html(buildRubricHtml())
  })

  return router
}
