import {
  GROUP_GRADE_VISIBILITIES,
  GROUP_REVIEW_QUEUE_LIMIT,
  GROUP_SEAT_PLANS,
  GROUP_TEACH_LOCK_SETTINGS,
  canViewMemberGrades,
  teachLockDbValue,
  teachLockSettingFromDb,
  type GroupSeatPlan,
} from "@pendix/shared/groups"
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm"
import { Hono, type Context } from "hono"
import { z } from "zod"
import {
  hashToken,
  signToken,
  verifySignedToken,
  type CloudAuth,
  type GroupInviteTokenPayload,
} from "../auth.js"
import {
  GROUP_SEAT_MATCHING_JOB_KIND,
  createGroupSeatUpgradeCheckout,
} from "../billing/subscriptions.js"
import type { FlutterwaveClient } from "../billing/flutterwave.js"
import type { CloudDatabase } from "../db/index.js"
import { schema } from "../db/schema.js"
import { AppError } from "../errors.js"
import { getLatestCorrections } from "../grade-corrections.js"
import {
  getActiveGroupSubscription,
  getActiveMembership,
  getActiveMemberships,
  getSeatCounts,
  normalizeGradeVisibility,
  normalizeGroupRole,
} from "../groups.js"
import { enqueueJob } from "../jobs/queue.js"
import { buildGroupInviteEmail, type Mailer } from "../mailer.js"
import { requireAuth, type AuthVariables } from "../middleware/auth.js"

const DAY_MS = 24 * 60 * 60 * 1000
export const GROUP_INVITE_TTL_MS = 7 * DAY_MS

const InviteSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(["member", "instructor"]).default("member"),
  seat_plan: z.enum(GROUP_SEAT_PLANS).optional(),
})

const SettingsSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  grade_visibility: z.enum(GROUP_GRADE_VISIBILITIES).optional(),
  teach_lock: z.enum(GROUP_TEACH_LOCK_SETTINGS).optional(),
})

const ShareGradesSchema = z.object({
  shared: z.boolean(),
})

const MemberUpdateSchema = z.object({
  role: z.enum(["member", "instructor"]).optional(),
  seat_plan: z.enum(GROUP_SEAT_PLANS).optional(),
})

const ReviewSchema = z.object({
  scores: z.object({
    goal: z.number().int().min(0).max(2),
    context: z.number().int().min(0).max(2),
    constraints: z.number().int().min(0).max(2),
    verification: z.number().int().min(0).max(2),
    steps: z.number().int().min(0).max(2),
  }),
  feedback: z.string().trim().min(1).max(2000),
})

export interface GroupsRoutesDeps {
  readonly auth: CloudAuth
  readonly db: CloudDatabase
  readonly mailer: Mailer
  readonly authSecret: string
  readonly apiUrl: string
  readonly webUrl: string
  readonly ngnPricesJson?: string
  readonly flutterwave: FlutterwaveClient
  readonly now: () => number
}

function activeSeatFilter(now: Date) {
  return or(isNull(schema.groupMembers.ends_at), gt(schema.groupMembers.ends_at, now))
}

function weekStartUtc(date: Date): Date {
  const copy = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = copy.getUTCDay()
  const offset = day === 0 ? 6 : day - 1
  copy.setUTCDate(copy.getUTCDate() - offset)
  return copy
}

function serializeInvite(row: typeof schema.groupInvites.$inferSelect) {
  return {
    id: row.id,
    email: row.email,
    role: normalizeGroupRole(row.role),
    seat_plan: row.seat_plan,
    expires_at: row.expires_at.toISOString(),
    accepted_at: row.accepted_at ? row.accepted_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
  }
}

function extractPromptText(rawJson: unknown, promptIndex: number): string {
  const records = Array.isArray(rawJson)
    ? rawJson
    : rawJson && typeof rawJson === "object" && "records" in rawJson && Array.isArray((rawJson as { records?: unknown }).records)
      ? ((rawJson as { records: readonly { type?: string; text?: string }[] }).records)
      : []
  const prompts = records.filter((record) => record.type === "prompt")
  return prompts[promptIndex]?.text ?? `Prompt ${promptIndex + 1}`
}

