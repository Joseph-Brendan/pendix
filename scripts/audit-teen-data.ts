import { randomUUID } from "node:crypto"
import { createApp } from "../apps/cloud/src/app.js"
import { createFakeFlutterwaveClient } from "../apps/cloud/src/billing/flutterwave.js"
import { createLogger } from "../apps/cloud/src/logger.js"
import { createFakeMailer } from "../apps/cloud/src/mailer.js"
import { createFakeMentorDocumentStore } from "../apps/cloud/src/mentor-storage.js"
import { createTestDatabase } from "../apps/cloud/test/helpers/db.js"
import { seedTeenScenario } from "../apps/cloud/test/helpers/teen-scenario.js"

const AUTH_SECRET = "teen-data-audit-secret-32-bytes"
const API_URL = "http://127.0.0.1:3001"
const WEB_URL = "http://127.0.0.1:5173"

interface Field {
  readonly endpoint: string
  readonly path: string
  readonly type: string
  readonly value: string
}

function flatten(
  value: unknown,
  endpoint: string,
  prefix: string,
  output: Field[],
): void {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      output.push({ endpoint, path: `${prefix}[]`, type: "empty_array", value: "" })
      return
    }
    for (const item of value) flatten(item, endpoint, `${prefix}[]`, output)
    return
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
    if (entries.length === 0) {
      output.push({ endpoint, path: prefix || "body", type: "empty_object", value: "" })
      return
    }
    for (const [key, child] of entries) {
      flatten(child, endpoint, prefix ? `${prefix}.${key}` : key, output)
    }
    return
  }
  output.push({
    endpoint,
    path: prefix || "body",
    type: value === null ? "null" : typeof value,
    value: value === null || value === undefined ? "" : String(value),
  })
}

const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`
const realName = "Amina Okafor"
const teenEmail = `amina.okafor.${suffix}@example.com`
const teenDob = "2010-03-14"
const teenCity = "Ibadan"
const teenSchool = "Greenfield School"
const teenImage = `https://cdn.example.com/greenfield-school/amina-okafor-${suffix}.jpg`
const nowMs = Date.now()

const testDb = await createTestDatabase()
const mailer = createFakeMailer()
const mentorDocumentStore = createFakeMentorDocumentStore()

try {
  const scenario = await seedTeenScenario({
    db: testDb.db,
    store: mentorDocumentStore,
    nowMs,
    input: {
      label: `teen-data-audit-${suffix}`,
      teen: {
        display_name: "Tomi T.",
        email: teenEmail,
        dob: teenDob,
        country: teenCity,
        tz: "Africa/Lagos",
        image: teenImage,
      },
      guardian: { display_name: "Grace Guardian" },
      mentor: { display_name: "Mentor Mo" },
      with_match: true,
      with_thread: true,
      messages: [
        { sender: "teen", body: "Please review my loop code." },
        { sender: "mentor", body: "Start with the test command." },
      ],
      with_review: true,
      with_feedback: true,
      with_availability: true,
      with_call: true,
      with_sessions: 1,
    },
  })

  if (!scenario.match_id || !scenario.thread_id || !scenario.review_id) {
    throw new Error("The teen audit scenario did not create the match, thread and review.")
  }

  const app = createApp({
    version: "0.1.0-teen-audit",
    nodeEnv: "test",
    logger: createLogger({ level: "silent" }),
    db: testDb.db,
    mailer,
    mentorDocumentStore,
    authSecret: AUTH_SECRET,
    apiUrl: API_URL,
    webUrl: WEB_URL,
    flutterwave: createFakeFlutterwaveClient(),
    now: () => nowMs,
    rateLimit: {
      ipMax: 100_000,
      ipWindowMs: 60_000,
      userMax: 100_000,
      userWindowMs: 60_000,
    },
  })

  const endpoints = [
    "/me",
    "/me/profile",
    "/me/dashboard",
    "/me/credits",
    "/me/skill-record",
    "/billing/summary",
    "/devices",
    "/sessions",
    "/assessments",
    "/groups",
    "/me/messages/threads",
    `/me/messages/threads/${scenario.thread_id}`,
    "/me/mentor/availability",
    "/me/calls",
    "/me/mentor/reviews",
    `/me/mentor/reviews/${scenario.review_id}`,
    `/me/mentor/reviews/${scenario.review_id}/feedback`,
    "/me/mentor/spot-checks",
    "/me/mentor/earnings",
    "/me/mentor/earnings.csv",
    "/me/mentor/payout/banks",
    "/me/mentor/payout-details",
    "/mentor/application",
  ]

  const fields: Field[] = []
  const skipped: Array<{ readonly endpoint: string; readonly status: number }> = []

  for (const endpoint of endpoints) {
    const response = await app.request(endpoint, {
      headers: { authorization: `Bearer ${scenario.mentor.token}` },
    })
    if (!response.ok) {
      skipped.push({ endpoint, status: response.status })
      continue
    }
    const contentType = response.headers.get("content-type") ?? ""
    const text = await response.text()
    if (contentType.includes("application/json")) {
      flatten(JSON.parse(text), endpoint, "", fields)
    } else {
      fields.push({ endpoint, path: "body", type: "text", value: text })
    }
  }

  const uniqueFields = new Map<string, Field>()
  for (const field of fields) {
    const key = `${field.endpoint} ${field.path}`
    if (!uniqueFields.has(key)) uniqueFields.set(key, field)
  }

  console.log("Mentor teen-data audit")
  console.log(`Teen display name: ${scenario.teen.display_name}`)
  console.log(`Endpoints checked: ${endpoints.length}`)
  console.log(`Mentor-visible fields: ${uniqueFields.size}`)
  console.log("")
  console.log("Fields visible to a mentor:")
  for (const field of [...uniqueFields.values()].sort((left, right) =>
    `${left.endpoint} ${left.path}`.localeCompare(`${right.endpoint} ${right.path}`),
  )) {
    console.log(`  ${field.endpoint} -> ${field.path} (${field.type})`)
  }
  if (skipped.length > 0) {
    console.log("")
    console.log("Endpoints with no mentor body:")
    for (const item of skipped) console.log(`  ${item.endpoint} (${item.status})`)
  }

  const forbidden = [
    { label: "real name", value: realName },
    { label: "real name", value: "Amina" },
    { label: "real name", value: "Okafor" },
    { label: "email", value: teenEmail },
    { label: "date of birth", value: teenDob },
    { label: "city", value: teenCity },
    { label: "school", value: teenSchool },
    { label: "school slug", value: "greenfield" },
    { label: "photo", value: teenImage },
  ]
  const leaks: string[] = []
  for (const field of fields) {
    const haystack = field.value.toLowerCase()
    for (const item of forbidden) {
      if (haystack.includes(item.value.toLowerCase())) {
        leaks.push(`${field.endpoint} -> ${field.path} contains ${item.label}`)
      }
    }
  }

  console.log("")
  if (leaks.length > 0) {
    console.error("Teen data found in mentor-visible fields:")
    for (const leak of [...new Set(leaks)].sort()) console.error(`  ${leak}`)
    process.exitCode = 1
  } else {
    console.log("No teen name, email, date of birth, city, school or photo found in mentor-visible fields.")
  }
} finally {
  await testDb.close()
}
