import type { GraderProvider } from "@pendix/shared/models"

export type GraderFailFastErrorType = "quota" | "rate_limit" | "billing" | "authentication"
export type GraderFallbackReason = GraderFailFastErrorType | "timeout" | "validation" | "model"

export interface GraderFallbackEvent {
  readonly provider: GraderProvider
  readonly model: string
  readonly fallbackProvider: GraderProvider
  readonly fallbackModel: string
  readonly reason: GraderFallbackReason
  readonly fatal: boolean
}

const counts: Record<GraderProvider, number> = { google: 0, deepseek: 0 }

export function recordFallback(event: GraderFallbackEvent): void {
  counts[event.provider] += 1
}

export function getFallbackCounts(): Readonly<Record<GraderProvider, number>> {
  return { ...counts }
}

export function resetFallbackCounts(): void {
  counts.google = 0
  counts.deepseek = 0
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value
  if (value instanceof Error) return value.message
  if (value === undefined || value === null) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function errorText(error: unknown): string {
  if (!error || typeof error !== "object") return textOf(error).slice(0, 4000).toLowerCase()
  const record = error as {
    readonly message?: unknown
    readonly responseBody?: unknown
    readonly body?: unknown
    readonly data?: unknown
    readonly cause?: unknown
  }
  return [record.message, record.responseBody, record.body, record.data, record.cause]
    .map(textOf)
    .join(" ")
    .slice(0, 4000)
    .toLowerCase()
}

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined
  const record = error as { readonly statusCode?: unknown; readonly status?: unknown }
  const status = record.statusCode ?? record.status
  return typeof status === "number" ? status : undefined
}

/**
 * A provider quota, rate-limit, billing or authentication error is terminal for
 * that model. Retrying it wastes the retry and can wait for the full timeout,
 * so the caller goes straight to the fallback.
 */
export function classifyProviderError(error: unknown): GraderFailFastErrorType | undefined {
  const status = statusOf(error)
  const text = errorText(error)

  if (
    status === 401 ||
    status === 403 ||
    /api[\s_-]*key|unauthori[sz]ed|unauthenticated|authentication|invalid key|permission denied|forbidden/.test(text)
  ) {
    return "authentication"
  }

  if (status === 402 || /billing|payment required|insufficient (?:credit|funds|quota)|out of credits/.test(text)) {
    return "billing"
  }

  if (status === 429 || /quota|rate[\s._-]?limit|too many requests|resource_exhausted|limit: 0/.test(text)) {
    return /quota|limit: 0|exceeded your current quota/.test(text) ? "quota" : "rate_limit"
  }

  return undefined
}

export function fallbackWarning(event: GraderFallbackEvent): string {
  return `grader fallback: provider=${event.provider} model=${event.model} reason=${event.reason} fallback=${event.fallbackProvider}/${event.fallbackModel}`
}
