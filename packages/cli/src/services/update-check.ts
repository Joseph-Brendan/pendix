import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { resolvePendixApiUrl } from "@pendix/shared/urls"
import { action, parseReleaseVersion } from "./updater-action"

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_NOTICE = "Update available: run pendix upgrade"

export interface LatestRelease {
  readonly version: string
  readonly tag?: string
  readonly url?: string
  readonly published_at?: string | null
}

interface UpdateCheckState {
  readonly checked_at?: number
  readonly latest_version?: string
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface UpdateCheckOptions {
  readonly currentVersion: string
  readonly stateFile: string
  readonly now?: () => number
  readonly fetchFn?: FetchLike
  readonly url?: string
  readonly intervalMs?: number
  readonly env?: Readonly<Record<string, string | undefined>>
}

export interface UpdateCheckResult {
  readonly skipped: boolean
  readonly latest?: LatestRelease
  readonly notice?: string
}

function readState(file: string): UpdateCheckState {
  try {
    const value: unknown = JSON.parse(readFileSync(file, "utf8"))
    if (typeof value !== "object" || value === null) return {}
    return value as UpdateCheckState
  } catch {
    return {}
  }
}

function writeState(file: string, state: UpdateCheckState): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(state)}\n`, { encoding: "utf8", mode: 0o600 })
}

export function shouldCheckForUpdate(
  state: UpdateCheckState,
  now: number,
  intervalMs = UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (typeof state.checked_at !== "number" || !Number.isFinite(state.checked_at)) return true
  const elapsed = now - state.checked_at
  if (elapsed < 0) return true
  return elapsed >= intervalMs
}

export function updateCheckUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return `${resolvePendixApiUrl(env)}/releases/latest`
}

export async function fetchLatestRelease(fetchFn: FetchLike, url: string): Promise<LatestRelease> {
  const response = await fetchFn(url, {
    headers: {
      accept: "application/json",
      "user-agent": "pendix-cli",
    },
    signal: AbortSignal.timeout(5_000),
  })
  if (!response.ok) throw new Error(`Update check failed with HTTP ${response.status}.`)
  const value = (await response.json()) as Record<string, unknown>
  const raw = typeof value.version === "string" ? value.version : undefined
  if (!raw) throw new Error("Update check returned no version.")
  const parsed = parseReleaseVersion(raw)
  if (!parsed) throw new Error("Update check returned an invalid version.")
  return {
    version: raw.trim().replace(/^v/, ""),
    ...(typeof value.tag === "string" ? { tag: value.tag } : {}),
    ...(typeof value.url === "string" ? { url: value.url } : {}),
    ...(typeof value.published_at === "string" || value.published_at === null
      ? { published_at: value.published_at as string | null }
      : {}),
  }
}

export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  if (!parseReleaseVersion(options.currentVersion)) return { skipped: true }
  const now = (options.now ?? Date.now)()
  const state = readState(options.stateFile)
  if (!shouldCheckForUpdate(state, now, options.intervalMs)) return { skipped: true }

  // Record the attempt before the request so a failing service is contacted at most once a day too.
  writeState(options.stateFile, { ...state, checked_at: now })
  const latest = await fetchLatestRelease(
    options.fetchFn ?? fetch,
    options.url ?? updateCheckUrl(options.env),
  )
  writeState(options.stateFile, {
    checked_at: now,
    latest_version: latest.version,
  })
  return {
    skipped: false,
    latest,
    ...(action(options.currentVersion, latest.version, "notify") === "notify" ? { notice: UPDATE_NOTICE } : {}),
  }
}
