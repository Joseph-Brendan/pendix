import type { GradeVisibility } from "./types.js"

export const GROUP_TEACH_LOCK_SETTINGS = ["on", "off"] as const
export type GroupTeachLockSetting = (typeof GROUP_TEACH_LOCK_SETTINGS)[number]

export const GROUP_SEAT_PLANS = ["solo", "mentored"] as const
export type GroupSeatPlan = (typeof GROUP_SEAT_PLANS)[number]

export const GROUP_GRADE_VISIBILITIES = [
  "owner_only",
  "owner_and_member",
  "member_decides",
] as const satisfies readonly GradeVisibility[]
export type GroupGradeVisibility = (typeof GROUP_GRADE_VISIBILITIES)[number]

export const GROUP_REVIEW_QUEUE_LIMIT = 10

export function teachLockSettingFromDb(value: string | null | undefined): GroupTeachLockSetting {
  return value === "class" ? "on" : "off"
}

export function teachLockDbValue(value: GroupTeachLockSetting): "class" | "none" {
  return value === "on" ? "class" : "none"
}

export interface GradeVisibilityInput {
  readonly role: "owner" | "instructor" | "member"
  readonly visibility: GradeVisibility
  readonly isSelf: boolean
  readonly gradesShared: boolean
}

/**
 * The owner always sees every grade. A member sees their own grades unless the
 * owner chose owner_only. An instructor sees cohort grades when the owner chose
 * owner_and_member, or in member_decides only after that member shares.
 */
export function canViewMemberGrades(input: GradeVisibilityInput): boolean {
  if (input.isSelf) return input.role === "owner" || input.visibility !== "owner_only"
  if (input.role === "owner") return true
  if (input.role === "instructor") {
    if (input.visibility === "owner_only") return false
    if (input.visibility === "owner_and_member") return true
    return input.gradesShared
  }
  return false
}
