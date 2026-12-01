import { canViewMemberGrades, type GradeVisibilityInput } from "@pendix/shared/groups"
import type { GradeVisibility, GroupRole } from "@pendix/shared/types"
import { and, eq, gt, isNull, or, sql } from "drizzle-orm"
import type { CloudDatabase } from "./db/index.js"
import { schema } from "./db/schema.js"

export interface ActiveGroupMembership {
  readonly groupId: string
  readonly groupName: string
  readonly ownerUserId: string
  readonly role: GroupRole
  readonly seatPlan: string | null
  readonly endsAt: Date | null
  readonly gradeSharedAt: Date | null
  readonly gradeVisibility: GradeVisibility
  readonly teachLock: string
  readonly seatCount: number
}

const ACTIVE_MEMBER_SQL = (now: Date) => or(isNull(schema.groupMembers.ends_at), gt(schema.groupMembers.ends_at, now))

export async function getActiveMemberships(
  db: CloudDatabase,
  userId: string,
  now: Date,
): Promise<readonly ActiveGroupMembership[]> {
  const rows = await db
    .select({
      groupId: schema.groups.id,
      groupName: schema.groups.name,
      ownerUserId: schema.groups.owner_user_id,
      role: schema.groupMembers.role,
      seatPlan: schema.groupMembers.seat_plan,
      endsAt: schema.groupMembers.ends_at,
      gradeSharedAt: schema.groupMembers.grade_shared_at,
      gradeVisibility: schema.groups.grade_visibility,
      teachLock: schema.groups.teach_lock,
      seatCount: schema.groups.seat_count,
    })
    .from(schema.groupMembers)
    .innerJoin(schema.groups, eq(schema.groupMembers.group_id, schema.groups.id))
    .where(and(eq(schema.groupMembers.user_id, userId), ACTIVE_MEMBER_SQL(now)))

  return rows.map((row) => ({
    ...row,
    role: normalizeGroupRole(row.role),
    gradeVisibility: normalizeGradeVisibility(row.gradeVisibility),
  }))
}

export async function getActiveMembership(
  db: CloudDatabase,
  userId: string,
  groupId: string,
  now: Date,
): Promise<ActiveGroupMembership | undefined> {
  const rows = await getActiveMemberships(db, userId, now)
  return rows.find((row) => row.groupId === groupId)
}

export async function getSeatCounts(
  db: CloudDatabase,
  groupId: string,
  seatCount: number,
  now: Date,
): Promise<{ readonly total: number; readonly used: number; readonly available: number }> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.groupMembers)
    .where(
      and(
        eq(schema.groupMembers.group_id, groupId),
        eq(schema.groupMembers.role, "member"),
        ACTIVE_MEMBER_SQL(now),
      ),
    )
  const used = row?.count ?? 0
  return { total: seatCount, used, available: Math.max(0, seatCount - used) }
}

export async function getActiveGroupSubscription(
  db: CloudDatabase,
  groupId: string,
  now: Date,
): Promise<typeof schema.subscriptions.$inferSelect | undefined> {
  const [row] = await db
    .select()
    .from(schema.subscriptions)
    .where(
      and(
        eq(schema.subscriptions.group_id, groupId),
        eq(schema.subscriptions.status, "active"),
        gt(schema.subscriptions.current_period_end, now),
      ),
    )
  return row
}

export type GradeAccess =
  | {
      readonly status: "allowed"
      readonly groupId: string
      readonly role: GroupRole
      readonly visibility: GradeVisibility
      readonly gradesShared: boolean
    }
  | {
      readonly status: "denied"
      readonly groupId: string
      readonly role: GroupRole
      readonly visibility: GradeVisibility
      readonly gradesShared: boolean
    }
  | { readonly status: "unrelated" }

export async function resolveGradeAccess(
  db: CloudDatabase,
  viewerId: string,
  learnerId: string,
  now: Date,
): Promise<GradeAccess> {
  if (viewerId === learnerId) {
    const memberships = await getActiveMemberships(db, learnerId, now)
    if (memberships.length === 0) return { status: "allowed", groupId: "", role: "owner", visibility: "owner_only", gradesShared: false }
    const selfRows = memberships.map((membership) => ({
      membership,
      allowed: canViewMemberGrades({
        role: membership.role,
        visibility: membership.gradeVisibility,
        isSelf: true,
        gradesShared: membership.gradeSharedAt !== null,
      }),
    }))
    if (selfRows.every((row) => row.allowed)) {
      const first = selfRows[0]!.membership
      return {
        status: "allowed",
        groupId: first.groupId,
        role: first.role,
        visibility: first.gradeVisibility,
        gradesShared: first.gradeSharedAt !== null,
      }
    }
    const denied = selfRows.find((row) => !row.allowed)!.membership
    return {
      status: "denied",
      groupId: denied.groupId,
      role: denied.role,
      visibility: denied.gradeVisibility,
      gradesShared: denied.gradeSharedAt !== null,
    }
  }

  const [viewerRows, learnerRows] = await Promise.all([
    getActiveMemberships(db, viewerId, now),
    getActiveMemberships(db, learnerId, now),
  ])
  const viewerStaff = viewerRows.filter((row) => row.role === "owner" || row.role === "instructor")
  const learnerByGroup = new Map(learnerRows.map((row) => [row.groupId, row]))

  let denied: ActiveGroupMembership | undefined
  for (const viewer of viewerStaff) {
    const learner = learnerByGroup.get(viewer.groupId)
    if (!learner) continue
    const input: GradeVisibilityInput = {
      role: viewer.role,
      visibility: viewer.gradeVisibility,
      isSelf: false,
      gradesShared: learner.gradeSharedAt !== null,
    }
    if (canViewMemberGrades(input)) {
      return {
        status: "allowed",
        groupId: viewer.groupId,
        role: viewer.role,
        visibility: viewer.gradeVisibility,
        gradesShared: learner.gradeSharedAt !== null,
      }
    }
    denied = viewer
  }

  if (denied) {
    return {
      status: "denied",
      groupId: denied.groupId,
      role: denied.role,
      visibility: denied.gradeVisibility,
      gradesShared: false,
    }
  }
  return { status: "unrelated" }
}

export function normalizeGroupRole(value: string): GroupRole {
  if (value === "owner" || value === "instructor") return value
  return "member"
}

export function normalizeGradeVisibility(value: string): GradeVisibility {
  if (value === "owner_only" || value === "member_decides") return value
  return "owner_and_member"
}
