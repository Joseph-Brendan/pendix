// Single source of truth for the Pendix domain and default URLs.
export const PENDIX_DOMAIN = "pendix.dev" as const
export const DEFAULT_PENDIX_API_URL = `https://api.${PENDIX_DOMAIN}` as const
export const DEFAULT_PENDIX_WEB_URL = `https://app.${PENDIX_DOMAIN}` as const

export function resolvePendixApiUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env.PENDIX_API_URL?.trim()
  if (!configured) return DEFAULT_PENDIX_API_URL

  let parsed: URL
  try {
    parsed = new URL(configured)
  } catch {
    throw new Error("PENDIX_API_URL must be a valid URL.")
  }

  const loopback =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]"
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new Error("PENDIX_API_URL must use https, except for localhost.")
  }

  return configured.replace(/\/+$/, "")
}
