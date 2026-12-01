import { writeFileSync } from "node:fs"
import path from "node:path"
import { buildCorrectionsExport, correctionsToJsonLines } from "../apps/cloud/src/corrections-export.js"
import { createDatabase } from "../apps/cloud/src/db/index.js"
import { loadEnv } from "../apps/cloud/src/env.js"

const outputPath = path.resolve(process.argv[2] ?? "corrections-export.jsonl")
const env = loadEnv()
const database = createDatabase(env.DATABASE_URL)

try {
  const rows = await buildCorrectionsExport(database.db)
  writeFileSync(outputPath, correctionsToJsonLines(rows), "utf8")
  console.log(`${rows.length} corrections exported to ${outputPath}`)
} finally {
  await database.close()
}
