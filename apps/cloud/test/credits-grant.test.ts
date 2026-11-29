import { eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { getCreditBalance, grantCreditsByEmail, insertCreditEntry } from "../src/credits.js"
import { schema } from "../src/db/schema.js"
import { createTestDatabase, type TestDatabase } from "./helpers/db.js"

describe("admin credit grants", () => {
  let testDb: TestDatabase

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })

  afterAll(async () => {
    if (testDb) await testDb.close()
  })

  it("grants credits by email and returns the new balance", async () => {
    const [user] = await testDb.db
      .insert(schema.users)
      .values({
        email: "grant@example.com",
        display_name: "Grant Learner",
        dob: "1995-01-01",
        account_kind: "adult",
        status: "active",
      })
      .returning()

    const granted = await grantCreditsByEmail(testDb.db, " GRANT@example.com ", 5)
    expect(granted).toEqual({ email: "grant@example.com", displayName: "Grant Learner", balance: 5 })
    expect(await getCreditBalance(testDb.db, user!.id)).toBe(5)

    const ledger = await testDb.db.select().from(schema.creditLedger).where(eq(schema.creditLedger.user_id, user!.id))
    expect(ledger).toHaveLength(1)
    expect(ledger[0]).toMatchObject({ delta: 5, reason: "admin_grant" })
  })

  it("returns undefined for an unknown email and does not create a ledger row", async () => {
    const before = await testDb.db.select().from(schema.creditLedger)
    expect(await grantCreditsByEmail(testDb.db, "missing@example.com", 5)).toBeUndefined()
    expect(await testDb.db.select().from(schema.creditLedger)).toHaveLength(before.length)
  })

  it("rejects a zero grant through the ledger guard", async () => {
    await expect(
      insertCreditEntry(testDb.db, { userId: "11111111-1111-4111-8111-111111111111", amount: 0, reason: "admin_grant" }),
    ).rejects.toThrow()
  })
})
