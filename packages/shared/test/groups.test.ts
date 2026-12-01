import { describe, expect, it } from "vitest"
import {
  canViewMemberGrades,
  teachLockDbValue,
  teachLockSettingFromDb,
} from "../src/groups.js"

describe("group grade visibility", () => {
  it("lets the owner see every member grade", () => {
    for (const visibility of ["owner_only", "owner_and_member", "member_decides"] as const) {
      expect(
        canViewMemberGrades({ role: "owner", visibility, isSelf: false, gradesShared: false }),
      ).toBe(true)
    }
  })

  it("hides a member's own grades only in owner_only", () => {
    expect(
      canViewMemberGrades({ role: "member", visibility: "owner_only", isSelf: true, gradesShared: false }),
    ).toBe(false)
    expect(
      canViewMemberGrades({
        role: "member",
        visibility: "owner_and_member",
        isSelf: true,
        gradesShared: false,
      }),
    ).toBe(true)
    expect(
      canViewMemberGrades({ role: "member", visibility: "member_decides", isSelf: true, gradesShared: false }),
    ).toBe(true)
  })

  it("gives instructors owner_and_member access and member_decides access only after sharing", () => {
    expect(
      canViewMemberGrades({
        role: "instructor",
        visibility: "owner_only",
        isSelf: false,
        gradesShared: true,
      }),
    ).toBe(false)
    expect(
      canViewMemberGrades({
        role: "instructor",
        visibility: "owner_and_member",
        isSelf: false,
        gradesShared: false,
      }),
    ).toBe(true)
    expect(
      canViewMemberGrades({
        role: "instructor",
        visibility: "member_decides",
        isSelf: false,
        gradesShared: false,
      }),
    ).toBe(false)
    expect(
      canViewMemberGrades({
        role: "instructor",
        visibility: "member_decides",
        isSelf: false,
        gradesShared: true,
      }),
    ).toBe(true)
  })

  it("maps the on and off setting to the class lock", () => {
    expect(teachLockDbValue("on")).toBe("class")
    expect(teachLockDbValue("off")).toBe("none")
    expect(teachLockSettingFromDb("class")).toBe("on")
    expect(teachLockSettingFromDb("none")).toBe("off")
  })
})
