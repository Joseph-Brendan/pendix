import { readdir, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { createInterface } from "node:readline/promises"
import {
  createRecorderStateStore,
  handleSessionEnd,
  type CreditPromptChoice,
  type RecorderRecord,
} from "@pendix/recorder"
import { resolvePendixApiUrl } from "@pendix/shared/urls"
import { createAuthStorage, parseMePayload, type CachedMe } from "./storage"

export async function findLatestRecentSessionId(
  dataDir: string,
  startedAt: number,
  uploadedIds: ReadonlySet<string>,
): Promise<string | undefined> {
  const sessionsDir = path.join(dataDir, "sessions")
  let entries: string[]
  try {
    entries = await readdir(sessionsDir)
  } catch {
    return undefined
  }

  const candidates: Array<{ sessionId: string; mtimeMs: number }> = []
  for (const entry of entries) {
    if (!entry.endsWith(".jsonl")) continue
    const sessionId = entry.slice(0, -".jsonl".length)
    if (uploadedIds.has(sessionId)) continue
    const fullPath = path.join(sessionsDir, entry)
    try {
      const info = await stat(fullPath)
      if (info.mtimeMs < startedAt - 2_000) continue
      const raw = await readFile(fullPath, "utf8")
      const records = raw
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as RecorderRecord)
      if (records.some((r) => r.type === "prompt")) {
        candidates.push({ sessionId, mtimeMs: info.mtimeMs })
      }
    } catch {
      continue
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates[0]?.sessionId
}

async function fetchFreshAccount(apiUrl: string, token: string, fallback: CachedMe): Promise<CachedMe> {
  try {
    const res = await fetch(`${apiUrl.replace(/\/$/, "")}/me`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4_000),
    })
    if (!res.ok) return fallback
    const parsed = parseMePayload(await res.json(), Date.now())
    return parsed ?? fallback
  } catch {
    return fallback
  }
}

export async function runSessionEndGradingPrompt(options: {
  readonly dataDir: string
  readonly configDir: string
  readonly projectDir: string
  readonly startedAt: number
  readonly account: CachedMe
  readonly offline: boolean
}): Promise<void> {
  if (options.offline || !process.stdin.isTTY || !process.stdout.isTTY) return

  const storage = createAuthStorage({ configDir: options.configDir })
  const token = storage.loadToken()
  if (!token) return

  const stateStore = createRecorderStateStore(options.dataDir)
  const uploadedIds = new Set(Object.keys(stateStore.load().uploaded_sessions))
  const sessionId = await findLatestRecentSessionId(options.dataDir, options.startedAt, uploadedIds)
  if (!sessionId) return

  const apiUrl = resolvePendixApiUrl()
  const freshAccount = await fetchFreshAccount(apiUrl, token.device_token, options.account)
  storage.saveMeCache(freshAccount)

  const askLine = async (promptText: string): Promise<string> => {
    const rl = createInterface({ input: process.stdin, output: process.stdout })
    try {
      return (await rl.question(promptText)).trim().toLowerCase()
    } finally {
      rl.close()
    }
  }

  const result = await handleSessionEnd({
    sessionId,
    projectKey: path.basename(options.projectDir) || options.projectDir,
    projectDir: options.projectDir,
    dataDir: options.dataDir,
    stateStore,
    apiUrl,
    authToken: token.device_token,
    account: {
      plan: freshAccount.plan,
      credits: freshAccount.credits,
      entitlements: { grading: freshAccount.entitlements.grading },
      offline: false,
    },
    promptCreditChoice: async (info): Promise<CreditPromptChoice> => {
      process.stdout.write(`\n${info.message}\n`)
      const answer = await askLine("[Y]es / [N]o / [A]lways for this project: ")
      if (answer === "y" || answer === "yes") return "yes"
      if (answer === "a" || answer === "always") return "always"
      return "no"
    },
    promptConsent: async (copy): Promise<boolean> => {
      process.stdout.write(`\n${copy}\n`)
      const answer = await askLine("Allow session grading? [y/N]: ")
      return answer === "y" || answer === "yes"
    },
  })

  if (result.action === "uploaded") {
    storage.clearMeCache()
    process.stdout.write("Session uploaded for grading. Your report email will arrive shortly.\n")
  } else if (result.action === "queued") {
    process.stdout.write("API unreachable right now. Session queued to upload next time you start Pendix.\n")
  } else if (result.action === "rejected") {
    process.stdout.write(`Grading upload rejected: ${result.message}\n`)
  }
}