export function createGroupsRoutes(deps: GroupsRoutesDeps) {
  const router = new Hono<{ Variables: AuthVariables }>()
  const authMiddleware = requireAuth(deps)

  async function requireStaff(c: Context<{ Variables: AuthVariables }>, groupId: string) {
    const user = c.get("user")!
    const membership = await getActiveMembership(deps.db, user.id, groupId, new Date(deps.now()))
    if (!membership || membership.role === "member") {
      throw new AppError(403, "NOT_GROUP_STAFF", "Only the group owner or an instructor can do this.")
    }
    return { user, membership }
  }

  async function requireOwner(c: Context<{ Variables: AuthVariables }>, groupId: string) {
    const user = c.get("user")!
    const membership = await getActiveMembership(deps.db, user.id, groupId, new Date(deps.now()))
    if (!membership) {
      throw new AppError(404, "GROUP_NOT_FOUND", "Group not found.")
    }
    if (membership.role !== "owner") {
      throw new AppError(403, "FORBIDDEN", "Only the group owner can do this.")
    }
    return { user, membership }
  }

  async function loadGroup(groupId: string) {
    const [group] = await deps.db.select().from(schema.groups).where(eq(schema.groups.id, groupId))
    if (!group) {
      throw new AppError(404, "GROUP_NOT_FOUND", "Group not found.")
    }
    return group
  }

  async function loadInvite(token: string) {
    const verified = verifySignedToken<GroupInviteTokenPayload>(token, "group_invite", deps.authSecret)
    if (verified.status === "invalid") {
      throw new AppError(400, "INVALID_INVITE", "This invite link is not valid.")
    }
    if (deps.now() > verified.payload.exp) {
      throw new AppError(410, "INVITE_EXPIRED", "This invite has expired.")
    }
    const [invite] = await deps.db
      .select()
      .from(schema.groupInvites)
      .where(eq(schema.groupInvites.id, verified.payload.inviteId))
    if (!invite || invite.group_id !== verified.payload.groupId) {
      throw new AppError(410, "INVITE_EXPIRED", "This invite is no longer active.")
    }
    if (!invite.token_hash || invite.token_hash !== hashToken(token)) {
      throw new AppError(400, "INVALID_INVITE", "This invite link is not valid.")
    }
    if (invite.expires_at.getTime() <= deps.now()) {
      throw new AppError(410, "INVITE_EXPIRED", "This invite has expired.")
    }
    return invite
  }

  async function groupSeats(groupId: string, seatCount: number) {
    return getSeatCounts(deps.db, groupId, seatCount, new Date(deps.now()))
  }

  router.get("/groups", authMiddleware, async (c) => {
    const user = c.get("user")!
    const nowDate = new Date(deps.now())
    const memberships = await getActiveMemberships(deps.db, user.id, nowDate)
    const groups = await Promise.all(
      memberships.map(async (membership) => {
        const [seats, sub] = await Promise.all([
          getSeatCounts(deps.db, membership.groupId, membership.seatCount, nowDate),
          getActiveGroupSubscription(deps.db, membership.groupId, nowDate),
        ])
        return {
          id: membership.groupId,
          name: membership.groupName,
          role: membership.role,
          seat_plan: membership.seatPlan,
          ends_at: membership.endsAt ? membership.endsAt.toISOString() : null,
          grade_visibility: membership.gradeVisibility,
          grade_shared: membership.gradeSharedAt !== null,
          teach_lock: teachLockSettingFromDb(membership.teachLock),
          seats,
          period_end: sub ? sub.current_period_end.toISOString() : null,
        }
      }),
    )
    return c.json({ groups })
  })

  router.get("/groups/invites/:token", async (c) => {
    const invite = await loadInvite(c.req.param("token"))
    const group = await loadGroup(invite.group_id)
    const [invitedUser] = await deps.db
      .select({ account_kind: schema.users.account_kind, status: schema.users.status })
      .from(schema.users)
      .where(eq(schema.users.email, invite.email))
    const requiresGuardian =
      invitedUser?.account_kind === "teen" && invitedUser.status === "pending_guardian"
    return c.json({
      group_id: group.id,
      group_name: group.name,
      email: invite.email,
      role: normalizeGroupRole(invite.role),
      seat_plan: invite.seat_plan,
      expires_at: invite.expires_at.toISOString(),
      accepted_at: invite.accepted_at ? invite.accepted_at.toISOString() : null,
      requires_guardian: requiresGuardian,
    })
  })

  router.post("/groups/invites/:token/accept", authMiddleware, async (c) => {
    const user = c.get("user")!
    const invite = await loadInvite(c.req.param("token"))
    if (invite.email.toLowerCase() !== user.email.toLowerCase()) {
      throw new AppError(403, "INVITE_EMAIL_MISMATCH", "Sign in with the invited email address.")
    }
    if (user.account_kind === "teen") {
      const [guardian] = await deps.db
        .select({ id: schema.guardians.id, approved_at: schema.guardians.approved_at })
        .from(schema.guardians)
        .where(eq(schema.guardians.teen_user_id, user.id))
      if (user.status === "pending_guardian" || !guardian?.approved_at || user.status !== "active") {
        throw new AppError(403, "GUARDIAN_PENDING", "A parent or guardian must approve your account first.")
      }
    }

    const nowDate = new Date(deps.now())
    const group = await loadGroup(invite.group_id)
    if (invite.accepted_at) {
      const existing = await getActiveMembership(deps.db, user.id, group.id, nowDate)
      if (existing) {
        return c.json({
          group_id: group.id,
          role: existing.role,
          seat_plan: existing.seatPlan,
          ends_at: existing.endsAt ? existing.endsAt.toISOString() : null,
          seats: await groupSeats(group.id, group.seat_count),
          already_member: true,
        })
      }
      throw new AppError(410, "INVITE_EXPIRED", "This invite is no longer active.")
    }

    const outcome = await deps.db.transaction(async (tx) => {
      const [lockedGroup] = await tx
        .select()
        .from(schema.groups)
        .where(eq(schema.groups.id, group.id))
        .for("update")
      if (!lockedGroup) throw new AppError(404, "GROUP_NOT_FOUND", "Group not found.")

      const [existingMember] = await tx
        .select()
        .from(schema.groupMembers)
        .where(
          and(
            eq(schema.groupMembers.group_id, group.id),
            eq(schema.groupMembers.user_id, user.id),
            activeSeatFilter(nowDate),
          ),
        )
      if (existingMember) {
        await tx
          .update(schema.groupInvites)
          .set({ accepted_at: nowDate })
          .where(eq(schema.groupInvites.id, invite.id))
        return {
          role: normalizeGroupRole(existingMember.role),
          seat_plan: existingMember.seat_plan,
          ends_at: existingMember.ends_at,
          already_member: true,
        }
      }

      const groupSubs = await tx
        .select()
        .from(schema.subscriptions)
        .where(eq(schema.subscriptions.group_id, group.id))
      const sub = groupSubs.find(
        (row) => row.status === "active" && row.current_period_end.getTime() > nowDate.getTime(),
      )
      if (groupSubs.length > 0 && !sub) {
        throw new AppError(400, "GROUP_SUBSCRIPTION_INACTIVE", "This group subscription has ended.")
      }

      if (normalizeGroupRole(invite.role) === "member") {
        const [seatRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(schema.groupMembers)
          .where(
            and(
              eq(schema.groupMembers.group_id, group.id),
              eq(schema.groupMembers.role, "member"),
              activeSeatFilter(nowDate),
            ),
          )
        if ((seatRow?.count ?? 0) >= lockedGroup.seat_count) {
          throw new AppError(409, "NO_SEATS_AVAILABLE", "This group has no free seats.")
        }
      }

      const [created] = await tx
        .insert(schema.groupMembers)
        .values({
          group_id: group.id,
          user_id: user.id,
          role: normalizeGroupRole(invite.role),
          seat_plan: normalizeGroupRole(invite.role) === "member" ? invite.seat_plan : null,
          ends_at: sub ? sub.current_period_end : null,
          joined_at: nowDate,
        })
        .returning()

      await tx
        .update(schema.groupInvites)
        .set({ accepted_at: nowDate })
        .where(eq(schema.groupInvites.id, invite.id))

      return {
        role: normalizeGroupRole(created!.role),
        seat_plan: created!.seat_plan,
        ends_at: created!.ends_at,
        already_member: false,
      }
    })

    return c.json({
      group_id: group.id,
      role: outcome.role,
      seat_plan: outcome.seat_plan,
      ends_at: outcome.ends_at ? outcome.ends_at.toISOString() : null,
      seats: await groupSeats(group.id, group.seat_count),
      already_member: outcome.already_member,
    })
  })

  router.get("/groups/:groupId", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { user, membership } = await requireStaff(c, groupId)
    const group = await loadGroup(groupId)
    const nowDate = new Date(deps.now())
    const [seats, sub, memberRows, inviteRows] = await Promise.all([
      groupSeats(group.id, group.seat_count),
      getActiveGroupSubscription(deps.db, group.id, nowDate),
      deps.db
        .select({
          user_id: schema.groupMembers.user_id,
          role: schema.groupMembers.role,
          seat_plan: schema.groupMembers.seat_plan,
          ends_at: schema.groupMembers.ends_at,
          grade_shared_at: schema.groupMembers.grade_shared_at,
          joined_at: schema.groupMembers.joined_at,
          display_name: schema.users.display_name,
          email: schema.users.email,
          user_updated_at: schema.users.updated_at,
        })
        .from(schema.groupMembers)
        .innerJoin(schema.users, eq(schema.groupMembers.user_id, schema.users.id))
        .where(and(eq(schema.groupMembers.group_id, group.id), activeSeatFilter(nowDate)))
        .orderBy(asc(schema.groupMembers.joined_at)),
      deps.db
        .select()
        .from(schema.groupInvites)
        .where(eq(schema.groupInvites.group_id, group.id))
        .orderBy(desc(schema.groupInvites.created_at)),
    ])

    const memberIds = memberRows.map((row) => row.user_id)
    const [averageRows, activeRows] = memberIds.length
      ? await Promise.all([
          deps.db
            .select({
              user_id: schema.sessions.user_id,
              average: sql<number>`round(avg(${schema.grades.total})::numeric, 1)::float8`,
            })
            .from(schema.grades)
            .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
            .where(and(inArray(schema.sessions.user_id, memberIds), eq(schema.sessions.status, "graded")))
            .groupBy(schema.sessions.user_id),
          deps.db
            .select({
              user_id: schema.sessions.user_id,
              last_active_at: sql<Date>`max(${schema.sessions.created_at})`,
            })
            .from(schema.sessions)
            .where(inArray(schema.sessions.user_id, memberIds))
            .groupBy(schema.sessions.user_id),
        ])
      : [[], []]

    const averageByUser = new Map(averageRows.map((row) => [row.user_id, row.average]))
    const lastActiveByUser = new Map(
      activeRows.map((row) => [row.user_id, row.last_active_at ? new Date(row.last_active_at) : null]),
    )

    const members = memberRows.map((row) => {
      const role = normalizeGroupRole(row.role)
      const allowed = canViewMemberGrades({
        role: membership.role,
        visibility: normalizeGradeVisibility(group.grade_visibility),
        isSelf: row.user_id === user.id,
        gradesShared: row.grade_shared_at !== null,
      })
      const lastSession = lastActiveByUser.get(row.user_id) ?? null
      const lastActive =
        lastSession && lastSession.getTime() > row.user_updated_at.getTime() ? lastSession : row.user_updated_at
      return {
        user_id: row.user_id,
        display_name: row.display_name,
        email: row.email,
        role,
        seat_plan: row.seat_plan,
        joined_at: row.joined_at.toISOString(),
        ends_at: row.ends_at ? row.ends_at.toISOString() : null,
        grade_shared: row.grade_shared_at !== null,
        last_active_at: lastActive.toISOString(),
        average_score: allowed ? (averageByUser.get(row.user_id) ?? null) : null,
      }
    })

    return c.json({
      id: group.id,
      name: group.name,
      grade_visibility: normalizeGradeVisibility(group.grade_visibility),
      teach_lock: teachLockSettingFromDb(group.teach_lock),
      role: membership.role,
      seats,
      period_end: sub ? sub.current_period_end.toISOString() : null,
      members,
      invites: inviteRows.map(serializeInvite),
    })
  })

  router.patch("/groups/:groupId/settings", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { membership } = await requireOwner(c, groupId)
    const body = SettingsSchema.parse(await c.req.json())
    const updates: Partial<typeof schema.groups.$inferInsert> = {}
    if (body.name !== undefined) updates.name = body.name
    if (body.grade_visibility !== undefined) updates.grade_visibility = body.grade_visibility
    if (body.teach_lock !== undefined) updates.teach_lock = teachLockDbValue(body.teach_lock)
    if (Object.keys(updates).length > 0) {
      await deps.db.update(schema.groups).set(updates).where(eq(schema.groups.id, groupId))
    }
    const group = await loadGroup(groupId)
    return c.json({
      id: group.id,
      name: group.name,
      grade_visibility: normalizeGradeVisibility(group.grade_visibility),
      teach_lock: teachLockSettingFromDb(group.teach_lock),
      role: membership.role,
      seats: await groupSeats(group.id, group.seat_count),
    })
  })

  router.post("/groups/:groupId/invites", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { user, membership } = await requireOwner(c, groupId)
    const body = InviteSchema.parse(await c.req.json())
    const group = await loadGroup(groupId)
    const email = body.email.toLowerCase()
    if (email === user.email.toLowerCase()) {
      throw new AppError(400, "INVITE_SELF", "You cannot invite yourself.")
    }

    const [existingMember] = await deps.db
      .select({ id: schema.groupMembers.id })
      .from(schema.groupMembers)
      .innerJoin(schema.users, eq(schema.groupMembers.user_id, schema.users.id))
      .where(
        and(
          eq(schema.groupMembers.group_id, group.id),
          eq(schema.users.email, email),
          activeSeatFilter(new Date(deps.now())),
        ),
      )
    if (existingMember) {
      throw new AppError(409, "ALREADY_MEMBER", "This person is already in the group.")
    }

    await deps.db
      .delete(schema.groupInvites)
      .where(
        and(
          eq(schema.groupInvites.group_id, group.id),
          eq(schema.groupInvites.email, email),
          isNull(schema.groupInvites.accepted_at),
        ),
      )

    const expiresAt = new Date(deps.now() + GROUP_INVITE_TTL_MS)
    const sub = await getActiveGroupSubscription(deps.db, group.id, new Date(deps.now()))
    const seatPlan: GroupSeatPlan | null =
      body.role === "instructor" ? null : (body.seat_plan ?? (sub?.plan === "mentored" ? "mentored" : "solo"))

    const [invite] = await deps.db
      .insert(schema.groupInvites)
      .values({
        group_id: group.id,
        email,
        role: body.role,
        seat_plan: seatPlan,
        expires_at: expiresAt,
        created_at: new Date(deps.now()),
      })
      .returning()

    const payload: GroupInviteTokenPayload = {
      kind: "group_invite",
      inviteId: invite!.id,
      groupId: group.id,
      email,
      exp: expiresAt.getTime(),
    }
    const token = signToken(payload, deps.authSecret)
    await deps.db
      .update(schema.groupInvites)
      .set({ token_hash: hashToken(token) })
      .where(eq(schema.groupInvites.id, invite!.id))

    const inviteUrl = `${deps.webUrl.replace(/\/$/, "")}/groups/join?token=${encodeURIComponent(token)}`
    await deps.mailer.send(
      buildGroupInviteEmail({
        to: email,
        groupName: group.name,
        ownerName: user.display_name,
        inviteUrl,
        role: body.role,
      }),
    )

    return c.json({ invite: { ...serializeInvite(invite!), seat_plan: seatPlan }, role: membership.role }, 201)
  })

  router.delete("/groups/:groupId/invites/:inviteId", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    await requireOwner(c, groupId)
    const inviteId = z.string().uuid().parse(c.req.param("inviteId"))
    await deps.db
      .delete(schema.groupInvites)
      .where(and(eq(schema.groupInvites.id, inviteId), eq(schema.groupInvites.group_id, groupId)))
    return c.json({ ok: true })
  })

  router.delete("/groups/:groupId/members/:userId", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { membership } = await requireOwner(c, groupId)
    const targetUserId = z.string().uuid().parse(c.req.param("userId"))
    const [target] = await deps.db
      .select()
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.group_id, groupId),
          eq(schema.groupMembers.user_id, targetUserId),
          activeSeatFilter(new Date(deps.now())),
        ),
      )
    if (!target) {
      throw new AppError(404, "GROUP_MEMBER_NOT_FOUND", "Group member not found.")
    }
    if (target.role === "owner" || targetUserId === membership.ownerUserId) {
      throw new AppError(400, "CANNOT_REMOVE_OWNER", "The group owner cannot be removed.")
    }
    await deps.db.delete(schema.groupMembers).where(eq(schema.groupMembers.id, target.id))
    const group = await loadGroup(groupId)
    return c.json({ ok: true, removed_user_id: targetUserId, seats: await groupSeats(groupId, group.seat_count) })
  })

  router.patch("/groups/:groupId/members/:userId", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { membership } = await requireOwner(c, groupId)
    const body = MemberUpdateSchema.parse(await c.req.json())
    const targetUserId = z.string().uuid().parse(c.req.param("userId"))
    const group = await loadGroup(groupId)
    const nowDate = new Date(deps.now())
    const [target] = await deps.db
      .select()
      .from(schema.groupMembers)
      .where(
        and(
          eq(schema.groupMembers.group_id, groupId),
          eq(schema.groupMembers.user_id, targetUserId),
          activeSeatFilter(nowDate),
        ),
      )
    if (!target) {
      throw new AppError(404, "GROUP_MEMBER_NOT_FOUND", "Group member not found.")
    }
    if (target.role === "owner" || targetUserId === membership.ownerUserId) {
      throw new AppError(400, "CANNOT_CHANGE_OWNER", "The group owner cannot be changed.")
    }

    const oldRole = normalizeGroupRole(target.role)
    const oldSeatPlan = target.seat_plan
    const nextRole = body.role ?? oldRole
    const sub = await getActiveGroupSubscription(deps.db, groupId, nowDate)
    const nextSeatPlan: GroupSeatPlan | null =
      nextRole === "instructor"
        ? null
        : (body.seat_plan ?? (oldSeatPlan === "mentored" ? "mentored" : sub?.plan === "mentored" ? "mentored" : "solo"))

    if (oldRole === "instructor" && nextRole === "member") {
      const seats = await groupSeats(groupId, group.seat_count)
      if (seats.available < 1) {
        throw new AppError(409, "NO_SEATS_AVAILABLE", "This group has no free seats.")
      }
    }

    const upgradingToMentored = nextRole === "member" && nextSeatPlan === "mentored" && oldSeatPlan !== "mentored"
    let checkout: Awaited<ReturnType<typeof createGroupSeatUpgradeCheckout>> | undefined

    // A mentored seat is paid before it activates. The settlement path applies
    // the seat change and queues the Step 35 matching job.
    if (upgradingToMentored && oldRole === "member" && sub) {
      checkout = await createGroupSeatUpgradeCheckout({
        db: deps.db,
        flutterwave: deps.flutterwave,
        user: c.get("user")!,
        groupId,
        memberUserId: targetUserId,
        apiUrl: deps.apiUrl,
        ngnPricesJson: deps.ngnPricesJson,
        now: deps.now,
      })
      if (checkout) {
        return c.json({
          member: {
            user_id: targetUserId,
            role: oldRole,
            seat_plan: oldSeatPlan,
          },
          pending_seat_plan: nextSeatPlan,
          seats: await groupSeats(groupId, group.seat_count),
          checkout,
        })
      }
    }

    await deps.db
      .update(schema.groupMembers)
      .set({ role: nextRole, seat_plan: nextSeatPlan })
      .where(eq(schema.groupMembers.id, target.id))

    if (nextRole === "member" && nextSeatPlan === "mentored" && oldSeatPlan !== "mentored") {
      await enqueueJob(deps.db, {
        kind: GROUP_SEAT_MATCHING_JOB_KIND,
        payload: { group_id: groupId, member_user_id: targetUserId, action: "assign" },
        runAt: nowDate,
        createdAt: nowDate,
      })
    } else if (nextRole === "member" && nextSeatPlan === "solo" && oldSeatPlan === "mentored") {
      await enqueueJob(deps.db, {
        kind: GROUP_SEAT_MATCHING_JOB_KIND,
        payload: { group_id: groupId, member_user_id: targetUserId, action: "end" },
        runAt: nowDate,
        createdAt: nowDate,
      })
    }

    return c.json({
      member: {
        user_id: targetUserId,
        role: nextRole,
        seat_plan: nextSeatPlan,
      },
      seats: await groupSeats(groupId, group.seat_count),
      checkout: checkout ?? null,
    })
  })

  router.post("/groups/:groupId/me/share-grades", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const user = c.get("user")!
    const body = ShareGradesSchema.parse(await c.req.json())
    const membership = await getActiveMembership(deps.db, user.id, groupId, new Date(deps.now()))
    if (!membership) {
      throw new AppError(404, "GROUP_NOT_FOUND", "Group not found.")
    }
    const sharedAt = body.shared ? new Date(deps.now()) : null
    await deps.db
      .update(schema.groupMembers)
      .set({ grade_shared_at: sharedAt })
      .where(
        and(
          eq(schema.groupMembers.group_id, groupId),
          eq(schema.groupMembers.user_id, user.id),
        ),
      )
    return c.json({ shared: body.shared, grade_shared: body.shared })
  })

  router.get("/groups/:groupId/members/:userId/grades", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { membership } = await requireStaff(c, groupId)
    const targetUserId = z.string().uuid().parse(c.req.param("userId"))
    const nowDate = new Date(deps.now())
    const isSelf = targetUserId === c.get("user")!.id
    const learnerMembership = await getActiveMembership(deps.db, targetUserId, groupId, nowDate)
    if (!learnerMembership) {
      throw new AppError(404, "GROUP_MEMBER_NOT_FOUND", "Group member not found.")
    }
    const allowed = canViewMemberGrades({
      role: membership.role,
      visibility: learnerMembership.gradeVisibility,
      isSelf,
      gradesShared: learnerMembership.gradeSharedAt !== null,
    })
    if (!allowed) {
      throw new AppError(403, "GRADE_VISIBILITY_RESTRICTED", "This group keeps member grades private.")
    }

    const sessionRows = await deps.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.user_id, targetUserId), eq(schema.sessions.status, "graded")))
      .orderBy(desc(schema.sessions.created_at))
    const sessionIds = sessionRows.map((row) => row.id)
    const [gradeRows, recordRows] = sessionIds.length
      ? await Promise.all([
          deps.db
            .select()
            .from(schema.grades)
            .where(inArray(schema.grades.session_id, sessionIds))
            .orderBy(asc(schema.grades.prompt_index)),
          deps.db
            .select()
            .from(schema.sessionRecords)
            .where(inArray(schema.sessionRecords.session_id, sessionIds)),
        ])
      : [[], []]
    const latestCorrections = await getLatestCorrections(
      deps.db,
      gradeRows.map((grade) => grade.id),
    )
    const recordBySession = new Map(recordRows.map((row) => [row.session_id, row.redacted_json]))
    const gradesBySession = new Map<string, typeof gradeRows>()
    for (const grade of gradeRows) {
      const list = gradesBySession.get(grade.session_id) ?? []
      list.push(grade)
      gradesBySession.set(grade.session_id, list)
    }

    return c.json({
      member: {
        user_id: targetUserId,
        role: learnerMembership.role,
        seat_plan: learnerMembership.seatPlan,
        grade_shared: learnerMembership.gradeSharedAt !== null,
      },
      sessions: sessionRows.map((session) => {
        const grades = gradesBySession.get(session.id) ?? []
        const effective = grades.map((grade) => {
          const correction = latestCorrections.get(grade.id)
          return {
            grade,
            correction,
            scores: correction ? correction.scores : grade.scores,
            total: correction ? correction.total : grade.total,
          }
        })
        const score =
          effective.length > 0
            ? Math.round((effective.reduce((sum, item) => sum + item.total, 0) / effective.length) * 10) / 10
            : null
        return {
          id: session.id,
          project_title: session.project_title,
          created_at: session.created_at.toISOString(),
          graded_at: session.graded_at ? session.graded_at.toISOString() : null,
          score,
          prompts: effective.map(({ grade, correction, scores, total }) => ({
            id: grade.id,
            prompt_index: grade.prompt_index,
            text: extractPromptText(recordBySession.get(session.id), grade.prompt_index),
            scores,
            reasons: grade.reasons,
            total,
            original_scores: grade.scores,
            original_total: grade.total,
            correction: correction
              ? {
                  feedback: correction.feedback,
                  reviewer_name: correction.reviewer_name,
                  created_at: correction.created_at.toISOString(),
                  total: correction.total,
                }
              : null,
            improved_prompt: grade.improved_prompt,
            confidence: grade.confidence,
            model_used: grade.model_used,
          })),
        }
      }),
    })
  })

  router.get("/groups/:groupId/review-queue", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { membership } = await requireStaff(c, groupId)
    const nowDate = new Date(deps.now())
    const group = await loadGroup(groupId)
    const memberRows = await deps.db
      .select({
        user_id: schema.groupMembers.user_id,
        display_name: schema.users.display_name,
        grade_shared_at: schema.groupMembers.grade_shared_at,
      })
      .from(schema.groupMembers)
      .innerJoin(schema.users, eq(schema.groupMembers.user_id, schema.users.id))
      .where(
        and(
          eq(schema.groupMembers.group_id, group.id),
          eq(schema.groupMembers.role, "member"),
          activeSeatFilter(nowDate),
        ),
      )
    const visibleMembers = memberRows.filter((row) =>
      canViewMemberGrades({
        role: membership.role,
        visibility: normalizeGradeVisibility(group.grade_visibility),
        isSelf: false,
        gradesShared: row.grade_shared_at !== null,
      }),
    )
    if (visibleMembers.length === 0) {
      return c.json({ items: [] })
    }

    const memberByUser = new Map(visibleMembers.map((row) => [row.user_id, row]))
    const weekStart = weekStartUtc(nowDate)
    const sessionRows = await deps.db
      .select({
        id: schema.sessions.id,
        user_id: schema.sessions.user_id,
        project_title: schema.sessions.project_title,
        created_at: schema.sessions.created_at,
      })
      .from(schema.sessions)
      .where(
        and(
          inArray(schema.sessions.user_id, visibleMembers.map((row) => row.user_id)),
          eq(schema.sessions.status, "graded"),
          gt(schema.sessions.created_at, weekStart),
        ),
      )
    if (sessionRows.length === 0) {
      return c.json({ items: [] })
    }

    const sessionById = new Map(sessionRows.map((row) => [row.id, row]))
    const gradeRows = await deps.db
      .select()
      .from(schema.grades)
      .where(inArray(schema.grades.session_id, sessionRows.map((row) => row.id)))
    if (gradeRows.length === 0) {
      return c.json({ items: [] })
    }

    const gradeIds = gradeRows.map((row) => row.id)
    const [correctionRows, disputeRows, recordRows] = await Promise.all([
      deps.db
        .select({ grade_id: schema.corrections.grade_id })
        .from(schema.corrections)
        .where(inArray(schema.corrections.grade_id, gradeIds)),
      deps.db
        .select({ target_id: schema.auditLog.target_id })
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.action, "grade.disputed"),
            eq(schema.auditLog.target_type, "grade"),
            inArray(schema.auditLog.target_id, gradeIds),
          ),
        ),
      deps.db
        .select()
        .from(schema.sessionRecords)
        .where(inArray(schema.sessionRecords.session_id, sessionRows.map((row) => row.id))),
    ])
    const corrected = new Set(correctionRows.map((row) => row.grade_id))
    const disputed = new Set(disputeRows.map((row) => row.target_id))
    const recordBySession = new Map(recordRows.map((row) => [row.session_id, row.redacted_json]))

    const byMember = new Map<string, typeof gradeRows>()
    for (const grade of gradeRows) {
      if (corrected.has(grade.id)) continue
      const session = sessionById.get(grade.session_id)
      if (!session) continue
      const list = byMember.get(session.user_id) ?? []
      list.push(grade)
      byMember.set(session.user_id, list)
    }

    const items: Array<{
      member_id: string
      member_name: string
      grade_id: string
      session_id: string
      project_title: string
      prompt_index: number
      prompt_text: string
      scores: unknown
      reasons: unknown
      total: number
      confidence: number
      model_used: string
      disputed: boolean
    }> = []
    for (const [userId, grades] of byMember) {
      const member = memberByUser.get(userId)
      if (!member) continue
      const sorted = [...grades].sort((a, b) => {
        const aDisputed = disputed.has(a.id) ? 1 : 0
        const bDisputed = disputed.has(b.id) ? 1 : 0
        if (aDisputed !== bDisputed) return bDisputed - aDisputed
        if (a.total !== b.total) return a.total - b.total
        if (a.confidence !== b.confidence) return a.confidence - b.confidence
        return a.created_at.getTime() - b.created_at.getTime()
      })
      for (const grade of sorted.slice(0, GROUP_REVIEW_QUEUE_LIMIT)) {
        const session = sessionById.get(grade.session_id)!
        items.push({
          member_id: userId,
          member_name: member.display_name,
          grade_id: grade.id,
          session_id: session.id,
          project_title: session.project_title,
          prompt_index: grade.prompt_index,
          prompt_text: extractPromptText(recordBySession.get(session.id), grade.prompt_index),
          scores: grade.scores,
          reasons: grade.reasons,
          total: grade.total,
          confidence: grade.confidence,
          model_used: grade.model_used,
          disputed: disputed.has(grade.id),
        })
      }
    }

    return c.json({ items })
  })

  router.post("/groups/:groupId/review-queue/:gradeId", authMiddleware, async (c) => {
    const groupId = c.req.param("groupId")
    const { user, membership } = await requireStaff(c, groupId)
    const body = ReviewSchema.parse(await c.req.json())
    const gradeId = z.string().uuid().parse(c.req.param("gradeId"))
    const nowDate = new Date(deps.now())

    const [row] = await deps.db
      .select({
        grade: schema.grades,
        learner_user_id: schema.sessions.user_id,
      })
      .from(schema.grades)
      .innerJoin(schema.sessions, eq(schema.grades.session_id, schema.sessions.id))
      .where(eq(schema.grades.id, gradeId))
    if (!row) {
      throw new AppError(404, "GRADE_NOT_FOUND", "Grade not found.")
    }
    const learnerMembership = await getActiveMembership(deps.db, row.learner_user_id, groupId, nowDate)
    if (!learnerMembership) {
      throw new AppError(404, "GROUP_MEMBER_NOT_FOUND", "Group member not found.")
    }
    const allowed = canViewMemberGrades({
      role: membership.role,
      visibility: learnerMembership.gradeVisibility,
      isSelf: row.learner_user_id === user.id,
      gradesShared: learnerMembership.gradeSharedAt !== null,
    })
    if (!allowed) {
      throw new AppError(403, "GRADE_VISIBILITY_RESTRICTED", "This group keeps member grades private.")
    }

    const [correction] = await deps.db
      .insert(schema.corrections)
      .values({
        grade_id: gradeId,
        reviewer_user_id: user.id,
        scores: body.scores,
        feedback: body.feedback,
        created_at: nowDate,
      })
      .returning()

    return c.json(
      {
        correction: {
          id: correction!.id,
          grade_id: correction!.grade_id,
          reviewer_user_id: correction!.reviewer_user_id,
          scores: correction!.scores,
          feedback: correction!.feedback,
          created_at: correction!.created_at.toISOString(),
        },
      },
      201,
    )
  })

  return router
}
