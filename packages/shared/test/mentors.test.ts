import { describe, expect, it } from "vitest"
import {
  MENTOR_COUNTRIES,
  MENTOR_LANGUAGES,
  MENTOR_STACKS,
  MENTOR_STATUSES,
  mentorCountryByCode,
} from "../src/mentors.js"

describe("mentor shared lists", () => {
  it("has unique country, language and stack ids", () => {
    expect(new Set(MENTOR_COUNTRIES.map((item) => item.code)).size).toBe(MENTOR_COUNTRIES.length)
    expect(new Set(MENTOR_LANGUAGES.map((item) => item.id)).size).toBe(MENTOR_LANGUAGES.length)
    expect(new Set(MENTOR_STACKS.map((item) => item.id)).size).toBe(MENTOR_STACKS.length)
  })

  it("looks up a Flutterwave payout country", () => {
    expect(mentorCountryByCode("ng")).toMatchObject({ code: "NG", name: "Nigeria", currency: "NGN" })
    expect(mentorCountryByCode("US")).toBeUndefined()
    expect(MENTOR_COUNTRIES.every((country) => /^[A-Z]{3}$/.test(country.currency))).toBe(true)
  })

  it("lists every mentor status", () => {
    expect(MENTOR_STATUSES).toContain("applied")
    expect(MENTOR_STATUSES).toContain("test_passed")
    expect(MENTOR_STATUSES).toContain("test_failed")
    expect(MENTOR_STATUSES).toContain("probation")
    expect(MENTOR_STATUSES).toContain("active")
    expect(MENTOR_STATUSES).toContain("removed")
  })
})
