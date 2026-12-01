import { createDatabase } from "../apps/cloud/src/db/index.js"
import { loadEnv } from "../apps/cloud/src/env.js"

const email = process.argv[2]?.trim().toLowerCase()
if (!email || !email.includes("@")) {
  console.error("Usage: bun scripts/make-admin.ts <email>")
  process.exit(1)
}

const env = loadEnv()
const database = createDatabase(env.DATABASE_URL)

try {
  const [user] = await database.sql<{ id: string; role: string }[]>`
    SELECT id, role FROM users WHERE email = ${email} LIMIT 1
  `
  if (!user) {
    console.error(`No user found with email ${email}.`)
    process.exitCode = 1
  } else {
    await database.sql`
      UPDATE users SET role = 'admin', updated_at = now() WHERE id = ${user.id}
    `
    await database.sql`
      INSERT INTO audit_log (actor_user_id, action, target_type, target_id, before, after, created_at)
      VALUES (
        NULL,
        'admin.make',
        'user',
        ${user.id},
        ${JSON.stringify({ role: user.role })}::jsonb,
        ${JSON.stringify({ role: "admin" })}::jsonb,
        now()
      )
    `
    console.log(`${email} is now an admin.`)
  }
} finally {
  await database.close()
}
